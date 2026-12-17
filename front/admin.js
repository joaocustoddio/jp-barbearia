/* =====================================================
   admin.js
   Lógica do Painel do Barbeiro (área administrativa).

   Fluxo:
   1. Se não tem token válido → mostra tela de login
   2. Login OK → guarda JWT (via api.js) e mostra o painel
   3. Painel tem 4 abas: Dashboard, Agendamentos, Barbeiros, Horários
   4. Qualquer 401 (token expirado) derruba pra tela de login
   ===================================================== */

/* -------------------- Referências DOM -------------------- */
const telaLogin   = document.getElementById("tela-login");
const telaPainel  = document.getElementById("tela-painel");
const formLogin   = document.getElementById("form-login");
const loginErro   = document.getElementById("login-erro");
const btnLogin    = document.getElementById("btn-login");
const btnLogout   = document.getElementById("btn-logout");
const abas        = document.getElementById("abas");
const elConteudo  = document.getElementById("conteudo-painel");

/* -------------------- Formatação -------------------- */
function formatarMoeda(valor) {
  // Number() porque o Postgres devolve NUMERIC e o Flask serializa como TEXTO
  // ("40.00000000000000000000"). Texto também tem toLocaleString, só que ela
  // ignora as opções e devolve a string crua — foi assim que o card do
  // atendimento apareceu com o valor cheio de zeros em vez de R$ 40,00.
  return (Number(valor) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatarDataBR(dataISO) {
  if (!dataISO) return "";
  const [ano, mes, dia] = dataISO.split("-");
  return `${dia}/${mes}/${ano}`;
}

function hojeISO() {
  const d = new Date();
  const mes = String(d.getMonth() + 1).padStart(2, "0");
  const dia = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mes}-${dia}`;
}

/* -------------------- Helpers de UI -------------------- */
function escapeHTML(txt) {
  const div = document.createElement("div");
  div.textContent = txt == null ? "" : String(txt);
  return div.innerHTML;
}

function carregando(texto = "Carregando...") {
  return `<div class="estado-vazio">${escapeHTML(texto)}</div>`;
}

function vazio(texto) {
  return `<div class="estado-vazio">${escapeHTML(texto)}</div>`;
}

/**
 * Trata erros de chamada admin. Se for 401 (token expirado/ausente),
 * derruba pra tela de login. Caso contrário, devolve a mensagem
 * pra ser exibida na seção.
 */
function tratarErro(erro) {
  if (erro && erro.naoAutorizado) {
    API.admin.logout();
    mostrarLogin();
    loginErro.textContent = "Sua sessão expirou. Entre novamente.";
    return null;
  }
  return erro.message || "Erro inesperado.";
}

/* =====================================================
   LOGIN / LOGOUT
   ===================================================== */
function mostrarLogin() {
  telaPainel.hidden = true;
  telaLogin.hidden = false;
}

function mostrarPainel() {
  telaLogin.hidden = true;
  telaPainel.hidden = false;
  // "Trocar minha senha": só pra quem tem conta individual (master/barbeiro).
  // O salão é tablet compartilhado — a senha dele fica com o master.
  btnMinhaSenha.hidden = API.admin.papel() === "salao";

  // Mostra QUEM está logado, pra não confundir de login (ex: "Rian").
  const papel = API.admin.papel();
  const nomePapel = { master: "Dono", barbeiro: "Barbeiro", salao: "Tablet do salão" }[papel] || "";
  const rotulo = papel === "salao" ? "Salão" : (API.admin.barbeiroNome() || nomePapel || "Minha conta");
  document.getElementById("usuario-atual").textContent = rotulo;
  document.getElementById("conta-nome").textContent = rotulo;
  document.getElementById("conta-papel").textContent = nomePapel;
  document.getElementById("conta-inicial").textContent = rotulo.charAt(0).toUpperCase();
  abrirMenuConta(false);

  const primeira = montarAbas();   // abas conforme o papel (master vê todas)
  trocarSecao(primeira);
  promoverAbaFila();               // dia de fila: a aba Fila abre primeiro
}

async function fazerLogin() {
  loginErro.textContent = "";
  const usuario = document.getElementById("login-usuario").value.trim();
  const senha   = document.getElementById("login-senha").value;

  if (!usuario || !senha) {
    loginErro.textContent = "Preencha usuário e senha.";
    return;
  }

  btnLogin.disabled = true;
  btnLogin.textContent = "Entrando...";

  try {
    await API.admin.login(usuario, senha);
    document.getElementById("login-senha").value = "";
    mostrarPainel();
  } catch (erro) {
    loginErro.textContent = erro.message || "Não foi possível entrar.";
  } finally {
    btnLogin.disabled = false;
    btnLogin.textContent = "Entrar";
  }
}

// Botão é type="button" (não envia o form) → clicar nunca recarrega a página.
btnLogin.addEventListener("click", fazerLogin);

// Mantém o Enter funcionando: intercepta o submit do form e impede o reload.
formLogin.addEventListener("submit", (e) => {
  e.preventDefault();
  fazerLogin();
});

btnLogout.addEventListener("click", () => {
  abrirMenuConta(false);
  API.admin.logout();
  mostrarLogin();
});

// Trocar a PRÓPRIA senha (self-service). Salão é compartilhado, então não mostra.
const btnMinhaSenha = document.getElementById("btn-minha-senha");
btnMinhaSenha.addEventListener("click", async () => {
  abrirMenuConta(false);
  const atual = prompt("Sua senha atual:");
  if (!atual) return;
  const nova = prompt("Nova senha (mínimo 4 caracteres):");
  if (!nova) return;
  if (nova.trim().length < 4) { alert("A nova senha deve ter pelo menos 4 caracteres."); return; }
  try {
    await API.admin.trocarMinhaSenha(atual, nova.trim());
    alert("Senha alterada com sucesso.");
  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) alert(msg);
  }
});

/* =====================================================
   NAVEGAÇÃO: barra de baixo + gaveta "Mais" (como no site do cliente)
   ===================================================== */
// Telas por papel, na ordem da barra:
// - master: tudo (dono)
// - barbeiro: só o dele; dinheiro, só a comissão ("Meus cortes")
// - salao: tablet compartilhado — agenda de todos + contagem SÓ com quantidade
// `barra: true` = fica na barra de baixo (no máximo 4, o 5º lugar é o "Mais").
// O resto vai pra gaveta "Mais"; `gestao: true` entra lá embaixo do título
// "Gerenciar" — são as telas que o dono abre de vez em quando (preço, folga,
// comissão), não as do dia a dia.
const ABAS_POR_PAPEL = {
  master: [
    { chave: "agenda_dia", rotulo: "Agenda",     barra: true },
    { chave: "fila",       rotulo: "Fila",       barra: true },
    { chave: "caderninho", rotulo: "Caderninho", barra: true },
    { chave: "contagem",   rotulo: "Contagem",   barra: true },
    { chave: "almoco",     rotulo: "Almoço" },
    { chave: "expediente", rotulo: "Expediente", gestao: true },
    { chave: "dashboard",  rotulo: "Dashboard",  gestao: true },
    { chave: "barbeiros",  rotulo: "Barbeiros",  gestao: true },
    { chave: "clientes",   rotulo: "Clientes",   gestao: true },
    { chave: "precos",     rotulo: "Preços",     gestao: true },
    { chave: "horarios",   rotulo: "Horários",   gestao: true }
  ],
  barbeiro: [
    { chave: "agenda_dia", rotulo: "Agenda",      barra: true },
    { chave: "caderninho", rotulo: "Caderninho",  barra: true },
    { chave: "fila",       rotulo: "Fila",        barra: true },
    { chave: "contagem",   rotulo: "Meus cortes", barra: true },
    { chave: "almoco",     rotulo: "Almoço" },
    { chave: "horarios",   rotulo: "Ausência" }
  ],
  salao: [
    { chave: "agenda_dia", rotulo: "Agenda",     barra: true },
    { chave: "caderninho", rotulo: "Caderninho", barra: true },
    { chave: "contagem",   rotulo: "Cortes",     barra: true },
    { chave: "fila",       rotulo: "Fila",       barra: true }
  ]
};

const SECOES = {
  agenda_dia: renderAgendaDia,
  caderninho: renderCaderninho,
  almoco:     renderAlmoco,
  contagem:   renderContagem,
  expediente: renderExpediente,
  dashboard:  renderDashboard,
  barbeiros:  renderBarbeiros,
  clientes:   renderClientesBloqueados,
  precos:     renderPrecos,
  horarios:   renderHorarios,
  fila:       renderFila
};

// Ícones de traço, no mesmo desenho dos do site.
const ICONE_ABA = (() => {
  const i = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  return {
    agenda_dia: i('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'),
    fila:       i('<circle cx="9" cy="7" r="3"/><path d="M3 21v-1a6 6 0 0 1 12 0v1"/><path d="M16 4a3 3 0 0 1 0 6"/><path d="M21 21v-1a6 6 0 0 0-4-5.6"/>'),
    caderninho: i('<path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v18H6.5A2.5 2.5 0 0 0 4 22.5z"/><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>'),
    contagem:   i('<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/>'),
    mais:       i('<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>'),
    almoco:     i('<path d="M3 11h18M5 11a7 7 0 0 0 14 0"/><path d="M8 4c0 2 2 2 2 4M12 3c0 2 2 2 2 4"/>'),
    expediente: i('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
    dashboard:  i('<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>'),
    barbeiros:  i('<circle cx="12" cy="8" r="4"/><path d="M4 21v-1a8 8 0 0 1 16 0v1"/>'),
    clientes:   i('<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>'),
    precos:     i('<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/>'),
    horarios:   i('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>')
  };
})();

const maisFolha = document.getElementById("mais-folha");
const maisFundo = document.getElementById("mais-fundo");
const btnConta  = document.getElementById("btn-conta");
const contaMenu = document.getElementById("conta-menu");

function abasDoPapel() {
  return ABAS_POR_PAPEL[API.admin.papel()] || ABAS_POR_PAPEL.barbeiro;
}

// Monta a barra de baixo e a gaveta "Mais" conforme o papel; devolve a chave da 1ª tela.
function montarAbas() {
  const lista = abasDoPapel();
  const naBarra = lista.filter((a) => a.barra);
  const doDia = lista.filter((a) => !a.barra && !a.gestao);
  const gestao = lista.filter((a) => a.gestao);
  const temMais = doDia.length + gestao.length > 0;

  const botao = (a, classe) =>
    `<button type="button" class="${classe}" data-secao="${a.chave}">${ICONE_ABA[a.chave] || ""}<span>${escapeHTML(a.rotulo)}</span></button>`;

  abas.innerHTML = `<div class="barra-interna" style="--itens:${naBarra.length + (temMais ? 1 : 0)}">
      ${naBarra.map((a) => botao(a, "aba")).join("")}
      ${temMais ? `<button type="button" class="aba" id="aba-mais" aria-expanded="false" aria-controls="mais-folha">${ICONE_ABA.mais}<span>Mais</span></button>` : ""}
    </div>`;

  maisFolha.innerHTML = `<div class="mais-alca" aria-hidden="true"></div>
    ${doDia.length ? `<div class="mais-grade">${doDia.map((a) => botao(a, "mais-item")).join("")}</div>` : ""}
    ${gestao.length ? `<div class="mais-titulo">Gerenciar</div>
      <div class="mais-grade">${gestao.map((a) => botao(a, "mais-item")).join("")}</div>` : ""}`;

  abrirMais(false);
  return naBarra[0].chave;
}

function abrirMais(abrir) {
  const botao = document.getElementById("aba-mais");
  const mostrar = abrir === undefined ? maisFolha.hidden : abrir;
  maisFolha.hidden = maisFundo.hidden = !mostrar;
  if (botao) botao.setAttribute("aria-expanded", String(mostrar));
}

function abrirMenuConta(abrir) {
  const mostrar = abrir === undefined ? contaMenu.hidden : abrir;
  contaMenu.hidden = !mostrar;
  btnConta.setAttribute("aria-expanded", String(mostrar));
}

function trocarSecao(chave) {
  // A tela aberta fica dourada; se ela mora no "Mais", o botão Mais é que acende.
  const naBarra = !!abas.querySelector(`.aba[data-secao="${chave}"]`);
  abas.querySelectorAll(".aba").forEach((a) => {
    const ativa = naBarra ? a.dataset.secao === chave : a.id === "aba-mais";
    a.classList.toggle("ativa", ativa);
    if (ativa) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  maisFolha.querySelectorAll(".mais-item").forEach((a) => {
    a.classList.toggle("ativa", a.dataset.secao === chave);
  });
  abrirMais(false);
  abrirMenuConta(false);
  window.scrollTo(0, 0);

  const render = SECOES[chave];
  if (render) render();
}

abas.addEventListener("click", (e) => {
  if (e.target.closest("#aba-mais")) { abrirMais(); return; }
  const btn = e.target.closest(".aba");
  if (btn) trocarSecao(btn.dataset.secao);
});
maisFolha.addEventListener("click", (e) => {
  const btn = e.target.closest(".mais-item");
  if (btn) trocarSecao(btn.dataset.secao);
});
maisFundo.addEventListener("click", () => abrirMais(false));
btnConta.addEventListener("click", () => abrirMenuConta());
// Toque fora do menu da conta fecha ele; Esc fecha o menu e a gaveta.
document.addEventListener("click", (e) => {
  if (!contaMenu.hidden && !e.target.closest(".conta")) abrirMenuConta(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { abrirMenuConta(false); abrirMais(false); }
});

/* =====================================================
   SEÇÃO: DASHBOARD
   Indicadores: agendamentos do dia, agenda semanal,
   faturamento e serviços mais realizados.
   ===================================================== */
// Atalho ("dia" | "semana" | "mes") ou faixa escolhida ({ inicio, fim }).
// A API aceita os dois formatos, então o estado vai direto pra ela.
let filtroDashboard = "dia";

// Quais indicadores aparecem. A escolha fica no próprio aparelho: cada um usa
// o painel de um jeito (o dono olha lucro, o barbeiro olha quantidade), e isso
// não é configuração da barbearia pra ir pro banco.
const KPIS = [
  { chave: "agendamentos", rotulo: "Agendamentos" },
  { chave: "faturamento",  rotulo: "Faturamento" },
  { chave: "lucro",        rotulo: "Lucro" },
  { chave: "produtos",     rotulo: "Produtos" },
  { chave: "cancelados",   rotulo: "Cancelados" },
  { chave: "confirmados",  rotulo: "Confirmados hoje" },
];
const CHAVE_KPIS = "dashboard_kpis";

function kpisVisiveis() {
  try {
    const salvo = JSON.parse(localStorage.getItem(CHAVE_KPIS));
    if (Array.isArray(salvo)) return salvo;
  } catch (_) { /* nada salvo ou json quebrado: mostra tudo */ }
  return KPIS.map((k) => k.chave);
}

function salvarKpis(lista) {
  try { localStorage.setItem(CHAVE_KPIS, JSON.stringify(lista)); } catch (_) {}
}

// Linha de baixo do card de cancelados.
//
// Monta só com o que o backend REALMENTE mandou. Durante um deploy o site novo
// fica alguns minutos conversando com a API antiga (a Vercel publica em
// segundos, o Render leva minutos), e campo que ainda não existe virava
// "undefined remarcaram" e "R$ 0,00" na tela do dono.
function detalheCancelados(r) {
  if (!r.cancelados_qtd) return `<p class="kpi-detalhe">nenhum cancelamento</p>`;

  const partes = [];
  if (r.cancelados_remarcou != null) partes.push(`${r.cancelados_remarcou} remarcaram`);
  if (r.cancelados_perda != null) {
    const valor = r.cancelados_perda_valor != null
      ? ` (${formatarMoeda(r.cancelados_perda_valor)})` : "";
    partes.push(`${r.cancelados_perda} de perda real${valor}`);
  }
  if (!partes.length) return "";
  return `<p class="kpi-detalhe">${partes.join(" &middot; ")}</p>`;
}

function aplicarFiltroKpis() {
  const visiveis = kpisVisiveis();
  document.querySelectorAll("[data-kpi]").forEach((card) => {
    card.hidden = !visiveis.includes(card.dataset.kpi);
  });
}

// Faixa do mês anterior, fechado (01 ao último dia). É o período que o dono
// mais pede — "quanto deu mês passado" — e vira um atalho de um toque em vez
// de obrigar a escolher duas datas no calendário do celular.
function faixaMesPassado() {
  const [ano, mes] = hojeISO().split("-").map(Number);
  const anoAlvo = mes === 1 ? ano - 1 : ano;
  const mesAlvo = mes === 1 ? 12 : mes - 1;
  const mm = String(mesAlvo).padStart(2, "0");
  const ultimo = new Date(anoAlvo, mesAlvo, 0).getDate();
  return { inicio: `${anoAlvo}-${mm}-01`, fim: `${anoAlvo}-${mm}-${ultimo}` };
}

async function renderDashboard() {
  const faixa = typeof filtroDashboard === "string" ? null : filtroDashboard;

  elConteudo.innerHTML = `
    <h2 class="secao-titulo">Dashboard</h2>
    <p class="secao-subtitulo">Visão geral do movimento da barbearia</p>

    <div class="filtros" id="filtros-periodo">
      <button class="chip-filtro" data-periodo="dia">Hoje</button>
      <button class="chip-filtro" data-periodo="semana">Semana</button>
      <button class="chip-filtro" data-periodo="mes">Este mês</button>
      <button class="chip-filtro" data-periodo="mes-passado">Mês passado</button>
      <div class="menu-kpis">
        <button class="chip-filtro chip-icone" id="btn-kpis" aria-expanded="false"
                title="Escolher indicadores">&#9776;</button>
        <div class="menu-kpis-lista" id="lista-kpis" hidden>
          ${KPIS.map((k) => `
            <label class="menu-kpis-item">
              <input type="checkbox" value="${k.chave}" />
              <span>${escapeHTML(k.rotulo)}</span>
            </label>`).join("")}
        </div>
      </div>
    </div>

    <div class="filtro-faixa">
      <div class="filtro-datas">
        <label class="filtro-campo">
          <span>De</span>
          <input type="date" id="dash-inicio" class="campo-input" value="${faixa ? faixa.inicio : ""}" />
        </label>
        <label class="filtro-campo">
          <span>Até</span>
          <input type="date" id="dash-fim" class="campo-input" value="${faixa ? faixa.fim : ""}" />
        </label>
      </div>
      <button class="btn-mini" id="dash-aplicar">Aplicar</button>
    </div>
    <p class="login-erro" id="dash-erro" style="margin:-8px 0 14px;"></p>

    <div id="dashboard-corpo">${carregando("Carregando indicadores...")}</div>
  `;

  const filtros = document.getElementById("filtros-periodo");
  // [data-periodo] de propósito, não só .chip-filtro: o botão ☰ usa a mesma
  // classe pra ficar igual aos outros, mas não é um período. Sem isto, tocar
  // nele disparava "trocar período" com período undefined — o Dashboard
  // renderizava de novo e o menu reaparecia fechado, parecendo que o botão
  // não funcionava.
  filtros.querySelectorAll(".chip-filtro[data-periodo]").forEach((c) => {
    // "Mês passado" vira faixa de datas (o backend não tem esse atalho), então
    // a marcação dele acompanha a faixa, não o nome.
    const ativo = c.dataset.periodo === "mes-passado"
      ? !!faixa && faixa.inicio === faixaMesPassado().inicio
                && faixa.fim === faixaMesPassado().fim
      : c.dataset.periodo === filtroDashboard;
    c.classList.toggle("ativo", ativo);
    c.addEventListener("click", () => {
      filtroDashboard = c.dataset.periodo === "mes-passado"
        ? faixaMesPassado()
        : c.dataset.periodo;
      renderDashboard();
    });
  });

  // Menu de indicadores
  const botaoKpis = document.getElementById("btn-kpis");
  const listaKpis = document.getElementById("lista-kpis");
  const visiveis = kpisVisiveis();
  listaKpis.querySelectorAll("input").forEach((c) => {
    c.checked = visiveis.includes(c.value);
    c.addEventListener("change", () => {
      salvarKpis([...listaKpis.querySelectorAll("input:checked")].map((i) => i.value));
      aplicarFiltroKpis();
    });
  });
  botaoKpis.addEventListener("click", () => {
    listaKpis.hidden = !listaKpis.hidden;
    botaoKpis.setAttribute("aria-expanded", String(!listaKpis.hidden));
  });
  // Toque fora fecha o menu — no celular não existe "clicar fora do dropdown"
  // por acidente, a pessoa simplesmente toca na tela pra seguir.
  document.addEventListener("click", (e) => {
    if (!listaKpis.hidden && !e.target.closest(".menu-kpis")) {
      listaKpis.hidden = true;
      botaoKpis.setAttribute("aria-expanded", "false");
    }
  });

  document.getElementById("dash-aplicar").addEventListener("click", () => {
    const inicio = document.getElementById("dash-inicio").value;
    const fim = document.getElementById("dash-fim").value;
    const erroEl = document.getElementById("dash-erro");
    if (!inicio || !fim) { erroEl.textContent = "Preencha as duas datas."; return; }
    if (fim < inicio) { erroEl.textContent = "A data final não pode ser antes da inicial."; return; }
    filtroDashboard = { inicio, fim };
    renderDashboard();
  });

  const corpo = document.getElementById("dashboard-corpo");

  try {
    // Relatório do período + agendamentos de hoje (pra lista do dia)
    const [relatorio, agsHoje] = await Promise.all([
      API.admin.relatorio(filtroDashboard),
      API.admin.listarAgendamentos({ data: hojeISO() })
    ]);

    const confirmadosHoje = agsHoje.filter((a) => a.status !== "cancelado");

    // Os campos SEMPRE mostram a faixa que está valendo, mesmo quando veio de
    // um atalho. Além de dizer qual período está na tela, resolve um problema
    // do iPhone: campo de data vazio lá aparece como uma caixa em branco, sem
    // o "dd/mm/aaaa" que o computador desenha — viram dois quadrados mudos.
    document.getElementById("dash-inicio").value = relatorio.data_inicio;
    document.getElementById("dash-fim").value = relatorio.data_fim;

    const rotuloPeriodo = { dia: "hoje", semana: "na semana", mes: "no mês" }[filtroDashboard]
      || "no período";

    // A faixa vem do BACKEND, não do que foi clicado: é ela que de fato
    // entrou na conta. Mostrar na tela evita a dúvida de "esse valor é até
    // hoje ou o mês inteiro?".
    corpo.innerHTML = `
      <p class="faixa-periodo">
        ${relatorio.data_inicio === relatorio.data_fim
          ? formatarDataBR(relatorio.data_inicio)
          : `${formatarDataBR(relatorio.data_inicio)} &rarr; ${formatarDataBR(relatorio.data_fim)}`}
      </p>

      <div class="grid-kpis">
        <div class="kpi" data-kpi="agendamentos">
          <p class="kpi-rotulo">Agendamentos ${escapeHTML(rotuloPeriodo)}</p>
          <p class="kpi-valor">${relatorio.total_agendamentos}</p>
        </div>
        <div class="kpi" data-kpi="faturamento">
          <p class="kpi-rotulo">Faturamento ${escapeHTML(rotuloPeriodo)}</p>
          <p class="kpi-valor acento">${formatarMoeda(relatorio.faturamento_total)}</p>
          ${relatorio.faturamento_produtos
            ? `<p class="kpi-detalhe">${formatarMoeda(relatorio.faturamento_servicos)} em serviços
               + ${formatarMoeda(relatorio.faturamento_produtos)} em produtos</p>`
            : ""}
        </div>
        <div class="kpi" data-kpi="produtos">
          <p class="kpi-rotulo">Produtos ${escapeHTML(rotuloPeriodo)}</p>
          <p class="kpi-valor">${formatarMoeda(relatorio.faturamento_produtos || 0)}</p>
          ${relatorio.produtos_qtd
            ? `<p class="kpi-detalhe">${relatorio.produtos_qtd} item(ns) vendido(s)</p>` : ""}
        </div>
        ${relatorio.lucro_real == null ? "" : `
        <div class="kpi" data-kpi="lucro">
          <p class="kpi-rotulo">Lucro ${escapeHTML(rotuloPeriodo)}</p>
          <p class="kpi-valor lucro">${formatarMoeda(relatorio.lucro_real)}</p>
          <p class="kpi-detalhe">já com as comissões pagas</p>
        </div>`}
        <div class="kpi" data-kpi="cancelados">
          <p class="kpi-rotulo">Cancelados ${escapeHTML(rotuloPeriodo)}</p>
          <p class="kpi-valor ${relatorio.cancelados_qtd ? "alerta" : ""}">${relatorio.cancelados_qtd}</p>
          ${detalheCancelados(relatorio)}
        </div>
        <div class="kpi" data-kpi="confirmados">
          <p class="kpi-rotulo">Confirmados hoje</p>
          <p class="kpi-valor">${confirmadosHoje.length}</p>
        </div>
      </div>

      <div class="bloco">
        <h3 class="bloco-titulo">De onde vieram os clientes</h3>
        <div id="origens-clientes"></div>
      </div>

      <div class="bloco">
        <h3 class="bloco-titulo">Serviços mais realizados</h3>
        <div id="ranking-servicos"></div>
      </div>

      <div class="bloco">
        <h3 class="bloco-titulo">Agenda de hoje (${formatarDataBR(hojeISO())})</h3>
        <div id="agenda-hoje"></div>
      </div>
    `;

    aplicarFiltroKpis();
    renderOrigens(document.getElementById("origens-clientes"), relatorio.origens || []);
    renderRanking(document.getElementById("ranking-servicos"), relatorio.servicos_mais_realizados || []);
    renderAgendaHoje(document.getElementById("agenda-hoje"), confirmadosHoje);

  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) corpo.innerHTML = `<div class="painel-erro">${escapeHTML(msg)}</div>`;
  }
}

/* De onde vieram os agendamentos do período. "Direto" é quem chegou ao site
   sem link de anúncio ou foi anotado no caderninho — aparece junto de
   propósito, pra a soma bater com o total de agendamentos. */
function renderOrigens(container, itens) {
  if (!container) return;
  if (!itens.length) {
    container.innerHTML = vazio("Nenhum agendamento no período.");
    return;
  }
  const total = itens.reduce((s, i) => s + i.quantidade, 0);
  container.innerHTML = itens.map((i) => {
    const fatia = total ? Math.round((i.quantidade / total) * 100) : 0;
    const anuncio = i.origem !== "Direto";
    return `
      <div class="ranking-item">
        <span class="ranking-nome">${escapeHTML(i.origem)}${
          i.campanha ? `<span class="retorno-visitas">${escapeHTML(i.campanha)}</span>` : ""}</span>
        <span class="ranking-num">${i.quantidade} agendamentos (${formatarMoeda(i.valor)})</span>
        <div class="ranking-barra-fundo">
          <div class="ranking-barra${anuncio ? " de-anuncio" : ""}" style="width:${fatia}%"></div>
        </div>
      </div>`;
  }).join("");
}

function renderRanking(container, itens) {
  if (!itens.length) {
    container.innerHTML = vazio("Nenhum serviço realizado no período.");
    return;
  }
  const maxQtd = Math.max(...itens.map((i) => i.quantidade));
  container.innerHTML = itens.map((i) => {
    const largura = maxQtd ? (i.quantidade / maxQtd) * 100 : 0;
    return `
      <div class="ranking-item">
        <span class="ranking-nome">${escapeHTML(i.nome)}</span>
        <span class="ranking-num">${i.quantidade} · ${formatarMoeda(i.faturamento)}</span>
        <div class="ranking-barra-fundo">
          <div class="ranking-barra" style="width:${largura}%"></div>
        </div>
      </div>
    `;
  }).join("");
}

function renderAgendaHoje(container, ags) {
  if (!ags.length) {
    container.innerHTML = vazio("Nenhum agendamento confirmado para hoje.");
    return;
  }
  const ordenados = [...ags].sort((a, b) => a.hora.localeCompare(b.hora));
  container.innerHTML = `
    <div class="tabela-wrap">
      <table class="tabela">
        <thead>
          <tr><th>Hora</th><th>Cliente</th><th>Serviço</th><th>Valor</th></tr>
        </thead>
        <tbody>
          ${ordenados.map((a) => `
            <tr>
              <td data-label="Hora"><strong>${escapeHTML(a.hora)}</strong></td>
              <td data-label="Cliente">${escapeHTML(a.cliente_nome)}</td>
              <td data-label="Serviço">${escapeHTML(a.servico_nome)}</td>
              <td data-label="Valor">${formatarMoeda(a.servico_preco)}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
}

/* =====================================================
   SEÇÃO: CONTAGEM (fechamento do dia + comissão)
   Master vê todos os barbeiros + o total da barbearia.
   Barbeiro vê só a linha dele (o backend já filtra).
   ===================================================== */
let dataContagem = ""; // vazio = hoje
let dataExpediente = ""; // vazio = hoje (aba Expediente)

// Breakdown por serviço, um por linha (ex: "1× Degradê — R$40,00").
// Mostra o valor quando disponível (salão não recebe valor).
function servicosResumo(b) {
  if (!b.servicos || !b.servicos.length) return "";
  return b.servicos.map((s) => {
    const val = (s.valor != null) ? ` — ${formatarMoeda(s.valor)}` : "";
    return `<div>${s.quantidade}× ${escapeHTML(s.nome)}${val}</div>`;
  }).join("");
}

async function renderContagem() {
  // Barbeiro tem a tela dele: os cortes e quanto ganha, sem faturamento da casa.
  if (API.admin.papel() === "barbeiro") return renderMeusCortes();
  const data = dataContagem || hojeISO();
  elConteudo.innerHTML = `
    <h2 class="secao-titulo">Contagem</h2>
    <p class="secao-subtitulo">Fechamento do dia</p>

    <div class="form-linha">
      <div class="form-grupo">
        <label class="campo-label" for="contagem-data">Dia</label>
        <input type="date" id="contagem-data" class="campo-input" value="${data}" />
      </div>
    </div>

    <div id="contagem-corpo">${carregando()}</div>
  `;

  const inputData = document.getElementById("contagem-data");
  inputData.addEventListener("change", () => { dataContagem = inputData.value; renderContagem(); });

  const corpo = document.getElementById("contagem-corpo");
  try {
    const r = await API.admin.contagem(data);
    const verValores = r.ver_valores !== false; // salão => false (só quantidade)
    const ehMaster = API.admin.ehMaster();

    if (!r.barbeiros || !r.barbeiros.length) {
      corpo.innerHTML = vazio("Sem dados para esse dia.");
      return;
    }

    if (!verValores) {
      // Salão (tablet): só a quantidade de cortes por barbeiro — sem dinheiro.
      corpo.innerHTML = `
        <div class="tabela-wrap">
          <table class="tabela">
            <thead><tr><th>Barbeiro</th><th>Cortes</th></tr></thead>
            <tbody>
              ${r.barbeiros.map((b) => `
                <tr>
                  <td data-label="Barbeiro">
                    <strong>${escapeHTML(b.barbeiro_nome)}</strong>
                    ${servicosResumo(b) ? `<div class="contagem-servicos">${servicosResumo(b)}</div>` : ""}
                  </td>
                  <td data-label="Cortes">${b.clientes}</td>
                </tr>
              `).join("")}
            </tbody>
            <tfoot>
              <tr class="linha-totais">
                <td data-label="Barbeiro"><strong>Total de cortes</strong></td>
                <td data-label="Cortes"><strong>${r.totais.clientes}</strong></td>
              </tr>
            </tfoot>
          </table>
        </div>
      `;
      return;
    }

    // master: tabela completa com valores
    corpo.innerHTML = `
      <div class="tabela-wrap">
        <table class="tabela">
          <thead>
            <tr><th>Barbeiro</th><th>Clientes</th><th>Serviços</th><th>Produtos</th><th>Total</th><th>Comissão</th><th>Barbearia</th></tr>
          </thead>
          <tbody>
            ${r.barbeiros.map((b) => `
              <tr>
                <td data-label="Barbeiro">
                  <strong>${escapeHTML(b.barbeiro_nome)}</strong>
                  ${servicosResumo(b) ? `<div class="contagem-servicos">${servicosResumo(b)}</div>` : ""}
                  ${b.produtos ? `<div class="contagem-produtos">Produtos: ${formatarMoeda(b.produtos)}${b.produtos_qtd ? ` (${b.produtos_qtd})` : ""}</div>` : ""}
                </td>
                <td data-label="Clientes">${b.clientes}</td>
                <td data-label="Serviços">${formatarMoeda(b.total)}</td>
                <td data-label="Produtos">${b.produtos ? formatarMoeda(b.produtos) : "—"}</td>
                <td data-label="Total"><strong>${formatarMoeda(b.total_geral != null ? b.total_geral : b.total)}</strong></td>
                <td data-label="Comissão (${b.comissao_pct}%)">${formatarMoeda(b.barbeiro_recebe)}</td>
                <td data-label="Barbearia">${formatarMoeda(b.barbearia_recebe)}</td>
              </tr>
            `).join("")}
          </tbody>
          ${ehMaster ? `
          <tfoot>
            <tr class="linha-totais">
              <td class="totais-titulo"><strong>JP BARBEARIA</strong></td>
              <td data-label="Clientes"><strong>${r.totais.clientes}</strong></td>
              <td data-label="Serviços"><strong>${formatarMoeda(r.totais.total)}</strong></td>
              <td data-label="Produtos"><strong>${r.totais.produtos ? formatarMoeda(r.totais.produtos) : "—"}</strong></td>
              <td data-label="Total"><strong>${formatarMoeda(r.totais.total_geral != null ? r.totais.total_geral : r.totais.total)}</strong></td>
              <td data-label="Comissão"><strong>${formatarMoeda(r.totais.barbeiro_recebe)}</strong></td>
              <td data-label="Barbearia"><strong>${formatarMoeda(r.totais.barbearia_recebe)}</strong></td>
            </tr>
          </tfoot>` : ""}
        </table>
      </div>
      ${ehMaster && r.totais.produtos
        ? `<p class="contagem-caixa">A coluna <strong>Total</strong> é o que deve estar no caixa
           (serviços + produtos). Produtos não entram na comissão do barbeiro.</p>`
        : ""}
    `;
  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) corpo.innerHTML = `<div class="painel-erro">${escapeHTML(msg)}</div>`;
  }
}


/* =====================================================
   SEÇÃO: MEUS CORTES (só barbeiro)
   Os cortes do dia, da semana ou de um dia escolhido e quanto ele ganha em
   cada um. O servidor já manda só a parte dele (nada de preço cheio).
   ===================================================== */
let periodoCortes = "hoje";   // "hoje" | "semana" | "dia"
let diaCortes = "";           // usado quando periodoCortes === "dia"

const NOMES_DIA = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
function diaDaSemana(iso) {
  const [a, m, d] = iso.split("-").map(Number);
  return new Date(a, m - 1, d).getDay();
}
function ddmmDe(iso) { return iso.slice(8, 10) + "/" + iso.slice(5, 7); }

async function renderMeusCortes() {
  const hoje = hojeISO();
  const segunda = addDiasISO(hoje, -((diaDaSemana(hoje) + 6) % 7));
  const [inicio, fim] = periodoCortes === "semana" ? [segunda, hoje]
    : (periodoCortes === "dia" && diaCortes) ? [diaCortes, diaCortes] : [hoje, hoje];
  const quando = periodoCortes === "semana" ? "na semana"
    : inicio === hoje ? "hoje" : `em ${ddmmDe(inicio)}`;

  elConteudo.innerHTML = `
    <h2 class="secao-titulo">Meus cortes</h2>
    <p class="secao-subtitulo">O que você fez e quanto ganha</p>
    <div class="cortes-filtro">
      <button type="button" class="chip-filtro${periodoCortes === "hoje" ? " ativo" : ""}" data-periodo="hoje">Hoje</button>
      <button type="button" class="chip-filtro${periodoCortes === "semana" ? " ativo" : ""}" data-periodo="semana">Semana</button>
      <input type="date" id="cortes-dia" class="campo-input${periodoCortes === "dia" ? " ativo" : ""}"
             aria-label="Escolher o dia" value="${periodoCortes === "dia" ? diaCortes : ""}" />
    </div>
    <div id="cortes-corpo">${carregando()}</div>
  `;

  elConteudo.querySelectorAll("[data-periodo]").forEach((b) => b.addEventListener("click", () => {
    periodoCortes = b.dataset.periodo;
    renderMeusCortes();
  }));
  const campoDia = document.getElementById("cortes-dia");
  campoDia.addEventListener("change", () => {
    if (!campoDia.value) return;
    periodoCortes = "dia";
    diaCortes = campoDia.value;
    renderMeusCortes();
  });

  const corpo = document.getElementById("cortes-corpo");
  try {
    const r = await API.admin.meusCortes(inicio, fim);
    const resumo = `
      <div class="ganhos">
        <div class="ganhos-valor">
          <span class="resumo-rotulo">Você ganha ${quando}</span>
          <strong>${formatarMoeda(r.total_ganho)}</strong>
        </div>
        <div class="ganhos-clientes">
          <span class="resumo-rotulo">Cortes</span>
          <strong>${r.quantidade}</strong>
        </div>
      </div>`;
    if (!r.cortes.length) {
      corpo.innerHTML = resumo + vazio("Nenhum corte nesse período.");
      return;
    }
    // Agrupa por dia (o servidor já manda do dia mais novo pro mais velho).
    const dias = [];
    r.cortes.forEach((c) => {
      const ultimo = dias[dias.length - 1];
      if (ultimo && ultimo.data === c.data) ultimo.cortes.push(c);
      else dias.push({ data: c.data, cortes: [c] });
    });
    corpo.innerHTML = resumo + dias.map((d) => `
      <section class="cortes-dia">
        <h3 class="cortes-dia-titulo">
          <span>${NOMES_DIA[diaDaSemana(d.data)]}, ${ddmmDe(d.data)}</span>
          <span>${d.cortes.length} ${d.cortes.length === 1 ? "corte" : "cortes"} · ${formatarMoeda(d.cortes.reduce((s, c) => s + c.ganho, 0))}</span>
        </h3>
        ${d.cortes.map((c) => `
          <div class="corte-linha">
            <span class="corte-hora">${escapeHTML(c.hora)}</span>
            <span class="corte-info"><b>${escapeHTML(c.cliente_nome)}</b><small>${escapeHTML(c.servico_nome)}</small></span>
            <span class="corte-ganho">${formatarMoeda(c.ganho)}</span>
          </div>`).join("")}
      </section>`).join("");
  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) corpo.innerHTML = `<div class="painel-erro">${escapeHTML(msg)}</div>`;
  }
}


/* =====================================================
   SEÇÃO: AGENDAMENTOS — agenda do dia (timeline)
   Faixas de horário + cards por agendamento. No tablet (tela larga) mostra
   os barbeiros em colunas lado a lado; no celular, um seletor troca a coluna.
   ===================================================== */
let dataAgenda = "";          // vazio = hoje
let statusAgenda = "ativos";  // "ativos" (confirmados) ou "cancelados" — filtro da timeline
const ALTURA_HORA = 104;      // px por hora na timeline (dá espaço pros textos + marcações de 30min)
const ALTURA_CARD_COMPACTO = 40;  // card empilhado (sobreposto) — só o essencial, numa linha
const PG_ROTULO = { dinheiro: "Dinheiro", pix: "Pix", cartao: "Cartão", vip: "Cartão VIP" };

function minutosDe(hhmm) { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; }
function minParaHHMM(min) {
  return String(Math.floor(min / 60)).padStart(2, "0") + ":" + String(min % 60).padStart(2, "0");
}
function addDiasISO(iso, n) {
  const [a, m, d] = iso.split("-").map(Number);
  const dt = new Date(a, m - 1, d);
  dt.setDate(dt.getDate() + n);
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  return `${dt.getFullYear()}-${mm}-${dd}`;
}
function recarregarAgenda() { carregarAgenda(dataAgenda || hojeISO()); }

/* Balão de conversa — marca o botão como "falar com a pessoa" sem depender
   de ler o texto. */
const ICONE_WPP =
  '<svg viewBox="0 0 24 24" aria-hidden="true">' +
  '<path d="M12 2a10 10 0 0 0-8.7 14.9L2 22l5.3-1.4A10 10 0 1 0 12 2zm0 2a8 8 0 1 1-4.1 14.9l-.4-.2-3 .8.8-2.9-.2-.4A8 8 0 0 1 12 4zm-3.2 4.2c-.2 0-.5.1-.7.4-.3.3-.9.9-.9 2.1s.9 2.4 1 2.6c.1.2 1.7 2.8 4.3 3.8 2.1.8 2.6.7 3 .6.6-.1 1.8-.7 2-1.5.3-.7.3-1.3.2-1.4l-.6-.3-1.6-.8c-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.5 6.5 0 0 1-1.9-1.2 7 7 0 0 1-1.3-1.7c-.1-.2 0-.3.1-.4l.4-.5.3-.5v-.5l-.7-1.7c-.2-.4-.4-.4-.6-.4h-.1z"/>' +
  '</svg>';

/* Número no formato que o wa.me espera: só dígitos, com o 55 do Brasil na
   frente — e só quando ele ainda não veio, senão vira 5555. */
function numeroWhatsApp(telefone) {
  const tel = (telefone || "").replace(/\D/g, "");
  if (!tel) return "";
  return tel.length <= 11 ? "55" + tel : tel;
}

/* Monta o link wa.me com a mensagem de lembrete já preenchida.
   Retorna "" se não tiver telefone. */
function linkWhatsApp(a) {
  const tel = numeroWhatsApp(a.cliente_telefone);
  if (!tel) return "";
  const barbeiro = a.barbeiro_nome || "nosso profissional";
  const msg =
    "*JP BARBEARIA*\n" +
    `Olá, passando pra lembrar do serviço agendado com o profissional ${barbeiro} às ${a.hora}. ` +
    "Caso de desistência nos comunique com antecedência.";
  return `https://wa.me/${tel}?text=${encodeURIComponent(msg)}`;
}

// ABA 1 — AGENDA DO DIA: só a timeline (visualização), com navegação de dia.
async function renderAgendaDia() {
  elConteudo.innerHTML = `
    <h2 class="secao-titulo">Agenda do dia</h2>
    <p class="secao-subtitulo">Veja os agendamentos do dia na linha do tempo</p>

    <div class="bloco">
      <div class="agenda-nav">
        <button class="btn-mini nav-seta" id="ag-dia-ant" aria-label="Dia anterior">‹</button>
        <input type="date" id="ag-dia" class="campo-input" value="${dataAgenda || hojeISO()}" />
        <button class="btn-mini nav-seta" id="ag-dia-prox" aria-label="Próximo dia">›</button>
        <button class="btn-mini nav-btn" id="ag-hoje">Hoje</button>
        <button class="btn-mini nav-btn" id="ag-amanha">Amanhã</button>
      </div>
      <div class="agenda-status">
        <button class="chip-filtro${statusAgenda === "ativos" ? " ativo" : ""}" data-status="ativos">Agendamentos</button>
        <button class="chip-filtro${statusAgenda === "cancelados" ? " ativo" : ""}" data-status="cancelados">Cancelados</button>
      </div>
      <div id="agenda-corpo">${carregando()}</div>
    </div>
  `;

  const inputDia = document.getElementById("ag-dia");
  inputDia.addEventListener("change", () => { dataAgenda = inputDia.value; recarregarAgenda(); });
  document.getElementById("ag-dia-ant").addEventListener("click", () => {
    dataAgenda = addDiasISO(inputDia.value, -1); inputDia.value = dataAgenda; recarregarAgenda();
  });
  document.getElementById("ag-dia-prox").addEventListener("click", () => {
    dataAgenda = addDiasISO(inputDia.value, 1); inputDia.value = dataAgenda; recarregarAgenda();
  });
  document.getElementById("ag-hoje").addEventListener("click", () => {
    dataAgenda = hojeISO(); inputDia.value = dataAgenda; recarregarAgenda();
  });
  document.getElementById("ag-amanha").addEventListener("click", () => {
    dataAgenda = addDiasISO(hojeISO(), 1); inputDia.value = dataAgenda; recarregarAgenda();
  });
  document.querySelectorAll(".agenda-status .chip-filtro").forEach((chip) => {
    chip.addEventListener("click", () => {
      statusAgenda = chip.dataset.status;
      document.querySelectorAll(".agenda-status .chip-filtro").forEach((c) => c.classList.toggle("ativo", c === chip));
      recarregarAgenda();
    });
  });

  recarregarAgenda();
}

// ABA — ALMOÇO: gerenciar o almoço (fixo todo dia OU manual só hoje).
async function renderAlmoco() {
  // Master e salão podem gerenciar o almoço fixo de QUALQUER barbeiro (escolhem
  // no seletor). Barbeiro comum mexe só no próprio.
  const ehGestor = API.admin.ehMaster() || API.admin.papel() === "salao";
  elConteudo.innerHTML = `
    <h2 class="secao-titulo">Almoço</h2>
    <p class="secao-subtitulo">Bloqueie seu horário de almoço (60 minutos)</p>

    <div class="bloco">
      <h3 class="bloco-titulo">Almoço fixo (todo dia)</h3>
      <p class="secao-subtitulo" style="margin-top:0;">Vale automaticamente pra todos os dias. Remova pra marcar manual.</p>
      ${ehGestor ? `
      <div class="form-grupo" style="margin-bottom:12px;">
        <label class="campo-label" for="alm-fixo-barbeiro">Barbeiro</label>
        <select id="alm-fixo-barbeiro" class="campo-input"></select>
      </div>` : ""}
      <div class="form-linha" style="align-items:flex-end;">
        <div class="form-grupo">
          <label class="campo-label" for="alm-fixo-hora">Começa às</label>
          <input type="time" id="alm-fixo-hora" class="campo-input" />
        </div>
        <button class="btn-mini" id="alm-fixo-salvar">Salvar fixo</button>
        <button class="btn-mini perigo" id="alm-fixo-remover" hidden>Remover fixo</button>
      </div>
      <p class="secao-subtitulo" id="alm-fixo-status" style="margin:8px 0 0;"></p>
      <p class="login-erro" id="alm-fixo-erro" style="margin-top:4px;"></p>
    </div>

    <div class="bloco">
      <h3 class="bloco-titulo">Almoço só hoje (${formatarDataBR(hojeISO())})</h3>
      <p class="secao-subtitulo" style="margin-top:0;">Bloqueio pontual, só pro dia de hoje.</p>
      <div class="acao-almoco" id="acao-almoco">
        <span class="secao-subtitulo" id="acao-almoco-label" style="margin:0;"></span>
        <button class="btn-mini btn-almoco" id="ag-almoco" hidden></button>
      </div>
    </div>
  `;

  if (ehGestor) {
    try {
      const barbs = await API.listarBarbeiros();
      const sel = document.getElementById("alm-fixo-barbeiro");
      sel.innerHTML = barbs.map((b) => `<option value="${b.id}">${escapeHTML(b.nome)}</option>`).join("");
      sel.addEventListener("change", carregarAlmocoFixo);
    } catch (_) { /* segue sem seletor */ }
  }

  carregarAlmocoFixo();
  document.getElementById("alm-fixo-salvar").addEventListener("click", salvarAlmocoFixo);
  document.getElementById("alm-fixo-remover").addEventListener("click", removerAlmocoFixoUI);
  atualizarBotaoAlmoco(hojeISO());   // almoço manual opera no dia de hoje
}

// Barbeiro alvo do almoço fixo: o do seletor (master/salão) ou o próprio (null =
// o backend usa o barbeiro do token).
function almocoFixoBarbeiro() {
  const sel = document.getElementById("alm-fixo-barbeiro");
  return sel ? Number(sel.value) : null;
}

/* =====================================================
   SEÇÃO: CADERNINHO VIRTUAL
   Marcador principal de encaixe: horário + cliente + telefone
   (opcional) + serviço (com foto, toque pra escolher). Pode
   sobrescrever/encaixar em cima de outro horário. Barbeiro/master
   usa o próprio; salão escolhe o barbeiro no seletor.
   ===================================================== */
async function renderCaderninho() {
  // Master e salão anotam pra qualquer barbeiro (o dono cobre a recepção e o
  // tablet é compartilhado). Barbeiro comum anota só pra si.
  const escolheBarbeiro = API.admin.papel() === "salao" || API.admin.ehMaster();
  const hoje = hojeISO();

  elConteudo.innerHTML = `
    <h2 class="secao-titulo">Caderninho virtual</h2>
    <p class="secao-subtitulo">Anote rapidinho um corte de encaixe</p>

    <div class="bloco">
      ${escolheBarbeiro ? `
      <div class="form-grupo" style="margin-bottom:12px;">
        <label class="campo-label" for="cad-barbeiro">Barbeiro</label>
        <select id="cad-barbeiro" class="campo-input"></select>
      </div>` : ""}
      <div class="form-linha">
        <div class="form-grupo">
          <label class="campo-label" for="cad-hora">Horário</label>
          <input type="time" id="cad-hora" class="campo-input" />
        </div>
        <div class="form-grupo" style="flex:1;min-width:140px;">
          <label class="campo-label" for="cad-nome">Cliente</label>
          <input type="text" id="cad-nome" class="campo-input" placeholder="Nome" />
        </div>
        <div class="form-grupo" style="flex:1;min-width:130px;">
          <label class="campo-label" for="cad-telefone">Telefone (opcional)</label>
          <input type="tel" id="cad-telefone" class="campo-input" placeholder="(11) 99999-9999" />
        </div>
      </div>
      <label class="campo-label" style="margin-top:6px;">Serviço</label>
      <div class="cad-servicos" id="cad-servicos">${carregando()}</div>
      <p class="login-erro" id="cad-erro" style="margin-top:8px;"></p>
      <button class="btn btn-primario" id="cad-add" style="width:100%;margin-top:8px;">Anotar corte</button>
    </div>

    <div class="bloco">
      <h3 class="bloco-titulo">Cortes de hoje (${formatarDataBR(hoje)})</h3>
      <div id="cad-lista">${carregando()}</div>
    </div>
  `;

  // Quem pode escolher, escolhe. O master já vem com ele mesmo pré-selecionado.
  if (escolheBarbeiro) {
    try {
      const barbs = await API.listarBarbeiros();
      const sel = document.getElementById("cad-barbeiro");
      const meuId = API.admin.barbeiroId();
      sel.innerHTML = barbs.map((b) =>
        `<option value="${b.id}"${Number(b.id) === Number(meuId) ? " selected" : ""}>${escapeHTML(b.nome)}</option>`
      ).join("");
      sel.addEventListener("change", () => carregarCaderninhoLista(cadBarbeiroAtual(), hoje));
    } catch (_) { /* segue */ }
  }

  // Grid de serviços com foto (toque pra escolher).
  try {
    const servicos = await carregarServicosParaData();
    const grid = document.getElementById("cad-servicos");
    grid.innerHTML = servicos.map((s) => `
      <button type="button" class="cad-servico-card" data-servico-id="${s.id}">
        ${s.imagem ? `<img src="img/${s.imagem}" alt="" loading="lazy">` : `<span class="cad-servico-ph"></span>`}
        <span class="cad-servico-nome">${escapeHTML(s.nome)}</span>
        <span class="cad-servico-preco">${formatarMoeda(s.preco)}</span>
      </button>`).join("");
    grid.querySelectorAll(".cad-servico-card").forEach((c) => {
      c.addEventListener("click", () => {
        grid.querySelectorAll(".cad-servico-card").forEach((x) => x.classList.remove("selecionado"));
        c.classList.add("selecionado");
      });
    });
  } catch (_) {
    document.getElementById("cad-servicos").innerHTML = vazio("Não foi possível carregar os serviços.");
  }

  document.getElementById("cad-add").addEventListener("click", anotarCaderninho);
  carregarCaderninhoLista(cadBarbeiroAtual(), hoje);
}

// Barbeiro atual do caderninho: o do seletor (salão) ou o próprio (barbeiro/master).
function cadBarbeiroAtual() {
  const sel = document.getElementById("cad-barbeiro");
  return sel ? Number(sel.value) : API.admin.barbeiroId();
}

async function anotarCaderninho() {
  const erroEl = document.getElementById("cad-erro");
  erroEl.textContent = "";
  const barbeiroId = cadBarbeiroAtual();
  const hora = document.getElementById("cad-hora").value;
  const nome = document.getElementById("cad-nome").value.trim();
  const telefone = document.getElementById("cad-telefone").value.trim();
  const sel = document.querySelector(".cad-servico-card.selecionado");
  if (!barbeiroId) { erroEl.textContent = "Selecione o barbeiro."; return; }
  if (!hora) { erroEl.textContent = "Informe o horário."; return; }
  if (!nome) { erroEl.textContent = "Informe o nome do cliente."; return; }
  if (!sel) { erroEl.textContent = "Escolha o serviço."; return; }

  const btn = document.getElementById("cad-add");
  btn.disabled = true; btn.textContent = "...";
  try {
    await API.admin.criarAgendamento({
      barbeiro_id: barbeiroId, servico_id: sel.dataset.servicoId, data: hojeISO(),
      hora, nome_cliente: nome, telefone: telefone || "", encaixe: true
    });
    document.getElementById("cad-hora").value = "";
    document.getElementById("cad-nome").value = "";
    document.getElementById("cad-telefone").value = "";
    sel.classList.remove("selecionado");
    carregarCaderninhoLista(barbeiroId, hojeISO());
  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) erroEl.textContent = msg;
  } finally {
    btn.disabled = false; btn.textContent = "Anotar corte";
  }
}

async function carregarCaderninhoLista(barbeiroId, data) {
  const alvo = document.getElementById("cad-lista");
  if (!alvo) return;
  alvo.innerHTML = carregando();
  try {
    let ags = await API.admin.listarAgendamentos({ data });
    ags = ags.filter((a) => a.status !== "cancelado" && Number(a.barbeiro_id) === Number(barbeiroId));
    ags.sort((a, b) => a.hora.localeCompare(b.hora));
    if (!ags.length) { alvo.innerHTML = vazio("Nenhum corte anotado hoje."); return; }
    alvo.innerHTML = `
      <table class="tabela">
        <thead><tr><th>Hora</th><th>Cliente</th><th>Serviço</th><th></th></tr></thead>
        <tbody>
          ${ags.map((a) => `
            <tr>
              <td data-rotulo="Hora">${escapeHTML(a.hora.slice(0, 5))}${a.encaixe ? ' <span class="tag-encaixe">encaixe</span>' : ''}</td>
              <td data-rotulo="Cliente">${escapeHTML(a.cliente_nome)}</td>
              <td data-rotulo="Serviço">${escapeHTML(a.servico_nome)}</td>
              <td data-rotulo=""><button class="btn-mini perigo" data-rem-cad="${a.id}"
                    data-cliente="${escapeHTML(a.cliente_nome)}"
                    data-hora="${escapeHTML(a.hora.slice(0, 5))}">Desmarcar</button></td>
            </tr>`).join("")}
        </tbody>
      </table>
    `;
    // Esta lista mostra TODOS os cortes do dia, não só os encaixes — então o
    // botão desmarca cliente de verdade. O texto antigo ("Remover") com a
    // pergunta "Remover este corte?" parecia tirar da listinha, e em 01/09/2026
    // três clientes foram desmarcados sem ninguém saber por quem. Agora a
    // confirmação diz o NOME e a HORA, pra não dar pra confundir.
    alvo.querySelectorAll("[data-rem-cad]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const aviso = `Desmarcar o corte de ${btn.dataset.cliente} às ${btn.dataset.hora}?\n\n`
                    + "O cliente perde o horário e a equipe é avisada no Telegram.";
        if (!confirm(aviso)) return;
        try {
          await API.admin.cancelarAgendamento(btn.dataset.remCad);
          carregarCaderninhoLista(barbeiroId, data);
        } catch (e) { const m = tratarErro(e); if (m !== null) alert(m); }
      });
    });
  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) alvo.innerHTML = `<div class="painel-erro">${escapeHTML(msg)}</div>`;
  }
}

