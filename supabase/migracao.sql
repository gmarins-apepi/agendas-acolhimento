-- Agendas médicas · Acolhimento (APEPI)
-- Tabelas, regras de acesso (RLS) e funções. Rodar uma vez no SQL Editor do projeto do Supabase
-- (o mesmo do painel do Cuidado Continuado). Pode ser rodado de novo sem perder dados.
--
-- Quem pode o quê:
--   * e-mail @apepi.org logado: lê tudo e pede sincronização (pela função pedir_sync);
--   * conta do sincronizador (a do Gabriel, cadastrada em contas_sincronizador): manda o sinal
--     de vida, assume e encerra pedidos; os lotes de horários entram só pela Edge Function;
--   * ninguém grava direto nas tabelas.
-- A checagem do domínio é feita aqui, no servidor, a partir do e-mail do JWT.

-- ---------------------------------------------------------------- tabelas

create table if not exists public.parametros (
  id int primary key default 1 check (id = 1),
  offline_min int not null default 3,          -- sem sinal há mais que isso: sincronizador offline
  prazo_inicio_min int not null default 3,     -- pedido que não começa nesse prazo: falha
  prazo_conclusao_min int not null default 10, -- sync que não termina nesse prazo: falha
  desatualizado_horas int not null default 12  -- dados mais velhos que isso: aviso de desatualizados
);
insert into public.parametros (id) values (1) on conflict (id) do nothing;

create table if not exists public.medicos (
  id bigint generated always as identity primary key,
  referencia_doctoralia text not null unique,  -- id da agenda (scheduleId) na Doctoralia
  nome text not null,
  cor text not null check (cor ~ '^#[0-9A-Fa-f]{6}$'),
  ativo boolean not null default true,         -- false esconde o médico da plataforma
  criado_em timestamptz not null default now()
);

create table if not exists public.syncs (
  id bigint generated always as identity primary key,
  solicitado_por uuid,
  solicitado_por_nome text,
  solicitado_em timestamptz not null default now(),
  iniciado_em timestamptz,
  concluido_em timestamptz,
  status text not null default 'pendente' check (status in ('pendente', 'em_andamento', 'sucesso', 'falha')),
  erro text,
  total_horarios int,
  periodo_inicio timestamptz,
  periodo_fim timestamptz
);
-- Só um pedido aberto por vez: pedidos repetidos são agrupados no que já existe.
create unique index if not exists syncs_um_aberto on public.syncs ((true)) where status in ('pendente', 'em_andamento');
create index if not exists syncs_solicitado_em on public.syncs (solicitado_em desc);

create table if not exists public.horarios (
  id bigint generated always as identity primary key,
  medico_id bigint not null references public.medicos (id) on delete cascade,
  inicio timestamptz not null,
  fim timestamptz not null,
  status text not null check (status in ('livre', 'ocupado', 'bloqueado')),
  modalidade text,
  sync_id bigint references public.syncs (id) on delete set null,
  check (fim > inicio)
);
create index if not exists horarios_inicio on public.horarios (inicio);
create index if not exists horarios_medico_inicio on public.horarios (medico_id, inicio);

create table if not exists public.sincronizador (
  id int primary key default 1 check (id = 1),
  ultimo_sinal timestamptz,
  versao_extensao text
);
insert into public.sincronizador (id) values (1) on conflict (id) do nothing;

-- Contas autorizadas a sincronizar. Preencher à mão (ver README); fica fora do repositório público.
create table if not exists public.contas_sincronizador (
  user_id uuid primary key references auth.users (id) on delete cascade
);

-- ---------------------------------------------------------------- funções de apoio

create or replace function public.eh_apepi() returns boolean
language sql stable set search_path = public as $$
  select coalesce(lower(auth.jwt() ->> 'email'), '') like '%@apepi.org'
     and coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
$$;

create or replace function public.eh_sincronizador() returns boolean
language sql stable security definer set search_path = public as $$
  select public.eh_apepi() and exists (select 1 from public.contas_sincronizador where user_id = auth.uid())
$$;

-- Marca como falha os pedidos que passaram do prazo para começar ou para terminar.
create or replace function public.expirar_syncs() returns void
language plpgsql security definer set search_path = public as $$
declare p public.parametros;
begin
  select * into p from public.parametros where id = 1;
  update public.syncs set status = 'falha', concluido_em = now(),
         erro = 'O pedido não começou em ' || p.prazo_inicio_min || ' minutos'
   where status = 'pendente' and solicitado_em < now() - make_interval(mins => p.prazo_inicio_min);
  update public.syncs set status = 'falha', concluido_em = now(),
         erro = 'A sincronização não terminou em ' || p.prazo_conclusao_min || ' minutos'
   where status = 'em_andamento' and iniciado_em < now() - make_interval(mins => p.prazo_conclusao_min);
end $$;

