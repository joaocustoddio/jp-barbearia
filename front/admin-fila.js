/* =====================================================
   admin-fila.js
   Fila online de fim de ano no painel.
   - renderDiasDeFila: cartão do dono em Expediente, onde ele cadastra os dias
     em que o site não marca horário e o atendimento é por ordem de chegada.
   Carregado ANTES do admin.js (que usa as funções daqui).
   ===================================================== */

function dataCurtaBR(iso) {
  const [, m, d] = String(iso).split("-");
  return `${d}/${m}`;
}

async function renderDiasDeFila(container) {
  container.innerHTML = `
    <div class="bloco dias-fila">
      <h3 class="exp-cartao-titulo">Dias de fila</h3>
      <p class="exp-cartao-sub">Nesses dias o site não marca horário: o cliente entra na fila por ordem de chegada.</p>
      <div class="exp-dias-lista dias-fila-lista"></div>
      <div class="exp-form dias-fila-form">
        <label>De
          <input type="date" id="fila-inicio" class="campo-input" />
        </label>
        <label>Até
          <input type="date" id="fila-fim" class="campo-input" />
        </label>
        <div class="exp-form-botoes">
          <button class="btn-mini exp-btn-principal" id="fila-salvar">Salvar dias de fila</button>
        </div>
      </div>
      <p class="exp-msg erro dias-fila-erro" role="alert"></p>
    </div>`;

  const lista = container.querySelector(".dias-fila-lista");
  const erro = container.querySelector(".dias-fila-erro");

  async function carregar() {
    try {
      const periodos = await API.admin.periodosFila.listar();
      if (!periodos.length) {
        lista.innerHTML = `<p class="exp-vazio">Nenhum dia de fila cadastrado.</p>`;
        return;
      }
      lista.innerHTML = periodos.map((p) => `
        <div class="exp-dia dias-fila-item" data-id="${p.id}">
          <span class="exp-dia-data">${dataCurtaBR(p.inicio)} a ${dataCurtaBR(p.fim)}</span>
          <button class="btn-mini dias-fila-apagar">Apagar</button>
        </div>`).join("");
    } catch (e) {
      lista.innerHTML = "";
      erro.textContent = e.message || "Não foi possível carregar os dias de fila.";
    }
  }

  // Apagar pede confirmação na própria página: o painel não usa confirm().
  lista.addEventListener("click", async (ev) => {
    const botao = ev.target.closest(".dias-fila-apagar");
    if (!botao) return;
    if (botao.dataset.confirmar !== "1") {
      botao.dataset.confirmar = "1";
      botao.textContent = "Confirmar";
      return;
    }
    botao.disabled = true;
    erro.textContent = "";
    try {
      await API.admin.periodosFila.apagar(botao.closest(".dias-fila-item").dataset.id);
      carregar();
    } catch (e) {
      botao.disabled = false;
      erro.textContent = e.message || "Não foi possível apagar.";
    }
  });

  container.querySelector("#fila-salvar").addEventListener("click", async (ev) => {
    const inicio = container.querySelector("#fila-inicio").value;
    const fim = container.querySelector("#fila-fim").value;
    erro.textContent = "";
    if (!inicio || !fim) { erro.textContent = "Escolha as datas de início e fim."; return; }
    if (fim < inicio) { erro.textContent = "A data final vem antes da inicial."; return; }
    ev.target.disabled = true;
    try {
      await API.admin.periodosFila.criar(inicio, fim);
      container.querySelector("#fila-inicio").value = "";
      container.querySelector("#fila-fim").value = "";
      carregar();
    } catch (e) {
      erro.textContent = e.message || "Não foi possível salvar.";
    } finally {
      ev.target.disabled = false;
    }
  });

  carregar();
}


/* =====================================================
   ABA "FILA" — a fila de hoje no painel.
   Um bloco por barbeiro com "Chamar próximo", quem foi chamado (com a
   tolerância) e quem está na cadeira; depois a lista de quem aguarda e os
   finalizados. Atualiza a cada 10 s enquanto a aba estiver aberta.
   ===================================================== */

