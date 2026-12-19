/* =====================================================
   alerta.js — janela avisando dos dias de fila (fim de ano).

   As datas vêm do cadastro "Dias de fila" do painel (/api/fila/hoje → periodo).
   - Antes do período: dois itens, preços de fim de ano (enquanto valerem) e os
     dias de fila sem horário marcado. Uma vez por pessoa por período.
   - Durante: "Hoje o atendimento é por ordem de chegada" → Entrar na fila.
     Uma vez por pessoa por dia.
   Sem período, ou depois do fim, não aparece. Se a API falhar, não aparece.
   ===================================================== */

function hojeLocalISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function diaMesBR(iso) {
  const [, m, d] = String(iso).split("-");
  return `${d}/${m}`;
}

/** ["2026-12-22","2026-12-23","2026-12-29"] → "22, 23 e 29/12"; virando o mês: "30, 31/12 e 02/01". */
function datasDeFila(dias) {
  const partes = dias.map((iso, i) => {
    const [, m, d] = iso.split("-");
    const proximo = dias[i + 1];
    return proximo && proximo.split("-")[1] === m ? d : `${d}/${m}`;
  });
  return partes.length > 1 ? `${partes.slice(0, -1).join(", ")} e ${partes[partes.length - 1]}` : partes[0];
}

// Preços de fim de ano: cadastrados no painel (Preços → "Válido a partir de").
// Aqui é só o aviso; depois do fim a frase some sozinha. corte = o mais barato
// dos cortes no período (Degradê e Corte Social): mudou no painel, muda aqui.
const PRECOS_FIM_DE_ANO = { inicio: "2026-12-14", fim: "2026-12-30", corte: 50 };

/** "De 14/12 a 30/12, corte a partir de R$ 50" enquanto valem; depois, "". */
function avisoDePrecos(hoje) {
  if (hoje > PRECOS_FIM_DE_ANO.fim) return "";
  return `De ${diaMesBR(PRECOS_FIM_DE_ANO.inicio)} a ${diaMesBR(PRECOS_FIM_DE_ANO.fim)}, ` +
    `corte a partir de R$ ${PRECOS_FIM_DE_ANO.corte}`;
}

function alertaJaVisto(chave) {
  try { return localStorage.getItem(chave) === "1"; } catch (_) { return false; }
}

function marcarAlertaVisto(chave) {
  try { localStorage.setItem(chave, "1"); } catch (_) { /* aba anônima: aparece de novo, tudo bem */ }
}

/** hojeFila: resposta de /api/fila/hoje, se a página já buscou (evita outra chamada). */
async function mostrarAlertaFila(hojeFila) {
  let r = hojeFila;
  if (!r) {
    try { r = await API.fila.hoje(); } catch (_) { return; }
  }
  const periodo = r && r.periodo;
  if (!periodo) return;
  const hoje = hojeLocalISO();
  if (hoje > periodo.fim) return;

  const durante = !!r.dia_de_fila;
  // "-preco": o aviso ganhou o valor do corte; quem fechou a versão sem ele vê de novo uma vez.
  const chave = durante ? `alerta-fila-${periodo.inicio}-${hoje}` : `alerta-fila-${periodo.inicio}-preco`;
  if (alertaJaVisto(chave)) return;

  const conteudo = durante
    ? {
        titulo: "Hoje é dia de fila",
        corpo: "<p>Hoje o atendimento é por ordem de chegada. Entre na fila pelo celular e acompanhe sua vez.</p>",
        acoes: `<a class="botao" href="fila.html" data-fecha>Entrar na fila</a>
                <button class="botao secundario" type="button" data-fecha>Agora não</button>`,
      }
    : {
        titulo: "Fim de ano na JP",
        corpo: `<ul class="alerta-itens">
            ${avisoDePrecos(hoje) ? `<li><b>Preços de fim de ano</b><span>${avisoDePrecos(hoje)}.</span></li>` : ""}
            <li><b>Fila por ordem de chegada</b><span>${(r.dias_fila && r.dias_fila.length)
              ? `Nos dias ${datasDeFila(r.dias_fila)}`
              : `De ${diaMesBR(periodo.inicio)} a ${diaMesBR(periodo.fim)}`}, sem hora marcada. A fila abre no próprio dia, quando a barbearia abrir. Não dá pra entrar antes.</span></li>
          </ul>`,
        acoes: `<button class="botao" type="button" data-fecha>Entendi</button>
                <a class="botao secundario" href="index.html#como-funciona" data-fecha>Como funciona a fila</a>`,
      };

  abrirJanelaAlerta(conteudo, chave);
}

/** Página da fila antes de abrir (dia sem fila, ou dia de fila antes da
    abertura): a fila só começa quando a barbearia abre. Uma vez por dia. */
function mostrarAlertaFilaFechada(r) {
  if (!r) return;
  const antesDeAbrir = r.dia_de_fila && r.abre_as;
  const diasFila = !r.dia_de_fila && r.dias_fila && r.dias_fila.length ? r.dias_fila : null;
  if (!antesDeAbrir && !diasFila) return;
  const chave = `alerta-fila-fechada-${hojeLocalISO()}`;
  if (alertaJaVisto(chave)) return;
  const corpo = antesDeAbrir
    ? `<p>A fila de hoje abre às <b>${r.abre_as}</b>. Não dá pra entrar antes: volte aqui nesse horário e entre na fila.</p>`
    : `<p>A fila funciona nos dias <b>${datasDeFila(diasFila)}</b> e só abre no próprio dia, quando a barbearia abrir.</p>
       <p>Não dá pra entrar antes: no dia, volte aqui e entre na fila.</p>`;
  abrirJanelaAlerta({
    titulo: "A fila só começa quando a barbearia abrir",
    corpo,
    acoes: `<button class="botao" type="button" data-fecha>Entendi</button>`,
  }, chave);
}

function abrirJanelaAlerta(conteudo, chave) {
  const antes = document.activeElement;
  const fundo = document.createElement("div");
  fundo.className = "alerta-fundo";
  fundo.innerHTML = `
    <div class="alerta-caixa" role="dialog" aria-modal="true" aria-labelledby="alerta-titulo">
      <button class="alerta-fechar" type="button" aria-label="Fechar" data-fecha>&times;</button>
      <h2 id="alerta-titulo">${conteudo.titulo}</h2>
      ${conteudo.corpo}
      <div class="alerta-acoes">${conteudo.acoes}</div>
    </div>`;
  document.body.appendChild(fundo);

  function fechar() {
    marcarAlertaVisto(chave);
    document.removeEventListener("keydown", aoTeclar);
    fundo.remove();
    if (antes && antes.focus) antes.focus();
  }
  function aoTeclar(ev) { if (ev.key === "Escape") fechar(); }

  fundo.addEventListener("click", (ev) => {
    if (ev.target === fundo || ev.target.closest("[data-fecha]")) fechar();
  });
  document.addEventListener("keydown", aoTeclar);
  fundo.querySelector(".alerta-acoes > *").focus();
}
