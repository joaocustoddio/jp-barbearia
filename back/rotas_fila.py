"""
rotas_fila.py
-------------
Rotas da fila online de fim de ano:
- públicas: ver a fila de hoje, entrar, acompanhar a vez e sair (pelo token);
- painel: períodos de fila (só o dono).
Regras em fila.py; banco em fila_dados.py.
"""

import re
import threading
from datetime import datetime, timedelta
from time import monotonic as _relogio

import psycopg2.errors
from flask import g, jsonify, request

from agendamentos import (
    MENSAGEM_CLIENTE_BLOQUEADO, _processar_novo_agendamento, buscar_ou_criar_cliente,
    cliente_esta_bloqueado,
)
from auth import barbeiro_do_escopo, somente_master, token_requerido
from horarios import min_para_hhmm
import notificacoes
from config import (FILA_ULTIMA_ENTRADA_ANTES_MIN, INTERVALO_MINUTOS, TOLERANCIA_FILA_MIN, agora_br,
                    data_hoje)
from database import get_connection
from extensoes import app, limiter
from precos import servico_na_data
from validacoes import dia_fechado, validar_nome, validar_telefone
import fila
import fila_dados

MSG_REPETIDO = ("Esse telefone já está na fila. Abra o link que você recebeu "
                "ou saia da fila antes de entrar de novo.")
MSG_FECHOU_BARBEIRO = "A fila de hoje já fechou para esse barbeiro."
MSG_FECHOU = "A fila de hoje já fechou."
MSG_NAO_ABRIU = "A fila de hoje ainda não abriu."
MSG_NAO_CHEGOU = "Esse barbeiro ainda não chegou. Escolha outro ou \"Qualquer um\"."
MSG_SEM_FILA = "Hoje o atendimento é com horário marcado. Agende pelo site."
# Química demora e não cabe na fila: só com horário marcado (o barbeiro ainda
# pode pôr na fila pelo painel, se quiser abrir exceção).
CATEGORIA_QUIMICA = "Química"
MSG_QUIMICA = "Serviços de química só com horário marcado, fora dos dias de fila."
MSG_LINK = "Esse link não vale mais."


# Limites de tentativa. Atrás do proxy do Render todos os clientes chegam com
# o mesmo IP, então contar por IP faria 10 pessoas esperando se bloquearem.
# A consulta conta por lugar na fila; a entrada, por telefone.
def _chave_token():
    return "fila-token:" + str((request.view_args or {}).get("token", ""))


def _chave_telefone():
    dados = request.get_json(silent=True)
    tel = dados.get("telefone") if isinstance(dados, dict) else None
    numero = re.sub(r"\D", "", tel) if isinstance(tel, str) else ""
    return "fila-tel:" + (numero or request.remote_addr or "")


def _agora_min():
    agora = agora_br()
    return agora.hour * 60 + agora.minute


def _abertos(dia):
    """Barbeiros que trabalham hoje e estão dentro do expediente agora."""
    return [b for b in dia.barbeiros if b.id in dia.abertos_agora]


def _espera_para_novo(dia, barbeiro_id, duracao):
    """Minutos de espera de quem entrar agora (None se ninguém atende): conta
    simples com quem está esperando esse barbeiro (ou todos, em "qualquer um")."""
    novo = fila.Lugar(id=10 ** 9, barbeiro_id=barbeiro_id, atendido_por=None,
                      status="aguardando", duracao_min=duracao)
    est = fila.estimar_fila(dia.agora_min, _abertos(dia), dia.lugares + [novo])
    if novo.id not in est:
        return None
    esperando = [l for l in dia.lugares if l.status == "aguardando"
                 and (barbeiro_id is None or l.barbeiro_id == barbeiro_id)]
    return fila.espera_simples(esperando, len(_abertos(dia)) if barbeiro_id is None else 1)


def _espera_do_lugar(dia, lugar_id, lugares):
    """Espera de quem já está na fila: conta simples com quem está na frente."""
    meu = next(l for l in lugares if l.id == lugar_id)
    barbeiros = len(_abertos(dia)) if meu.barbeiro_id is None and meu.status != "chamado" else 1
    return fila.espera_simples(fila.na_frente(lugar_id, lugares), barbeiros)


