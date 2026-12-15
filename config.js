// Configuração pública da página. A chave "publishable" do Supabase é pública por natureza:
// ela não dá acesso aos dados. Quem protege os dados são as regras do banco (RLS), que só liberam
// a leitura para quem entrou com e-mail @apepi.org.
window.AGENDAS = {
  supabaseUrl: 'https://biwjscgpbipbglwxacdk.supabase.co',
  supabaseKey: 'sb_publishable_OcygLYbRigJuXiCy2DH3Nw_hH6fRVuJ',
  dominio: 'apepi.org',
  microsoft: true, // mesmo app "Painel Cuidado Continuado" do Azure
  linkAgendas: 'https://associado.apepi.org/profissional-da-saude-',
  atualizarCadaSeg: 15,
  // Antecedência mínima para marcar consulta, em horas (acordo com os médicos).
  // Horários livres antes desse prazo não aparecem como "próximo livre". Para mudar, troque só o número (ex.: 24).
  antecedenciaHoras: 48
};
