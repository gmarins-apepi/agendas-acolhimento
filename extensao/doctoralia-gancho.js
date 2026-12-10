// Roda dentro do painel da Doctoralia, antes do código da página.
// Só observa os cabeçalhos que o próprio painel usa nas chamadas /api/ (login, país, tipo de usuário),
// para que a extensão consiga ler a agenda com o mesmo login. Não altera nenhuma requisição,
// não guarda nada fora da memória da aba e não lê nenhum dado de paciente.
(() => {
  if (window.__apepiAgendas) return;
  const estado = { cab: {}, capturadoEm: 0 };
  Object.defineProperty(window, '__apepiAgendas', { value: estado, enumerable: false });
  const guardar = (url, nome, valor) => {
    try {
      if (!/\/api\//.test(String(url || ''))) return;
      if (!/^(authorization|x-[a-z0-9-]+|one-user-id)$/i.test(nome)) return;
      estado.cab[nome.toLowerCase()] = String(valor);
      if (/^authorization$/i.test(nome)) estado.capturadoEm = Date.now();
    } catch (e) { /* nunca atrapalhar a página */ }
  };

  const abrir = XMLHttpRequest.prototype.open;
  const cabecalho = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (metodo, url) {
    this.__apepiUrl = url;
    return abrir.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (nome, valor) {
    guardar(this.__apepiUrl, nome, valor);
    return cabecalho.apply(this, arguments);
  };

  const buscar = window.fetch;
  window.fetch = function (entrada, opcoes) {
    try {
      const url = typeof entrada === 'string' ? entrada : (entrada && entrada.url);
      const h = (opcoes && opcoes.headers) || (entrada && entrada.headers);
      if (h) {
        if (typeof h.forEach === 'function' && !Array.isArray(h)) h.forEach((v, k) => guardar(url, k, v));
        else if (Array.isArray(h)) h.forEach(([k, v]) => guardar(url, k, v));
        else Object.keys(h).forEach((k) => guardar(url, k, h[k]));
      }
    } catch (e) { /* nunca atrapalhar a página */ }
    return buscar.apply(this, arguments);
  };
})();