def _ultima_entrada(b):
    """Minuto da última entrada pelo site na fila do barbeiro `b`."""
    return b.fechamento - FILA_ULTIMA_ENTRADA_ANTES_MIN


def _motivo_fechada(dia, barbeiro_id, duracao):
    """None se dá pra entrar na fila de `barbeiro_id` (None = qualquer um); senão a mensagem."""
    trabalhando = {b.id: b for b in dia.barbeiros}
    if barbeiro_id is not None:
        ausente = dia.ausentes.get(barbeiro_id)
        if ausente:
            if dia.agora_min < ausente.abertura:
                return MSG_NAO_ABRIU
            return MSG_NAO_CHEGOU if dia.agora_min < _ultima_entrada(ausente) else MSG_FECHOU_BARBEIRO
        if barbeiro_id not in trabalhando:
            return MSG_FECHOU_BARBEIRO
        if barbeiro_id not in dia.abertos_agora:
            return MSG_NAO_ABRIU if dia.agora_min < trabalhando[barbeiro_id].abertura else MSG_FECHOU_BARBEIRO
        if dia.agora_min >= _ultima_entrada(trabalhando[barbeiro_id]):
            return MSG_FECHOU_BARBEIRO
    elif not dia.abertos_agora:
        # Barbeiro que ainda não chegou conta como "vai abrir" até a última entrada dele.
        ainda_vai_abrir = (any(dia.agora_min < b.abertura for b in dia.barbeiros)
                           or any(dia.agora_min < _ultima_entrada(b) for b in dia.ausentes.values()))
        return MSG_NAO_ABRIU if ainda_vai_abrir else MSG_FECHOU
    elif all(dia.agora_min >= _ultima_entrada(b) for b in _abertos(dia)):
        return MSG_FECHOU
    if not fila.cabe_mais_um(dia.agora_min, _abertos(dia), dia.lugares, barbeiro_id, duracao):
        return MSG_FECHOU_BARBEIRO if barbeiro_id is not None else MSG_FECHOU
    return None


# -------------------------------------------------------
# CÓPIA CURTA DO DIA (só nas leituras do cliente)
# -------------------------------------------------------
# Todo cliente com a página da fila aberta pergunta a cada 15 s, e todos querem
# o mesmo dia. Em vez de ~8 idas ao banco por pergunta, o dia é lido uma vez e
# serve todo mundo por alguns segundos (e nunca de um minuto pro outro). Toda
# requisição que escreve (entrar, sair, chamar, painel...) apaga a cópia na hora.
# A cópia é do processo: o Render roda 1 worker. Com mais, a escrita só apagaria
# a do próprio worker (as dos outros venceriam sozinhas nos 10 s).
_CACHE_SEGUNDOS = 10
_cache_lock = threading.Lock()
_cache = {}            # nome -> (chave, expira_em, valor)
_cache_geracao = 0


def esquecer_cache_fila():
    global _cache_geracao
    with _cache_lock:
        _cache.clear()
        _cache_geracao += 1


def _do_cache(chave, calcular):
    """O valor guardado de `chave` ou `calcular()`. Só guarda se nada escreveu
    enquanto calculava (senão guardaria o que acabou de mudar)."""
    with _cache_lock:
        item = _cache.get(chave[0])
        if item and item[0] == chave and item[1] > _relogio():
            return item[2]
        geracao = _cache_geracao
    valor = calcular()
    with _cache_lock:
        if geracao == _cache_geracao:
            _cache[chave[0]] = (chave, _relogio() + _CACHE_SEGUNDOS, valor)
    return valor


@app.teardown_request
def _esquecer_cache_se_escreveu(_exc):
    if request.method in ("POST", "PUT", "PATCH", "DELETE"):
        esquecer_cache_fila()


# -------------------------------------------------------
# PÚBLICAS
# -------------------------------------------------------

@app.route("/api/fila/hoje", methods=["GET"])
def fila_de_hoje():
    """Como está a fila agora: por barbeiro e "qualquer um". Sem nomes de clientes."""
    hoje = data_hoje().isoformat()
    agora = _agora_min()
    return jsonify(_do_cache(("hoje", hoje, agora), lambda: _montar_fila_hoje(hoje, agora)))