// Almoço fixo (todo dia): carrega o estado atual e ajusta o input/botão.
async function carregarAlmocoFixo() {
  const status = document.getElementById("alm-fixo-status");
  const btnRem = document.getElementById("alm-fixo-remover");
  const input = document.getElementById("alm-fixo-hora");
  if (!status) return;
  try {
    const r = await API.admin.obterAlmocoFixo(almocoFixoBarbeiro());
    if (r && r.almoco_fixo) {
      input.value = r.almoco_fixo.slice(0, 5);
      status.textContent = `Almoço fixo ativo às ${r.almoco_fixo.slice(0, 5)} (todo dia).`;
      btnRem.hidden = false;
    } else {
      status.textContent = "Nenhum almoço fixo — você marca manual quando quiser.";
      btnRem.hidden = true;
    }
  } catch (e) { const m = tratarErro(e); if (m !== null) status.textContent = m; }
}

async function salvarAlmocoFixo() {
  const erroEl = document.getElementById("alm-fixo-erro");
  erroEl.textContent = "";
  const hora = document.getElementById("alm-fixo-hora").value;
  if (!hora) { erroEl.textContent = "Escolha o horário do almoço."; return; }
  const btn = document.getElementById("alm-fixo-salvar");
  btn.disabled = true;
  try {
    await API.admin.definirAlmocoFixo(hora, almocoFixoBarbeiro());
    carregarAlmocoFixo();
  } catch (e) { const m = tratarErro(e); if (m !== null) erroEl.textContent = m; }
  finally { btn.disabled = false; }
}

