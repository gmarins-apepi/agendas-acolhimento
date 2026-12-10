// Configuração pública da extensão. A chave "publishable" do Supabase é pública por natureza:
// quem protege os dados são as regras do banco (RLS) e a checagem da conta na Edge Function.
export const CONFIG = {
  supabaseUrl: 'https://biwjscgpbipbglwxacdk.supabase.co',
  supabaseKey: 'sb_publishable_OcygLYbRigJuXiCy2DH3Nw_hH6fRVuJ',
  funcaoLote: 'receber-lote',
  dominio: 'apepi.org',
  doctoraliaUrl: 'https://docplanner.doctoralia.com.br/#/calendar-clinic/slots',
  doctoraliaHost: 'docplanner.doctoralia.com.br',
  dias: 31,                  // hoje + 30 dias
  intervaloMin: 0.5,         // sinal de vida e checagem de pedidos (mínimo do Chrome: 30 s)
  esperaAbaAbertaMs: 10000,  // quanto esperar o login de uma aba da Doctoralia já aberta
  esperaAbaNovaMs: 45000     // quanto esperar uma aba nova carregar e fazer login
};
