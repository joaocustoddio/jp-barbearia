/* =====================================================
   layout.js — a moldura comum do site do cliente:
   topo, barra de navegação embaixo, botão do WhatsApp e rodapé.

   Cada página chama montarLayout("inicio" | "fila" | "agendar" | "meus")
   depois de carregar; o <main> da página fica no meio.
   ===================================================== */

const WHATSAPP_JP = "https://wa.me/5511972570084";
const WHATSAPP_JP_TEXTO = "(11) 97257-0084";
const INSTAGRAM_JP = "https://instagram.com/jotapebarbearia_";

const ICONES_LAYOUT = {
  inicio: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/></svg>',
  fila: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="7" r="3"/><path d="M3 21v-1a6 6 0 0 1 12 0v1"/><path d="M16 4a3 3 0 0 1 0 6"/><path d="M21 21v-1a6 6 0 0 0-4-5.6"/></svg>',
  agendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
  meus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  whats: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.6-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.3 2.2 2.2 0 0 0 .2-1.3c-.1-.1-.3-.2-.6-.3Z"/></svg>',
};

const ABAS_SITE = [
  { chave: "inicio",  rotulo: "Início",        href: "index.html" },
  { chave: "fila",    rotulo: "Fila",          href: "fila.html" },
  { chave: "agendar", rotulo: "Agendar",       href: "agendar.html" },
  { chave: "meus",    rotulo: "Meus horários", href: "meus.html" },
];

function montarLayout(pagina) {
  document.body.insertAdjacentHTML("afterbegin", `
    <header class="topo">
      <div class="topo-interno">
        <a class="topo-marca" href="index.html">
          <img class="topo-logo" src="img/logo-dourada.png" alt="JP Barbearia" width="90" height="60">
        </a>
        <a class="topo-barbeiro" href="admin.html">Área do barbeiro</a>
      </div>
    </header>`);

  document.body.insertAdjacentHTML("beforeend", `
    <footer class="rodape">
      <div><b>JP Barbearia</b> · Instagram <a href="${INSTAGRAM_JP}" target="_blank" rel="noopener">@jotapebarbearia_</a></div>
      <div>WhatsApp ${WHATSAPP_JP_TEXTO}</div>
      <div><a href="admin.html">Área do barbeiro</a></div>
    </footer>
    <a class="fab-whats" href="${WHATSAPP_JP}" target="_blank" rel="noopener"
       aria-label="Falar com a JP no WhatsApp">${ICONES_LAYOUT.whats}</a>
    <nav class="tabbar" aria-label="Navegação">
      <div class="tabbar-interno">
        ${ABAS_SITE.map((a) => `
          <a href="${a.href}"${a.chave === pagina ? ' aria-current="page"' : ""}>
            ${ICONES_LAYOUT[a.chave]}<span>${a.rotulo}</span>
          </a>`).join("")}
      </div>
    </nav>`);
}