def _montar_fila_hoje(hoje, agora):
    conn = get_connection()
    em_fila = fila_dados.dia_de_fila(conn, hoje)
    fechado = dia_fechado(hoje)[0]
    if not em_fila or fechado:
        # Fora do dia (ou loja fechada): diz quando a fila volta a funcionar.
        amanha = (data_hoje() + timedelta(days=1)).isoformat()
        proximo = fila_dados.proximo_dia_de_fila(conn, amanha)
        periodo = fila_dados.periodo_vigente(conn, hoje)
        dias_fila = fila_dados.proximos_dias_de_fila(conn, hoje)
        conn.close()
        return {"dia_de_fila": False, "fechado_hoje": bool(em_fila and fechado),
                "proximo_dia_de_fila": proximo, "periodo": periodo, "dias_fila": dias_fila,
                "barbeiros": [],
                "qualquer_um": {"aberta": False, "motivo": "Fila fechada",
                                "esperando": 0, "espera_min": None}}
    dia = fila_dados.carregar_dia(conn, hoje, agora)
    periodo = fila_dados.periodo_vigente(conn, hoje)
    dias_fila = fila_dados.proximos_dias_de_fila(conn, hoje)
    conn.close()

    trabalhando = {b.id for b in dia.barbeiros}
    barbeiros = []
    for bid, nome in sorted(dia.nomes.items()):
        motivo = None
        if bid not in trabalhando and bid not in dia.ausentes:
            motivo = "De folga hoje"
        else:
            fechada = _motivo_fechada(dia, bid, INTERVALO_MINUTOS)
            if fechada == MSG_NAO_ABRIU:
                motivo = "Ainda não abriu"
            elif fechada == MSG_NAO_CHEGOU:
                motivo = "Ainda não chegou"
            elif fechada:
                motivo = "Fila fechada"
        aberta = motivo is None
        barbeiros.append({
            "id": bid, "nome": nome, "foto": dia.fotos.get(bid),
            "aberta": aberta, "motivo": motivo,
            "esperando": sum(1 for l in dia.lugares
                             if l.status == "aguardando" and l.barbeiro_id == bid),
            "espera_min": _espera_para_novo(dia, bid, INTERVALO_MINUTOS) if aberta else None,
        })
    fechada_qualquer = _motivo_fechada(dia, None, INTERVALO_MINUTOS)
    qualquer_aberta = fechada_qualquer is None
    todos = list(dia.barbeiros) + list(dia.ausentes.values())
    ainda_vai_abrir = [b.abertura for b in todos if dia.agora_min < b.abertura]
    return {
        "dia_de_fila": True,
        "periodo": periodo,
        "dias_fila": dias_fila,
        "ultima_entrada": (min_para_hhmm(max(_ultima_entrada(b) for b in todos))
                           if todos else None),
        "barbeiros": barbeiros,
        "abre_as": (min_para_hhmm(min(ainda_vai_abrir))
                    if ainda_vai_abrir and not dia.abertos_agora else None),
        "qualquer_um": {
            "aberta": qualquer_aberta,
            "motivo": (None if qualquer_aberta else
                       "Ainda não abriu" if fechada_qualquer == MSG_NAO_ABRIU else "Fila fechada"),
            "esperando": sum(1 for l in dia.lugares
                             if l.status == "aguardando" and l.barbeiro_id is None),
            "espera_min": _espera_para_novo(dia, None, INTERVALO_MINUTOS) if qualquer_aberta else None,
        },
    }


