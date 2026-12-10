// Sincronizador de agendas · APEPI
// A cada 30 s: manda o sinal de vida ao Supabase e verifica se alguém pediu sincronização.
// Ao achar um pedido: lê a Doctoralia (somente leitura), monta o lote só com início, fim e status
// de cada horário e envia para a Edge Function. Nada de paciente sai daqui.
import { CONFIG } from './config.js';

const VERSAO = chrome.runtime.getManifest().version;
const API = CONFIG.supabaseUrl;

// ------------------------------------------------------------------ agenda do ciclo

function agendar() {
  chrome.alarms.create('ciclo', { periodInMinutes: CONFIG.intervaloMin, delayInMinutes: 0.05 });
}
chrome.runtime.onInstalled.addListener(agendar);
chrome.runtime.onStartup.addListener(agendar);
chrome.alarms.get('ciclo').then((a) => { if (!a) agendar(); });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'ciclo') ciclo(); });

// ------------------------------------------------------------------ estado (para o popup)

async function lerEstado() {
  const { estado } = await chrome.storage.local.get('estado');
  return estado || {};
}
async function gravarEstado(parcial) {
  const atual = await lerEstado();
  const novo = { ...atual, ...parcial };
  await chrome.storage.local.set({ estado: novo });
  const problema = !novo.email || novo.erroSinal || (novo.ultimaSync && !novo.ultimaSync.ok && novo.ultimaSync.quando > (novo.ultimoSinal || 0) - 600000);
  chrome.action.setBadgeText({ text: problema ? '!' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#8C1D18' });
  return novo;
}

// ------------------------------------------------------------------ sessão no Supabase

let renovando = null;

async function sessao() {
  const { sessao: s } = await chrome.storage.local.get('sessao');
  if (!s) return null;
  if (s.expires_at * 1000 - Date.now() > 5 * 60000) return s;
  if (!renovando) renovando = renovar(s).finally(() => { renovando = null; });
  return renovando;
}

async function renovar(s) {
  let r;
  try {
    r = await fetch(`${API}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { apikey: CONFIG.supabaseKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: s.refresh_token })
    });
  } catch (e) {
    return s.expires_at * 1000 > Date.now() ? s : null; // sem rede: usa o que tem enquanto valer
  }
  if (!r.ok) {
    if (r.status === 400 || r.status === 401) {
      await chrome.storage.local.remove('sessao');
      await gravarEstado({ email: null, erroSinal: 'A sessão da extensão venceu. Entre de novo pelo ícone da extensão.' });
    }
    return null;
  }
  const j = await r.json();
  const nova = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at || Math.floor(Date.now() / 1000) + j.expires_in, email: s.email };
  await chrome.storage.local.set({ sessao: nova });
  return nova;
}

// O banco aceita o token até ele vencer, mesmo se a sessão foi encerrada (ex.: "Sair" com a mesma
// conta em outro lugar); a Edge Function não. Por isso, de tempos em tempos, a sessão é conferida
// no Auth: se foi encerrada e não renova, a extensão para de se anunciar online e pede novo login.
let verificadaEm = 0;

async function sessaoValida(forcar) {
  const s = await sessao();
  if (!s) return null;
  if (!forcar && Date.now() - verificadaEm < 10 * 60000) return s;
  let r;
  try {
    r = await fetch(`${API}/auth/v1/user`, { headers: { apikey: CONFIG.supabaseKey, Authorization: 'Bearer ' + s.access_token } });
  } catch (e) {
    return s; // sem rede: tenta de novo no próximo ciclo
  }
  if (r.ok) { verificadaEm = Date.now(); return s; }
  if (r.status !== 401 && r.status !== 403) return s;
  const nova = await renovar(s); // se o refresh também foi revogado, renovar() apaga a sessão
  if (nova) verificadaEm = Date.now();
  return nova;
}

async function entrar() {
  const retorno = chrome.identity.getRedirectURL(); // https://<id>.chromiumapp.org/
  const url = `${API}/auth/v1/authorize?provider=azure&scopes=email%20profile&redirect_to=${encodeURIComponent(retorno)}`;
  const volta = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
  const p = new URLSearchParams(new URL(volta).hash.slice(1));
  if (p.get('error')) throw new Error(p.get('error_description') || p.get('error'));
  const access_token = p.get('access_token');
  const refresh_token = p.get('refresh_token');
  if (!access_token || !refresh_token) throw new Error('O login não devolveu a sessão. Confira as Redirect URLs do Supabase.');
  const expires_at = Number(p.get('expires_at')) || Math.floor(Date.now() / 1000) + Number(p.get('expires_in') || 3600);
  const u = await fetch(`${API}/auth/v1/user`, { headers: { apikey: CONFIG.supabaseKey, Authorization: 'Bearer ' + access_token } }).then((r) => r.json());
  const email = String((u && u.email) || '').toLowerCase();
  if (!email.endsWith('@' + CONFIG.dominio)) throw new Error('Use a conta Microsoft da APEPI.');
  await chrome.storage.local.set({ sessao: { access_token, refresh_token, expires_at, email } });
  verificadaEm = Date.now();
  await gravarEstado({ email, erroSinal: null });
  ciclo();
  return email;
}

async function sair() {
  await chrome.storage.local.remove('sessao');
  await gravarEstado({ email: null });
}

async function rpc(nome, args) {
  const s = await sessao();
  if (!s) throw new Error('Extensão sem login no Supabase.');
  const r = await fetch(`${API}/rest/v1/rpc/${nome}`, {
    method: 'POST',
    headers: { apikey: CONFIG.supabaseKey, Authorization: 'Bearer ' + s.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify(args || {})
  });
  const t = await r.text();
  let j = null;
  try { j = t ? JSON.parse(t) : null; } catch (e) { /* texto puro */ }
  if (!r.ok) throw new Error((j && (j.message || j.msg)) || `Supabase respondeu ${r.status}`);
  return j;
}

// ------------------------------------------------------------------ ciclo

let rodando = false;

async function ciclo() {
  if (rodando) return;
  rodando = true;
  try {
    const s = await sessaoValida();
    if (!s) { await gravarEstado({ email: null }); return; }
    const pedido = await rpc('sinal_sincronizador', { p_versao: VERSAO });
    await gravarEstado({ email: s.email, ultimoSinal: Date.now(), erroSinal: null });
    if (pedido && pedido.id) await atender(pedido.id);
  } catch (e) {
    await gravarEstado({ erroSinal: e.message });
  } finally {
    rodando = false;
  }
}

async function atender(id) {
  const pedido = await rpc('assumir_sync', { p_id: id });
  if (!pedido || !pedido.id) return; // outro ciclo já assumiu
  await gravarEstado({ syncAtual: { id, desde: Date.now() } });
  try {
    const lote = await lerDoctoralia(id);
    const enviar = (s) => fetch(`${API}/functions/v1/${CONFIG.funcaoLote}`, {
      method: 'POST',
      headers: { apikey: CONFIG.supabaseKey, Authorization: 'Bearer ' + s.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify(lote)
    });
    let s = await sessao();
    if (!s) throw new Error('Extensão sem login no Supabase.');
    let r = await enviar(s);
    if (r.status === 401) { // sessão encerrada em outro lugar: renova e tenta uma vez mais
      s = await sessaoValida(true);
      if (!s) throw new Error('A sessão da extensão foi encerrada. Entre de novo pelo ícone da extensão.');
      r = await enviar(s);
    }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.erro || `A Edge Function respondeu ${r.status}`);
    await gravarEstado({ syncAtual: null, ultimaSync: { id, ok: true, quando: Date.now(), total: j.total_horarios, medicos: lote.medicos.length } });
  } catch (e) {
    await rpc('falhar_sync', { p_id: id, p_erro: e.message }).catch(() => {});
    await gravarEstado({ syncAtual: null, ultimaSync: { id, ok: false, quando: Date.now(), erro: e.message } });
  }
}

// ------------------------------------------------------------------ leitura da Doctoralia

const MENSAGENS = {
  sem_login: 'A Doctoralia não está logada no Chrome do Gabriel.',
  sem_cabecalho: 'O painel da Doctoralia não carregou o login a tempo.',
  nao_autorizado: 'A Doctoralia recusou o acesso (login vencido?).',
  tempo: 'A Doctoralia demorou demais para responder.',
  formato: 'A Doctoralia mudou o formato da agenda (ver guia de manutenção).'
};

function hojeSP() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
function somarDias(dia, n) {
  const d = new Date(dia + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function esperarCarregar(abaId, ms) {
  return new Promise((ok) => {
    const fim = setTimeout(() => { chrome.tabs.onUpdated.removeListener(ouvir); ok(false); }, ms);
    function ouvir(id, info) {
      if (id === abaId && info.status === 'complete') { clearTimeout(fim); chrome.tabs.onUpdated.removeListener(ouvir); ok(true); }
    }
    chrome.tabs.onUpdated.addListener(ouvir);
    chrome.tabs.get(abaId).then((t) => { if (t.status === 'complete') { clearTimeout(fim); chrome.tabs.onUpdated.removeListener(ouvir); ok(true); } }).catch(() => {});
  });
}

async function naPaginaDeLogin(abaId) {
  try {
    const t = await chrome.tabs.get(abaId);
    const u = t.url || t.pendingUrl || '';
    return !u.startsWith('https://' + CONFIG.doctoraliaHost + '/');
  } catch (e) { return true; }
}

async function executar(abaId, hoje, esperaMs) {
  try {
    const [r] = await chrome.scripting.executeScript({
      target: { tabId: abaId },
      world: 'MAIN',
      func: lerAgendasNaPagina,
      args: [hoje, CONFIG.dias, esperaMs]
    });
    return (r && r.result) || { erro: 'sem_cabecalho' };
  } catch (e) {
    if (await naPaginaDeLogin(abaId)) return { erro: 'sem_login' };
    return { erro: 'script: ' + e.message };
  }
}

async function lerDoctoralia(syncId) {
  const hoje = hojeSP();
  let res = null;

  // 1) Aba da Doctoralia já aberta (não é fechada no fim)
  const abertas = await chrome.tabs.query({ url: 'https://' + CONFIG.doctoraliaHost + '/*' });
  const aberta = abertas.find((t) => !t.discarded && t.status === 'complete');
  if (aberta) res = await executar(aberta.id, hoje, CONFIG.esperaAbaAbertaMs);

  // 2) Senão, ou se ela não serviu, uma aba nova em segundo plano (fechada no fim)
  if (!res || res.erro) {
    const aba = await chrome.tabs.create({ url: CONFIG.doctoraliaUrl, active: false });
    try {
      await esperarCarregar(aba.id, CONFIG.esperaAbaNovaMs);
      if (await naPaginaDeLogin(aba.id)) throw new Error(MENSAGENS.sem_login);
      res = await executar(aba.id, hoje, CONFIG.esperaAbaNovaMs);
    } finally {
      chrome.tabs.remove(aba.id).catch(() => {});
    }
  }
  if (res.erro) throw new Error(MENSAGENS[res.erro] || 'Falha na leitura da Doctoralia: ' + res.erro);
  return montarLote(syncId, res, hoje);
}

// Converte o horário local da Doctoralia ("2026-12-10T13:00:00") para ISO com fuso de Brasília.
function comFuso(v) {
  const s = String(v || '');
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) return (s.length === 16 ? s + ':00' : s) + '-03:00';
  return null;
}

// busyState da Doctoralia: 1 livre, 2 com consulta, 3 bloqueio, 4 feriado.
// Valor desconhecido: livre se a Doctoralia diz que não está ocupado; senão bloqueado (não distorce a %).
const STATUS_DOCTORALIA = { 1: 'livre', 2: 'ocupado', 3: 'bloqueado', 4: 'bloqueado' };

// Monta o lote só com os campos permitidos.
function montarLote(syncId, res, hoje) {
  const inicio = hoje + 'T00:00:00-03:00';
  const fim = somarDias(hoje, CONFIG.dias) + 'T00:00:00-03:00';
  const agendas = new Map(res.agendas.map((a) => [a.id, a]));

  const horarios = [];
  const vistos = new Set();
  for (const s of res.horarios) {
    const ag = agendas.get(s.agenda);
    const i = comFuso(s.inicio), f = comFuso(s.fim);
    if (!ag || !i || !f) continue;
    const chave = s.agenda + '|' + i;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    const status = STATUS_DOCTORALIA[s.estado] || (s.ocupado ? 'bloqueado' : 'livre');
    horarios.push({ referencia: s.agenda, inicio: i, fim: f, status, modalidade: ag.virtual ? 'Teleconsulta' : 'Presencial' });
  }

  // Médicos com pelo menos um horário. Se dois têm o mesmo nome, acrescenta o local da agenda.
  const usados = res.agendas.filter((a) => horarios.some((h) => h.referencia === a.id));
  const contagem = {};
  usados.forEach((a) => { contagem[a.nome] = (contagem[a.nome] || 0) + 1; });
  const medicos = usados.map((a) => ({
    referencia: a.id,
    nome: (contagem[a.nome] > 1 && a.local ? `${a.nome} · ${a.local}` : a.nome).slice(0, 120)
  }));
  return { sync_id: syncId, periodo: { inicio, fim }, medicos, horarios, versao_extensao: VERSAO };
}

// Roda DENTRO da aba da Doctoralia (por isso é autossuficiente). Usa os cabeçalhos que o próprio
// painel usa e chama a mesma consulta da tela "Horas disponíveis". Devolve só agenda, início, fim e
// estado de cada horário: nenhum outro campo sai daqui.
async function lerAgendasNaPagina(hoje, dias, esperaMs) {
  const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
  const somar = (dia, n) => { const d = new Date(dia + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  if (location.host !== 'docplanner.doctoralia.com.br') return { erro: 'sem_login' };
  const E = window.__apepiAgendas;
  const t0 = Date.now();
  while (!(E && E.cab.authorization) && Date.now() - t0 < esperaMs) {
    if (location.host !== 'docplanner.doctoralia.com.br') return { erro: 'sem_login' };
    await pausa(500);
  }
  if (!(E && E.cab.authorization)) return { erro: 'sem_cabecalho' };

  const cab = Object.assign({ 'content-type': 'application/json', accept: 'application/json, text/plain, */*' }, E.cab);
  const limite = somar(hoje, dias);
  const agendas = {};
  const horarios = [];
  let inicio = hoje;
  for (let pagina = 0; pagina < 15; pagina++) {
    const ctrl = new AbortController();
    const relogio = setTimeout(() => ctrl.abort(), 20000);
    let r;
    try {
      r = await fetch('/api/slots', {
        method: 'POST', headers: cab, credentials: 'include', signal: ctrl.signal,
        body: JSON.stringify({ startDate: inicio + 'T00:00:00', preferredDays: [], insuranceIds: [], scheduleIds: [], serviceIds: [] })
      });
    } catch (e) {
      return { erro: e.name === 'AbortError' ? 'tempo' : 'rede: ' + e.message };
    } finally {
      clearTimeout(relogio);
    }
    if (r.status === 401 || r.status === 403) return { erro: 'nao_autorizado' };
    if (!r.ok) return { erro: 'HTTP ' + r.status };
    let j;
    try { j = await r.json(); } catch (e) { return { erro: 'formato' }; }
    if (!j || !Array.isArray(j.days) || !Array.isArray(j.schedules)) return { erro: 'formato' };

    for (const s of j.schedules) {
      if (!s || s.scheduleId == null || agendas[s.scheduleId]) continue;
      const pn = String(s.doctorName || '').trim(), sn = String(s.doctorLastName || '').trim();
      let nome = pn && sn ? (pn.includes(sn) ? pn : pn + ' ' + sn) : '';
      if (!nome) nome = String(s.displayName || s.name || 'Agenda ' + s.scheduleId).trim();
      if (/,/.test(nome) && !pn) { const [a, b] = nome.split(','); nome = (b || '').trim() + ' ' + a.trim(); }
      agendas[s.scheduleId] = { id: String(s.scheduleId), nome: nome.trim(), virtual: !!s.isVirtual, local: s.facilityName ? String(s.facilityName).slice(0, 60) : '' };
    }
    if (!j.days.length) break;

    let ultimo = '';
    for (const d of j.days) {
      const dia = String((d && d.date) || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return { erro: 'formato' };
      if (dia > ultimo) ultimo = dia;
      if (dia < hoje || dia >= limite) continue;
      for (const f of d.freeSlots || []) {
        for (const s of f.slots || []) {
          horarios.push({ agenda: String(f.scheduleId), inicio: String(s.start), fim: String(s.end), estado: Number(s.busyState), ocupado: !!s.isBusy });
        }
      }
    }
    if (!ultimo || ultimo >= somar(limite, -1)) break;
    inicio = somar(ultimo, 1);
  }
  return { agendas: Object.values(agendas), horarios };
}

// ------------------------------------------------------------------ mensagens do popup

chrome.runtime.onMessage.addListener((msg, _de, responder) => {
  (async () => {
    try {
      if (msg.tipo === 'estado') return responder({ ok: true, estado: await lerEstado(), versao: VERSAO });
      if (msg.tipo === 'entrar') return responder({ ok: true, email: await entrar() });
      if (msg.tipo === 'sair') { await sair(); return responder({ ok: true }); }
      if (msg.tipo === 'sincronizar') {
        const p = await rpc('pedir_sync', {});
        if (p && p.status === 'falha') { await ciclo(); return responder({ ok: false, erro: p.erro }); }
        ciclo();
        return responder({ ok: true, id: p && p.id });
      }
      responder({ ok: false, erro: 'Mensagem desconhecida' });
    } catch (e) {
      responder({ ok: false, erro: e.message });
    }
  })();
  return true;
});
