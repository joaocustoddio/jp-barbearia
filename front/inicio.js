/* =====================================================
   inicio.js — página inicial (index.html).

   Cada seção busca o que precisa e, se a API falhar, mostra "Tentar de novo"
   só naquela seção: o resto da página continua de pé.
   ===================================================== */

const NOMES_DIA = { segunda: "Segunda", "terça": "Terça", quarta: "Quarta", quinta: "Quinta",
                    sexta: "Sexta", "sábado": "Sábado", domingo: "Domingo" };

let filaHojeInicio = null;   // /api/fila/hoje (null = dia normal sem período, ou API fora)

function escInicio(txt) {
  const d = document.createElement("div");
  d.textContent = txt == null ? "" : String(txt);
  return d.innerHTML;
}

// "Carregando…" na hora e, se demorar (servidor da hospedagem gratuita
// acordando), o mesmo aviso que o agendamento sempre mostrou.
function carregandoSecao(el, texto) {
  el.innerHTML = `<p class="texto-suave erro-secao">${texto}</p>`;
  const marca = el.firstElementChild;
  setTimeout(() => {
    if (marca.isConnected) marca.insertAdjacentHTML("beforeend",
      "<br><small>Iniciando o servidor… a primeira visita do dia pode levar até ~1 min. Aguarde.</small>");
  }, 4000);
}

function falhaSecao(el, tentarDeNovo) {
  el.innerHTML = `<p class="erro-secao">Não deu pra carregar agora.<button type="button">Tentar de novo</button></p>`;
  el.querySelector("button").addEventListener("click", tentarDeNovo);
}