@app.route("/api/fila", methods=["POST"])
@limiter.limit("5 per minute", key_func=_chave_telefone)
def entrar_na_fila():
    dados = request.get_json(silent=True)
    if not isinstance(dados, dict):
        return jsonify({"erro": "Dados inválidos."}), 400
    nome = dados.get("nome")
    telefone = dados.get("telefone") or ""
    for valido, erro in (validar_nome(nome), validar_telefone(telefone)):
        if not valido:
            return jsonify({"erro": erro}), 400
    if not telefone.strip():
        return jsonify({"erro": "Telefone é obrigatório"}), 400
    numero = re.sub(r"\D", "", telefone)
    barbeiro_id = dados.get("barbeiro_id")
    if barbeiro_id is not None and (type(barbeiro_id) is not int or barbeiro_id <= 0):
        return jsonify({"erro": "Barbeiro inválido."}), 400

    hoje = data_hoje().isoformat()
    conn = get_connection()
    try:
        if cliente_esta_bloqueado(conn, numero):
            return jsonify({"erro": MENSAGEM_CLIENTE_BLOQUEADO}), 403
        if not fila_dados.dia_de_fila(conn, hoje) or dia_fechado(hoje)[0]:
            return jsonify({"erro": MSG_SEM_FILA}), 409
        servico = servico_na_data(conn, dados.get("servico_id"), hoje)
        if not servico:
            return jsonify({"erro": "Serviço indisponível."}), 400
        if servico.get("categoria") == CATEGORIA_QUIMICA:
            return jsonify({"erro": MSG_QUIMICA}), 400

        # Trava a fila do dia: duas entradas ao mesmo tempo esperam uma a outra.
        conn.execute("SELECT id FROM barbeiros WHERE ativo = 1 FOR UPDATE")
        dia = fila_dados.carregar_dia(conn, hoje, _agora_min())
        if barbeiro_id is not None and barbeiro_id not in dia.nomes:
            return jsonify({"erro": "Barbeiro não encontrado."}), 400

        generico = fila_dados.eh_telefone_generico(conn, numero)
        if not generico and fila_dados.telefone_na_fila(conn, hoje, numero):
            return jsonify({"erro": MSG_REPETIDO}), 409

        duracao = servico["duracao_min"]
        fechada = _motivo_fechada(dia, barbeiro_id, duracao)
        if fechada:
            return jsonify({"erro": fechada}), 409

        cliente_id = buscar_ou_criar_cliente(conn, nome.strip(), numero, None)
        try:
            lugar_id, token = fila_dados.inserir_lugar(
                conn, data=hoje, nome=nome.strip(), telefone=None if generico else numero,
                servico_id=dados.get("servico_id"), duracao_min=duracao,
                barbeiro_id=barbeiro_id, origem="site", cliente_id=cliente_id,
            )
        except psycopg2.errors.UniqueViolation:
            conn.rollback()
            return jsonify({"erro": MSG_REPETIDO}), 409
        conn.commit()
    finally:
        conn.close()

    novo = fila.Lugar(id=lugar_id, barbeiro_id=barbeiro_id, atendido_por=None,
                      status="aguardando", duracao_min=duracao)
    lugares = dia.lugares + [novo]
    est = fila.estimar_fila(dia.agora_min, _abertos(dia), lugares)
    espera = _espera_do_lugar(dia, lugar_id, lugares) if lugar_id in est else None
    return jsonify({"token": token, "posicao": fila.posicao(lugar_id, lugares),
                    "espera_min": espera}), 201


def _iso(valor):
    return valor.isoformat() if hasattr(valor, "isoformat") else valor


@app.route("/api/fila/recuperar", methods=["POST"])
@limiter.limit("5 per minute", key_func=_chave_telefone)
@limiter.limit("60 per minute")   # teto geral: impede varrer uma lista de números
def recuperar_lugar():
    """Quem perdeu a página da fila acha o lugar de novo pelo WhatsApp.
    Mesmo nível de segurança do "Meus agendamentos": quem sabe o número vê a vez."""
    dados = request.get_json(silent=True)
    telefone = dados.get("telefone") if isinstance(dados, dict) else None
    if not isinstance(telefone, str) or not telefone.strip():
        return jsonify({"erro": "Informe o WhatsApp."}), 400
    valido, erro = validar_telefone(telefone)
    if not valido:
        return jsonify({"erro": erro}), 400
    conn = get_connection()
    token = fila_dados.token_ativo_por_telefone(conn, data_hoje().isoformat(),
                                                re.sub(r"\D", "", telefone))
    conn.close()
    if not token:
        return jsonify({"erro": "Não achamos esse WhatsApp na fila de hoje."}), 404
    return jsonify({"token": token})