const FILA_ATUALIZA_MS = 10000;
let filaTimer = null;
let filaUltima = null;   // última listagem (barbeiros pro formulário)
// "Quem atende" escolhido em cada cartão (id do lugar -> barbeiro). O painel se
// redesenha a cada 10 s e, sem isso, o seletor voltava pro padrão sem ninguém ver.
const escolhasFila = new Map();
let quemAtendeDesde = 0;   // quando o seletor ganhou foco

const ROTULO_STATUS = {
  concluido: "Concluído", nao_veio: "Não veio", saiu: "Saiu", removido: "Removido",
};

function minutosDesde(iso) {
  return iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 60000) : 0;
}

function nomeDoBarbeiro(r, id) {
  if (id == null) return "Qualquer um";
  const nome = (r.nomes || {})[String(id)];
  if (nome) return nome;
  const b = (r.barbeiros || []).find((x) => x.id === id);
  return b ? b.nome : "Outro barbeiro";
}

function trabalhandoHoje(r) {
  return (r.barbeiros || []).map((b) => b.id);
}

// Dono e salão: quem trabalha hoje, mesmo quem ainda não tocou em "Cheguei" (o
// JP atende pelo login de dono e pode marcar depois de já estar cortando).
function quemTrabalhaHoje(r) {
  const todos = (r.presenca || []).map((b) => b.id);
  return todos.length ? todos : trabalhandoHoje(r);
}

// Botões que mandam o cliente pra um barbeiro. O barbeiro, logado, atende ele
// mesmo. Dono e salão escolhem quem atende: vem marcado quem o cliente escolheu
// (ou quem chamou); se outro barbeiro corta, trocam aqui. "Qualquer um" vem
// vazio e precisa escolher. Nunca oferece um barbeiro fora do dia.
function acoesComBarbeiro(l, r, acoes, preferido) {
  if (API.admin.papel() === "barbeiro") {
    const ids = trabalhandoHoje(r);
    if (!ids.length) return "";
    const padrao = ids.includes(preferido) ? preferido : ids[0];
    return acoes.map(([acao, rotulo, estilo]) =>
      `<button class="btn-mini nav-btn ${estilo}" data-acao="${acao}" data-id="${l.id}" data-barbeiro="${padrao}">${rotulo}</button>`).join("");
  }
  const ids = quemTrabalhaHoje(r);
  if (!ids.length) return "";
  const escolha = escolhasFila.get(l.id);
  const marcado = ids.includes(escolha) ? escolha : (ids.includes(preferido) ? preferido : null);
  const opcoes = `<option value=""${marcado == null ? " selected" : ""}>Quem atende?</option>`
    + ids.map((id) =>
      `<option value="${id}"${id === marcado ? " selected" : ""}>${escapeHTML(nomeDoBarbeiro(r, id))}</option>`).join("");
  return `<select class="campo-input pf-quem" aria-label="Quem atende" data-lugar="${l.id}">${opcoes}</select>`
    + acoes.map(([acao, rotulo, estilo]) =>
      `<button class="btn-mini nav-btn ${estilo}" data-acao="${acao}" data-id="${l.id}" data-escolhe="1">${rotulo}</button>`).join("");
}

function cartaoChamado(l, r) {
  const resta = r.tolerancia_min - minutosDesde(l.chamado_em);
  return `
    <div class="pf-card pf-chamado">
      <div class="pf-card-info"><b>${escapeHTML(l.nome)}</b><span>${escapeHTML(l.servico || "")} · chamado</span>
        ${l.confirmou_em ? `<span class="pf-tolerancia">✓ Está indo</span>` : ""}
        ${resta > 0
          ? `<span class="pf-tolerancia">Tolerância: ${resta} min</span>`
          : `<span class="pf-atrasado">Passou da tolerância</span>`}
      </div>
      <div class="pf-acoes">
        ${l.whatsapp ? `<a class="btn-mini nav-btn pf-wa" href="${escapeHTML(l.whatsapp)}" target="_blank" rel="noopener">WhatsApp</a>` : ""}
        ${trabalhandoHoje(r).includes(l.atendido_por)
          ? `<button class="btn-mini nav-btn pf-principal" data-acao="comecar" data-id="${l.id}">Começar</button>`
          : acoesComBarbeiro(l, r, [["comecar", "Começar", "pf-principal"]], l.atendido_por)}
        <button class="btn-mini nav-btn pf-sair" data-acao="nao-veio" data-id="${l.id}">Não veio</button>
      </div>
    </div>`;
}