async function removerAlmocoFixoUI() {
  if (!confirm("Remover o almoço fixo? Você volta a marcar manualmente por dia.")) return;
  try { await API.admin.removerAlmocoFixo(almocoFixoBarbeiro()); carregarAlmocoFixo(); }
  catch (e) { const m = tratarErro(e); if (m !== null) alert(m); }
}

async function carregarAgenda(data) {
  const corpo = document.getElementById("agenda-corpo");
  if (!corpo) return;
  corpo.innerHTML = carregando();

  try {
    // Colunas: master e salão veem todos os barbeiros; barbeiro vê só o dele.
    let colunas;
    if (API.admin.ehMaster() || API.admin.papel() === "salao") {
      const barbs = await API.listarBarbeiros(); // públicos (ativos)
      colunas = barbs.map((b) => ({ id: b.id, nome: b.nome }));
    } else {
      colunas = [{ id: API.admin.barbeiroId(), nome: API.admin.barbeiroNome() || "Você" }];
    }

    const ags = await API.admin.listarAgendamentos({ data });
    // Filtra pela aba escolhida: "ativos" (não cancelados) ou "cancelados".
    // Separa os dois pra não sobrescreverem no mesmo horário (fica ilegível).
    const filtrados = ags.filter((a) =>
      statusAgenda === "cancelados" ? a.status === "cancelado" : a.status !== "cancelado"
    );
    // Almoços e travas de horário aparecem na timeline como bloco (cor própria)
    // — só na aba de ativos.
    let almocos = [];
    let travas = [];
    if (statusAgenda !== "cancelados") {
      [almocos, travas] = await Promise.all([
        API.admin.listarAlmocos(data).catch(() => []),
        API.admin.bloqueiosDoDia(data).catch(() => []),
      ]);
    }
    renderTimeline(corpo, data, colunas, filtrados, almocos, travas);
  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) corpo.innerHTML = `<div class="painel-erro">${escapeHTML(msg)}</div>`;
  }
}

