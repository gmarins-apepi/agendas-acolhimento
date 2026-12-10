// Edge Function "receber-lote" · Agendas médicas · Acolhimento (APEPI)
// Recebe da extensão do Chrome o retrato das agendas (hoje + 30 dias) e grava de forma atômica.
// 1) valida o login (JWT) e se a conta é a do sincronizador;
// 2) valida o lote campo a campo: só passam os campos permitidos, nada de dado de paciente;
// 3) chama aplicar_lote(), que troca o retrato numa transação só.
// Usa as variáveis que o Supabase já fornece (SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY): nenhum segredo no código.
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const resposta = (status: number, corpo: unknown) =>
  new Response(JSON.stringify(corpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const STATUS = new Set(['livre', 'ocupado', 'bloqueado']);
const MODALIDADES = new Set(['Teleconsulta', 'Presencial']);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const REF = /^\d{1,15}$/;
const MAX_HORARIOS = 20000;
const MAX_MEDICOS = 200;
const DIA = 86400000;

function soCampos(o: Record<string, unknown>, permitidos: string[], onde: string) {
  for (const k of Object.keys(o)) if (!permitidos.includes(k)) throw new Error(`Campo não permitido em ${onde}: ${k}`);
}
function data(v: unknown, onde: string): number {
  if (typeof v !== 'string' || !ISO.test(v)) throw new Error(`Data inválida em ${onde}`);
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new Error(`Data inválida em ${onde}`);
  return t;
}

type Lote = {
  sync_id: number;
  periodo: { inicio: string; fim: string };
  medicos: { referencia: string; nome: string }[];
  horarios: { referencia: string; inicio: string; fim: string; status: string; modalidade?: string | null }[];
};

function validar(l: any): Lote {
  if (!l || typeof l !== 'object' || Array.isArray(l)) throw new Error('Lote vazio');
  soCampos(l, ['sync_id', 'periodo', 'medicos', 'horarios', 'versao_extensao'], 'lote');
  if (!Number.isInteger(l.sync_id) || l.sync_id <= 0) throw new Error('sync_id inválido');

  if (!l.periodo || typeof l.periodo !== 'object') throw new Error('Período ausente');
  soCampos(l.periodo, ['inicio', 'fim'], 'periodo');
  const pi = data(l.periodo.inicio, 'periodo.inicio'), pf = data(l.periodo.fim, 'periodo.fim');
  if (pf <= pi || pf - pi > 33 * DIA) throw new Error('Período inválido (até 33 dias)');
  if (Math.abs(pi - Date.now()) > 2 * DIA) throw new Error('O período precisa começar hoje');

  if (!Array.isArray(l.medicos) || l.medicos.length > MAX_MEDICOS) throw new Error('Lista de médicos inválida');
  const refs = new Set<string>();
  for (const m of l.medicos) {
    if (!m || typeof m !== 'object') throw new Error('Médico inválido');
    soCampos(m, ['referencia', 'nome'], 'medicos');
    if (typeof m.referencia !== 'string' || !REF.test(m.referencia)) throw new Error('Referência de médico inválida');
    if (typeof m.nome !== 'string' || !m.nome.trim() || m.nome.length > 120) throw new Error('Nome de médico inválido');
    if (/[@\d]{6,}/.test(m.nome)) throw new Error('Nome de médico com conteúdo suspeito');
    m.nome = m.nome.trim();
    refs.add(m.referencia);
  }

  if (!Array.isArray(l.horarios) || l.horarios.length > MAX_HORARIOS) throw new Error('Lista de horários inválida');
  for (const h of l.horarios) {
    if (!h || typeof h !== 'object') throw new Error('Horário inválido');
    soCampos(h, ['referencia', 'inicio', 'fim', 'status', 'modalidade'], 'horarios');
    if (!refs.has(h.referencia)) throw new Error('Horário de médico fora da lista');
    const i = data(h.inicio, 'horarios.inicio'), f = data(h.fim, 'horarios.fim');
    if (f <= i || f - i > 12 * 3600000) throw new Error('Horário com duração inválida');
    if (i < pi || i >= pf) throw new Error('Horário fora do período');
    if (!STATUS.has(h.status)) throw new Error('Status de horário inválido');
    if (h.modalidade != null && !MODALIDADES.has(h.modalidade)) throw new Error('Modalidade inválida');
  }
  return l as Lote;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return resposta(405, { erro: 'Use POST' });

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1) Quem está enviando
  const jwt = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return resposta(401, { erro: 'Sem login' });
  const { data: u, error: eu } = await admin.auth.getUser(jwt);
  if (eu || !u?.user) return resposta(401, { erro: 'Login inválido ou vencido' });
  const email = (u.user.email || '').toLowerCase();
  if (!email.endsWith('@apepi.org')) return resposta(403, { erro: 'Conta fora da APEPI' });
  const { data: conta, error: ec } = await admin.from('contas_sincronizador').select('user_id').eq('user_id', u.user.id).maybeSingle();
  if (ec) return resposta(500, { erro: 'Erro ao conferir a conta: ' + ec.message });
  if (!conta) return resposta(403, { erro: 'Conta não autorizada a sincronizar' });

  // 2) O lote
  let corpo: unknown;
  try { corpo = await req.json(); } catch { return resposta(400, { erro: 'JSON inválido' }); }
  const syncId = (corpo as any)?.sync_id;
  let lote: Lote;
  try {
    lote = validar(corpo);
  } catch (e) {
    const msg = 'Lote recusado: ' + (e as Error).message;
    if (Number.isInteger(syncId)) {
      await admin.from('syncs').update({ status: 'falha', erro: msg.slice(0, 300), concluido_em: new Date().toISOString() })
        .eq('id', syncId).in('status', ['pendente', 'em_andamento']);
    }
    return resposta(400, { erro: msg });
  }

  // 3) Gravação atômica
  const { data: total, error } = await admin.rpc('aplicar_lote', {
    p_sync_id: lote.sync_id,
    p_inicio: lote.periodo.inicio,
    p_fim: lote.periodo.fim,
    p_medicos: lote.medicos,
    p_horarios: lote.horarios.map((h) => ({ ...h, modalidade: h.modalidade ?? null })),
  });
  if (error) {
    const msg = 'Erro ao gravar: ' + error.message;
    await admin.from('syncs').update({ status: 'falha', erro: msg.slice(0, 300), concluido_em: new Date().toISOString() })
      .eq('id', lote.sync_id).in('status', ['pendente', 'em_andamento']);
    return resposta(500, { erro: msg });
  }
  return resposta(200, { ok: true, total_horarios: total });
});