function cartaoAtendendo(l) {
  return `
    <div class="pf-card">
      <div class="pf-card-info"><b>${escapeHTML(l.nome)}</b><span>${escapeHTML(l.servico || "")} · na cadeira</span></div>
      <div class="pf-acoes"><button class="btn-mini nav-btn pf-principal" data-acao="concluir" data-id="${l.id}">Concluir</button></div>
    </div>`;
}

function cartaoAguardando(l, r) {
  const indisponivel = (r.indisponiveis || []).includes(l.barbeiro_id);
  return `
    <div class="pf-card">
      <div class="pf-card-info"><b>${escapeHTML(l.nome)}</b>
        <span>${escapeHTML(l.servico || "")} · ${escapeHTML(nomeDoBarbeiro(r, l.barbeiro_id))} · há ${minutosDesde(l.entrou_em)} min</span>
        ${indisponivel ? `<span class="pf-atrasado">Barbeiro fora da fila</span>`
          : (l.inicio_estimado ? `<span>Previsto ${escapeHTML(l.inicio_estimado)}</span>` : "")}
      </div>
      <div class="pf-acoes">
        ${acoesComBarbeiro(l, r, [["chamar", "Chamar", "pf-wa"], ["comecar", "Começar", "pf-secundario"]], l.barbeiro_id)}
        <button class="btn-mini nav-btn pf-sair" data-acao="remover" data-id="${l.id}">Remover</button>
      </div>
    </div>`;
}