// Botão de almoço: só pro barbeiro (cada um gerencia o próprio). Mostra
// "Marcar almoço" quando não há; "Almoço HH:MM — liberar" quando já marcou.
async function atualizarBotaoAlmoco(data) {
  const btn = document.getElementById("ag-almoco");
  const wrap = document.getElementById("acao-almoco");
  const label = document.getElementById("acao-almoco-label");
  if (!btn) return;
  // Barbeiro e master (JP também corta) gerenciam o próprio almoço; salão não.
  const papel = API.admin.papel();
  if (papel !== "barbeiro" && papel !== "master") {
    if (wrap) wrap.hidden = true;
    btn.hidden = true;
    return;
  }
  if (wrap) wrap.hidden = false;
  if (label) label.textContent = `Almoço de ${formatarDataBR(data)}:`;
  btn.hidden = false;
  btn.disabled = true;
  btn.textContent = "Almoço";
  let almoco = null;
  try { almoco = await API.admin.obterAlmoco(data); } catch (_) { /* silencioso */ }
  btn.disabled = false;

  if (almoco && almoco.hora) {
    btn.classList.add("marcado");
    btn.textContent = `Almoço ${almoco.hora.slice(0, 5)} — liberar`;
    btn.onclick = async () => {
      if (!confirm(`Liberar o almoço das ${almoco.hora.slice(0, 5)}? Os horários voltam a ficar livres.`)) return;
      try { await API.admin.liberarAlmoco(data); atualizarBotaoAlmoco(data); }
      catch (e) { const m = tratarErro(e); if (m !== null) alert(m); }
    };
  } else {
    btn.classList.remove("marcado");
    btn.textContent = "Marcar almoço";
    btn.onclick = async () => {
      const hora = prompt("A que horas começa o almoço? (formato HH:MM, ex: 12:30)\nFica bloqueado por 60 minutos.");
      if (!hora) return;
      if (!/^\d{2}:\d{2}$/.test(hora.trim())) { alert("Hora inválida. Use o formato HH:MM (ex: 12:30)."); return; }
      try { await API.admin.marcarAlmoco(data, hora.trim()); atualizarBotaoAlmoco(data); }
      catch (e) { const m = tratarErro(e); if (m !== null) alert(m); }
    };
  }
}

// Empilha cards em ordem cronológica. Quando dois se sobrepõem no tempo,
// empurra o segundo para baixo para não cobrir o anterior.
function empilharCards(cards) {
  const ordenados = cards.slice().sort((a, b) => a.s - b.s || a.e - b.e);
  return ordenados;
}

// Rola até a marca de "agora". Quem rola é a PÁGINA (a timeline não tem
// rolagem própria — ela cresce de altura). Por isso: só desce, nunca sobe, e
// deixa a linha a um terço da tela em vez de colada no topo, pra continuar
// dando pra ver o que acabou de passar.
function centralizarAgora(container) {
  const marca = container.querySelector(".agenda-agora");
  if (!marca) return;   // só existe quando a data é hoje
  // setTimeout e NÃO requestAnimationFrame: quando a aba está em segundo plano
  // o navegador não desenha quadros e o rAF simplesmente não dispara — a agenda
  // abriria no topo. O timeout roda de qualquer jeito.
  setTimeout(() => {
    const topo = marca.getBoundingClientRect().top + window.scrollY;
    const alvo = Math.max(0, topo - window.innerHeight / 3);
    // Posicionamento DIRETO, sem animação: ao abrir a aba a agenda já tem que
    // estar no lugar certo. Ver a tela deslizar sozinha atrapalha mais do que
    // ajuda, e rolagem suave nem sempre é honrada pelo navegador.
    if (alvo > window.scrollY + 40) window.scrollTo(0, alvo);
  }, 0);
}

// Faixa de resumo acima da timeline: responde "como está o meu dia?" sem a
// pessoa ter que ler a agenda inteira e somar de cabeça.
// Só aparece na aba de ativos — em "cancelados" não faz sentido somar nada.
function resumoDoDia(data, ags, verValores) {
  if (statusAgenda === "cancelados") return "";

  const total = ags.length;
  const ehHoje = data === hojeISO();
  const agoraMin = new Date().getHours() * 60 + new Date().getMinutes();

  // Próximo da fila: o primeiro que ainda não começou. Em dias que não são hoje,
  // o "próximo" é simplesmente o primeiro da agenda.
  const ordenados = ags.slice().sort((a, b) => minutosDe(a.hora) - minutosDe(b.hora));
  const proximo = ehHoje
    ? ordenados.find((a) => minutosDe(a.hora) >= agoraMin)
    : ordenados[0];
  const restantes = ehHoje
    ? ordenados.filter((a) => minutosDe(a.hora) >= agoraMin).length
    : total;

  // Barbeiro não vê o total do dia, só o que ele ganha: a comissão de cada
  // serviço (produto não comissiona). Sem comissao_pct (API antiga no meio de
  // um deploy) o card some em vez de mostrar conta errada.
  const soComissao = API.admin.papel() === "barbeiro";
  const faturamento = verValores && !soComissao
    ? ags.reduce((s, a) => s + (Number(a.servico_preco) || 0)
                             + (a.consumos_total_centavos || 0) / 100, 0)
    : null;
  const ganho = verValores && soComissao && ags.every((a) => a.comissao_pct != null)
    ? ags.reduce((s, a) => s + (Number(a.servico_preco) || 0) * a.comissao_pct / 100, 0)
    : null;

  const itens = [];
  itens.push(`<div class="resumo-item">
      <span class="resumo-rotulo">${ehHoje ? "Cortes hoje" : "Cortes no dia"}</span>
      <strong class="resumo-valor">${total}</strong>
    </div>`);

  if (ehHoje) {
    itens.push(`<div class="resumo-item">
        <span class="resumo-rotulo">Ainda faltam</span>
        <strong class="resumo-valor">${restantes}</strong>
      </div>`);
  }

  itens.push(`<div class="resumo-item resumo-proximo">
      <span class="resumo-rotulo">${ehHoje ? "Próximo" : "Primeiro"}</span>
      <strong class="resumo-valor">${
        proximo
          ? `${escapeHTML(proximo.hora)} · ${escapeHTML(proximo.cliente_nome)}`
          : (total ? "acabou por hoje" : "nada marcado")
      }</strong>
    </div>`);

  if (faturamento !== null) {
    itens.push(`<div class="resumo-item">
        <span class="resumo-rotulo">Total do dia</span>
        <strong class="resumo-valor">${formatarMoeda(faturamento)}</strong>
      </div>`);
  }

  if (ganho !== null) {
    itens.push(`<div class="resumo-item">
        <span class="resumo-rotulo">${ehHoje ? "Você ganha hoje" : "Você ganha no dia"}</span>
        <strong class="resumo-valor">${formatarMoeda(ganho)}</strong>
      </div>`);
  }

  return `<div class="resumo-dia">${itens.join("")}</div>`;
}