@app.route("/api/fila/<token>", methods=["GET"])
@limiter.limit("30 per minute", key_func=_chave_token)
def situacao_na_fila(token):
    hoje = data_hoje().isoformat()
    conn = get_connection()
    reg = fila_dados.buscar_por_token(conn, token)
    if not reg or reg["data"] != hoje:
        conn.close()
        return jsonify({"erro": MSG_LINK}), 404

    barbeiro = reg.get("atendido_por_nome") or reg.get("barbeiro_nome") or "Qualquer um"
    corpo = {"status": reg["status"], "posicao": None, "a_frente": None, "espera_min": None,
             "barbeiro": barbeiro, "servico": reg["servico"],
             "chamado_em": _iso(reg.get("chamado_em")), "tolerancia_min": TOLERANCIA_FILA_MIN}
    if reg["status"] not in fila.ATIVOS:
        conn.close()
        return jsonify(corpo)

    agora = _agora_min()
    dia = _do_cache(("dia", hoje, agora), lambda: fila_dados.carregar_dia(conn, hoje, agora))
    conn.close()
    if reg["id"] in {l.id for l in dia.lugares}:
        corpo["posicao"] = fila.posicao(reg["id"], dia.lugares)
        corpo["a_frente"] = corpo["posicao"] - 1
        est = fila.estimar_fila(dia.agora_min, dia.barbeiros, dia.lugares)
        if reg["id"] in est:
            corpo["espera_min"] = _espera_do_lugar(dia, reg["id"], dia.lugares)
    return jsonify(corpo)


@app.route("/api/fila/<token>/indo", methods=["POST"])
@limiter.limit("10 per minute", key_func=_chave_token)
def estou_indo(token):
    """Cliente chamado tocou em "Estou indo": o painel mostra pro barbeiro."""
    conn = get_connection()
    try:
        reg = fila_dados.buscar_por_token(conn, token)
        if not reg:
            return jsonify({"erro": MSG_LINK}), 404
        if reg["status"] != "chamado":
            return jsonify({"erro": "Você ainda não foi chamado."}), 409
        fila_dados.marcar_indo(conn, reg["id"])
    finally:
        conn.close()
    return jsonify({"mensagem": "Te esperamos!"})


@app.route("/api/fila/<token>/sair", methods=["POST"])
@limiter.limit("10 per minute", key_func=_chave_token)
def sair_da_fila(token):
    conn = get_connection()
    try:
        reg = fila_dados.buscar_por_token(conn, token)
        if not reg:
            return jsonify({"erro": MSG_LINK}), 404
        try:
            fila_dados.mudar_status(conn, reg["id"], "sair")
        except fila.TransicaoInvalida as e:
            conn.rollback()
            return jsonify({"erro": str(e)}), 409
    finally:
        conn.close()
    return jsonify({"mensagem": "Você saiu da fila."})


# -------------------------------------------------------
# PAINEL — A FILA DO DIA
# -------------------------------------------------------

MSG_CHAMADO_PENDENTE = "Resolva o cliente chamado antes de chamar outro."
MSG_NINGUEM = "Ninguém esperando."
MSG_ESCOPO = "Esse cliente está na fila de outro barbeiro."


def _pode_mexer(reg, escopo):
    """Barbeiro mexe só na própria fila e na de qualquer um; dono e salão em todas.
    Quem já foi chamado é de quem chamou (um "qualquer um" chamado pelo JP sai do painel do Rian)."""
    if escopo is None:
        return True
    if reg["atendido_por"] is not None:
        return reg["atendido_por"] == escopo
    return reg["barbeiro_id"] in (None, escopo)


def _barbeiro_da_acao(dados, escopo):
    """Barbeiro que está agindo: o próprio (papel barbeiro) ou o escolhido no corpo."""
    if escopo is not None:
        return escopo
    bid = dados.get("barbeiro_id")
    return bid if type(bid) is int and bid > 0 else None


def _whatsapp(reg, nome_barbeiro):
    telefone = reg.get("telefone")
    if not telefone:
        return None
    primeiro = (reg.get("nome") or "").strip().split(" ")[0] or "tudo bem"
    mensagem = (f"Fala, {primeiro}! Chegou sua vez na JP Barbearia com o {nome_barbeiro}. "
                f"Você tem {TOLERANCIA_FILA_MIN} min pra chegar.")
    link = _link_do_lugar(reg.get("token"))
    if link:
        mensagem += f" Veja sua vez: {link}"
    return notificacoes.link_whatsapp(telefone, mensagem)


