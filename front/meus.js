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
      <button class="btn-cancelar-item" type="button">Cancelar</button>
    </div>`).join("");
  lista.onclick = (e) => cancelarMeuHorario(e, tel);
}

async function cancelarMeuHorario(ev, telefone) {
  const botao = ev.target.closest(".btn-cancelar-item");
  if (!botao) return;
  const item = botao.closest(".canc-item");
  // Primeiro toque pede confirmação no próprio botão.
  if (botao.dataset.confirmar !== "1") {
    botao.dataset.confirmar = "1";
    botao.textContent = "Sim, cancelar";
    return;
  }
  botao.disabled = true;
  botao.textContent = "Cancelando…";
  try {
    await API.cancelarAgendamentoCliente(Number(item.dataset.id), telefone);
    item.classList.add("cancelado");
    botao.remove();
    item.querySelector(".canc-item-info").insertAdjacentHTML("beforeend", `<span class="canc-ok">Cancelado ✓</span>`);
  } catch (e) {
    botao.disabled = false;
    botao.dataset.confirmar = "";
    botao.textContent = "Cancelar";
    document.getElementById("meus-erro").textContent = e.message || "Não foi possível cancelar.";
  }
}

montarLayout("meus");
document.getElementById("meus-form").addEventListener("submit", buscarMeusHorarios);
mostrarAlertaFila();
