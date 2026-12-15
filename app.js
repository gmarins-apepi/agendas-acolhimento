// Agendas médicas · Acolhimento (APEPI)
// Página estática: lê do Supabase (com login @apepi.org) e pede sincronizações.
// Quem lê a Doctoralia é a extensão no Chrome do Gabriel; esta página nunca fala com a Doctoralia.
(function () {
  'use strict';
  var C = window.AGENDAS;
  var DEMO = window.AGENDAS_DEMO || null;

  // ------------------------------------------------------------------ datas (fuso de Brasília)
  var TZ = 'America/Sao_Paulo';
  var fmtDia = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  var fmtHora = new Intl.DateTimeFormat('pt-BR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  var SEM = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  var SEM_LONGO = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  var MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  function diaDe(d) { return fmtDia.format(d); }
  function hhmm(d) { return fmtHora.format(d); }
  function somar(k, n) { var d = new Date(k + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function dow(k) { return new Date(k + 'T12:00:00Z').getUTCDay(); }
  function ddmm(k) { return k.slice(8, 10) + '/' + k.slice(5, 7); }
  function diaNum(k) { return Number(k.slice(8, 10)); }
  function mesNome(k) { return MESES[Number(k.slice(5, 7)) - 1]; }
  function agora() { return Date.now() + S.desvio; }
  function hoje() { return diaDe(new Date(agora())); }
  function rotuloDia(k) {
    var h = hoje();
    if (k === h) return 'Hoje';
    if (k === somar(h, 1)) return 'Amanhã';
    return SEM[dow(k)] + ' ' + ddmm(k);
  }
  function quando(h) { return rotuloDia(h.dia) + ', ' + hhmm(h.inicio); }
  function dataHora(iso) { var d = new Date(iso); return ddmm(diaDe(d)) + ' às ' + hhmm(d); }

  // ------------------------------------------------------------------ utilidades
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function cor(c) { return /^#[0-9A-Fa-f]{6}$/.test(c) ? c : '#5E5E5E'; }
  function $(id) { return document.getElementById(id); }
  function lerLocal(k, padrao) { try { var v = localStorage.getItem(k); return v == null ? padrao : v; } catch (e) { return padrao; } }
  function gravarLocal(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* sem armazenamento: ignora */ } }
  function resumo(hs) {
    var l = 0, o = 0, b = 0;
    hs.forEach(function (h) { if (h.status === 'livre') l++; else if (h.status === 'ocupado') o++; else b++; });
    return { livres: l, ocupados: o, bloqueados: b, total: l + o, pct: (l + o) ? Math.round(o * 100 / (l + o)) : null };
  }
  // Antecedência mínima para marcar (config.js). Um horário livre antes desse prazo não pode ser oferecido.
  var ANTEC_H = Math.max(0, Number(C.antecedenciaHoras) || 0);
  function limiteMarcar() { return agora() + ANTEC_H * 3600000; }
  function marcavel(h, lim) { return h.status === 'livre' && h.t >= lim; }
  function noPrazo(h, lim) { return h.status === 'livre' && h.t < lim; } // livre, mas cedo demais (ou já passou)

  // ------------------------------------------------------------------ estado da página
  var S = {
    fonte: null, estado: null, desvio: 0,
    medicos: [], porId: {}, horarios: [], syncCarregado: undefined, carregado: false, erroCarga: null,
    periodo: lerLocal('agendas.periodo', '7'), layout: lerLocal('agendas.layout', 'cards'),
    verTodos: false, pedindo: false, erroPedido: null
  };
  if (['hoje', '7', '30'].indexOf(S.periodo) < 0) S.periodo = '7';
  if (['cards', 'lista'].indexOf(S.layout) < 0) S.layout = 'cards';

  // ------------------------------------------------------------------ fonte de dados (Supabase)
  function fonteSupabase(sb) {
    function ok(r) { if (r.error) throw r.error; return r.data; }
    return {
      estado: function () { return sb.rpc('estado_sync').then(ok); },
      pedir: function () { return sb.rpc('pedir_sync').then(ok); },
      medicos: function () { return sb.from('medicos').select('id,nome,cor,ativo').eq('ativo', true).order('nome').then(ok); },
      horarios: function () {
        var todos = [], passo = 1000;
        function pagina(de) {
          return sb.from('horarios').select('medico_id,inicio,fim,status,modalidade').order('inicio').order('id').range(de, de + passo - 1).then(ok).then(function (d) {
            todos = todos.concat(d);
            return d.length === passo ? pagina(de + passo) : todos;
          });
        }
        return pagina(0);
      },
      assinar: function (cb) {
        sb.channel('agendas-syncs').on('postgres_changes', { event: '*', schema: 'public', table: 'syncs' }, cb).subscribe();
      },
      sair: function () { return sb.auth.signOut({ scope: 'local' }); }
    };
  }

  // ------------------------------------------------------------------ carga e atualização
  function atualizarEstado() {
    return S.fonte.estado().then(function (e) {
      S.estado = e;
      if (e && e.agora) S.desvio = Date.parse(e.agora) - Date.now();
      renderTopo();
      var bom = e && e.ultimo_sucesso ? e.ultimo_sucesso.id : null;
      if (bom !== S.syncCarregado) return carregarDados(bom);
    }).catch(function (err) { console.error('estado_sync', err); });
  }

  function carregarDados(syncId) {
    return Promise.all([S.fonte.medicos(), S.fonte.horarios()]).then(function (r) {
      S.medicos = r[0] || [];
      S.porId = {};
      S.medicos.forEach(function (m) { S.porId[m.id] = m; });
      S.horarios = (r[1] || []).filter(function (h) { return S.porId[h.medico_id]; }).map(function (h) {
        var i = new Date(h.inicio);
        return { medico_id: h.medico_id, inicio: i, fim: new Date(h.fim), t: i.getTime(), dia: diaDe(i), status: h.status, modalidade: h.modalidade };
      }).sort(function (a, b) { return a.t - b.t; });
      var comHorario = {};
      S.horarios.forEach(function (h) { comHorario[h.medico_id] = true; });
      S.visiveis = S.medicos.filter(function (m) { return comHorario[m.id]; });
      S.syncCarregado = syncId;
      S.carregado = true;
      S.erroCarga = null;
      render();
    }).catch(function (err) {
      console.error('carga', err);
      S.erroCarga = 'Não foi possível carregar as agendas. Recarregue a página.';
      render();
    });
  }

  function sincronizar() {
    if (S.pedindo) return;
    S.pedindo = true;
    S.erroPedido = null;
    renderTopo();
    S.fonte.pedir().then(function (p) {
      if (S.estado) S.estado.ultimo_pedido = p;
    }).catch(function (err) {
      console.error('pedir_sync', err);
      S.erroPedido = 'Não foi possível enviar o pedido. Confira a internet e tente de novo.';
    }).then(function () {
      S.pedindo = false;
      return atualizarEstado();
    });
  }

  // ------------------------------------------------------------------ cabeçalho e alerta
  function renderTopo() {
    var e = S.estado || {};
    var p = e.ultimo_pedido, bom = e.ultimo_sucesso, par = e.parametros || { desatualizado_horas: 12 };
    var aberto = p && (p.status === 'pendente' || p.status === 'em_andamento');
    var falhou = p && p.status === 'falha';

    var st = $('sinc-status');
    st.classList.toggle('on', !!e.online);
    $('sinc-status-txt').textContent = S.estado ? (e.online ? 'Sincronizador online' : 'Sincronizador offline') : 'Verificando sincronizador…';

    var txt = $('sinc-texto'), velho = false, msg = '';
    if (S.erroPedido) msg = S.erroPedido;
    else if (S.pedindo) msg = 'Enviando pedido…';
    else if (p && p.status === 'pendente') msg = 'Pedido enviado, aguardando o computador do Gabriel';
    else if (p && p.status === 'em_andamento') msg = 'Sincronizando...';
    else if (bom) {
      var idade = agora() - Date.parse(bom.concluido_em);
      velho = falhou || idade > par.desatualizado_horas * 3600000;
      var quem = ', pedida por ' + (bom.solicitado_por_nome || 'alguém da equipe');
      msg = velho ? 'Dados de ' + dataHora(bom.concluido_em) + quem + ' · desatualizados'
                  : 'Última sincronização: ' + dataHora(bom.concluido_em) + quem;
    } else if (S.estado) { msg = 'Ainda não há dados sincronizados'; velho = true; }
    txt.textContent = msg;
    txt.classList.toggle('velho', velho || !!S.erroPedido);

    var btn = $('sinc-btn');
    btn.disabled = !!(aberto || S.pedindo || !S.estado);
    btn.querySelector('i').classList.toggle('girando', !!(aberto || S.pedindo));
    btn.querySelector('span').textContent = aberto ? 'Sincronizando…' : (falhou ? 'Tentar de novo' : 'Sincronizar agora');

    $('alerta').hidden = !falhou;
    if (falhou && p.erro) console.warn('Última sincronização falhou:', p.erro);
  }

  // ------------------------------------------------------------------ roteamento
  function rota() {
    var h = location.hash || '#/';
    var m = h.match(/^#\/medico\/(\d+)(?:\?(.*))?$/);
    if (m) {
      var q = new URLSearchParams(m[2] || '');
      return { tela: 'agenda', id: Number(m[1]), vista: q.get('vista') || 'semana', data: q.get('data') || '' };
    }
    return { tela: 'inicio' };
  }
  function linkAgenda(id, vista, data) {
    return '#/medico/' + id + '?vista=' + (vista || 'semana') + (data ? '&data=' + data : '');
  }

  function render() {
    var c = $('conteudo');
    if (S.erroCarga) { c.innerHTML = '<div class="card vazio">' + esc(S.erroCarga) + '</div>'; return; }
    if (!S.carregado) { c.innerHTML = '<p class="vazio">Carregando agendas…</p>'; return; }
    var r = rota();
    c.innerHTML = r.tela === 'agenda' ? telaAgenda(r) : telaInicio();
    var titulo = r.tela === 'agenda' && S.porId[r.id] ? S.porId[r.id].nome + ' · Agendas médicas' : 'Agendas médicas · Acolhimento';
    document.title = titulo;
  }

  // ------------------------------------------------------------------ tela inicial
  function seg(nome, opcoes, atual) {
    return '<div class="seg" role="group" aria-label="' + esc(nome) + '">' + opcoes.map(function (o) {
      return '<button type="button" data-' + nome.toLowerCase() + '="' + o[0] + '" aria-pressed="' + (o[0] === atual) + '">' + esc(o[1]) + '</button>';
    }).join('') + '</div>';
  }
  function barra(pct, c) { return '<div class="trilho"><div style="width:' + (pct || 0) + '%;background:' + cor(c) + '"></div></div>'; }
  function bolinha(c) { return '<span class="dot" style="background:' + cor(c) + '" aria-hidden="true"></span>'; }

  function telaInicio() {
    var h0 = hoje();
    var fimK = somar(h0, { hoje: 1, '7': 7, '30': 30 }[S.periodo]);
    var lim = limiteMarcar();
    var hs = S.horarios.filter(function (h) { return h.dia >= h0 && h.dia < fimK; });
    var geral = resumo(hs);
    var livresFuturos = hs.filter(function (h) { return marcavel(h, lim); });
    var prox = livresFuturos[0];

    var porMed = S.visiveis.map(function (m) {
      var meus = hs.filter(function (h) { return h.medico_id === m.id; });
      var r = resumo(meus);
      r.m = m;
      r.proximos = meus.filter(function (h) { return marcavel(h, lim); }).slice(0, 3);
      return r;
    });
    var comLivre = porMed.filter(function (r) { return r.livres > 0; }).length;
    var comAgenda = porMed.filter(function (r) { return r.total > 0; }).length;

    var html = '<div class="titulo-linha"><h1>Ocupação das agendas</h1><div class="controles">' +
      seg('Periodo', [['hoje', 'Hoje'], ['7', 'Próximos 7 dias'], ['30', 'Próximos 30 dias']], S.periodo) +
      seg('Layout', [['cards', 'Cards'], ['lista', 'Lista']], S.layout) + '</div></div>' + notaPrazo();

    if (!S.visiveis.length) {
      return html + '<div class="card vazio">Ainda não há agendas sincronizadas. Clique em “Sincronizar agora”.</div>';
    }
    var pctTxt = geral.pct == null ? '—' : geral.pct + '%';
    var proxTxt = prox ? esc(quando(prox)) : (geral.livres && ANTEC_H ? 'Nenhum com ' + ANTEC_H + 'h de antecedência' : 'Nenhum no período');
    var proxMed = prox ? S.porId[prox.medico_id] : null;

    if (S.layout === 'lista') {
      html += '<div class="card faixa">' +
        '<div><b>' + pctTxt + '</b><span>ocupação geral</span></div>' +
        '<div><b>' + geral.livres + '</b><span>horários livres</span></div>' +
        '<div><b>' + geral.ocupados + '</b><span>ocupados</span></div>' +
        '<div><b>' + comAgenda + '</b><span>médicos com agenda aberta</span></div></div>';
      var ordem = porMed.slice().sort(function (a, b) {
        if (a.pct == null && b.pct == null) return a.m.nome.localeCompare(b.m.nome);
        if (a.pct == null) return 1; if (b.pct == null) return -1;
        return b.pct - a.pct || a.m.nome.localeCompare(b.m.nome);
      });
      html += '<div class="lado-a-lado"><section class="card principal"><h2>Médicos, do mais ao menos ocupado</h2><div class="tabela-box"><table class="t">' +
        '<thead><tr><th scope="col" style="width:26%">Médico</th><th scope="col" style="width:28%">Ocupação</th><th scope="col" style="width:11%">Livres</th><th scope="col" style="width:11%">Ocupados</th><th scope="col" style="width:24%">Próximo livre</th></tr></thead><tbody>' +
        ordem.map(function (r) {
          return '<tr><th scope="row"><a href="' + linkAgenda(r.m.id) + '">' + bolinha(r.m.cor) + esc(r.m.nome) + '</a></th>' +
            '<td>' + (r.pct == null ? '<span class="contagem">Sem horários no período</span>' : '<div class="barra-pct">' + barra(r.pct, r.m.cor) + '<b>' + r.pct + '%</b></div>') + '</td>' +
            '<td>' + r.livres + '</td><td>' + r.ocupados + '</td><td>' + (r.proximos[0] ? esc(quando(r.proximos[0])) : '—') + '</td></tr>';
        }).join('') + '</tbody></table></div></section>';

      var LIMITE = 8;
      var lista = S.verTodos ? livresFuturos : livresFuturos.slice(0, LIMITE);
      var grupos = [];
      lista.forEach(function (h) {
        var g = grupos[grupos.length - 1];
        if (!g || g.dia !== h.dia) { g = { dia: h.dia, itens: [] }; grupos.push(g); }
        g.itens.push(h);
      });
      html += '<aside class="card lateral proximos"><h2>Próximos horários livres</h2>' +
        (grupos.length ? grupos.map(function (g) {
          var r = rotuloDia(g.dia);
          var rot = (r === 'Hoje' || r === 'Amanhã') ? r + ', ' + SEM[dow(g.dia)].toLowerCase() + ' ' + ddmm(g.dia) : r;
          return '<div class="grupo"><span class="cap">' + esc(rot) + '</span>' + g.itens.map(function (h) {
            var m = S.porId[h.medico_id];
            return '<a class="item-livre" href="' + linkAgenda(m.id, 'dia', h.dia) + '"><b>' + hhmm(h.inicio) + '</b>' + bolinha(m.cor) + '<span>' + esc(m.nome) + '</span></a>';
          }).join('') + '</div>';
        }).join('') : '<p class="contagem">' + (geral.livres && ANTEC_H ? 'Nenhum horário livre com ' + ANTEC_H + 'h de antecedência no período.' : 'Nenhum horário livre no período.') + '</p>') +
        (livresFuturos.length > LIMITE ? '<button type="button" class="link-btn" data-vertodos="1">' + (S.verTodos ? 'Mostrar menos' : 'Ver todos os horários (' + livresFuturos.length + ')') + '</button>' : '') +
        '</aside></div>';
      return html;
    }

    // Cards (padrão)
    html += '<div class="kpis">' +
      '<div class="card kpi"><span class="cap">Ocupação geral</span><span class="num">' + pctTxt + '</span><span class="sub">' + geral.ocupados + ' de ' + geral.total + ' horários</span></div>' +
      '<div class="card kpi"><span class="cap">Horários livres</span><span class="num">' + geral.livres + '</span><span class="sub">' +
        (ANTEC_H ? livresFuturos.length + (livresFuturos.length === 1 ? ' pode ser marcado' : ' podem ser marcados')
                 : 'em ' + comLivre + (comLivre === 1 ? ' médico' : ' médicos')) + '</span></div>' +
      '<div class="card kpi"><span class="cap">Horários ocupados</span><span class="num">' + geral.ocupados + '</span><span class="sub">consultas agendadas</span></div>' +
      '<div class="card kpi lilas"><span class="cap">Próximo horário livre</span><span class="num">' + proxTxt + '</span><span class="sub">' +
        (proxMed ? bolinha(proxMed.cor) + esc(proxMed.nome) : '&nbsp;') + '</span></div></div>';
    html += '<h2 style="font-size:24px;line-height:32px;font-weight:600;margin-top:8px">Médicos</h2><div class="grade">' +
      porMed.map(function (r) {
        var c = cor(r.m.cor);
        return '<div class="card medico"><div class="medico-topo"><div class="medico-nome">' + bolinha(c) + '<span>' + esc(r.m.nome) + '</span></div>' +
          '<a href="' + linkAgenda(r.m.id) + '">Ver agenda</a></div>' +
          (r.pct == null
            ? '<div class="pct"><b>—</b><span>sem horários no período</span></div>' + barra(0, c)
            : '<div class="pct"><b>' + r.pct + '%</b><span>de ocupação</span></div>' + barra(r.pct, c)) +
          '<span class="contagem">' + r.livres + (r.livres === 1 ? ' livre' : ' livres') + ' · ' + r.ocupados + (r.ocupados === 1 ? ' ocupado' : ' ocupados') + '</span>' +
          '<span class="cap">Próximos livres</span><div class="chips">' +
          (r.proximos.length ? r.proximos.map(function (h) {
            return '<a class="chip" href="' + linkAgenda(r.m.id, 'dia', h.dia) + '" style="color:' + c + ';border-color:' + c + ';background:' + c + '14;text-decoration:none">' + esc(rotuloDia(h.dia) + ' ' + hhmm(h.inicio)) + '</a>';
          }).join('') : '<span class="contagem">' + (r.livres && ANTEC_H ? 'Nenhum com ' + ANTEC_H + 'h de antecedência' : 'Nenhum no período') + '</span>') +
          '</div></div>';
      }).join('') + '</div>';
    return html;
  }

  // ------------------------------------------------------------------ agenda individual
  function intervalo(vista, data) {
    if (vista === 'dia') return { ini: data, fim: somar(data, 1) };
    if (vista === 'mes') {
      var ini = data.slice(0, 8) + '01';
      var prox = Number(data.slice(5, 7)) === 12 ? (Number(data.slice(0, 4)) + 1) + '-01-01' : data.slice(0, 5) + String(Number(data.slice(5, 7)) + 1).padStart(2, '0') + '-01';
      return { ini: ini, fim: prox };
    }
    var seg = somar(data, -((dow(data) + 6) % 7));
    return { ini: seg, fim: somar(seg, 7) };
  }
  function rotuloIntervalo(vista, ini, ultimo) {
    if (vista === 'dia') return SEM_LONGO[dow(ini)] + ', ' + diaNum(ini) + ' de ' + mesNome(ini);
    if (vista === 'mes') { var n = mesNome(ini); return n.charAt(0).toUpperCase() + n.slice(1) + ' de ' + ini.slice(0, 4); }
    if (ini.slice(0, 7) === ultimo.slice(0, 7)) return diaNum(ini) + ' a ' + diaNum(ultimo) + ' de ' + mesNome(ultimo);
    return diaNum(ini) + ' de ' + mesNome(ini) + ' a ' + diaNum(ultimo) + ' de ' + mesNome(ultimo);
  }
  function slot(h, c, extra, lim) {
    var cedo = noPrazo(h, lim);
    var txt = cedo ? (extra ? 'Livre, menos de ' + ANTEC_H + 'h' : '&lt; ' + ANTEC_H + 'h')
                   : { livre: 'Livre', ocupado: 'Ocupado', bloqueado: 'Bloqueado' }[h.status];
    var estilo = cedo ? ' style="border:1px solid ' + c + ';background:#fff;color:#5E5E5E"'
               : h.status === 'livre' ? ' style="border:1px solid ' + c + ';background:' + c + '1F;color:' + c + '"' : '';
    var dica = cedo ? ' title="Livre, mas com menos de ' + ANTEC_H + 'h de antecedência: não dá para marcar"' : '';
    var hora = extra ? hhmm(h.inicio) + ' – ' + hhmm(h.fim) : hhmm(h.inicio);
    return '<div class="slot ' + h.status + (extra ? ' slot-dia' : '') + '"' + estilo + dica + '><b>' + hora + '</b><span>' + txt + '</span></div>';
  }
  function notaPrazo() {
    if (!ANTEC_H) return '';
    return '<p class="nota-prazo"><i class="ph ph-clock" aria-hidden="true"></i>Consultas só podem ser marcadas com ' + ANTEC_H +
      'h de antecedência. Os próximos livres mostrados aqui já respeitam esse prazo.</p>';
  }

  function telaAgenda(r) {
    var m = S.porId[r.id];
    var voltar = '<a class="voltar" href="#/"><i class="ph ph-caret-left" aria-hidden="true"></i>Voltar para a visão geral</a>';
    if (!m) return voltar + '<div class="card vazio">Médico não encontrado ou sem agenda sincronizada.</div>';
    var c = cor(m.cor);
    var h0 = hoje();
    var vista = ['dia', 'semana', 'mes'].indexOf(r.vista) >= 0 ? r.vista : 'semana';
    var data = /^\d{4}-\d{2}-\d{2}$/.test(r.data) ? r.data : h0;
    var meus = S.horarios.filter(function (h) { return h.medico_id === m.id; });
    var ultimoDado = S.horarios.length ? S.horarios[S.horarios.length - 1].dia : somar(h0, 30);
    var iv = intervalo(vista, data);
    var hs = meus.filter(function (h) { return h.dia >= iv.ini && h.dia < iv.fim; });
    var rs = resumo(hs);
    var lim = limiteMarcar();
    var prox = meus.filter(function (h) { return marcavel(h, lim); })[0];

    var antes = vista === 'dia' ? somar(data, -1) : vista === 'semana' ? somar(data, -7) : intervalo('mes', somar(iv.ini, -1)).ini;
    var depois = vista === 'dia' ? somar(data, 1) : vista === 'semana' ? somar(data, 7) : iv.fim;
    var podeAntes = iv.ini > h0;
    var podeDepois = iv.fim <= ultimoDado;
    var unidade = { dia: 'Dia', semana: 'Semana', mes: 'Mês' }[vista];

    var corpo = '';
    if (vista === 'dia') {
      corpo = hs.length ? '<div class="pilha" style="gap:8px">' + hs.map(function (h) { return slot(h, c, true, lim); }).join('') + '</div>'
                        : '<p class="vazio">Sem horários neste dia.</p>';
    } else if (vista === 'semana') {
      var dias = [];
      for (var i = 0; i < 7; i++) {
        var k = somar(iv.ini, i);
        var doDia = hs.filter(function (h) { return h.dia === k; });
        if (i >= 5 && !doDia.length) continue; // fim de semana só aparece se tiver horário
        dias.push({ k: k, hs: doDia });
      }
      var ultimoCol = dias[dias.length - 1].k;
      corpo = '<div class="rolagem"><div class="semana" style="grid-template-columns:repeat(' + dias.length + ',minmax(0,1fr))">' + dias.map(function (d) {
        return '<div class="dia-col"><div class="dia-cab' + (d.k === h0 ? ' hoje' : '') + '"><b>' + SEM[dow(d.k)] + '</b><span>' + ddmm(d.k) + (d.k === h0 ? ' · hoje' : '') + '</span></div>' +
          (d.hs.length ? d.hs.map(function (h) { return slot(h, c, false, lim); }).join('') : '<span class="sem-horario">' + (d.k < h0 ? 'Dia já passou' : 'Sem horários') + '</span>') + '</div>';
      }).join('') + '</div></div>';
      iv.ultimoCol = ultimoCol;
    } else {
      var primeiro = somar(iv.ini, -((dow(iv.ini) + 6) % 7));
      var celulas = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map(function (s) { return '<div class="sem">' + s + '</div>'; }).join('');
      for (var k2 = primeiro; k2 < iv.fim || (dow(k2) !== 1); k2 = somar(k2, 1)) {
        if (k2 < iv.ini || k2 >= iv.fim) { celulas += '<div aria-hidden="true"></div>'; continue; }
        var doDia2 = hs.filter(function (h) { return h.dia === k2; });
        var dd = resumo(doDia2);
        var cedoN = doDia2.filter(function (h) { return noPrazo(h, lim); }).length;
        var marcN = doDia2.filter(function (h) { return marcavel(h, lim); }).length;
        var semDado = k2 < h0 || k2 > ultimoDado;
        celulas += '<button type="button" class="mes-dia' + (k2 === h0 ? ' hoje' : '') + '" data-dia="' + k2 + '"' + (semDado ? ' disabled' : '') +
          ' aria-label="' + diaNum(k2) + ' de ' + mesNome(k2) + ': ' + dd.livres + ' livres, ' + dd.ocupados + ' ocupados">' +
          '<span class="n">' + diaNum(k2) + '</span>' +
          (semDado ? '' : (dd.livres + dd.ocupados + dd.bloqueados
            ? (cedoN && !marcN
                ? '<span class="c" style="color:#5E5E5E;font-weight:700">' + cedoN + (cedoN === 1 ? ' livre' : ' livres') + ' &lt; ' + ANTEC_H + 'h</span>'
                : '<span class="c" style="color:' + c + ';font-weight:700">' + marcN + (marcN === 1 ? ' livre' : ' livres') + '</span>') +
              '<span class="c">' + dd.ocupados + (dd.ocupados === 1 ? ' ocupado' : ' ocupados') + '</span>'
            : '<span class="c" style="color:#5E5E5E">Sem horários</span>')) + '</button>';
      }
      corpo = '<div class="rolagem"><div class="mes">' + celulas + '</div></div>';
    }

    var rot = rotuloIntervalo(vista, iv.ini, vista === 'semana' ? iv.ultimoCol : somar(iv.fim, -1));
    var oc = { dia: 'Ocupação no dia', semana: 'Ocupação na semana', mes: 'Ocupação no mês' }[vista];

    return voltar +
      '<div class="titulo-linha" style="align-items:center"><div class="agenda-nome">' + bolinha(c) + '<h1 style="font-size:33px;line-height:42px">' + esc(m.nome) + '</h1></div>' +
      '<div class="periodo-nav">' +
        '<button type="button" class="btn2" data-ir="' + antes + '"' + (podeAntes ? '' : ' disabled') + ' aria-label="' + unidade + ' anterior"><i class="ph ph-caret-left" aria-hidden="true"></i></button>' +
        '<span class="rotulo">' + esc(rot) + '</span>' +
        '<button type="button" class="btn2" data-ir="' + depois + '"' + (podeDepois ? '' : ' disabled') + ' aria-label="Próximo período"><i class="ph ph-caret-right" aria-hidden="true"></i></button>' +
        seg('Vista', [['dia', 'Dia'], ['semana', 'Semana'], ['mes', 'Mês']], vista) +
      '</div></div>' +
      '<div class="lado-a-lado"><section class="card agenda-corpo">' + corpo + '</section>' +
      '<aside class="agenda-lado">' +
        '<div class="card"><span class="cap">' + oc + '</span><span style="font-size:40px;line-height:48px;font-weight:600">' + (rs.pct == null ? '—' : rs.pct + '%') + '</span>' + barra(rs.pct, c) +
          '<span class="contagem">' + rs.livres + (rs.livres === 1 ? ' livre' : ' livres') + ' · ' + rs.ocupados + (rs.ocupados === 1 ? ' ocupado' : ' ocupados') + ' · ' + rs.bloqueados + (rs.bloqueados === 1 ? ' bloqueado' : ' bloqueados') + '</span></div>' +
        '<div class="card" style="background:#F4EBFF;border-color:#D8BCFC"><span class="cap" style="color:#562594">Próximo horário livre</span><span style="font-size:24px;line-height:32px;font-weight:600">' +
          (prox ? '<a href="' + linkAgenda(m.id, 'dia', prox.dia) + '" style="color:inherit;text-decoration:none">' + esc(quando(prox)) + '</a>' : 'Nenhum nos próximos 30 dias') + '</span>' +
          (ANTEC_H ? '<span class="contagem">Já com ' + ANTEC_H + 'h de antecedência</span>' : '') + '</div>' +
        '<div class="card legenda"><span class="cap">Legenda</span>' +
          '<span><span class="amostra" style="border:1px solid ' + c + ';background:' + c + '1F"></span>Livre</span>' +
          (ANTEC_H ? '<span><span class="amostra" style="border:1px solid ' + c + ';background:#fff"></span>Livre com menos de ' + ANTEC_H + 'h (não dá para marcar)</span>' : '') +
          '<span><span class="amostra slot ocupado" style="min-height:0;padding:0"></span>Ocupado (sem dados do paciente)</span>' +
          '<span><span class="amostra" style="border:1px dashed #8C8C8C;background:#fff"></span>Bloqueado (não entra na %)</span></div>' +
      '</aside></div>';
  }

  // ------------------------------------------------------------------ eventos
  function ligarEventos() {
    $('sinc-btn').addEventListener('click', sincronizar);
    $('sair').addEventListener('click', function () { if (S.fonte.sair) S.fonte.sair().then(function () { location.reload(); }); });
    window.addEventListener('hashchange', function () { render(); window.scrollTo(0, 0); });
    $('conteudo').addEventListener('click', function (ev) {
      var b = ev.target.closest('button');
      if (!b) return;
      if (b.dataset.periodo) { S.periodo = b.dataset.periodo; gravarLocal('agendas.periodo', S.periodo); S.verTodos = false; render(); }
      else if (b.dataset.layout) { S.layout = b.dataset.layout; gravarLocal('agendas.layout', S.layout); render(); }
      else if (b.dataset.vertodos) { S.verTodos = !S.verTodos; render(); }
      else if (b.dataset.vista || b.dataset.ir || b.dataset.dia) {
        var r = rota();
        var vista = b.dataset.vista || (b.dataset.dia ? 'dia' : r.vista);
        var data = b.dataset.ir || b.dataset.dia || r.data || hoje();
        if (b.dataset.vista && data < hoje()) data = hoje();
        location.hash = linkAgenda(r.id, vista, data);
      }
    });
  }

  function iniciar(fonte) {
    S.fonte = fonte;
    $('login').hidden = true;
    $('app').hidden = false;
    ligarEventos();
    render();
    atualizarEstado();
    if (fonte.assinar) fonte.assinar(function () { atualizarEstado(); });
    setInterval(atualizarEstado, (C.atualizarCadaSeg || 15) * 1000);
    var ultimoMinuto = '';
    setInterval(function () { // o "próximo horário livre" anda com o relógio
      var m = hhmm(new Date(agora()));
      if (m !== ultimoMinuto && m.slice(-1) === '0') { ultimoMinuto = m; render(); }
      renderTopo();
    }, 30000);
  }

  // ------------------------------------------------------------------ login
  if (DEMO) { iniciar(DEMO); return; }

  var dominioOk = function (email) { return !!email && email.toLowerCase().slice(-(C.dominio.length + 1)) === '@' + C.dominio; };
  var sb = window.supabase.createClient(C.supabaseUrl, C.supabaseKey, { auth: { persistSession: true, detectSessionInUrl: true, flowType: 'implicit' } });
  var iniciado = false;

  function mostrarLogin(msg) {
    $('app').hidden = true;
    $('login').hidden = false;
    $('login-ms').hidden = !C.microsoft;
    $('login-msg').textContent = msg || '';
  }
  $('login-ms').onclick = function () {
    sb.auth.signInWithOAuth({ provider: 'azure', options: { scopes: 'email profile', redirectTo: location.origin + location.pathname } });
  };
  $('login-link').onclick = function () {
    var e = $('login-email').value.trim();
    if (!dominioOk(e)) { $('login-msg').textContent = 'Use o seu e-mail @' + C.dominio + '.'; return; }
    $('login-msg').textContent = 'Enviando…';
    sb.auth.signInWithOtp({ email: e, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true } }).then(function (r) {
      $('login-msg').textContent = r.error ? 'Não foi possível enviar agora. Tente de novo em alguns minutos.' : 'Pronto. Abra o link que chegou no seu e-mail.';
    });
  };
  function avaliar(sessao) {
    if (sessao && dominioOk(sessao.user && sessao.user.email)) {
      if (!iniciado) { iniciado = true; iniciar(fonteSupabase(sb)); }
      return;
    }
    if (sessao) { sb.auth.signOut({ scope: 'local' }); mostrarLogin('Esta página é só para e-mails @' + C.dominio + '.'); return; }
    mostrarLogin('');
  }
  sb.auth.getSession().then(function (r) { avaliar(r.data && r.data.session); });
  sb.auth.onAuthStateChange(function (ev, sessao) {
    if (ev === 'SIGNED_IN') avaliar(sessao);
    if (ev === 'SIGNED_OUT') mostrarLogin('');
  });
})();