def _link_do_lugar(token):
    """Página do lugar do cliente ("É sua vez!" + "Estou indo"). O painel mora no
    mesmo site que o cliente usa, então o endereço vem do Origin de quem chamou."""
    origem = request.headers.get("Origin", "")
    if not token or not re.fullmatch(r"https?://[\w.-]+(:\d+)?", origem):
        return None
    return f"{origem}/fila.html?t={token}"


def _serializar(reg, estimativa=None):
    inicio = estimativa.get(reg["id"]) if estimativa else None
    return {
        "id": reg["id"], "nome": reg["nome"], "telefone": reg.get("telefone"),
        "servico": reg.get("servico"), "barbeiro_id": reg["barbeiro_id"],
        "atendido_por": reg["atendido_por"], "status": reg["status"],
        "entrou_em": _iso(reg.get("entrou_em")), "chamado_em": _iso(reg.get("chamado_em")),
        "confirmou_em": _iso(reg.get("confirmou_em")),
        "inicio_estimado": min_para_hhmm(inicio[1]) if inicio else None,
        "agendamento_id": reg.get("agendamento_id"), "origem": reg.get("origem"),
    }


def _chamado_pendente(dia, barbeiro_id):
    return any(l.status == "chamado" and l.atendido_por == barbeiro_id for l in dia.lugares)


@app.route("/api/admin/fila", methods=["GET"])
@token_requerido
def painel_fila():
    hoje = data_hoje().isoformat()
    escopo = barbeiro_do_escopo()
    conn = get_connection()
    regs = fila_dados.lugares_do_dia(conn, hoje)
    dia = fila_dados.carregar_dia(conn, hoje, _agora_min())
    dia_de_fila = fila_dados.dia_de_fila(conn, hoje)
    conn.close()
    est = fila.estimar_fila(dia.agora_min, dia.barbeiros, dia.lugares)
    lugares = []
    for r in regs:
        if not _pode_mexer(r, escopo):
            continue
        item = _serializar(r, est)
        item["whatsapp"] = (_whatsapp(r, dia.nomes.get(r["atendido_por"], ""))
                            if r["status"] == "chamado" else None)
        lugares.append(item)
    return jsonify({
        "dia_de_fila": dia_de_fila,
        "lugares": lugares,
        "barbeiros": [{"id": b.id, "nome": dia.nomes.get(b.id)} for b in dia.barbeiros
                      if escopo is None or b.id == escopo],
        "indisponiveis": sorted(dia.indisponiveis),
        "nomes": {str(k): v for k, v in dia.nomes.items()},
        "tolerancia_min": TOLERANCIA_FILA_MIN,
        # Quem chegou ("Cheguei") e quem ainda não, só em dia de fila.
        "presenca": [{"id": bid, "nome": dia.nomes.get(bid), "presente": bid in dia.presentes,
                      "desde": _iso(dia.presentes.get(bid))}
                     for bid in sorted({b.id for b in dia.barbeiros} | set(dia.ausentes))
                     if dia_de_fila and (escopo is None or bid == escopo)],
    })


@app.route("/api/admin/fila/presenca", methods=["POST"])
@token_requerido
def marcar_presenca():
    """ "Cheguei" / "Sair da fila". O barbeiro marca só a si; dono e salão, qualquer um."""
    dados = request.get_json(silent=True)
    if not isinstance(dados, dict) or type(dados.get("presente")) is not bool:
        return jsonify({"erro": "Dados inválidos."}), 400
    barbeiro_id = _barbeiro_da_acao(dados, barbeiro_do_escopo())
    if barbeiro_id is None:
        return jsonify({"erro": "Escolha o barbeiro."}), 400
    hoje = data_hoje().isoformat()
    conn = get_connection()
    try:
        if not fila_dados.dia_de_fila(conn, hoje) or dia_fechado(hoje)[0]:
            return jsonify({"erro": "Hoje não é dia de fila."}), 409
        if not fila_dados.marcar_presenca(conn, hoje, barbeiro_id, dados["presente"]):
            conn.rollback()
            return jsonify({"erro": "Barbeiro não encontrado."}), 404
        conn.commit()
    finally:
        conn.close()
    return jsonify({"barbeiro_id": barbeiro_id, "presente": dados["presente"]})