-- Próxima cor livre para um médico novo. Todas com contraste de 4,5:1 ou mais sobre o branco.
create or replace function public.proxima_cor() returns text
language plpgsql set search_path = public as $$
declare
  paleta text[] := array['#2563EB', '#C2410C', '#0F766E', '#BE185D', '#854D0E', '#4D7C0F',
                         '#0369A1', '#A16207', '#9F1239', '#1E40AF', '#0E7490', '#7C2D12',
                         '#3F6212', '#9D174D', '#155E75', '#713F12', '#166534', '#1E3A8A'];
  c text;
  n int;
begin
  foreach c in array paleta loop
    if not exists (select 1 from public.medicos where upper(cor) = c) then return c; end if;
  end loop;
  select count(*) into n from public.medicos;
  return paleta[(n % array_length(paleta, 1)) + 1];
end $$;

-- ---------------------------------------------------------------- funções para a página

-- Pede uma sincronização. Agrupa com o pedido aberto, se houver. Se o sincronizador está offline,
-- o pedido já nasce como falha.
create or replace function public.pedir_sync() returns public.syncs
language plpgsql security definer set search_path = public as $$
declare
  v public.syncs;
  p public.parametros;
  sinal timestamptz;
  nome text;
begin
  if not public.eh_apepi() then raise exception 'Acesso só para e-mails @apepi.org' using errcode = '42501'; end if;
  perform public.expirar_syncs();
  select * into v from public.syncs where status in ('pendente', 'em_andamento') limit 1;
  if found then return v; end if;

  select * into p from public.parametros where id = 1;
  select ultimo_sinal into sinal from public.sincronizador where id = 1;
  nome := coalesce(nullif(auth.jwt() -> 'user_metadata' ->> 'full_name', ''),
                   nullif(auth.jwt() -> 'user_metadata' ->> 'name', ''),
                   split_part(auth.jwt() ->> 'email', '@', 1));

  if sinal is null or sinal < now() - make_interval(mins => p.offline_min) then
    insert into public.syncs (solicitado_por, solicitado_por_nome, status, erro, concluido_em)
    values (auth.uid(), nome, 'falha', 'Sincronizador offline no momento do pedido', now())
    returning * into v;
    return v;
  end if;

  begin
    insert into public.syncs (solicitado_por, solicitado_por_nome) values (auth.uid(), nome) returning * into v;
  exception when unique_violation then
    select * into v from public.syncs where status in ('pendente', 'em_andamento') limit 1;
  end;
  return v;
end $$;

-- Tudo o que o cabeçalho da página precisa, numa chamada só, com o relógio do servidor.
create or replace function public.estado_sync() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  p public.parametros;
  s public.sincronizador;
  ultimo public.syncs;
  bom public.syncs;
begin
  if not public.eh_apepi() then raise exception 'Acesso só para e-mails @apepi.org' using errcode = '42501'; end if;
  perform public.expirar_syncs();
  select * into p from public.parametros where id = 1;
  select * into s from public.sincronizador where id = 1;
  select * into ultimo from public.syncs order by solicitado_em desc, id desc limit 1;
  select * into bom from public.syncs where status = 'sucesso' order by concluido_em desc limit 1;
  return jsonb_build_object(
    'agora', now(),
    'online', s.ultimo_sinal is not null and s.ultimo_sinal >= now() - make_interval(mins => p.offline_min),
    'ultimo_sinal', s.ultimo_sinal,
    'parametros', to_jsonb(p),
    'ultimo_pedido', case when ultimo.id is null then null else to_jsonb(ultimo) end,
    'ultimo_sucesso', case when bom.id is null then null else to_jsonb(bom) end
  );
end $$;

-- ---------------------------------------------------------------- funções para a extensão

-- Sinal de vida. Devolve o pedido pendente, se houver.
create or replace function public.sinal_sincronizador(p_versao text) returns public.syncs
language plpgsql security definer set search_path = public as $$
declare v public.syncs;
begin
  if not public.eh_sincronizador() then raise exception 'Conta não autorizada a sincronizar' using errcode = '42501'; end if;
  update public.sincronizador set ultimo_sinal = now(), versao_extensao = left(p_versao, 40) where id = 1;
  perform public.expirar_syncs();
  select * into v from public.syncs where status = 'pendente' order by solicitado_em limit 1;
  return v;
end $$;

-- Assume um pedido pendente. Devolve nulo se ele já não está pendente.
create or replace function public.assumir_sync(p_id bigint) returns public.syncs
language plpgsql security definer set search_path = public as $$
declare v public.syncs;
begin
  if not public.eh_sincronizador() then raise exception 'Conta não autorizada a sincronizar' using errcode = '42501'; end if;
  update public.syncs set status = 'em_andamento', iniciado_em = now()
   where id = p_id and status = 'pendente' returning * into v;
  return v;
end $$;

