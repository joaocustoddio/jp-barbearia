/* =====================================================
   origem.js — DE ONDE VEIO O CLIENTE

   O anúncio manda pra cá com ?utm_source=meta&utm_campaign=novembro.
   A pessoa chega, navega, e só agenda minutos depois — às vezes no dia
   seguinte. Por isso a origem é guardada no aparelho e enviada junto com o
   agendamento, em vez de lida da URL na hora de confirmar.

   Janela de 30 dias e sempre o ÚLTIMO clique: é o mesmo critério que as
   plataformas de anúncio usam, então o número do painel conversa com o delas.

   Carregado em TODAS as páginas do cliente (o anúncio cai no Início, mas o
   agendamento é feito em agendar.html). Antes morava no script.js.
   ===================================================== */
const CHAVE_ORIGEM = "origem_visita";
const DIAS_ORIGEM = 30;

function guardarOrigem() {
  try {
    const url = new URLSearchParams(location.search);
    const fonte = (url.get("utm_source") || "").trim().slice(0, 40);
    if (!fonte) return;                       // visita direta não apaga a origem anterior
    localStorage.setItem(CHAVE_ORIGEM, JSON.stringify({
      origem: fonte,
      campanha: (url.get("utm_campaign") || "").trim().slice(0, 60),
      em: Date.now(),
    }));
  } catch (_) { /* navegador sem storage: segue sem medir */ }
}

function origemDaVisita() {
  try {
    const salvo = JSON.parse(localStorage.getItem(CHAVE_ORIGEM));
    if (!salvo || !salvo.origem) return {};
    if (Date.now() - salvo.em > DIAS_ORIGEM * 86400000) return {};
    return { origem: salvo.origem, campanha: salvo.campanha || "" };
  } catch (_) { return {}; }
}

guardarOrigem();