@app.route("/api/admin/fila", methods=["POST"])
@token_requerido
def por_na_fila():
    """Quem chegou na porta. Telefone opcional; vale mesmo com a fila "fechada"."""
    dados = request.get_json(silent=True)
    if not isinstance(dados, dict):
        return jsonify({"erro": "Dados inválidos."}), 400
    nome = dados.get("nome")
    telefone = dados.get("telefone") or ""
    for valido, erro in (validar_nome(nome), validar_telefone(telefone)):
        if not valido:
            return jsonify({"erro": erro}), 400
    numero = re.sub(r"\D", "", telefone) or None
    escopo = barbeiro_do_escopo()
    barbeiro_id = dados.get("barbeiro_id")
    if barbeiro_id is not None and (type(barbeiro_id) is not int or barbeiro_id <= 0):
        return jsonify({"erro": "Barbeiro inválido."}), 400
    if escopo is not None and barbeiro_id not in (None, escopo):
        return jsonify({"erro": MSG_ESCOPO}), 403

    hoje = data_hoje().isoformat()
    conn = get_connection()
    try:
        servico = servico_na_data(conn, dados.get("servico_id"), hoje)
        if not servico:
            return jsonify({"erro": "Serviço indisponível."}), 400
        if numero and fila_dados.eh_telefone_generico(conn, numero):
            numero = None
        if numero and fila_dados.telefone_na_fila(conn, hoje, numero):
            return jsonify({"erro": MSG_REPETIDO}), 409
        cliente_id = buscar_ou_criar_cliente(conn, nome.strip(), numero, None)
        try:
            lugar_id, _ = fila_dados.inserir_lugar(
                conn, data=hoje, nome=nome.strip(), telefone=numero,
                servico_id=dados.get("servico_id"), duracao_min=servico["duracao_min"],
                barbeiro_id=barbeiro_id, origem="painel", cliente_id=cliente_id,
            )
        except psycopg2.errors.UniqueViolation:
            conn.rollback()
            return jsonify({"erro": MSG_REPETIDO}), 409
        conn.commit()
    finally:
        conn.close()
    return jsonify({"id": lugar_id}), 201


@app.route("/api/admin/fila/chamar-proximo", methods=["POST"])
@token_requerido
def chamar_proximo():
    dados = request.get_json(silent=True) or {}
    barbeiro_id = _barbeiro_da_acao(dados, barbeiro_do_escopo())
    if barbeiro_id is None:
        return jsonify({"erro": "Escolha o barbeiro."}), 400
    hoje = data_hoje().isoformat()
    conn = get_connection()
    try:
        # Trava a fila: dois barbeiros apertando juntos não chamam a mesma pessoa.
        conn.execute("SELECT id FROM barbeiros WHERE ativo = 1 FOR UPDATE")
        dia = fila_dados.carregar_dia(conn, hoje, _agora_min())
        if _chamado_pendente(dia, barbeiro_id):
            conn.rollback()
            return jsonify({"erro": MSG_CHAMADO_PENDENTE}), 409
        proximo = fila.escolher_proximo(dia.lugares, barbeiro_id)
        if not proximo:
            conn.rollback()
            return jsonify({"erro": MSG_NINGUEM}), 404
        reg = fila_dados.mudar_status(conn, proximo.id, "chamar", barbeiro_id=barbeiro_id)
    finally:
        conn.close()
    return jsonify({"lugar": _serializar(reg),
                    "whatsapp": _whatsapp(reg, dia.nomes.get(barbeiro_id, ""))})