function renderTimeline(container, data, colunas, ags, almocos, travas) {
  almocos = almocos || [];
  travas = travas || [];
  // Janela do dia (horas): a partir dos agendamentos + almoços, com margem 8h–20h.
  let ini = 8 * 60, fim = 20 * 60;
  ags.forEach((a) => {
    const s = minutosDe(a.hora);
    const e = s + (a.servico_duracao || 30);
    if (s < ini) ini = s;
    if (e > fim) fim = e;
  });
  almocos.forEach((al) => {
    const s = minutosDe(al.hora);
    const e = s + (al.duracao_min || 60);
    if (s < ini) ini = s;
    if (e > fim) fim = e;
  });
  travas.forEach((t) => {
    const s = minutosDe(t.hora);
    const e = s + (t.duracao_min || 30);
    if (s < ini) ini = s;
    if (e > fim) fim = e;
  });
  const Hs = Math.floor(ini / 60), He = Math.ceil(fim / 60);
  const altura = (He - Hs) * ALTURA_HORA;
  const verValores = API.admin.podeVerValores();

  // Agrupa por barbeiro (agendamentos e almoços)
  const porBarbeiro = {};
  const porAlmoco = {};
  colunas.forEach((c) => { porBarbeiro[c.id] = []; porAlmoco[c.id] = []; });
  ags.forEach((a) => { if (porBarbeiro[a.barbeiro_id]) porBarbeiro[a.barbeiro_id].push(a); });
  almocos.forEach((al) => { if (porAlmoco[al.barbeiro_id]) porAlmoco[al.barbeiro_id].push(al); });

  // Trava sem barbeiro é da barbearia inteira: fecha a agenda de todo mundo,
  // então é desenhada na coluna de cada um.
  const porTrava = {};
  colunas.forEach((c) => { porTrava[c.id] = []; });
  travas.forEach((t) => {
    if (t.barbeiro_id == null) colunas.forEach((c) => porTrava[c.id].push(t));
    else if (porTrava[t.barbeiro_id]) porTrava[t.barbeiro_id].push(t);
  });

  // Régua de horas — marcações de 30 em 30 min (a "meia" fica mais discreta).
  let regua = "";
  for (let m = Hs * 60; m <= He * 60; m += 30) {
    const top = (m - Hs * 60) / 60 * ALTURA_HORA;
    const meia = m % 60 !== 0;
    regua += `<div class="agenda-hora${meia ? " meia" : ""}" style="top:${top}px">${minParaHHMM(m)}</div>`;
  }

  // Linha "agora" (só se for hoje e dentro da janela)
  let agora = "";
  if (data === hojeISO()) {
    const now = new Date();
    const nm = now.getHours() * 60 + now.getMinutes();
    if (nm >= Hs * 60 && nm <= He * 60) {
      agora = `<div class="agenda-agora" style="top:${(nm - Hs * 60) / 60 * ALTURA_HORA}px"></div>`;
    }
  }

  const colunasHTML = colunas.map((c, i) => {
    const lista = (porBarbeiro[c.id] || []).map((a) => {
      const s = minutosDe(a.hora);
      const dur = a.servico_duracao || 30;
      return { tipo: "ag", a, s, e: s + dur, dur };
    });
    (porAlmoco[c.id] || []).forEach((al) => {
      const s = minutosDe(al.hora);
      const dur = al.duracao_min || 60;
      lista.push({ tipo: "almoco", al, s, e: s + dur, dur });
    });
    (porTrava[c.id] || []).forEach((tv) => {
      const s = minutosDe(tv.hora);
      const dur = tv.duracao_min || 30;
      lista.push({ tipo: "trava", tv, s, e: s + dur, dur });
    });
    let prevBottom = -Infinity;
    const GAP = 6;
    // Quem se sobrepõe no tempo forma um GRUPO. O primeiro do grupo fica no
    // tamanho normal; os de baixo ficam compactos. Sem isso, cada card empurrava
    // o próximo com a altura cheia e o último acabava desenhado mais de uma hora
    // longe do horário real.
    const ordenados = empilharCards(lista);
    let primeiroDoGrupo = null;
    let fimDoGrupo = -Infinity;
    ordenados.forEach((p) => {
      if (!primeiroDoGrupo || p.s >= fimDoGrupo) {   // não encosta em ninguém: novo grupo
        primeiroDoGrupo = p;
        p.grupo = [p];
        p.compacto = false;
        fimDoGrupo = p.e;
      } else {
        primeiroDoGrupo.grupo.push(p);
        p.compacto = true;
        fimDoGrupo = Math.max(fimDoGrupo, p.e);
      }
    });

    const cards = ordenados.map((p) => {
      const s = p.s;
      const dur = p.dur;
      let top = (s - Hs * 60) / 60 * ALTURA_HORA;
      // 56 é a altura mínima que comporta as 3 linhas do card (hora, cliente,
      // serviço) sem cortar. Antes era 50 e o conteúdo ficava 2px espremido.
      const h = p.compacto ? ALTURA_CARD_COMPACTO
                           : Math.max(dur / 60 * ALTURA_HORA, 56) - 2;
      if (top < prevBottom + GAP) top = prevBottom + GAP;
      prevBottom = top + h;
      const pos = `top:${top}px;height:${h}px;left:3px;right:3px;`;
      const classeCompacta = p.compacto ? " compacto" : "";
      // Selo no primeiro do grupo, avisando que ali tem mais gente no mesmo horário.
      const seloGrupo = (!p.compacto && p.grupo && p.grupo.length > 1)
        ? ` <span class="tag-grupo" title="${p.grupo.length} cortes no mesmo horário">${p.grupo.length} juntos</span>`
        : "";

      // Card de ALMOÇO: cor diferente, sem ações. Só pra o barbeiro visualizar.
      if (p.tipo === "almoco") {
        const al = p.al;
        return `
          <div class="agenda-card agenda-almoco${classeCompacta}" style="${pos}">
            <div class="agenda-card-topo"><span>${escapeHTML(al.hora)}–${minParaHHMM(s + dur)}</span></div>
            <div class="agenda-card-cliente">Almoço</div>
          </div>`;
      }

      // Card de TRAVA: amarelo, sem ações. Mostra o motivo quando o barbeiro
      // escreveu um; senão, o texto padrão.
      if (p.tipo === "trava") {
        const tv = p.tv;
        const titulo = tv.motivo || "Horário bloqueado";
        const geral = tv.barbeiro_id == null
          ? ' <span class="tag-geral">barbearia</span>' : "";
        return `
          <div class="agenda-card agenda-trava${classeCompacta}" style="${pos}">
            <div class="agenda-card-topo"><span>${escapeHTML(tv.hora)}–${minParaHHMM(s + dur)}</span></div>
            <div class="agenda-card-cliente">${escapeHTML(titulo)}${geral}</div>
          </div>`;
      }

      const a = p.a;
      const canc = a.status === "cancelado";
      const valor = (verValores && a.servico_preco != null)
        ? `<span class="agenda-card-valor">${formatarMoeda(a.servico_preco)}</span>` : "";
      const wpp = linkWhatsApp(a);
      const btnWpp = (!canc && wpp)
        ? `<a class="agenda-wpp" href="${wpp}" target="_blank" rel="noopener" title="Enviar lembrete no WhatsApp" onclick="event.stopPropagation()">
             <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M.057 24l1.687-6.163a11.867 11.867 0 01-1.587-5.945C.16 5.335 5.495 0 12.05 0a11.82 11.82 0 018.413 3.488 11.82 11.82 0 013.48 8.414c-.003 6.557-5.338 11.892-11.893 11.892a11.9 11.9 0 01-5.688-1.448L.057 24zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884a9.86 9.86 0 001.51 5.26l-.999 3.648 3.489-.919zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.095 3.2 5.076 4.487.709.306 1.263.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.695.248-1.29.173-1.414z"/></svg>
           </a>`
        : "";
      const btnMenu = canc ? "" : `<button class="agenda-menu" data-menu="${a.id}" title="Ações" onclick="event.stopPropagation()">⋮</button>`;
      const acoes = canc ? "" : `<span class="agenda-acoes">${btnWpp}${btnMenu}</span>`;
      const pgBadge = (verValores && a.forma_pagamento)
        ? `<span class="pg-badge">${PG_ROTULO[a.forma_pagamento] || ""}</span>` : "";
      const prodCent = a.consumos_total_centavos || 0;
      const prodBadge = (verValores && prodCent)
        ? `<span class="prod-badge">+${formatarMoeda(prodCent / 100)}</span>` : "";
      return `
        <div class="agenda-card${canc ? " cancelado" : ""}${classeCompacta}" style="${pos}">
          <div class="agenda-card-topo">
            <span>${escapeHTML(a.hora)}–${minParaHHMM(s + dur)}</span>
            ${acoes}
          </div>
          <div class="agenda-card-cliente">${escapeHTML(a.cliente_nome)}${a.encaixe ? ' <span class="tag-encaixe">encaixe</span>' : ''}${seloGrupo}</div>
          <div class="agenda-card-servico">${escapeHTML(a.servico_nome)}${valor}${pgBadge}${prodBadge}</div>
        </div>`;
    }).join("");
    return `
      <div class="agenda-col${i === 0 ? " selecionada" : ""}" data-col="${c.id}">
        <div class="agenda-col-body" style="height:${altura}px">${agora}${cards}</div>
      </div>`;
  }).join("");

  const heads = colunas.map((c, i) =>
    `<div class="agenda-head${i === 0 ? " selecionada" : ""}" data-col="${c.id}">${escapeHTML(c.nome)}</div>`
  ).join("");

  const seletor = colunas.length > 1 ? `
    <div class="agenda-seletor">
      ${colunas.map((c, i) => `<button class="chip-filtro${i === 0 ? " ativo" : ""}" data-selcol="${c.id}">${escapeHTML(c.nome)}</button>`).join("")}
    </div>` : "";

  container.innerHTML = `
    ${resumoDoDia(data, ags, verValores)}
    ${seletor}
    <div class="agenda">
      <div class="agenda-heads"><div class="agenda-head-spacer"></div>${heads}</div>
      <div class="agenda-corpo-grid">
        <div class="agenda-gutter" style="height:${altura}px">${regua}</div>
        ${colunasHTML}
      </div>
    </div>
  `;

  // Abre a agenda já no horário de agora. Antes ela abria sempre às 08:00 e o
  // barbeiro tinha que rolar até achar onde o dia está. Só vale pra hoje —
  // em outro dia não existe "agora" pra centralizar.
  centralizarAgora(container);

  // Seletor (celular): troca a coluna visível
  container.querySelectorAll("[data-selcol]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.selcol;
      container.querySelectorAll("[data-selcol]").forEach((c) => c.classList.toggle("ativo", c === btn));
      container.querySelectorAll(".agenda-col, .agenda-head").forEach((el) =>
        el.classList.toggle("selecionada", el.dataset.col === id));
    });
  });

  // Menu de ações do card: WhatsApp fica direto no card; o ⋮ abre o resto
  // (informações, forma de pagamento, produtos, remarcar, cancelar).
  const porId = {};
  ags.forEach((a) => { porId[a.id] = a; });
  container.querySelectorAll("[data-menu]").forEach((btn) => {
    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const a = porId[btn.dataset.menu];
      if (a) abrirMenuCard(ev, a, data);
    });
  });
}

/* -------------------- Menu de ações do card (popover) -------------------- */
function fecharMenuCard() {
  const m = document.querySelector(".card-menu");
  if (m) m.remove();
}

function abrirMenuCard(ev, a, dataRef) {
  fecharMenuCard();
  const verVal = API.admin.podeVerValores();
  const dur = a.servico_duracao || 30;
  const fim = minParaHHMM(minutosDe(a.hora) + dur);
  const wpp = linkWhatsApp(a);
  const prodTotal = (a.consumos_total_centavos || 0) / 100;
  const infoVal = (verVal && a.servico_preco != null) ? ` · ${formatarMoeda(a.servico_preco)}` : "";
  const tel = a.cliente_telefone ? `<div class="card-menu-info">${escapeHTML(a.cliente_telefone)}</div>` : "";

  const pop = document.createElement("div");
  pop.className = "card-menu";
  pop.innerHTML = `
    <div class="card-menu-nome">${escapeHTML(a.cliente_nome)}${a.encaixe ? ' <span class="tag-encaixe">encaixe</span>' : ''}</div>
    <div class="card-menu-info">${escapeHTML(a.servico_nome)} · ${escapeHTML(a.hora)}–${fim} (${dur}min)${infoVal}</div>
    ${tel}
    ${verVal ? `
    <div class="card-menu-sec">Pagamento</div>
    <div class="card-menu-pgto">
      ${["dinheiro", "pix", "cartao", "vip"].map((f) =>
        `<button class="pg-chip${a.forma_pagamento === f ? " ativo" : ""}" data-pg="${f}">${PG_ROTULO[f]}</button>`).join("")}
    </div>
    <button class="card-menu-item" data-consumo>Produtos${prodTotal ? ` — ${formatarMoeda(prodTotal)}` : ""}</button>
    ` : ""}
    <div class="card-menu-acoes">
      ${API.admin.ehMaster() ? '<button class="card-menu-item" data-alterar>Alterar</button>' : ''}
      ${wpp ? `<a class="card-menu-item" href="${wpp}" target="_blank" rel="noopener">WhatsApp</a>` : ""}
      ${a.cliente_id ? `<button class="card-menu-item" data-ficha-card="${a.cliente_id}">Ver ficha do cliente</button>` : ""}
      <button class="card-menu-item" data-rep>Remarcar em 7 dias</button>
      <button class="card-menu-item perigo" data-canc>Cancelar agendamento</button>
      ${API.admin.ehMaster() && a.cliente_telefone
        ? `<button class="card-menu-item perigo" data-bloq>Bloquear cliente no site</button>` : ""}
    </div>`;
  document.body.appendChild(pop);

  // Posiciona perto do clique, sem sair da tela.
  const x = Math.min(ev.clientX, window.innerWidth - pop.offsetWidth - 8);
  const y = Math.min(ev.clientY, window.innerHeight - pop.offsetHeight - 8);
  pop.style.left = Math.max(8, x) + "px";
  pop.style.top = Math.max(8, y) + "px";

  pop.querySelectorAll("[data-pg]").forEach((b) => {
    b.addEventListener("click", async () => {
      const forma = a.forma_pagamento === b.dataset.pg ? "" : b.dataset.pg;  // clicar de novo desmarca
      try {
        await API.admin.registrarPagamento(a.id, forma);
        a.forma_pagamento = forma || null;
        pop.querySelectorAll("[data-pg]").forEach((x) => x.classList.toggle("ativo", x.dataset.pg === forma));
      } catch (e) { const m = tratarErro(e); if (m !== null) alert(m); }
    });
  });
  const btnCons = pop.querySelector("[data-consumo]");
  const btnAlterar = pop.querySelector("[data-alterar]");
  if (btnAlterar) btnAlterar.addEventListener("click", () => { fecharMenuCard(); abrirModalAlterar(a); });
  if (btnCons) btnCons.addEventListener("click", () => { fecharMenuCard(); abrirModalConsumo(a); });
  // A ficha é mais útil AQUI do que na aba Clientes: é com o cliente na
  // cadeira que saber "já veio 12 vezes" ou "cancelou 3" muda alguma coisa.
  // E a aba Clientes é só do master, então sem este botão o barbeiro não
  // alcançava a ficha de jeito nenhum.
  const btnFicha = pop.querySelector("[data-ficha-card]");
  if (btnFicha) btnFicha.addEventListener("click", () => {
    fecharMenuCard();
    abrirFichaCliente(btnFicha.dataset.fichaCard);
  });
  pop.querySelector("[data-rep]").addEventListener("click", () => {
    fecharMenuCard();
    abrirModalRepetir(a, addDiasISO(dataRef || hojeISO(), 7));
  });
  // Bloquear: só o master, porque impede a pessoa de marcar com QUALQUER
  // barbeiro — é decisão da casa, não de quem está atendendo. Sem telefone
  // não dá: o bloqueio é por número.
  const btnBloq = pop.querySelector("[data-bloq]");
  if (btnBloq) btnBloq.addEventListener("click", async () => {
    fecharMenuCard();
    const nome = a.cliente_nome || "este cliente";
    if (!confirm(
      `Bloquear ${nome} (${a.cliente_telefone})?

` +
      "Ele deixa de conseguir marcar sozinho pelo site. Você continua " +
      "conseguindo anotar o corte dele pelo Caderninho."
    )) return;
    const motivo = prompt("Motivo (opcional) — aparece na lista de bloqueados:", "") || "";
    try {
      await API.admin.bloquearCliente(a.cliente_telefone, nome, motivo.trim());
      alert(`${nome} foi bloqueado. Para liberar, vá em Gerenciar > Clientes.`);
    } catch (e) { const m = tratarErro(e); if (m !== null) alert(m); }
  });

  pop.querySelector("[data-canc]").addEventListener("click", async () => {
    fecharMenuCard();
    if (!confirm("Cancelar este agendamento? O horário voltará a ficar livre.")) return;
    try { await API.admin.cancelarAgendamento(a.id); recarregarAgenda(); }
    catch (e) { const m = tratarErro(e); if (m !== null) alert(m); }
  });

  // Fecha ao clicar fora (no próximo clique).
  setTimeout(() => document.addEventListener("click", fecharMenuCard, { once: true }), 0);
}

function validarPrecoDuracao(preco, duracao) {
  const valor = String(preco).trim().replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(valor) || !Number.isFinite(Number(valor))) {
    throw new Error("Informe um preço maior ou igual a zero, com até duas casas decimais.");
  }
  const minutos = Number(duracao);
  if (!Number.isInteger(minutos) || minutos < 5 || minutos > 480) {
    throw new Error("A duração deve ser um número inteiro entre 5 e 480 minutos.");
  }
  return { preco: Number(valor), duracao_min: minutos };
}

function abrirModalAlterar(a) {
  if (!API.admin.ehMaster()) return;   // mudar preço é só do dono
  const precoAtual = Number(a.servico_preco);
  const duracaoAtual = Number(a.servico_duracao || 30);
  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.innerHTML = `
    <form class="modal-box" role="dialog" aria-modal="true" aria-labelledby="alterar-titulo">
      <h3 class="modal-titulo" id="alterar-titulo">Alterar agendamento</h3>
      <p>${escapeHTML(a.cliente_nome)} · ${escapeHTML(a.servico_nome)}</p>
      <p class="alterar-explicacao">O preço vale apenas para este agendamento. Alterar somente a duração mantém o preço do serviço.</p>
      <div class="modal-linha">
        <label class="modal-campo">Preço (R$)
          <input class="campo-input" name="preco" type="text" inputmode="decimal" required value="${precoAtual.toFixed(2).replace('.', ',')}">
        </label>
        <label class="modal-campo">Duração (minutos)
          <input class="campo-input" name="duracao" type="number" min="5" max="480" step="1" required value="${duracaoAtual}">
        </label>
      </div>
      <p class="login-erro" role="alert"></p>
      <div class="modal-acoes">
        <button class="btn-mini" type="button" data-fechar>Fechar</button>
        <button class="btn btn-primario" type="submit">Salvar</button>
      </div>
    </form>`;
  document.body.appendChild(overlay);
  const form = overlay.querySelector("form");
  const btn = form.querySelector('[type="submit"]');
  const fechar = () => { if (!btn.disabled) overlay.remove(); };
  overlay.querySelector('[data-fechar]').addEventListener("click", fechar);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) fechar(); });
  overlay.addEventListener("keydown", (e) => { if (e.key === "Escape") fechar(); });
  form.elements.preco.focus();
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (btn.disabled) return;
    const erro = form.querySelector('[role="alert"]');
    erro.textContent = "";
    try {
      const valores = validarPrecoDuracao(form.elements.preco.value, form.elements.duracao.value);
      const campos = {};
      if (Math.round(valores.preco * 100) !== Math.round(precoAtual * 100)) campos.preco = valores.preco;
      if (valores.duracao_min !== duracaoAtual) campos.duracao_min = valores.duracao_min;
      if (!Object.keys(campos).length) { fechar(); return; }
      btn.disabled = true;
      await API.admin.alterarAgendamento(a.id, campos);
      overlay.remove();
      recarregarAgenda();
    } catch (err) {
      const m = tratarErro(err);
      if (m !== null) erro.textContent = m;
    } finally { btn.disabled = false; }
  });
}

// Modal de produtos (consumo) de um atendimento: lista + adicionar + remover.
// Cache do catálogo de adicionais (não muda no meio da sessão).
let _produtosCache = null;
async function carregarProdutosCache() {
  if (!_produtosCache) _produtosCache = await API.admin.listarProdutos();
  return _produtosCache;
}

