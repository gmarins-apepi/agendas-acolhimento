# Agendas médicas · Acolhimento (APEPI)

Plataforma para as acolhedoras acompanharem a ocupação das agendas dos médicos sem abrir a Doctoralia.
Somente leitura: nada é marcado, cancelado ou alterado na Doctoralia. Nenhum dado de paciente é gravado ou exibido.

- Página: https://gmarins-apepi.github.io/agendas-acolhimento/
- Guia das acolhedoras: [guias/acolhedoras.md](guias/acolhedoras.md)
- O que pode quebrar e como corrigir: [guias/manutencao.md](guias/manutencao.md)

## Como funciona

```
Acolhedora (qualquer computador)            Computador do Gabriel (Chrome)
  página no GitHub Pages                      extensão "Sincronizador de agendas"
     | "Sincronizar agora"                      | a cada 30 s: sinal de vida + procura pedido
     v                                          v
  Supabase: pedir_sync() ---- pedido -----> sinal_sincronizador() devolve o pedido
                                              | abre a Doctoralia (aba em segundo plano)
                                              | lê /api/slots (hoje + 30 dias)
                                              | monta o lote só com início, fim e status
  Supabase: tabelas  <--- aplicar_lote() <--- Edge Function receber-lote (valida conta e lote)
     |
     v  (aviso em tempo real)
  página atualiza a tela de todo mundo
```

- A leitura usa a mesma consulta da tela **Horas disponíveis** do painel da Doctoralia (`POST /api/slots`), que já classifica cada horário como livre, ocupado ou bloqueado e **não traz dado de paciente**.
- O botão não roda a leitura: ele cria um pedido. Só o Chrome do Gabriel atende.
- Para o sync funcionar: computador do Gabriel ligado, Chrome aberto com a extensão ativa e login válido na Doctoralia.

## Pastas

| Pasta / arquivo | O que é |
|---|---|
| `index.html`, `app.js`, `estilo.css`, `config.js` | A página (GitHub Pages) |
| `supabase/migracao.sql` | Tabelas, regras de acesso (RLS) e funções |
| `supabase/functions/receber-lote/index.ts` | Edge Function que recebe e grava o lote |
| `extensao/` | Extensão do Chrome (Manifest V3) |
| `guias/` | Guia das acolhedoras e guia de manutenção |
| `teste/` | Teste local com dados fictícios (não vai para o GitHub) |

Nenhum segredo fica no repositório: só a URL e a chave *publishable* do Supabase, que são públicas por natureza.
A chave de serviço só existe dentro da Edge Function (o Supabase fornece sozinho).

## 1. Configurar o Supabase (projeto do painel do CC)

1. **SQL Editor** → colar e rodar `supabase/migracao.sql`. Pode rodar de novo sem perder dados.
2. Cadastrar a conta que sincroniza (a do Gabriel; ela precisa ter entrado pelo menos uma vez em alguma página com login Microsoft):
   ```sql
   insert into public.contas_sincronizador (user_id)
   select id from auth.users where email = 'SEU_EMAIL@apepi.org'
   on conflict do nothing;
   ```
3. **Authentication → URL Configuration → Redirect URLs**: acrescentar
   - `https://gmarins-apepi.github.io/agendas-acolhimento/` (página)
   - `https://bipmamahjppnfifoknkilpdpfinodbkg.chromiumapp.org/` (login da extensão)
   Não é preciso mexer no Azure.
4. **Edge Functions → Deploy a new function → Via Editor**: nome `receber-lote`, colar `supabase/functions/receber-lote/index.ts`, **Deploy**. Depois, em Settings da função, desligar "Verify JWT with legacy secret" e salvar: a própria função confere o login, o domínio e a conta do sincronizador, e a checagem antiga pode recusar os tokens novos.
   Pela linha de comando, se preferir: `supabase functions deploy receber-lote`.
5. Prazos ajustáveis (minutos e horas), na tabela `parametros`:
   ```sql
   update public.parametros set offline_min = 3, prazo_inicio_min = 3, prazo_conclusao_min = 10, desatualizado_horas = 12;
   ```
6. Esconder um médico da plataforma: `update public.medicos set ativo = false where nome ilike '%nome%';`
   Trocar a cor: `update public.medicos set cor = '#0369A1' where id = 7;` (contraste de 4,5:1 ou mais sobre o branco).