@app.route("/api/admin/fila/<int:lugar_id>/<acao>", methods=["POST"])
@token_requerido
def acao_na_fila(lugar_id, acao):
    acoes = {"chamar": "chamar", "comecar": "comecar", "concluir": "concluir",
             "nao-veio": "nao_veio", "remover": "remover"}
    if acao not in acoes:
        return jsonify({"erro": "Ação desconhecida."}), 404
    acao = acoes[acao]
    dados = request.get_json(silent=True) or {}
    escopo = barbeiro_do_escopo()
    hoje = data_hoje().isoformat()
    conn = get_connection()
    try:
        # Trava o lugar até o fim: dois toques em "Começar" não criam dois
        # atendimentos — o segundo espera e já encontra o lugar em atendimento.
        conn.execute("SELECT id FROM fila WHERE id = %s FOR UPDATE", (lugar_id,))
        reg = fila_dados.buscar_por_id(conn, lugar_id)
        if not reg or reg["data"] != hoje:
            return jsonify({"erro": "Cliente não encontrado na fila de hoje."}), 404
        if not _pode_mexer(reg, escopo):
            return jsonify({"erro": MSG_ESCOPO}), 403
        barbeiro_id = (_barbeiro_da_acao(dados, escopo) or reg["atendido_por"]
                       or reg["barbeiro_id"])
        try:
            fila.proximo_status(reg["status"], acao)   # recusa antes de qualquer efeito
            if acao == "chamar":
                if barbeiro_id is None:
                    return jsonify({"erro": "Escolha o barbeiro."}), 400
                dia = fila_dados.carregar_dia(conn, hoje, _agora_min())
                if _chamado_pendente(dia, barbeiro_id):
                    return jsonify({"erro": MSG_CHAMADO_PENDENTE}), 409
                novo = fila_dados.mudar_status(conn, lugar_id, "chamar", barbeiro_id=barbeiro_id)
                nome_barbeiro = dia.nomes.get(barbeiro_id, "")
                return jsonify({"lugar": _serializar(novo),
                                "whatsapp": _whatsapp(novo, nome_barbeiro)})
            if acao == "comecar":
                if barbeiro_id is None:
                    return jsonify({"erro": "Escolha o barbeiro."}), 400
                agora = agora_br()
                corpo, status = _processar_novo_agendamento({
                    "nome_cliente": reg["nome"], "telefone": reg.get("telefone") or "",
                    "servico_id": reg["servico_id"], "barbeiro_id": barbeiro_id,
                    "data": hoje, "hora": agora.strftime("%H:%M"), "origem": "fila",
                }, exigir_antecedencia=False, permitir_conflito=True)
                if status != 201:
                    return jsonify(corpo), status
                novo = fila_dados.mudar_status(conn, lugar_id, "comecar", barbeiro_id=barbeiro_id,
                                               agendamento_id=corpo["agendamento_id"])
                return jsonify({"lugar": _serializar(novo),
                                "agendamento_id": corpo["agendamento_id"]})
            novo = fila_dados.mudar_status(conn, lugar_id, acao)
        except fila.TransicaoInvalida as e:
            conn.rollback()
            return jsonify({"erro": str(e)}), 409
    finally:
        conn.close()
    return jsonify({"lugar": _serializar(novo)})


# -------------------------------------------------------
# PAINEL — PERÍODOS DE FILA (só o dono)
# -------------------------------------------------------


def _data_valida(valor):
    try:
        return datetime.strptime(valor, "%Y-%m-%d").date().isoformat() == valor
    except (TypeError, ValueError):
        return False


@app.route("/api/admin/periodos-fila", methods=["GET"])
@token_requerido
@somente_master
def listar_periodos_fila():
    conn = get_connection()
    periodos = fila_dados.listar_periodos(conn)
    conn.close()
    return jsonify(periodos)


@app.route("/api/admin/periodos-fila", methods=["POST"])
@token_requerido
@somente_master
def criar_periodo_fila():
    dados = request.get_json(silent=True) or {}
    inicio, fim = dados.get("inicio"), dados.get("fim")
    if not (_data_valida(inicio) and _data_valida(fim)):
        return jsonify({"erro": "Informe as datas de início e fim."}), 400
    if fim < inicio:
        return jsonify({"erro": "A data de fim vem antes da de início."}), 400
    conn = get_connection()
    periodo_id = fila_dados.criar_periodo(conn, inicio, fim, g.usuario.get("admin_id"))
    conn.close()
    return jsonify({"id": periodo_id}), 201


@app.route("/api/admin/periodos-fila/<int:periodo_id>", methods=["DELETE"])
@token_requerido
@somente_master
def apagar_periodo_fila(periodo_id):
    conn = get_connection()
    apagou = fila_dados.apagar_periodo(conn, periodo_id)
    conn.close()
    if not apagou:
        return jsonify({"erro": "Período não encontrado."}), 404
    return jsonify({"mensagem": "Período apagado."})