// Modal de adicionais: catálogo com − / + por item, total ao vivo, salva o conjunto.
async function abrirModalConsumo(a) {
  let produtos = [];
  const atuais = {};   // produto_id -> quantidade já lançada
  try {
    produtos = await carregarProdutosCache();
    const cons = await API.admin.listarConsumos(a.id);
    cons.forEach((c) => { if (c.produto_id) atuais[c.produto_id] = c.quantidade; });
  } catch (e) { const m = tratarErro(e); if (m !== null) { alert(m); return; } }

  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.innerHTML = `
    <div class="modal-box" role="dialog" aria-modal="true">
      <h3 class="modal-titulo">Adicionais — ${escapeHTML(a.cliente_nome)}</h3>
      <div class="prod-catalogo">
        ${produtos.map((p) => `
          <div class="prod-row" data-pid="${p.id}" data-preco="${p.preco_centavos}">
            <div class="prod-info">
              <span class="prod-nome">${escapeHTML(p.nome)}</span>
              <span class="prod-preco">${formatarMoeda(p.preco_centavos / 100)}</span>
            </div>
            <div class="prod-stepper">
              <button class="prod-menos" type="button" aria-label="menos">−</button>
              <span class="prod-qtd">${atuais[p.id] || 0}</span>
              <button class="prod-mais" type="button" aria-label="mais">+</button>
            </div>
          </div>`).join("")}
      </div>
      <div class="prod-total">Total: <strong id="prod-total-val">R$ 0,00</strong></div>
      <p class="login-erro" id="consumo-erro"></p>
      <div class="modal-acoes">
        <button class="btn-mini" id="consumo-fechar">Fechar</button>
        <button class="btn btn-primario" id="consumo-salvar">Salvar</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const fechar = () => overlay.remove();
  overlay.addEventListener("click", (e) => { if (e.target === overlay) fechar(); });
  overlay.querySelector("#consumo-fechar").addEventListener("click", fechar);

  const recalc = () => {
    let tot = 0;
    overlay.querySelectorAll(".prod-row").forEach((row) => {
      const q = parseInt(row.querySelector(".prod-qtd").textContent, 10) || 0;
      tot += q * parseInt(row.dataset.preco, 10);
    });
    overlay.querySelector("#prod-total-val").textContent = formatarMoeda(tot / 100);
  };
  recalc();

  overlay.querySelectorAll(".prod-row").forEach((row) => {
    const qEl = row.querySelector(".prod-qtd");
    const set = (n) => { qEl.textContent = Math.max(0, n); recalc(); };
    row.querySelector(".prod-mais").addEventListener("click", () => set((parseInt(qEl.textContent, 10) || 0) + 1));
    row.querySelector(".prod-menos").addEventListener("click", () => set((parseInt(qEl.textContent, 10) || 0) - 1));
  });

  overlay.querySelector("#consumo-salvar").addEventListener("click", async () => {
    const itens = [];
    overlay.querySelectorAll(".prod-row").forEach((row) => {
      const q = parseInt(row.querySelector(".prod-qtd").textContent, 10) || 0;
      if (q > 0) itens.push({ produto_id: Number(row.dataset.pid), quantidade: q });
    });
    const btn = overlay.querySelector("#consumo-salvar");
    btn.disabled = true;
    try {
      await API.admin.salvarConsumos(a.id, itens);
      fechar();
      recarregarAgenda();   // atualiza o badge do card
    } catch (e) {
      const m = tratarErro(e);
      if (m !== null) { overlay.querySelector("#consumo-erro").textContent = m; btn.disabled = false; }
    }
  });
}

// Catálogo consultado pela data do atendimento.
async function carregarServicosParaData(data = hojeISO()) {
  // Não reutiliza preços entre datas ou entre reajustes feitos por outro usuário.
  return API.listarServicos(data);
}

// Abre uma telinha pra repetir o agendamento podendo ajustar dia, hora e serviço
// antes de confirmar (padrão: mesmo serviço, +7 dias, mesma hora).
async function abrirModalRepetir(a, dataPadrao) {
  let servicos = [];
  try { servicos = await carregarServicosParaData(dataPadrao); }
  catch (e) { const m = tratarErro(e); if (m !== null) alert(m); return; }
  const opts = servicos.map((s) =>
    `<option value="${s.id}"${Number(s.id) === Number(a.servico_id) ? " selected" : ""}>${escapeHTML(s.nome)} — ${formatarMoeda(s.preco)}</option>`
  ).join("");

  const overlay = document.createElement("div");
  overlay.className = "modal-overlay";
  overlay.innerHTML = `
    <div class="modal-box" role="dialog" aria-modal="true">
      <h3 class="modal-titulo">Repetir agendamento</h3>
      <p class="modal-cliente">Cliente: <strong>${escapeHTML(a.cliente_nome)}</strong></p>
      <label class="campo-label" for="rep-servico">Serviço</label>
      <select id="rep-servico" class="campo-input">${opts}</select>
      <div class="modal-linha">
        <div class="modal-campo">
          <label class="campo-label" for="rep-data">Data</label>
          <input type="date" id="rep-data" class="campo-input" value="${dataPadrao}" />
        </div>
        <div class="modal-campo">
          <label class="campo-label" for="rep-hora">Hora</label>
          <input type="time" id="rep-hora" class="campo-input" value="${escapeHTML(a.hora.slice(0, 5))}" />
        </div>
      </div>
      <p class="login-erro" id="rep-erro"></p>
      <div class="modal-acoes">
        <button class="btn-mini" id="rep-cancelar">Cancelar</button>
        <button class="btn btn-primario" id="rep-confirmar">Confirmar</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const fechar = () => overlay.remove();
  overlay.addEventListener("click", (e) => { if (e.target === overlay) fechar(); });
  overlay.querySelector("#rep-cancelar").addEventListener("click", fechar);

  let versaoData = 0;
  overlay.querySelector('#rep-data').addEventListener('change', async () => {
    const versao = ++versaoData;
    const btn = overlay.querySelector('#rep-confirmar');
    const select = overlay.querySelector('#rep-servico');
    const selecionado = select.value;
    btn.disabled = true;
    select.disabled = true;
    overlay.querySelector('#rep-erro').textContent = '';
    try {
      const novaData = overlay.querySelector('#rep-data').value;
      if (!novaData) throw new Error('Escolha uma data.');
      const lista = await carregarServicosParaData(novaData);
      if (versao !== versaoData || !overlay.isConnected) return;
      select.innerHTML = lista.map(s => `<option value="${s.id}"${String(s.id) === selecionado ? ' selected' : ''}>${escapeHTML(s.nome)} — ${formatarMoeda(s.preco)}</option>`).join('');
      select.disabled = false;
      btn.disabled = !lista.length;
    } catch (e) {
      if (versao === versaoData) overlay.querySelector('#rep-erro').textContent = tratarErro(e) || '';
    }
  });

  overlay.querySelector("#rep-confirmar").addEventListener("click", async () => {
    const servico_id = overlay.querySelector("#rep-servico").value;
    const dataNova = overlay.querySelector("#rep-data").value;
    const horaNova = overlay.querySelector("#rep-hora").value;
    const erroEl = overlay.querySelector("#rep-erro");
    erroEl.textContent = "";
    if (!dataNova || !horaNova) { erroEl.textContent = "Escolha a data e a hora."; return; }

    const btn = overlay.querySelector("#rep-confirmar");
    btn.disabled = true; btn.textContent = "...";
    try {
      await API.admin.criarAgendamento({
        nome_cliente: a.cliente_nome,
        telefone: a.cliente_telefone || "",
        servico_id,
        barbeiro_id: a.barbeiro_id,
        data: dataNova,
        hora: horaNova
      });
      fechar();
      // Navega pro dia do novo agendamento pra dar feedback visual de que caiu.
      dataAgenda = dataNova;
      const inputDia = document.getElementById("ag-dia");
      if (inputDia) inputDia.value = dataNova;
      recarregarAgenda();
    } catch (erro) {
      const msg = tratarErro(erro);
      if (msg !== null) { erroEl.textContent = msg; btn.disabled = false; btn.textContent = "Confirmar"; }
    }
  });
}

/* =====================================================
   SEÇÃO: BARBEIROS
   Inativar (folga/imprevisto) e reativar.
   ===================================================== */
/* =====================================================
   SEÇÃO: EXPEDIENTE (só master)
   Ajusta o horário (início/fim) de cada barbeiro num dia específico.
   Afeta os horários que o cliente vê pra marcar naquele barbeiro/dia.
   ===================================================== */
async function renderExpediente() {
  const data = dataExpediente || hojeISO();
  elConteudo.innerHTML = `
    <h2 class="secao-titulo">Expediente</h2>
    <p class="secao-subtitulo">Horário dos barbeiros, dias de fila e dias com horário especial</p>

    <div class="bloco">
      <h3 class="exp-cartao-titulo">Horário dos barbeiros</h3>
      <p class="exp-cartao-sub">Escolha o dia e ajuste quem chega mais tarde, sai mais cedo ou folga.</p>
      <div class="agenda-nav">
        <button class="btn-mini nav-seta" id="exp-ant" aria-label="Dia anterior">‹</button>
        <input type="date" id="exp-data" class="campo-input" value="${data}" />
        <button class="btn-mini nav-seta" id="exp-prox" aria-label="Próximo dia">›</button>
        <button class="btn-mini nav-btn" id="exp-hoje">Hoje</button>
        <button class="btn-mini nav-btn" id="exp-amanha">Amanhã</button>
      </div>
      <div id="exp-corpo">${carregando()}</div>
    </div>
    <div id="exp-dias-fila"></div>
    <div id="exp-dias-especiais"></div>
  `;
  if (API.admin.ehMaster()) {
    renderDiasDeFila(document.getElementById("exp-dias-fila"));
    renderDiasEspeciais(document.getElementById("exp-dias-especiais"));
  }
  const input = document.getElementById("exp-data");
  input.addEventListener("change", () => { dataExpediente = input.value; renderExpediente(); });
  document.getElementById("exp-ant").addEventListener("click", () => { dataExpediente = addDiasISO(input.value, -1); renderExpediente(); });
  document.getElementById("exp-prox").addEventListener("click", () => { dataExpediente = addDiasISO(input.value, 1); renderExpediente(); });
  document.getElementById("exp-hoje").addEventListener("click", () => { dataExpediente = hojeISO(); renderExpediente(); });
  document.getElementById("exp-amanha").addEventListener("click", () => { dataExpediente = addDiasISO(hojeISO(), 1); renderExpediente(); });

  carregarExpedientes(data);
}

/* Dias com horário especial (só o dono): abre um domingo ou muda o horário de
   um dia, pra todos os barbeiros. Nesses dias não tem fila. "Editar" joga o dia
   no formulário; se a data mudar, salva a nova e tira a antiga. */
function renderDiasEspeciais(container) {
  container.innerHTML = `
    <div class="bloco dias-especiais">
      <h3 class="exp-cartao-titulo">Dias com horário especial</h3>
      <p class="exp-cartao-sub">Abra um domingo ou mude o horário de um dia. Vale para todos os barbeiros (quem não for, marque folga no dia). Nesses dias não tem fila.</p>
      <div class="exp-dias-lista dias-esp-lista"></div>
      <div class="exp-form">
        <label class="exp-campo-data">Dia
          <input type="date" id="esp-data" class="campo-input" min="${hojeISO()}" />
        </label>
        <label>Abre
          <input type="time" id="esp-inicio" class="campo-input" value="09:00" />
        </label>
        <label>Fecha
          <input type="time" id="esp-fim" class="campo-input" value="14:00" />
        </label>
        <div class="exp-form-botoes">
          <button class="btn-mini exp-btn-principal" id="esp-salvar">Adicionar dia</button>
          <button class="btn-mini" id="esp-cancelar" hidden>Cancelar</button>
        </div>
      </div>
      <p class="exp-msg erro dias-esp-erro" role="alert"></p>
      <p class="exp-msg ok dias-esp-ok" role="status"></p>
    </div>`;

  const lista = container.querySelector(".dias-esp-lista");
  const erro = container.querySelector(".dias-esp-erro");
  const ok = container.querySelector(".dias-esp-ok");
  const campoData = container.querySelector("#esp-data");
  const campoInicio = container.querySelector("#esp-inicio");
  const campoFim = container.querySelector("#esp-fim");
  const salvar = container.querySelector("#esp-salvar");
  const cancelar = container.querySelector("#esp-cancelar");
  let editando = null;   // data do dia que está no formulário pra editar

  function limparForm() {
    editando = null;
    lista.querySelectorAll(".editando").forEach((i) => i.classList.remove("editando"));
    campoData.value = "";
    campoInicio.value = "09:00";
    campoFim.value = "14:00";
    salvar.textContent = "Adicionar dia";
    cancelar.hidden = true;
  }

  // O dia aberto (ou fechado) muda o quadro de barbeiros lá em cima.
  function atualizarExpediente() {
    const dia = document.getElementById("exp-data");
    if (dia) carregarExpedientes(dia.value);
  }

  async function carregar() {
    try {
      const dias = await API.admin.diasEspeciais.listar();
      lista.innerHTML = dias.length ? dias.map((d) => `
        <div class="exp-dia dias-esp-item${d.data === editando ? " editando" : ""}"
             data-data="${d.data}" data-inicio="${d.inicio}" data-fim="${d.fim}">
          <div class="exp-dia-info">
            <span class="exp-dia-data">${NOMES_DIA[diaDaSemana(d.data)].slice(0, 3)} ${ddmmDe(d.data)}</span>
            <span class="exp-dia-horas">${d.inicio} às ${d.fim}</span>
          </div>
          <div class="exp-dia-acoes">
            <button class="btn-mini dias-esp-editar">Editar</button>
            <button class="btn-mini dias-esp-remover">Remover</button>
          </div>
        </div>`).join("")
        : `<p class="exp-vazio">Nenhum dia especial cadastrado.</p>`;
    } catch (e) {
      lista.innerHTML = "";
      erro.textContent = e.message || "Não foi possível carregar os dias especiais.";
    }
  }

  lista.addEventListener("click", async (ev) => {
    const item = ev.target.closest(".dias-esp-item");
    if (!item) return;
    erro.textContent = "";
    ok.textContent = "";
    if (ev.target.closest(".dias-esp-editar")) {
      editando = item.dataset.data;
      lista.querySelectorAll(".dias-esp-item").forEach((i) => i.classList.toggle("editando", i === item));
      campoData.value = item.dataset.data;
      campoInicio.value = item.dataset.inicio;
      campoFim.value = item.dataset.fim;
      salvar.textContent = "Salvar alteração";
      cancelar.hidden = false;
      campoInicio.focus();
      return;
    }
    const botao = ev.target.closest(".dias-esp-remover");
    if (!botao) return;
    // Remover pede confirmação na própria página: o painel não usa confirm().
    if (botao.dataset.confirmar !== "1") {
      botao.dataset.confirmar = "1";
      botao.textContent = "Confirmar";
      return;
    }
    botao.disabled = true;
    try {
      const r = await API.admin.diasEspeciais.apagar(item.dataset.data);
      ok.textContent = r.mensagem;
      if (editando === item.dataset.data) limparForm();
      carregar();
      atualizarExpediente();
    } catch (e) {
      botao.disabled = false;
      erro.textContent = e.message || "Não foi possível remover.";
    }
  });

  cancelar.addEventListener("click", () => { limparForm(); erro.textContent = ""; });

  salvar.addEventListener("click", async () => {
    const data = campoData.value, inicio = campoInicio.value, fim = campoFim.value;
    erro.textContent = "";
    ok.textContent = "";
    if (!data) { erro.textContent = "Escolha o dia."; return; }
    if (!inicio || !fim) { erro.textContent = "Preencha a hora de abrir e de fechar."; return; }
    if (fim <= inicio) { erro.textContent = "A hora de abrir tem que ser antes da de fechar."; return; }
    salvar.disabled = true;
    try {
      const r = await API.admin.diasEspeciais.salvar(data, inicio, fim);
      // Mudou a data na edição: o dia antigo sai da lista.
      if (editando && editando !== data) await API.admin.diasEspeciais.apagar(editando);
      ok.textContent = r.mensagem;
      limparForm();
      carregar();
      atualizarExpediente();
    } catch (e) {
      erro.textContent = e.message || "Não foi possível salvar.";
    } finally {
      salvar.disabled = false;
    }
  });

  carregar();
}

async function carregarExpedientes(data) {
  const corpo = document.getElementById("exp-corpo");
  if (!corpo) return;
  corpo.innerHTML = carregando();
  try {
    const r = await API.admin.listarExpedientes(data);
    if (r.fechado) { corpo.innerHTML = vazio("A barbearia não abre nesse dia."); return; }
    if (!r.barbeiros || !r.barbeiros.length) { corpo.innerHTML = vazio("Nenhum barbeiro ativo."); return; }
    corpo.innerHTML = `
      <p class="exp-padrao">Horário padrão do dia: <strong>${r.padrao.inicio} às ${r.padrao.fim}</strong></p>
      <div class="exp-lista">
        ${r.barbeiros.map((b) => `
          <div class="exp-item${b.folga ? " folga" : ""}" data-barb="${b.barbeiro_id}">
            <div class="exp-nome">
              ${escapeHTML(b.barbeiro_nome)}
              ${b.folga
                ? '<span class="tag-folga">FOLGA</span>'
                : (b.personalizado ? '<span class="tag-encaixe">ajustado</span>' : '')}
            </div>
            <div class="exp-horas">
              <input type="time" class="campo-input exp-ini" value="${b.inicio}" />
              <span>até</span>
              <input type="time" class="campo-input exp-fim" value="${b.fim}" />
            </div>
            <div class="exp-acoes">
              <button class="btn-mini exp-salvar">Salvar</button>
              <button class="btn-mini exp-folga"${b.folga ? " hidden" : ""}>Folga</button>
              <button class="btn-mini exp-normal"${b.personalizado ? "" : " hidden"}>Normal</button>
            </div>
            <p class="login-erro exp-erro" style="margin:6px 0 0;"></p>
          </div>`).join("")}
      </div>
    `;
    corpo.querySelectorAll(".exp-item").forEach((item) => {
      const barb = item.dataset.barb;
      const erroEl = item.querySelector(".exp-erro");
      item.querySelector(".exp-salvar").addEventListener("click", async () => {
        erroEl.textContent = "";
        const ini = item.querySelector(".exp-ini").value;
        const fim = item.querySelector(".exp-fim").value;
        if (!ini || !fim) { erroEl.textContent = "Preencha início e fim."; return; }
        try { await API.admin.definirExpediente(barb, data, ini, fim); carregarExpedientes(data); }
        catch (e) { const m = tratarErro(e); if (m !== null) erroEl.textContent = m; }
      });
      item.querySelector(".exp-folga").addEventListener("click", async () => {
        erroEl.textContent = "";
        const nome = item.querySelector(".exp-nome").textContent.trim();
        if (!confirm(`Marcar folga de ${nome} em ${formatarDataBR(data)}? O dia fica sem horários.`)) return;
        try { await API.admin.marcarFolga(barb, data); carregarExpedientes(data); }
        catch (e) { const m = tratarErro(e); if (m !== null) erroEl.textContent = m; }
      });
      item.querySelector(".exp-normal").addEventListener("click", async () => {
        erroEl.textContent = "";
        try { await API.admin.removerExpediente(barb, data); carregarExpedientes(data); }
        catch (e) { const m = tratarErro(e); if (m !== null) erroEl.textContent = m; }
      });
    });
  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) corpo.innerHTML = `<div class="painel-erro">${escapeHTML(msg)}</div>`;
  }
}