create or replace function public.falhar_sync(p_id bigint, p_erro text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.eh_sincronizador() then raise exception 'Conta não autorizada a sincronizar' using errcode = '42501'; end if;
  update public.syncs set status = 'falha', concluido_em = now(), erro = left(coalesce(p_erro, 'Erro sem descrição'), 300)
   where id = p_id and status in ('pendente', 'em_andamento');
end $$;

-- Grava um lote inteiro numa transação só: atualiza os médicos, troca o retrato dos horários
-- e fecha o pedido. Ou entra tudo, ou nada. Só a Edge Function (chave de serviço) chama.
create or replace function public.aplicar_lote(p_sync_id bigint, p_inicio timestamptz, p_fim timestamptz,
                                               p_medicos jsonb, p_horarios jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare
  v public.syncs;
  m record;
  total int;
begin
  select * into v from public.syncs where id = p_sync_id for update;
  if not found then raise exception 'Pedido % não existe', p_sync_id; end if;
  if v.status <> 'em_andamento' then raise exception 'Pedido % não está em andamento (%)', p_sync_id, v.status; end if;

  for m in select * from jsonb_to_recordset(p_medicos) as x(referencia text, nome text) loop
    insert into public.medicos (referencia_doctoralia, nome, cor)
    values (m.referencia, m.nome, public.proxima_cor())
    on conflict (referencia_doctoralia) do update set nome = excluded.nome;
  end loop;

  delete from public.horarios where true;
  insert into public.horarios (medico_id, inicio, fim, status, modalidade, sync_id)
  select md.id, x.inicio, x.fim, x.status, x.modalidade, p_sync_id
    from jsonb_to_recordset(p_horarios) as x(referencia text, inicio timestamptz, fim timestamptz, status text, modalidade text)
    join public.medicos md on md.referencia_doctoralia = x.referencia;
  get diagnostics total = row_count;

  update public.syncs set status = 'sucesso', concluido_em = now(), erro = null, total_horarios = total,
         periodo_inicio = p_inicio, periodo_fim = p_fim
   where id = p_sync_id;
  return total;
end $$;

-- ---------------------------------------------------------------- permissões e RLS

alter table public.parametros enable row level security;
alter table public.medicos enable row level security;
alter table public.syncs enable row level security;
alter table public.horarios enable row level security;
alter table public.sincronizador enable row level security;
alter table public.contas_sincronizador enable row level security;

revoke all on public.parametros, public.medicos, public.syncs, public.horarios,
              public.sincronizador, public.contas_sincronizador from anon, authenticated;
grant select on public.parametros, public.medicos, public.syncs, public.horarios, public.sincronizador to authenticated;

drop policy if exists "leitura APEPI" on public.parametros;
create policy "leitura APEPI" on public.parametros for select to authenticated using (public.eh_apepi());
drop policy if exists "leitura APEPI" on public.medicos;
create policy "leitura APEPI" on public.medicos for select to authenticated using (public.eh_apepi());
drop policy if exists "leitura APEPI" on public.syncs;
create policy "leitura APEPI" on public.syncs for select to authenticated using (public.eh_apepi());
drop policy if exists "leitura APEPI" on public.horarios;
create policy "leitura APEPI" on public.horarios for select to authenticated using (public.eh_apepi());
drop policy if exists "leitura APEPI" on public.sincronizador;
create policy "leitura APEPI" on public.sincronizador for select to authenticated using (public.eh_apepi());
-- contas_sincronizador: nenhuma regra, ninguém lê nem grava pela API.

revoke all on function public.eh_apepi(), public.eh_sincronizador(), public.expirar_syncs(), public.proxima_cor(),
  public.pedir_sync(), public.estado_sync(), public.sinal_sincronizador(text), public.assumir_sync(bigint),
  public.falhar_sync(bigint, text), public.aplicar_lote(bigint, timestamptz, timestamptz, jsonb, jsonb) from public, anon;
grant execute on function public.eh_apepi(), public.eh_sincronizador(), public.expirar_syncs(),
  public.pedir_sync(), public.estado_sync(), public.sinal_sincronizador(text), public.assumir_sync(bigint),
  public.falhar_sync(bigint, text) to authenticated;
revoke all on function public.aplicar_lote(bigint, timestamptz, timestamptz, jsonb, jsonb) from authenticated;
grant execute on function public.aplicar_lote(bigint, timestamptz, timestamptz, jsonb, jsonb) to service_role;
-- A Edge Function (service_role) confere a conta e marca falhas. Este projeto não dá acesso
-- automático às tabelas novas, então o mínimo necessário vai explícito aqui.
grant select on public.contas_sincronizador to service_role;
grant select, update on public.syncs to service_role;

-- Avisos em tempo real para a página quando um pedido muda (respeitam o RLS acima).
do $$ begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'syncs') then
    alter publication supabase_realtime add table public.syncs;
  end if;
end $$;
