const $ = (id) => document.getElementById(id);
const hora = (t) => new Date(t).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(',', ' às');
const enviar = (tipo) => chrome.runtime.sendMessage({ tipo });

function texto(el, t, classe) { el.textContent = t; el.className = classe || ''; }

async function atualizar() {
  const r = await enviar('estado');
  const e = (r && r.estado) || {};
  $('versao').textContent = 'Versão ' + (r && r.versao);
  texto($('conta'), e.email || 'Não conectado ao Supabase', e.email ? '' : 'erro');
  $('entrar').hidden = !!e.email;
  $('sair').hidden = !e.email;
  $('sincronizar').hidden = !e.email;

  if (e.erroSinal) texto($('sinal'), e.erroSinal, 'erro');
  else if (e.ultimoSinal) {
    const recente = Date.now() - e.ultimoSinal < 3 * 60000;
    texto($('sinal'), (recente ? 'Online · ' : 'Sem sinal desde ') + hora(e.ultimoSinal), recente ? 'ok' : 'erro');
  } else texto($('sinal'), 'Ainda sem sinal', 'sec');

  if (e.syncAtual) texto($('ultima'), 'Sincronizando agora…', 'sec');
  else if (e.ultimaSync) {
    const u = e.ultimaSync;
    texto($('ultima'), u.ok ? `${hora(u.quando)} · ${u.total} horários de ${u.medicos} médicos` : `Falhou em ${hora(u.quando)}: ${u.erro}`, u.ok ? 'ok' : 'erro');
  } else texto($('ultima'), 'Nenhuma ainda', 'sec');
}

$('entrar').onclick = async () => {
  texto($('msg'), 'Abrindo o login da Microsoft…', 'sec');
  const r = await enviar('entrar');
  texto($('msg'), r.ok ? 'Conectado como ' + r.email : r.erro, r.ok ? 'ok' : 'erro');
  atualizar();
};
$('sair').onclick = async () => { await enviar('sair'); texto($('msg'), 'Desconectado.', 'sec'); atualizar(); };
$('sincronizar').onclick = async () => {
  $('sincronizar').disabled = true;
  texto($('msg'), 'Pedido enviado…', 'sec');
  const r = await enviar('sincronizar');
  texto($('msg'), r.ok ? 'Sincronização em andamento.' : r.erro, r.ok ? 'sec' : 'erro');
  $('sincronizar').disabled = false;
  atualizar();
};

atualizar();
setInterval(atualizar, 2000);