async function renderBarbeiros() {
  elConteudo.innerHTML = `
    <h2 class="secao-titulo">Barbeiros</h2>
    <p class="secao-subtitulo">Inative um barbeiro em folga/imprevisto — ele some do site sem perder o histórico</p>
    <div id="lista-barbeiros">${carregando()}</div>

    <div class="bloco" style="margin-top:20px;">
      <h3 class="bloco-titulo">Acessos e senhas</h3>
      <p class="secao-subtitulo" style="margin-top:0;">Troque a senha de qualquer login do painel (master, salão e barbeiros).</p>
      <div id="lista-acessos">${carregando()}</div>
    </div>
  `;
  carregarListaBarbeiros();
  carregarAcessos();
}

// Lista os logins do painel com botão de trocar senha (master-only).
async function carregarAcessos() {
  const alvo = document.getElementById("lista-acessos");
  if (!alvo) return;
  alvo.innerHTML = carregando();
  const ROTULO_PAPEL = { master: "Dono (master)", salao: "Salão (tablet)", barbeiro: "Barbeiro" };
  try {
    const acessos = await API.admin.listarAcessos();
    if (!acessos.length) { alvo.innerHTML = vazio("Nenhum login cadastrado."); return; }
    alvo.innerHTML = `
      <table class="tabela">
        <thead><tr><th>Usuário</th><th>Tipo</th><th>Barbeiro</th><th>Senha</th></tr></thead>
        <tbody>
          ${acessos.map((a) => `
            <tr>
              <td data-rotulo="Usuário">${escapeHTML(a.usuario)}</td>
              <td data-rotulo="Tipo">${escapeHTML(ROTULO_PAPEL[a.papel] || a.papel)}</td>
              <td data-rotulo="Barbeiro">${escapeHTML(a.barbeiro_nome || "—")}</td>
              <td data-rotulo="Senha"><button class="btn-mini" data-senha="${escapeHTML(a.usuario)}">Trocar senha</button></td>
            </tr>`).join("")}
        </tbody>
      </table>
    `;
    alvo.querySelectorAll("[data-senha]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const usuario = btn.dataset.senha;
        const nova = prompt(`Nova senha para "${usuario}" (mínimo 4 caracteres):`);
        if (!nova) return;
        if (nova.trim().length < 4) { alert("A senha deve ter pelo menos 4 caracteres."); return; }
        btn.disabled = true;
        try {
          await API.admin.trocarSenha(usuario, nova.trim());
          alert(`Senha de "${usuario}" atualizada.`);
        } catch (erro) {
          const msg = tratarErro(erro);
          if (msg !== null) alert(msg);
        } finally {
          btn.disabled = false;
        }
      });
    });
  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) alvo.innerHTML = `<div class="painel-erro">${escapeHTML(msg)}</div>`;
  }
}

async function carregarListaBarbeiros() {
  const lista = document.getElementById("lista-barbeiros");
  if (!lista) return;
  lista.innerHTML = carregando();

  try {
    const barbeiros = await API.admin.listarBarbeiros();
    if (!barbeiros.length) {
      lista.innerHTML = vazio("Nenhum barbeiro cadastrado.");
      return;
    }

    lista.innerHTML = `
      <div class="tabela-wrap">
        <table class="tabela">
          <thead>
            <tr><th>Barbeiro</th><th>Status</th><th>Login</th><th>Comissão</th><th></th></tr>
          </thead>
          <tbody>
            ${barbeiros.map((b) => `
              <tr>
                <td data-label="Barbeiro"><strong>${escapeHTML(b.nome)}</strong></td>
                <td data-label="Status"><span class="badge ${b.ativo ? "ativo" : "inativo"}">${b.ativo ? "Ativo" : "Inativo"}</span></td>
                <td data-label="Login">${b.login_usuario ? escapeHTML(b.login_usuario) : "<span class=\"badge inativo\">sem login</span>"}</td>
                <td data-label="Comissão">
                  <span class="comissao-valor">${b.comissao_pct}%</span>
                  <button class="btn-mini comissao-editar" data-comissao="${b.id}"
                          data-pct="${b.comissao_pct}" data-nome="${escapeHTML(b.nome)}">editar</button>
                </td>
                <td class="td-acao">
                  <button class="btn-mini" data-login="${b.id}" data-usuario="${escapeHTML(b.login_usuario || "")}">
                    ${b.login_usuario ? "Editar login" : "Criar login"}
                  </button>
                  <button class="btn-mini ${b.ativo ? "perigo" : ""}"
                          data-barbeiro="${b.id}" data-ativo="${b.ativo}">
                    ${b.ativo ? "Inativar" : "Reativar"}
                  </button>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;

    // Comissão editável: antes só mudava no código + deploy.
    lista.querySelectorAll("[data-comissao]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const atual = btn.dataset.pct;
        const nome = btn.dataset.nome;
        const resposta = prompt(
          `Quanto do valor do corte fica com ${nome}? (0 a 100)

` +
          `O restante fica com a barbearia. Ex: 60 = barbeiro 60%, barbearia 40%.
` +
          `Para o dono, use 0 — o corte dele não vira repasse.`, atual);
        if (resposta === null) return;
        const pct = parseInt(resposta.trim(), 10);
        if (isNaN(pct) || pct < 0 || pct > 100) { alert("Informe um número de 0 a 100."); return; }
        try {
          await API.admin.atualizarComissao(btn.dataset.comissao, pct);
          carregarListaBarbeiros();
        } catch (e) { const m = tratarErro(e); if (m !== null) alert(m); }
      });
    });

    lista.querySelectorAll("[data-barbeiro]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const estaAtivo = btn.dataset.ativo === "1";
        if (estaAtivo && !confirm("Inativar este barbeiro? Ele deixará de aparecer no site para novos agendamentos.")) return;
        btn.disabled = true;
        btn.textContent = "...";
        try {
          await API.admin.definirBarbeiroAtivo(btn.dataset.barbeiro, !estaAtivo);
          carregarListaBarbeiros();
        } catch (erro) {
          const msg = tratarErro(erro);
          if (msg !== null) { btn.disabled = false; alert(msg); carregarListaBarbeiros(); }
        }
      });
    });

    // Criar/editar login do barbeiro (master)
    lista.querySelectorAll("[data-login]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.login;
        const atual = btn.dataset.usuario || "";
        const usuario = prompt("Usuário de login do barbeiro:", atual);
        if (usuario === null || !usuario.trim()) return;
        const senha = prompt(atual
          ? "Nova senha (deixe em branco para manter a atual):"
          : "Senha do barbeiro:");
        if (senha === null) return; // cancelou
        try {
          await API.admin.definirLoginBarbeiro(id, usuario.trim(), senha);
          alert("Login salvo com sucesso.");
          carregarListaBarbeiros();
        } catch (erro) {
          const msg = tratarErro(erro);
          if (msg !== null) alert(msg);
        }
      });
    });

  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) lista.innerHTML = `<div class="painel-erro">${escapeHTML(msg)}</div>`;
  }
}

/* =====================================================
   SEÇÃO: CLIENTES BLOQUEADOS (só master)

   Impede a pessoa de marcar SOZINHA pelo site. O barbeiro continua
   podendo encaixar pelo Caderninho: se o cliente está na cadeira e o
   barbeiro decidiu atender, o sistema não manda nele.
   ===================================================== */
async function renderClientesBloqueados() {
  elConteudo.innerHTML = `
    <h2 class="secao-titulo">Clientes</h2>
    <p class="secao-subtitulo">Quem está sumido e quem não pode marcar pelo site</p>

    <div class="bloco">
      <h3 class="bloco-titulo">Está na hora de voltar</h3>
      <p class="secao-subtitulo" style="margin-top:0;">
        Clientes de casa parados há mais tempo do que costumam ficar. Toque pra ver a ficha.
      </p>
      <div id="lista-retorno">${carregando("Procurando...")}</div>
    </div>

    <h2 class="secao-titulo" style="margin-top:28px;">Clientes bloqueados</h2>
    <p class="secao-subtitulo">Quem está aqui não consegue marcar sozinho pelo site</p>

    <div class="bloco">
      <h3 class="bloco-titulo">Bloquear um cliente</h3>
      <div class="form-linha" style="align-items:flex-end;">
        <div class="form-grupo" style="flex:1;min-width:150px;">
          <label class="campo-label" for="blo-telefone">Telefone</label>
          <input type="tel" id="blo-telefone" class="campo-input" placeholder="(11) 99999-9999" />
        </div>
        <div class="form-grupo" style="flex:1;min-width:130px;">
          <label class="campo-label" for="blo-nome">Nome (opcional)</label>
          <input type="text" id="blo-nome" class="campo-input" placeholder="Nome" />
        </div>
        <div class="form-grupo" style="flex:1;min-width:150px;">
          <label class="campo-label" for="blo-motivo">Motivo (opcional)</label>
          <input type="text" id="blo-motivo" class="campo-input" placeholder="Ex: faltou 3 vezes" />
        </div>
        <button class="btn-mini" id="blo-add">Bloquear</button>
      </div>
      <p class="login-erro" id="blo-erro" style="margin-top:8px;"></p>
      <p class="secao-subtitulo" style="margin:8px 0 0;">
        O bloqueio vale só pro site. Você continua conseguindo anotar o corte
        dessa pessoa pelo Caderninho.
      </p>
    </div>

    <div class="bloco">
      <h3 class="bloco-titulo">Bloqueados</h3>
      <div id="blo-lista">${carregando()}</div>
    </div>
  `;

  document.getElementById("blo-add").addEventListener("click", adicionarBloqueioCliente);
  carregarListaRetorno();
  carregarClientesBloqueados();
}

async function carregarClientesBloqueados() {
  const alvo = document.getElementById("blo-lista");
  if (!alvo) return;
  try {
    const lista = await API.admin.listarClientesBloqueados();
    if (!lista.length) {
      alvo.innerHTML = vazio("Ninguém bloqueado.");
      return;
    }
    alvo.innerHTML = `
      <table class="tabela">
        <thead><tr><th>Telefone</th><th>Nome</th><th>Motivo</th><th></th></tr></thead>
        <tbody>
          ${lista.map((c) => `
            <tr>
              <td data-rotulo="Telefone">${escapeHTML(c.telefone)}</td>
              <td data-rotulo="Nome">${escapeHTML(c.nome || "—")}</td>
              <td data-rotulo="Motivo">${escapeHTML(c.motivo || "—")}</td>
              <td data-rotulo=""><button class="btn-mini" data-desbloquear="${c.id}">Desbloquear</button></td>
            </tr>`).join("")}
        </tbody>
      </table>
    `;
    alvo.querySelectorAll("[data-desbloquear]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Desbloquear? A pessoa volta a marcar pelo site.")) return;
        try {
          await API.admin.desbloquearCliente(btn.dataset.desbloquear);
          carregarClientesBloqueados();
        } catch (e) { const m = tratarErro(e); if (m !== null) alert(m); }
      });
    });
  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) alvo.innerHTML = `<div class="painel-erro">${escapeHTML(msg)}</div>`;
  }
}

async function adicionarBloqueioCliente() {
  const erro = document.getElementById("blo-erro");
  const telefone = document.getElementById("blo-telefone").value.trim();
  erro.textContent = "";
  if (!telefone) { erro.textContent = "Informe o telefone."; return; }
  try {
    await API.admin.bloquearCliente(
      telefone,
      document.getElementById("blo-nome").value.trim(),
      document.getElementById("blo-motivo").value.trim()
    );
    document.getElementById("blo-telefone").value = "";
    document.getElementById("blo-nome").value = "";
    document.getElementById("blo-motivo").value = "";
    carregarClientesBloqueados();
  } catch (e) {
    const m = tratarErro(e);
    if (m !== null) erro.textContent = m;
  }
}


/* =====================================================
   SEÇÃO: PREÇOS (só master)
   Serviços e adicionais editáveis pelo dono — sem depender de
   programador nem de deploy pra mudar um valor.
   ===================================================== */
async function renderPrecos() {
  elConteudo.innerHTML = `
    <h2 class="secao-titulo">Preços</h2>
    <p class="secao-subtitulo">Serviços: escolha a data do reajuste. Atendimentos passados e preços manuais são preservados. Adicionais: alterações valem para novos lançamentos.</p>

    <div class="bloco">
      <h3 class="bloco-titulo">Serviços</h3>
      <div id="precos-servicos">${carregando()}</div>
    </div>

    <div class="bloco">
      <h3 class="bloco-titulo">Adicionais</h3>
      <p class="secao-subtitulo" style="margin-top:0;">Bebidas e produtos vendidos no balcão.</p>
      <div id="precos-produtos">${carregando()}</div>
    </div>
  `;
  carregarPrecosServicos();
  carregarPrecosProdutos();
}

// Uma linha editável: rótulo + campos + botão salvar, com aviso no próprio item.
function linhaPreco(id, nome, campos) {
  return `
    <div class="preco-item" data-id="${id}">
      <div class="preco-nome">${escapeHTML(nome)}</div>
      <div class="preco-campos">${campos}</div>
      <button class="btn-mini preco-salvar">Salvar</button>
      <p class="preco-aviso"></p>
    </div>`;
}

function avisar(item, texto, erro) {
  const el = item.querySelector(".preco-aviso");
  el.textContent = texto;
  el.classList.toggle("erro", !!erro);
  if (!erro) setTimeout(() => { el.textContent = ""; }, 2500);
}

async function carregarPrecosServicos() {
  const alvo = document.getElementById("precos-servicos");
  if (!alvo) return;
  try {
    const [servicos, vigencias] = await Promise.all([
      API.listarServicos(), API.admin.listarVigencias()
    ]);
    const hoje = hojeISO();
    alvo.innerHTML = servicos
      .sort((a, b) => a.nome.localeCompare(b.nome))
      .map((s) => linhaPreco(s.id, s.nome, `
        <label class="preco-campo">R$
          <input type="text" inputmode="decimal" class="campo-input preco-valor"
                 value="${Number(s.preco).toFixed(2).replace(".", ",")}" />
        </label>
        <label class="preco-campo">
          <input type="number" min="5" max="480" step="1" class="campo-input preco-duracao"
                 value="${s.duracao_min}" /> min
        </label>
        <label class="preco-campo">Válido a partir de
          <input type="date" class="campo-input preco-vigencia" required min="${hoje}" value="${hoje}">
        </label>
        <div class="preco-programados">
          ${vigencias.filter((v) => Number(v.servico_id) === Number(s.id) && v.inicio > hoje)
            .sort((a, b) => a.inicio.localeCompare(b.inicio))
            .map((v) => `<div>Programado para ${escapeHTML(v.inicio.split('-').reverse().join('/'))}: ${formatarMoeda(v.valor_centavos / 100)} · ${Number(v.duracao_min)} min</div>`).join('')}
        </div>`)).join("");

    alvo.querySelectorAll(".preco-item").forEach((item) => {
      const data = item.querySelector(".preco-vigencia");
      data.addEventListener("change", () => {
        const revisao = vigencias.find((v) => Number(v.servico_id) === Number(item.dataset.id) && v.inicio === data.value);
        if (revisao) {
          item.querySelector(".preco-valor").value = Number(revisao.valor_centavos / 100).toFixed(2).replace('.', ',');
          item.querySelector(".preco-duracao").value = revisao.duracao_min;
        }
      });
      item.querySelector(".preco-salvar").addEventListener("click", async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          if (!data.value || !data.checkValidity() || data.value < hojeISO()) {
            throw new Error("Escolha uma data de vigência a partir de hoje.");
          }
          const valores = validarPrecoDuracao(item.querySelector(".preco-valor").value, item.querySelector(".preco-duracao").value);
          if (!confirm(`Aplicar ${formatarMoeda(valores.preco)} aos atendimentos a partir de ${data.value.split('-').reverse().join('/')}?\n\nO preço inclui agendamentos futuros já marcados, exceto preços e descontos manuais. A duração de ${valores.duracao_min} minutos vale somente para novos agendamentos. Uma revisão existente nessa data será substituída.`)) return;
          await API.admin.atualizarServico(
            item.dataset.id,
            valores.preco,
            valores.duracao_min,
            data.value
          );
              await carregarPrecosServicos();
          recarregarAgenda();
        } catch (e) {
          const m = tratarErro(e); if (m !== null) avisar(item, m, true);
        } finally { btn.disabled = false; }
      });
    });
  } catch (erro) {
    const m = tratarErro(erro);
    if (m !== null) alvo.innerHTML = `<div class="painel-erro">${escapeHTML(m)}</div>`;
  }
}

async function carregarPrecosProdutos() {
  const alvo = document.getElementById("precos-produtos");
  if (!alvo) return;
  try {
    _produtosCache = null;                     // preço mudou: refaz o cache
    const produtos = await API.admin.listarProdutos();
    alvo.innerHTML = produtos.map((p) => linhaPreco(p.id, p.nome, `
        <label class="preco-campo">
          <input type="text" class="campo-input preco-produto-nome" value="${escapeHTML(p.nome)}" />
        </label>
        <label class="preco-campo">R$
          <input type="text" inputmode="decimal" class="campo-input preco-valor"
                 value="${(p.preco_centavos / 100).toFixed(2).replace(".", ",")}" />
        </label>`)).join("");

    alvo.querySelectorAll(".preco-item").forEach((item) => {
      item.querySelector(".preco-salvar").addEventListener("click", async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        try {
          await API.admin.atualizarProduto(
            item.dataset.id,
            item.querySelector(".preco-produto-nome").value.trim(),
            item.querySelector(".preco-valor").value.trim()
          );
          _produtosCache = null;
          avisar(item, "Salvo!");
        } catch (e) {
          const m = tratarErro(e); if (m !== null) avisar(item, m, true);
        } finally { btn.disabled = false; }
      });
    });
  } catch (erro) {
    const m = tratarErro(erro);
    if (m !== null) alvo.innerHTML = `<div class="painel-erro">${escapeHTML(m)}</div>`;
  }
}


