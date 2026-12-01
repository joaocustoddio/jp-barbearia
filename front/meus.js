/* =====================================================
   meus.js — Meus horários (meus.html).

   O cliente digita o WhatsApp, vê os próximos agendamentos e cancela.
   Mesmas rotas de antes (consultar e cancelar pelo telefone). O cancelamento
   pede confirmação na própria página, sem janela do navegador.
   ===================================================== */

function escMeus(txt) {
  const d = document.createElement("div");
  d.textContent = txt == null ? "" : String(txt);
  return d.innerHTML;
}

function dataCompletaBR(iso) {
  const [ano, mes, dia] = String(iso).split("-");
  return `${dia}/${mes}/${ano}`;
}

async function buscarMeusHorarios(ev) {
  ev.preventDefault();
  const tel = document.getElementById("meus-telefone").value.trim();
  const erro = document.getElementById("meus-erro");
  const lista = document.getElementById("meus-lista");
  erro.textContent = "";
  lista.innerHTML = "";
  if (!/^\d{10,11}$/.test(tel.replace(/\D/g, ""))) {
    erro.textContent = "Digite o WhatsApp com DDD.";
    return;
  }
  lista.innerHTML = `<p class="texto-suave">Buscando seus horários…</p>`;
  let ags;
  try {
    ags = await API.consultarAgendamentos(tel);
  } catch (e) {
    lista.innerHTML = "";
    erro.textContent = e.message || "Não foi possível buscar seus horários.";
    return;
  }
  if (!ags.length) {
    lista.innerHTML = `<p class="texto-suave">Nenhum agendamento futuro para esse WhatsApp.</p>`;
    return;
  }
  lista.innerHTML = ags.map((a) => `
    <div class="canc-item cartao" data-id="${a.id}">
      <div class="canc-item-info">
        <strong>${dataCompletaBR(a.data)} às ${String(a.hora).slice(0, 5)}</strong>
        <span>${escMeus(a.servico_nome)} · ${escMeus(a.barbeiro_nome)}</span>
      </div>
      <div class="canc-acoes">${BOTAO_CANCELAR}</div>
    </div>`).join("");
  lista.onclick = (e) => cancelarMeuHorario(e, tel);
}

const ESPERA_CONFIRMAR_MS = 500;   // toque duplo não confirma o cancelamento

const BOTAO_CANCELAR = `<button class="btn-cancelar-item" type="button" data-acao="pedir">Cancelar</button>`;

async function cancelarMeuHorario(ev, telefone) {
  const botao = ev.target.closest("button[data-acao]");
  if (!botao) return;
  const item = botao.closest(".canc-item");
  const area = item.querySelector(".canc-acoes");
  const acao = botao.dataset.acao;

  // Primeiro toque: pergunta na própria página, com "Não" pra desistir.
  if (acao === "pedir") {
    area.dataset.armadoEm = String(Date.now());
    area.innerHTML = `
      <span class="texto-suave">Cancelar este horário? Não dá pra desfazer.</span>
      <button class="btn-cancelar-item secundario" type="button" data-acao="nao">Não</button>
      <button class="btn-cancelar-item" type="button" data-acao="sim">Sim, cancelar</button>`;
    return;
  }
  if (acao === "nao") { area.innerHTML = BOTAO_CANCELAR; return; }

  // "Sim": o segundo toque de um toque duplo (< meio segundo) não confirma.
  if (Date.now() - Number(area.dataset.armadoEm) < ESPERA_CONFIRMAR_MS) return;
  botao.disabled = true;
  botao.textContent = "Cancelando…";
  try {
    await API.cancelarAgendamentoCliente(Number(item.dataset.id), telefone);
    item.classList.add("cancelado");
    area.innerHTML = `<span class="canc-ok">Cancelado ✓</span>`;
  } catch (e) {
    area.innerHTML = BOTAO_CANCELAR;
    document.getElementById("meus-erro").textContent = e.message || "Não foi possível cancelar.";
  }
}

montarLayout("meus");
document.getElementById("meus-form").addEventListener("submit", buscarMeusHorarios);
mostrarAlertaFila();