function horaBR(iso) {
  return new Date(iso).toLocaleTimeString("pt-BR",
    { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}

// "Cheguei": em dia de fila o barbeiro só recebe gente depois de tocar aqui.
// O barbeiro vê só o dele; dono e salão marcam qualquer um.
function blocoPresenca(r) {
  const lista = r.presenca || [];
  if (!r.dia_de_fila || !lista.length) return "";
  if (API.admin.papel() === "barbeiro") {
    const eu = lista[0];
    return eu.presente
      ? `<section class="pf-presenca pf-presenca-ok">
          <p><b>Você está na fila desde ${horaBR(eu.desde)}</b></p>
          <button class="btn-mini nav-btn pf-sair-fila" data-presenca="${eu.id}" data-valor="0">Sair da fila</button>
        </section>`
      : `<section class="pf-presenca pf-presenca-falta">
          <p><b>Você ainda não está disponível para a fila</b>
            <span>Toque quando chegar. Até lá, ninguém entra na sua fila.</span></p>
          <button class="btn pf-cheguei" data-presenca="${eu.id}" data-valor="1">Cheguei, estou disponível</button>
        </section>`;
  }
  return `<section class="pf-presenca">
      <h3>Quem já chegou</h3>
      ${lista.map((b) => `
        <div class="pf-presenca-item">
          <span><b>${escapeHTML(b.nome || "")}</b>
            <small class="${b.presente ? "" : "pf-atrasado"}">${b.presente ? `Na fila desde ${horaBR(b.desde)}` : "Ainda não chegou"}</small></span>
          ${b.presente
            ? `<button class="btn-mini nav-btn pf-sair-fila" data-presenca="${b.id}" data-valor="0">Sair da fila</button>`
            : `<button class="btn-mini nav-btn pf-principal" data-presenca="${b.id}" data-valor="1">Cheguei</button>`}
        </div>`).join("")}
    </section>`;
}

function desenharFila(r) {
  const corpo = document.getElementById("pf-corpo");
  if (!corpo) return;
  const lugares = r.lugares || [];
  // Um bloco por barbeiro trabalhando, mais um pra quem ficou indisponível com
  // alguém chamado ou na cadeira — senão esse cliente sumiria do painel.
  const ids = trabalhandoHoje(r);
  const ausentes = [...new Set(lugares
    .filter((l) => ["chamado", "atendendo"].includes(l.status) && l.atendido_por != null
                   && !ids.includes(l.atendido_por))
    .map((l) => l.atendido_por))];
  const blocos = [...ids, ...ausentes].map((id) => {
    const presente = ids.includes(id);
    const chamado = lugares.find((l) => l.status === "chamado" && l.atendido_por === id);
    const cadeira = lugares.filter((l) => l.status === "atendendo" && l.atendido_por === id);
    return `
      <section class="fila-bloco" data-bloco="${id}">
        <div class="pf-bloco-topo"><h3>${escapeHTML(nomeDoBarbeiro(r, id))}${presente ? "" : ` <span class="pf-atrasado">(fora da fila)</span>`}</h3>
          ${presente ? `<button class="btn pf-chamar" data-chamar="${id}">Chamar próximo</button>` : ""}</div>
        ${chamado ? cartaoChamado(chamado, r) : ""}
        ${cadeira.map(cartaoAtendendo).join("")}
      </section>`;
  }).join("");
  const aguardando = lugares.filter((l) => l.status === "aguardando");
  const finalizados = lugares.filter((l) => ROTULO_STATUS[l.status]);
  corpo.innerHTML = `
    ${r.dia_de_fila ? "" : `<p class="secao-subtitulo">Hoje não é dia de fila.</p>`}
    ${blocoPresenca(r)}
    ${blocos || ((r.presenca || []).length ? "" : vazio("Nenhum barbeiro trabalhando hoje."))}
    <h3 class="pf-subtitulo">Aguardando (${aguardando.length})</h3>
    ${aguardando.length ? aguardando.map((l) => cartaoAguardando(l, r)).join("") : `<p class="secao-subtitulo">Ninguém esperando.</p>`}
    ${finalizados.length ? `
      <details class="pf-finalizados" open><summary>Finalizados hoje (${finalizados.length})</summary>
        ${finalizados.map((l) => `<div class="pf-final"><span>${escapeHTML(l.nome)}</span><span>${ROTULO_STATUS[l.status]}</span></div>`).join("")}
      </details>` : ""}`;
}

async function atualizarFila() {
  const erro = document.querySelector("#painel-fila .pf-erro");
  try {
    filaUltima = await API.admin.fila.listar();
    if (erro) erro.textContent = "";
    desenharFila(filaUltima);
  } catch (e) {
    if (erro) erro.textContent = e.message || "Não foi possível carregar a fila.";
  }
}

async function abrirFormularioFila(form) {
  form.hidden = !form.hidden;
  if (form.hidden) return;
  const servicos = await API.listarServicos(hojeISO()).catch(() => []);
  const barbeiros = (filaUltima && filaUltima.barbeiros) || [];
  form.innerHTML = `
    <label>Nome<input id="pf-nome" class="campo-input" required></label>
    <label>WhatsApp (opcional)<input id="pf-tel" class="campo-input" type="tel" inputmode="numeric"></label>
    <label>Serviço<select id="pf-servico" class="campo-input">
      ${servicos.map((s) => `<option value="${s.id}">${escapeHTML(s.nome)}</option>`).join("")}</select></label>
    <label>Barbeiro<select id="pf-barbeiro" class="campo-input">
      <option value="">Qualquer um</option>
      ${barbeiros.map((b) => `<option value="${b.id}">${escapeHTML(b.nome)}</option>`).join("")}</select></label>
    <button class="btn" type="submit">Pôr na fila</button>`;
}

async function renderFila() {
  elConteudo.innerHTML = `
    <div id="painel-fila" class="painel-fila">
      <div class="pf-topo">
        <h2 class="secao-titulo">Fila de hoje</h2>
        <button class="btn-mini nav-btn" id="pf-abrir">+ Pôr na fila</button>
      </div>
      <form id="pf-form" class="pf-form" hidden></form>
      <p class="pf-erro" role="alert"></p>
      <div id="pf-corpo">${carregando()}</div>
    </div>`;
  const painel = document.getElementById("painel-fila");
  const form = document.getElementById("pf-form");
  const erro = painel.querySelector(".pf-erro");

  document.getElementById("pf-abrir").addEventListener("click", () => abrirFormularioFila(form));
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const escolha = document.getElementById("pf-barbeiro").value;
    const dados = {
      nome: document.getElementById("pf-nome").value.trim(),
      servico_id: Number(document.getElementById("pf-servico").value),
      barbeiro_id: escolha ? Number(escolha) : null,
    };
    const tel = document.getElementById("pf-tel").value.trim();
    if (tel) dados.telefone = tel;
    try {
      await API.admin.fila.porNaFila(dados);
      form.hidden = true;
      atualizarFila();
    } catch (e) { erro.textContent = e.message; }
  });

  painel.addEventListener("focusin", (ev) => {
    if (ev.target.closest(".pf-quem")) quemAtendeDesde = Date.now();
  });
  painel.addEventListener("change", (ev) => {
    const sel = ev.target.closest(".pf-quem");
    if (!sel) return;
    escolhasFila.set(Number(sel.dataset.lugar), sel.value ? Number(sel.value) : null);
    sel.blur();   // solta o foco: a atualização de 10 s volta a rodar
  });

  painel.addEventListener("click", async (ev) => {
    const presenca = ev.target.closest("[data-presenca]");
    if (presenca) {
      const presente = presenca.dataset.valor === "1";
      // Sair da fila pede um segundo toque, como Remover.
      if (!presente && presenca.dataset.confirmar !== "1") {
        presenca.dataset.confirmar = "1";
        presenca.textContent = "Confirmar";
        return;
      }
      presenca.disabled = true;
      erro.textContent = "";
      try {
        const quem = API.admin.papel() === "barbeiro" ? null : Number(presenca.dataset.presenca);
        await API.admin.fila.presenca(quem, presente);
        await atualizarFila();
      } catch (e) {
        erro.textContent = e.message;
        presenca.disabled = false;
      }
      return;
    }
    const chamar = ev.target.closest("[data-chamar]");
    const acao = ev.target.closest("[data-acao]");
    if (!chamar && !acao) return;
    const botao = chamar || acao;
    // Remover e Não veio pedem um segundo toque, no próprio botão.
    if (acao && ["remover", "nao-veio"].includes(acao.dataset.acao) && acao.dataset.confirmar !== "1") {
      acao.dataset.confirmar = "1";
      acao.textContent = "Confirmar";
      return;
    }
    const seletor = acao && acao.dataset.escolhe && acao.closest(".pf-card").querySelector(".pf-quem");
    if (seletor && !seletor.value) {
      erro.textContent = "Escolha quem atende.";
      return;
    }
    botao.disabled = true;
    erro.textContent = "";
    // Chamar já abre o WhatsApp com a mensagem pronta. A aba abre no toque (depois
    // da resposta o navegador bloquearia) e recebe o link quando ele chega.
    const aba = (chamar || acao.dataset.acao === "chamar") ? window.open("", "_blank") : null;
    if (aba) aba.opener = null;
    try {
      let resp;
      if (chamar) resp = await API.admin.fila.chamarProximo(Number(chamar.dataset.chamar));
      else {
        const quem = acao.dataset.barbeiro || (seletor && seletor.value);
        resp = await API.admin.fila.acao(acao.dataset.id, acao.dataset.acao, quem ? Number(quem) : null);
      }
      if (aba) {
        if (resp && resp.whatsapp) aba.location.href = resp.whatsapp;
        else aba.close();
      }
      await atualizarFila();
    } catch (e) {
      if (aba) aba.close();
      erro.textContent = e.message;
      botao.disabled = false;
    }
  });

  await atualizarFila();
  clearInterval(filaTimer);
  filaTimer = setInterval(() => {
    if (!document.getElementById("painel-fila")) { clearInterval(filaTimer); return; }
    if (!document.hidden && !escolhendoQuemAtende()) atualizarFila();
  }, FILA_ATUALIZA_MS);
}

// Com o seletor "Quem atende" aberto, a atualização espera: redesenhar fecharia a
// lista e a escolha se perderia. Passados 20 s, atualiza mesmo assim.
function escolhendoQuemAtende() {
  const el = document.activeElement;
  return !!(el && el.classList && el.classList.contains("pf-quem"))
    && Date.now() - quemAtendeDesde < 20000;
}

/** Nos dias de fila a aba Fila vai pra frente e abre primeiro. */
function promoverAbaFila() {
  API.fila.hoje().then((r) => {
    if (!r || !r.dia_de_fila) return;
    const linha = document.querySelector(".barra-interna");
    const aba = linha && linha.querySelector('[data-secao="fila"]');
    if (!aba) return;
    linha.prepend(aba);
    trocarSecao("fila");
  }).catch(() => {});
}