async function carregarListaRetorno() {
  const alvo = document.getElementById("lista-retorno");
  if (!alvo) return;
  try {
    const lista = await API.admin.clientesParaChamar();
    if (!lista.length) {
      alvo.innerHTML = vazio("Ninguém atrasado por enquanto.");
      return;
    }
    alvo.innerHTML = `
      <div class="tabela-wrap">
        <table class="tabela">
          <thead>
            <tr><th>Cliente</th><th>Costuma vir</th><th>Parado há</th><th></th></tr>
          </thead>
          <tbody>
            ${lista.map((c) => `
              <tr>
                <td data-label="Cliente">
                  <button class="link-ficha" data-ficha="${c.id}">${escapeHTML(c.nome || "sem nome")}</button>
                  <span class="retorno-visitas">${c.visitas} visitas</span>
                </td>
                <td data-label="Costuma vir">a cada ${c.ciclo_dias} dias</td>
                <td data-label="Parado há"><strong>${c.dias_parado} dias</strong></td>
                <td class="td-acao">
                  ${c.telefone
                    ? `<a class="btn-wpp" target="_blank" rel="noopener"
                          href="https://wa.me/${numeroWhatsApp(c.telefone)}">${ICONE_WPP}Chamar</a>`
                    : ""}
                </td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>`;
    alvo.querySelectorAll("[data-ficha]").forEach((b) =>
      b.addEventListener("click", () => abrirFichaCliente(b.dataset.ficha)));
  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) alvo.innerHTML = `<div class="painel-erro">${escapeHTML(msg)}</div>`;
  }
}

/* Mesma régua da lista de retorno (1,5x o ciclo, piso de 21 dias). Se a tela
   usasse outro critério, a ficha diria que o cliente está em dia e a lista
   diria que sumiu. */
function sumido(c) {
  if (c.dias_desde_ultima == null || !c.ciclo_dias) return false;
  return c.dias_desde_ultima >= Math.max(21, Math.round(c.ciclo_dias * 1.5));
}

/* Ficha do cliente — abre por cima da tela, sem perder onde a pessoa estava. */
async function abrirFichaCliente(id) {
  const fundo = document.createElement("div");
  fundo.className = "ficha-fundo";
  fundo.innerHTML = `<div class="ficha-caixa">${carregando("Abrindo ficha...")}</div>`;
  document.body.appendChild(fundo);
  const fechar = () => fundo.remove();
  fundo.addEventListener("click", (e) => { if (e.target === fundo) fechar(); });

  try {
    const c = await API.admin.fichaCliente(id);
    const linhas = c.historico.slice(0, 12);
    fundo.querySelector(".ficha-caixa").innerHTML = `
      <div class="ficha-topo">
        <div>
          <h3 class="bloco-titulo" style="margin:0;">${escapeHTML(c.nome || "sem nome")}</h3>
          <p class="secao-subtitulo" style="margin:2px 0 0;">${escapeHTML(c.telefone || "sem telefone")}</p>
        </div>
        <div class="ficha-acoes">
          ${c.telefone
            ? `<a class="btn-wpp" target="_blank" rel="noopener"
                  href="https://wa.me/${numeroWhatsApp(c.telefone)}">${ICONE_WPP}Chamar</a>`
            : ""}
          <button class="btn-mini" id="ficha-fechar">Fechar</button>
        </div>
      </div>

      <div class="ficha-numeros">
        <div><span>${c.total_atendimentos}</span><small>cortes</small></div>
        ${c.total_gasto != null ? `<div class="bom"><span>${formatarMoeda(c.total_gasto)}</span><small>já gastou</small></div>` : ""}
        ${c.ciclo_dias ? `<div><span>${c.ciclo_dias} dias</span><small>entre cortes</small></div>` : ""}
        ${c.dias_desde_ultima != null
          ? `<div class="${sumido(c) ? "atencao" : ""}"><span>${c.dias_desde_ultima} dias</span>
             <small>${sumido(c) ? "sumido" : "desde a última"}</small></div>` : ""}
        ${c.total_cancelados ? `<div class="ruim"><span>${c.total_cancelados}</span><small>cancelou</small></div>` : ""}
      </div>

      <p class="secao-subtitulo">
        ${c.servico_preferido ? `Costuma fazer <strong>${escapeHTML(c.servico_preferido)}</strong>` : ""}
        ${c.barbeiro_preferido ? ` com <strong>${escapeHTML(c.barbeiro_preferido)}</strong>` : ""}
      </p>

      <div class="tabela-wrap" style="margin-top:4px;">
        <table class="tabela">
          <thead><tr><th>Data</th><th>Serviço</th><th>Barbeiro</th></tr></thead>
          <tbody>
            ${linhas.map((h) => `
              <tr class="${h.status === "cancelado" ? "ficha-cancelado" : ""}">
                <td data-label="Data">${formatarDataBR(h.data)} ${escapeHTML(h.hora.slice(0, 5))}</td>
                <td data-label="Serviço">${escapeHTML(h.servico)}${h.status === "cancelado" ? " (cancelado)" : ""}</td>
                <td data-label="Barbeiro">${escapeHTML(h.barbeiro)}</td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>
      ${c.historico.length > linhas.length
        ? `<p class="secao-subtitulo">e mais ${c.historico.length - linhas.length} atendimento(s)</p>` : ""}
    `;
    document.getElementById("ficha-fechar").addEventListener("click", fechar);
  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg === null) { fechar(); return; }
    fundo.querySelector(".ficha-caixa").innerHTML =
      `<div class="painel-erro">${escapeHTML(msg)}</div>`;
  }
}

/* =====================================================
   SEÇÃO: HORÁRIOS (bloqueios)
   "Saio às 14:00, volto às 15:30" — vira UM bloqueio com duração.
   O barbeiro mexe só na agenda dele; o master pode escolher outro
   barbeiro ou fechar a barbearia inteira (dia todo).
   ===================================================== */
// Imagem dos horários livres pro story. Fica aqui e não na Agenda do dia
// porque aquela tela os barbeiros usam o tempo todo durante o atendimento.
// Vale pro barbeiro também: a imagem só lê rotas públicas (serviços,
// barbeiros e horários livres), nada que precise ser master.
function ligarBotaoStory() {
  const dia = document.getElementById("story-dia");
  dia.min = hojeISO();
  dia.value = hojeISO();
  document.getElementById("ag-story").addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    const rotulo = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Gerando...";
    try {
      const fim = await gerarStory(dia.value || hojeISO());
      btn.textContent = fim === "baixado" ? "Imagem salva!" : rotulo;
    } catch (e) {
      const m = tratarErro(e); if (m !== null) alert(m);
      btn.textContent = rotulo;
    } finally {
      btn.disabled = false;
      setTimeout(() => { btn.textContent = rotulo; }, 2500);
    }
  });
}

async function renderHorarios() {
  const ehGestor = API.admin.ehMaster();

  elConteudo.innerHTML = `
    <h2 class="secao-titulo">${ehGestor ? "Horários" : "Ausência"}</h2>
    <p class="secao-subtitulo">Vai sair no meio do dia? Marque a saída e a volta que a agenda fecha só nesse intervalo</p>

    <div class="bloco">
      <h3 class="bloco-titulo">Novo bloqueio</h3>
      ${ehGestor ? `
      <div class="form-grupo" style="margin-bottom:12px;">
        <label class="campo-label" for="bloq-barbeiro">Barbeiro</label>
        <select id="bloq-barbeiro" class="campo-input">
          <option value="">Todos (barbearia fechada)</option>
        </select>
      </div>` : ""}
      <div class="form-linha" style="align-items:flex-end;">
        <div class="form-grupo">
          <label class="campo-label" for="bloq-data">Dia</label>
          <input type="date" id="bloq-data" class="campo-input" />
        </div>
        <div class="form-grupo">
          <label class="campo-label" for="bloq-hora">Saio às</label>
          <input type="time" id="bloq-hora" class="campo-input" />
        </div>
        <div class="form-grupo">
          <label class="campo-label" for="bloq-volta">Volto às</label>
          <input type="time" id="bloq-volta" class="campo-input" />
        </div>
        <div class="form-grupo" style="flex:1;min-width:150px;">
          <label class="campo-label" for="bloq-motivo">Motivo (opcional)</label>
          <input type="text" id="bloq-motivo" class="campo-input" placeholder="Médico, banco..." />
        </div>
        <button class="btn-mini" id="btn-add-bloqueio">Bloquear</button>
      </div>
      <p class="secao-subtitulo" id="bloq-resumo" style="margin:8px 0 0;"></p>
      <p class="secao-subtitulo" style="margin:4px 0 0;">
        ${ehGestor
          ? "Sem a volta, bloqueia só aquele horário. Sem hora nenhuma, o dia inteiro."
          : "Sem a volta, bloqueia só aquele horário."}
      </p>
      <p class="login-erro" id="bloq-erro" style="margin-top:8px;"></p>
    </div>

    <div class="bloco">
      <h3 class="bloco-titulo">Imagem pro story</h3>
      <p class="secao-subtitulo" style="margin:0 0 12px;">
        Gera a imagem com os horários livres de cada barbeiro, no tamanho de story.
      </p>
      <div class="form-linha" style="align-items:flex-end;">
        <div class="form-grupo">
          <label class="campo-label" for="story-dia">Dia</label>
          <input type="date" id="story-dia" class="campo-input" />
        </div>
        <button class="btn-mini btn-story" id="ag-story">Gerar imagem</button>
      </div>
    </div>

    <div id="lista-bloqueios">${carregando()}</div>
  `;

  document.getElementById("bloq-data").min = hojeISO();
  document.getElementById("bloq-data").value = hojeISO();
  document.getElementById("btn-add-bloqueio").addEventListener("click", adicionarBloqueio);
  ligarBotaoStory();
  // Mostra em texto o que vai acontecer ANTES de clicar — é o que evita o
  // "achei que era só uma hora" e o bloqueio errado.
  ["bloq-hora", "bloq-volta"].forEach((id) =>
    document.getElementById(id).addEventListener("input", previaBloqueio));
  previaBloqueio();

  if (ehGestor) {
    try {
      const barbs = await API.listarBarbeiros();
      const sel = document.getElementById("bloq-barbeiro");
      sel.innerHTML += barbs.map((b) => `<option value="${b.id}">${escapeHTML(b.nome)}</option>`).join("");
    } catch (_) { /* segue sem seletor: cai no bloqueio geral */ }
  }

  carregarListaBloqueios();
}

// Frase do tipo "Agenda fechada das 14:00 às 15:30 (1h30)".
function previaBloqueio() {
  const hora  = document.getElementById("bloq-hora").value;
  const volta = document.getElementById("bloq-volta").value;
  const alvo  = document.getElementById("bloq-resumo");
  if (!alvo) return;

  if (!hora) {
    alvo.textContent = "Agenda fechada o dia inteiro.";
    return;
  }
  if (!volta) {
    alvo.textContent = `Agenda fechada às ${hora}.`;
    return;
  }
  const min = minutosDe(volta) - minutosDe(hora);
  if (min <= 0) {
    alvo.textContent = "A volta precisa ser depois da saída.";
    return;
  }
  const h = Math.floor(min / 60), m = min % 60;
  const duracao = h ? `${h}h${m ? String(m).padStart(2, "0") : ""}` : `${m}min`;
  alvo.textContent = `Agenda fechada das ${hora} às ${volta} (${duracao}).`;
}

async function adicionarBloqueio() {
  const data   = document.getElementById("bloq-data").value;
  const hora   = document.getElementById("bloq-hora").value;
  const volta  = document.getElementById("bloq-volta").value;
  const motivo = document.getElementById("bloq-motivo").value.trim();
  const selBarbeiro = document.getElementById("bloq-barbeiro");
  const erroEl = document.getElementById("bloq-erro");
  const btn    = document.getElementById("btn-add-bloqueio");
  erroEl.textContent = "";

  if (!data) { erroEl.textContent = "Escolha uma data."; return; }
  if (volta && !hora) { erroEl.textContent = "Preencha a hora de saída."; return; }
  if (volta && minutosDe(volta) <= minutosDe(hora)) {
    erroEl.textContent = "A volta precisa ser depois da saída.";
    return;
  }

  btn.disabled = true;
  btn.textContent = "...";
  try {
    await API.admin.criarBloqueio({
      data,
      hora: hora || null,
      volta: volta || null,
      motivo: motivo || null,
      barbeiro_id: selBarbeiro && selBarbeiro.value ? Number(selBarbeiro.value) : null
    });
    document.getElementById("bloq-hora").value = "";
    document.getElementById("bloq-volta").value = "";
    document.getElementById("bloq-motivo").value = "";
    previaBloqueio();
    carregarListaBloqueios();
  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) erroEl.textContent = msg;
  } finally {
    btn.disabled = false;
    btn.textContent = "Bloquear";
  }
}

// "14:00 → 15:30" quando tem duração; só a hora quando é um horário solto.
function faixaBloqueio(b) {
  if (!b.hora) return "<span class=\"badge cancelado\">Dia inteiro</span>";
  const hora = escapeHTML(b.hora.slice(0, 5));
  if (!b.duracao_min) return hora;
  return `${hora} → ${minParaHHMM(minutosDe(b.hora) + b.duracao_min)}`;
}

async function carregarListaBloqueios() {
  const lista = document.getElementById("lista-bloqueios");
  if (!lista) return;
  lista.innerHTML = carregando();

  try {
    const bloqueios = await API.admin.listarBloqueios();
    if (!bloqueios.length) {
      lista.innerHTML = vazio("Nenhum bloqueio cadastrado.");
      return;
    }

    const ehGestor = API.admin.ehMaster();
    const tabela = (linhas) => `
      <div class="tabela-wrap">
        <table class="tabela">
          <thead>
            <tr><th>Data</th><th>Horário</th>${ehGestor ? "<th>Quem</th>" : ""}<th>Motivo</th><th></th></tr>
          </thead>
          <tbody>
            ${linhas.map((b) => `
              <tr>
                <td data-label="Data">${formatarDataBR(b.data)}</td>
                <td data-label="Horário">${faixaBloqueio(b)}</td>
                ${ehGestor ? `<td data-label="Quem">${escapeHTML(b.barbeiro_nome || "Barbearia toda")}</td>` : ""}
                <td data-label="Motivo">${escapeHTML(b.motivo || "—")}</td>
                <td class="td-acao"><button class="btn-mini perigo" data-bloqueio="${b.id}">Remover</button></td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    `;

    // De hoje em diante, do mais próximo pro mais distante. Os que já passaram
    // ficam atrás de "Ver anteriores", do mais novo pro mais velho. O filtro
    // mostra só o dia escolhido, passado ou futuro.
    lista.innerHTML = `
      <div class="form-linha" style="align-items:flex-end;">
        <div class="form-grupo">
          <label class="campo-label" for="bloq-filtro">Filtrar por dia</label>
          <input type="date" id="bloq-filtro" class="campo-input" />
        </div>
      </div>
      <div id="bloq-tabelas"></div>
    `;
    const filtro = document.getElementById("bloq-filtro");
    const area = document.getElementById("bloq-tabelas");
    const hoje = hojeISO();
    let verAnteriores = false;

    const desenhar = () => {
      const dia = filtro.value;
      const passados = bloqueios.filter((b) => b.data < hoje).reverse();
      let html;
      if (dia) {
        const doDia = bloqueios.filter((b) => b.data === dia);
        html = doDia.length ? tabela(doDia) : vazio("Nenhum bloqueio nesse dia.");
      } else {
        const proximos = bloqueios.filter((b) => b.data >= hoje);
        html = proximos.length ? tabela(proximos) : vazio("Nenhum bloqueio de hoje em diante.");
        if (verAnteriores) { if (passados.length) html += `<h3 class="bloco-titulo" style="margin-top:16px;">Anteriores</h3>${tabela(passados)}`; }
        else if (passados.length) html += `<button class="btn-mini" id="bloq-anteriores" style="margin-top:10px;">Ver anteriores</button>`;
      }
      area.innerHTML = html;

      const botao = document.getElementById("bloq-anteriores");
      if (botao) botao.addEventListener("click", () => { verAnteriores = true; desenhar(); });
      area.querySelectorAll("[data-bloqueio]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          btn.disabled = true;
          btn.textContent = "...";
          try {
            await API.admin.removerBloqueio(btn.dataset.bloqueio);
            bloqueios.splice(bloqueios.findIndex((b) => String(b.id) === btn.dataset.bloqueio), 1);
            desenhar();   // sem recarregar, pra não perder o filtro
          } catch (erro) {
            const msg = tratarErro(erro);
            if (msg !== null) { btn.disabled = false; btn.textContent = "Remover"; alert(msg); }
          }
        });
      });
    };
    filtro.addEventListener("input", desenhar);
    desenhar();

  } catch (erro) {
    const msg = tratarErro(erro);
    if (msg !== null) lista.innerHTML = `<div class="painel-erro">${escapeHTML(msg)}</div>`;
  }
}

/* =====================================================
   BOOT
   ===================================================== */
try {
  if (API.admin.estaLogado()) {
    mostrarPainel();
  } else {
    mostrarLogin();
  }
} catch (erro) {
  console.error("[admin] Falha ao iniciar o painel:", erro);
  mostrarLogin();
}