// Mesmo ícone do Agendar pros serviços sem foto (a lista fica alinhada).
const ICONE_TESOURA = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg>`;

/** Os dias soltos (ex.: "22, 23, 24, 29 e 30/12"); sem a lista, o período "de 21/12 a 31/12". */
function textoDiasFila() {
  const r = filaHojeInicio || {};
  if (r.dias_fila && r.dias_fila.length) return datasDeFila(r.dias_fila);
  return `de ${diaMesBR(r.periodo.inicio)} a ${diaMesBR(r.periodo.fim)}`;
}

function ehDiaDeFila() {
  return !!(filaHojeInicio && filaHojeInicio.dia_de_fila);
}

/* ---------------- cards de ação e chamada ---------------- */

function desenharAcoes() {
  const acoes = document.getElementById("acoes");
  const periodo = filaHojeInicio && filaHojeInicio.periodo;
  acoes.className = "grade-2";
  if (ehDiaDeFila()) {
    const q = filaHojeInicio.qualquer_um || {};
    const esperando = (filaHojeInicio.barbeiros || []).reduce((t, b) => t + (b.esperando || 0), 0)
                    + (q.esperando || 0);
    let situacao = "Fila fechada";
    if (q.aberta) situacao = `${esperando} esperando · ${q.espera_min ? `uns ${q.espera_min} min` : "é agora"}`;
    else if (q.motivo === "Ainda não abriu") {
      situacao = filaHojeInicio.abre_as ? `A fila abre às ${filaHojeInicio.abre_as}` : "A fila ainda não abriu";
    }
    document.getElementById("inicio-chamada").textContent =
      "Hoje o atendimento é por ordem de chegada: entre na fila pelo celular e acompanhe sua vez.";
    document.getElementById("fim-de-ano").hidden = true;
    acoes.innerHTML = `
      <a class="cartao-acao destaque" href="fila.html"><b>Fila agora</b>
        <span>${situacao}</span></a>
      <div class="cartao-acao apagado" aria-disabled="true"><b>Hora marcada</b>
        <span>Hoje o atendimento é por ordem de chegada</span></div>`;
    return;
  }
  acoes.innerHTML = `
    <a class="cartao-acao destaque" href="agendar.html"><b>Hora marcada</b>
      <span>Escolha barbeiro e horário.</span></a>
    ${periodo ? `<a class="cartao-acao" href="fila.html"><b>Fila de fim de ano</b>
      <span>Fila online: ${textoDiasFila()}</span></a>` : ""}`;
  if (!periodo) acoes.className = "";

  const fim = document.getElementById("fim-de-ano");
  if (periodo) {
    fim.innerHTML = `<p class="olho">Fim de ano</p>
      <p style="margin:0">Nos dias ${textoDiasFila()} o atendimento é por ordem de chegada.
      A fila abre no próprio dia, quando a barbearia abrir: não dá pra entrar antes.</p>`;
    fim.hidden = false;
  }
}

/* ---------------- resumo ---------------- */

const resumoDados = { funcionamento: undefined, barbeiros: undefined, servicos: undefined };

function desenharResumo() {
  const el = document.getElementById("resumo");
  const f = resumoDados.funcionamento, b = resumoDados.barbeiros, s = resumoDados.servicos;
  const itens = [];
  if (f) {
    const hoje = f.hoje;
    itens.push(`<div class="cartao resumo-item"><b class="${hoje.aberto_agora ? "aberto" : ""}">${hoje.aberto_agora ? "Aberto" : "Fechado"}</b>
      <span>${hoje.fechado ? "Hoje não abrimos" : `Hoje ${hoje.abertura} às ${hoje.fechamento}`}</span></div>`);
  }
  if (b) itens.push(`<div class="cartao resumo-item"><b>${b.length}</b><span>Barbeiros</span></div>`);
  if (s && s.length) {
    // "A partir de" sem os Extras: ninguém vai à barbearia só pela sobrancelha.
    const principais = s.filter((x) => x.categoria !== "Extras");
    const menor = Math.min(...(principais.length ? principais : s).map((x) => Number(x.preco)));
    itens.push(`<div class="cartao resumo-item"><b>${precoBR(menor)}</b><span>A partir de</span></div>`);
  }
  el.innerHTML = itens.join("");
}

/* ---------------- serviços ---------------- */

async function carregarServicosInicio() {
  const lista = document.getElementById("lista-servicos");
  const filtro = document.getElementById("filtro-servicos");
  carregandoSecao(lista, "Carregando serviços…");
  let servicos;
  try {
    servicos = await API.listarServicos(hojeLocalISO());
  } catch (_) {
    filtro.innerHTML = "";
    falhaSecao(lista, carregarServicosInicio);
    return;
  }
  resumoDados.servicos = servicos;
  desenharResumo();
  const destino = (s) => ehDiaDeFila() ? "fila.html" : `agendar.html?servico=${s.id}`;
  montarFiltroServicos(filtro, servicos, (visiveis) => {
    lista.innerHTML = visiveis.map((s) => `
      <a class="servico-item" href="${destino(s)}">
        ${s.imagem ? `<img src="img/${escInicio(s.imagem)}" alt="" loading="lazy">`
          : `<span class="servico-icone" aria-hidden="true">${ICONE_TESOURA}</span>`}
        <span class="servico-info"><b>${escInicio(s.nome)}</b><span>${s.duracao_min} min</span></span>
        <span class="servico-preco">${precoBR(s.preco)}</span>
      </a>`).join("");
  });
}

/* ---------------- equipe ---------------- */

async function carregarEquipe() {
  const el = document.getElementById("equipe");
  carregandoSecao(el, "Carregando a equipe…");
  try {
    const barbeiros = await API.listarBarbeiros();
    resumoDados.barbeiros = barbeiros;
    desenharResumo();
    el.innerHTML = barbeiros.map((b) => `
      <div>${b.foto ? `<img src="img/${escInicio(b.foto)}" alt="">` : `<span class="sem-foto">${escInicio(b.nome.charAt(0))}</span>`}
        <b>${escInicio(b.nome)}</b></div>`).join("");
  } catch (_) {
    falhaSecao(el, carregarEquipe);
  }
}

/* ---------------- horário ---------------- */

async function carregarHorario() {
  const el = document.getElementById("horario-semana");
  carregandoSecao(el, "Carregando o horário…");
  try {
    const f = await API.funcionamento();
    resumoDados.funcionamento = f;
    desenharResumo();
    const hojeIdx = (new Date().getDay() + 6) % 7;   // 0 = segunda
    el.innerHTML = f.semana.map((d, i) => `
      <div${i === hojeIdx ? ' class="hoje"' : ""}><span>${NOMES_DIA[d.dia] || d.dia}</span>
        <span>${d.fechado ? "Fechado" : `${d.abertura} às ${d.fechamento}`}</span></div>`).join("");
  } catch (_) {
    falhaSecao(el, carregarHorario);
  }
}

/* ---------------- início ---------------- */

// Tudo começa junto: a página não espera a fila pra mostrar "Hora marcada",
// serviços, equipe e horário. Quando a resposta da fila chega, os cards se
// ajustam e, num dia de fila, os serviços passam a levar pra fila.
(function iniciar() {
  montarLayout("inicio");
  desenharAcoes();
  carregarServicosInicio();
  carregarEquipe();
  carregarHorario();
  API.fila.hoje().then((r) => {
    filaHojeInicio = r;
    desenharAcoes();
    const periodo = r && r.periodo;
    if (periodo) {
      document.getElementById("como-fila").textContent =
        `Nos dias de fila (${textoDiasFila()}), você acompanha sua vez pelo celular.`;
    }
    if (ehDiaDeFila()) {
      document.querySelectorAll("#lista-servicos .servico-item").forEach((a) => { a.href = "fila.html"; });
    }
    mostrarAlertaFila(r || { periodo: null });
  }).catch(() => { /* sem resposta da fila: segue como dia normal */ });
})();
