/* =====================================================
   catalogo.js — lista de serviços com filtro por categoria.
   Usado no Início e no passo 1 do Agendar.

   A categoria vem do sistema (/api/servicos → categoria). Começa em "Todos";
   um filtro sem nenhum serviço não aparece. Serviço sem categoria conhecida
   aparece só em "Todos".
   ===================================================== */

const CATEGORIAS = ["Todos", "Cortes", "Barba", "Combos", "Química", "Extras"];

function precoBR(valor) {
  return "R$ " + Number(valor).toFixed(2).replace(".", ",");
}

/**
 * Desenha os botões de filtro em `container` e chama desenhar(lista) com os
 * serviços da categoria escolhida (de início, todos).
 */
function montarFiltroServicos(container, servicos, desenhar) {
  const usadas = CATEGORIAS.filter((c) => c === "Todos" || servicos.some((s) => s.categoria === c));
  container.innerHTML = usadas.map((c) =>
    `<button type="button" class="filtro-chip" data-categoria="${c}" aria-pressed="${c === "Todos"}">${c}</button>`
  ).join("");
  container.addEventListener("click", (ev) => {
    const chip = ev.target.closest(".filtro-chip");
    if (!chip) return;
    container.querySelectorAll(".filtro-chip").forEach((b) =>
      b.setAttribute("aria-pressed", String(b === chip)));
    const cat = chip.dataset.categoria;
    desenhar(cat === "Todos" ? servicos : servicos.filter((s) => s.categoria === cat));
  });
  desenhar(servicos);
}
