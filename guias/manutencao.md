# O que pode quebrar se a Doctoralia mudar o painel, e como corrigir

A leitura depende de uma consulta interna do painel da Doctoralia (não é uma API oficial). Se a Doctoralia mudar o painel, a sincronização falha e o alerta aparece para as acolhedoras. Os últimos dados válidos continuam na tela.

**Onde ver o motivo:** popup da extensão (ícone com "!") ou a coluna `erro` da última linha da tabela `syncs` no Supabase.

**Como investigar:** no Chrome do Gabriel, abrir o painel da Doctoralia, ir em **Calendário → (seletor de vista) → Horas disponíveis**, abrir o DevTools (F12) → aba **Network** → filtro `Fetch/XHR`, e ver a chamada que carrega os horários. Comparar com o que está descrito abaixo.

| # | O que muda na Doctoralia | Sintoma (erro registrado) | Onde corrigir |
|---|---|---|---|
| 1 | O endereço `POST /api/slots` muda ou some | `Falha na leitura da Doctoralia: HTTP 404` (ou 405) | `extensao/background.js`, função `lerAgendasNaPagina`: trocar o endereço e o corpo do pedido (`startDate`, `preferredDays`, `insuranceIds`, `scheduleIds`, `serviceIds`) |
| 2 | O formato da resposta muda (`days[].freeSlots[].slots[]`, `schedules[]`) | `A Doctoralia mudou o formato da agenda` | Mesma função: ajustar a leitura de `days`, `date`, `freeSlots`, `scheduleId`, `slots`, `start`, `end`, `busyState`, `isBusy` |
| 3 | O significado de `busyState` muda ou surge um valor novo | Sync com sucesso, mas números estranhos (ex.: tudo livre) | `STATUS_DOCTORALIA` em `background.js` (hoje: 1 = livre, 2 = ocupado com consulta, 3 = bloqueio, 4 = feriado, os dois últimos gravados como bloqueado; valor desconhecido vira livre se `isBusy` for falso, senão bloqueado). Conferir comparando com a tela Semana |
| 4 | O login das chamadas muda (deixa de usar o cabeçalho `Authorization`, ou muda o nome dos cabeçalhos `x-…`) | `O painel da Doctoralia não carregou o login a tempo` ou `A Doctoralia recusou o acesso` | `extensao/doctoralia-gancho.js` (quais cabeçalhos guardar) e a espera por `authorization` em `lerAgendasNaPagina` |
| 5 | O endereço do painel muda (`docplanner.doctoralia.com.br`) ou a rota `#/calendar-clinic/slots` | A aba abre e não lê nada, ou `sem login` | `extensao/config.js` (`doctoraliaUrl`, `doctoraliaHost`) e `host_permissions`/`matches` em `extensao/manifest.json`. Recarregar a extensão |
| 6 | A página de login muda de domínio (hoje `l.doctoralia.com.br`) | Erros de script em vez de `não está logada` | `host_permissions` no `manifest.json`; a detecção considera "sem login" qualquer endereço fora do painel |
| 7 | A paginação muda (hoje 5 dias úteis por chamada) | Faltam dias no fim do período | Laço de páginas em `lerAgendasNaPagina` (até 15 chamadas, avançando a partir do último dia recebido) |
| 8 | Os nomes dos médicos mudam de campo (`doctorName`, `doctorLastName`, `displayName`) | Nomes vazios ou "Agenda 12345" | Montagem de `nome` em `lerAgendasNaPagina`. A cor do médico não muda, porque a referência é o id da agenda |
| 9 | Os horários passam a vir com fuso ou em UTC | Horários deslocados em 3 horas | Função `comFuso` em `background.js` (hoje: sem fuso = horário de Brasília, `-03:00`) |
| 10 | A Doctoralia passa a mandar dados de paciente nessa consulta | Nada muda na tela: a extensão só copia agenda, início, fim e status, e a Edge Function recusa campos fora da lista | Nada a fazer, mas vale revisar `lerAgendasNaPagina` |

## Outros motivos comuns de falha (sem mudança na Doctoralia)

| Situação | Mensagem | O que fazer |
|---|---|---|
| Computador do Gabriel desligado, dormindo ou Chrome fechado | Sincronizador offline / o pedido não começou em 3 minutos | Ligar o computador e abrir o Chrome |
| Login da Doctoralia venceu | A Doctoralia não está logada no Chrome do Gabriel | Entrar de novo em docplanner.doctoralia.com.br |
| Sessão da extensão no Supabase venceu | "!" no ícone; "A sessão da extensão venceu" | Popup → Entrar com a conta Microsoft |
| Extensão desativada ou pasta movida | Sincronizador offline | `chrome://extensions`: reativar ou carregar de novo a pasta `extensao` |
| Conta não cadastrada como sincronizador | Conta não autorizada a sincronizar | Rodar o `insert` em `contas_sincronizador` (README, passo 1.2) |
| Sessão da extensão encerrada (ex.: "Sair em todos os lugares" na conta Microsoft/Supabase) | Login inválido ou vencido, ou "A sessão da extensão foi encerrada" | Entrar de novo pelo ícone da extensão. A extensão confere a sessão a cada 10 min e para de aparecer online quando ela cai. |
| Edge Function não publicada ou com erro | A Edge Function respondeu 404/500 | Publicar `receber-lote` de novo (README, passo 1.4) |

## Antecedência mínima para marcar

O prazo combinado com os médicos fica em `config.js`, no campo `antecedenciaHoras` (hoje `48`). Para mudar para 24h: no GitHub, abrir `config.js`, clicar no lápis (Edit), trocar `48` por `24` e clicar em **Commit changes**. O site se atualiza em poucos minutos (às vezes até 10, pelo cache do GitHub Pages); quem estiver com a página aberta precisa recarregá-la. Com `0`, a regra é desligada.

O prazo muda só o que a página mostra: "próximo horário livre", "próximos livres" e a marcação "< 48h" na agenda. A % de ocupação e o total de livres continuam contando todos os horários.

## Horário de verão

Hoje o Brasil não tem horário de verão e o código trata Brasília como `-03:00` fixo (extensão e página). Se o horário de verão voltar, ajustar `comFuso` em `extensao/background.js`.