## 2. Publicar a página (GitHub Pages)

1. Criar o repositório público `gmarins-apepi/agendas-acolhimento`.
2. Subir tudo **menos a pasta `teste/`** (pelo botão *Add file → Upload files* do GitHub; o `git push` não funciona no computador do Gabriel).
3. **Settings → Pages → Build and deployment**: *Deploy from a branch*, branch `main`, pasta `/ (root)`.
4. Em 1 ou 2 minutos a página abre em https://gmarins-apepi.github.io/agendas-acolhimento/.

Para atualizar a página depois, suba de novo só os arquivos alterados.

## 3. Instalar a extensão no Chrome do Gabriel

1. Deixar a pasta `extensao/` num lugar fixo (hoje: `Desktop/APEPI/Time Acolhimento/agendas-acolhimento/extensao`). Se a pasta mudar de lugar, a extensão para.
2. Abrir `chrome://extensions`, ligar o **Modo do desenvolvedor** (canto superior direito).
3. **Carregar sem compactação** → escolher a pasta `extensao`.
4. Fixar o ícone da extensão na barra (ícone de quebra-cabeça → alfinete).
5. Clicar no ícone → **Entrar com a conta Microsoft** → entrar com a conta @apepi.org do Gabriel.
6. Em até 30 segundos o popup mostra **Sinal de vida: Online**. A página passa a mostrar "Sincronizador online".
7. Manter a Doctoralia logada nesse Chrome (`docplanner.doctoralia.com.br`). A extensão usa uma aba já aberta ou abre uma em segundo plano e fecha no fim.
8. Teste: clicar em **Sincronizar agora** no popup ou na página.

Ao alterar arquivos da extensão: `chrome://extensions` → botão de recarregar do cartão da extensão.
Um "!" vermelho no ícone indica problema (sem login, sessão vencida ou última leitura com erro): abrir o popup para ver o motivo.

## Regras da sincronização

- Só um pedido por vez. Pedidos repetidos enquanto há um pendente ou em andamento são agrupados no mesmo.
- O pedido é dado como falho quando: o sincronizador está offline no clique (sem sinal há 3 minutos ou mais); não começa em 3 minutos; não termina em 10 minutos; ou a extensão devolve erro. O motivo fica na coluna `erro` da tabela `syncs` e no popup da extensão.
- Cada sync substitui o retrato inteiro de forma atômica (uma transação só): ou entra tudo, ou nada.
- Os últimos dados válidos continuam na tela depois de uma falha, marcados como desatualizados.

## Regras de cálculo

- **% de ocupação** = ocupados ÷ (livres + ocupados), sem contar bloqueados, no período selecionado.
- **Hoje / Próximos 7 dias / Próximos 30 dias** contam o dia inteiro de hoje, inclusive o que já passou.
- **Próximo horário livre** = o primeiro horário livre a partir de agora.
- Cada horário da Doctoralia conta como 1, seja de 40, 45 ou 60 minutos.
- Aparecem os médicos que têm pelo menos um horário nos próximos 30 dias (e `ativo = true`).

## Privacidade

- A consulta usada (`/api/slots`) não traz nome, telefone, e-mail, CPF ou motivo. A extensão ainda filtra campo a campo: só saem agenda, início, fim e status.
- A Edge Function recusa qualquer campo fora da lista permitida.
- O horário ocupado é gravado e exibido apenas como "Ocupado".
- A consulta `/api/calendarevents` (tela Semana da Doctoralia), que traz dados de paciente, **não é usada**.

## Acesso

- Login: Microsoft (Supabase Auth, provedor `azure`, mesmo app do painel do CC) ou link por e-mail, só para @apepi.org.
- No banco, as regras RLS checam no servidor que o e-mail do JWT termina em `@apepi.org`. Ninguém grava direto nas tabelas.
- Só a conta cadastrada em `contas_sincronizador` manda sinal de vida, assume pedidos e envia lotes.

## Teste local (dados fictícios)

Sem instalar nada: `powershell -ExecutionPolicy Bypass -File teste/servidor.ps1` e abrir `http://localhost:8765/teste/demo.html`.
Variações: `?falha=1` (alerta de falha), `?velho=1` (dados desatualizados), `?offline=1`.
