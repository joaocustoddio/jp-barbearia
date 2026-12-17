"""
rotas_publicas.py
-----------------
Rotas abertas, usadas pelo site do cliente: catálogo de serviços, barbeiros,
criação/consulta/cancelamento do próprio agendamento.

A rota /api/horarios-disponiveis fica em app.py — os testes injetam a conexão
de banco por lá (monkeypatch em app.get_connection / app.horario_efetivo).
"""

import re
from datetime import datetime, timedelta

from flask import request, jsonify

from agendamentos import _data_br, _processar_novo_agendamento
from config import agora_br, FUSO_BR, NOMES_DIAS, data_hoje
from horarios import hhmm_para_min
from precos import catalogo_na_data
from database import get_connection
import dias_especiais
from extensoes import app, limiter
from validacoes import dia_fechado, horario_do_dia, validar_telefone
import notificacoes


@app.route("/api/servicos", methods=["GET"])
def listar_servicos():
    """Cardápio do site e do painel. Só os ativos: serviço desativado continua
    na tabela por causa do histórico, mas não pode mais ser marcado."""
    data = request.args.get('data') or data_hoje().isoformat()
    try:
        data = datetime.strptime(data, '%Y-%m-%d').date().isoformat()
    except (TypeError, ValueError):
        return jsonify({'erro':'Data inválida.'}), 400
    conn = get_connection()
    servicos = catalogo_na_data(conn, data)
    conn.close()
    return jsonify([dict(s) for s in servicos])


@app.route("/api/barbeiros", methods=["GET"])
def listar_barbeiros():
    """Retorna os barbeiros ativos. Usado pro cliente escolher no chat."""
    conn = get_connection()
    barbeiros = conn.execute(
        "SELECT id, nome, foto FROM barbeiros WHERE ativo = 1 ORDER BY id"
    ).fetchall()
    conn.close()
    return jsonify([dict(b) for b in barbeiros])


@app.route("/api/funcionamento", methods=["GET"])
def funcionamento():
    """Horário da BARBEARIA (não de cada barbeiro): hoje e a semana, pra
    página inicial. Mesmas regras de horario_do_dia e DIAS_FECHADOS."""
    hoje = data_hoje()
    agora = agora_br()
    agora_min = agora.hour * 60 + agora.minute

    def do_dia(data):
        iso = data.isoformat()
        fechado = dia_fechado(iso)[0]
        abertura, fechamento = horario_do_dia(iso)
        return {"fechado": fechado, "abertura": None if fechado else abertura,
                "fechamento": None if fechado else fechamento}

    info = do_dia(hoje)
    aberto = (not info["fechado"]
              and hhmm_para_min(info["abertura"]) <= agora_min < hhmm_para_min(info["fechamento"]))
    segunda = hoje - timedelta(days=hoje.weekday())
    semana = [dict(do_dia(segunda + timedelta(days=i)), dia=NOMES_DIAS[i]) for i in range(7)]
    # Dias com horário especial daqui pra frente (o agendar.html libera os domingos abertos).
    especiais = sorted((d, h) for d, h in dias_especiais.todos().items() if d >= hoje.isoformat())
    return jsonify({"hoje": dict(info, data=hoje.isoformat(), aberto_agora=aberto),
                    "semana": semana,
                    "dias_especiais": [{"data": d, "inicio": i, "fim": f} for d, (i, f) in especiais]})


@app.route("/api/agendamentos", methods=["POST"])
def criar_agendamento():
    """Agendamento pelo cliente (site público) — exige antecedência e telefone."""
    dados = request.get_json(silent=True)
    if not dados:
        return jsonify({"erro": "Corpo da requisição inválido ou ausente"}), 400
    corpo, status = _processar_novo_agendamento(
        dados, exigir_antecedencia=True, exigir_telefone=True, avisar_equipe=True,
        checar_bloqueio=True, recusar_dia_de_fila=True
    )
    return jsonify(corpo), status


@app.route("/api/agendamentos/consultar", methods=["GET"])
@limiter.limit("10 per minute")
def consultar_agendamentos_cliente():
    """Público: lista os agendamentos ainda por vir de um telefone, pro cliente
    consultar e cancelar pelo site. ?telefone=...

    Identifica pelo telefone, como sempre foi. Chegou a exigir um código
    assinado, mas isso obrigava o cliente a guardar 150 caracteres pra cancelar
    um corte — decisão do João em 21/10/2026 de voltar atrás. O limite de
    tentativas por minuto continua, pra não virar ferramenta de varredura."""
    telefone = (request.args.get("telefone") or "").strip()
    if not telefone:
        return jsonify({"erro": "Informe o telefone"}), 400
    valido, erro = validar_telefone(telefone)
    if not valido:
        return jsonify({"erro": erro}), 400
    tel_num = re.sub(r"\D", "", telefone)
    agora = agora_br()
    conn = get_connection()
    rows = conn.execute(
        r"""SELECT agendamentos.id, agendamentos.data, agendamentos.hora,
                   servicos.nome  AS servico_nome,
                   barbeiros.nome AS barbeiro_nome
            FROM agendamentos
            JOIN clientes  ON agendamentos.cliente_id  = clientes.id
            JOIN servicos  ON agendamentos.servico_id  = servicos.id
            JOIN barbeiros ON agendamentos.barbeiro_id = barbeiros.id
            WHERE regexp_replace(COALESCE(clientes.telefone, ''), '\D', '', 'g') = %s
              AND agendamentos.status NOT IN ('cancelado', 'concluido')
              AND (agendamentos.data::date + agendamentos.hora::time) > %s
            ORDER BY agendamentos.data, agendamentos.hora""",
        (tel_num, agora.replace(tzinfo=None))
    ).fetchall()
    conn.close()
    return jsonify([dict(r) for r in rows])


@app.route("/api/agendamentos/cancelar", methods=["POST"])
@limiter.limit("10 per minute")
def cancelar_agendamento_cliente():
    """Público: cliente cancela o próprio agendamento conferindo o telefone.
    Corpo: { agendamento_id, telefone }.

    Sem código assinado, por decisão do João em 21/10/2026: fazia o cliente
    guardar um código enorme. Seguem de pé a trava da linha no banco, a recusa
    de cancelar horário que já passou e o limite de tentativas."""
    dados = request.get_json(silent=True) or {}
    if not isinstance(dados, dict):
        return jsonify({"erro": "Corpo da requisição inválido"}), 400
    agendamento_id = dados.get("agendamento_id")
    telefone = dados.get("telefone")
    if type(agendamento_id) is not int or agendamento_id <= 0 or not isinstance(telefone, str) or not telefone.strip():
        return jsonify({"erro": "Agendamento e telefone são obrigatórios"}), 400
    valido, erro = validar_telefone(telefone)
    if not valido:
        return jsonify({"erro": erro}), 400
    tel_num = re.sub(r"\D", "", telefone)
    conn = get_connection()
    row = conn.execute(
        r"""SELECT agendamentos.id, agendamentos.data, agendamentos.hora, agendamentos.status,
                   clientes.nome AS cliente, servicos.nome AS servico,
                   barbeiros.nome AS barbeiro
            FROM agendamentos
            JOIN clientes ON agendamentos.cliente_id = clientes.id
            JOIN servicos ON agendamentos.servico_id = servicos.id
            JOIN barbeiros ON agendamentos.barbeiro_id = barbeiros.id
            WHERE agendamentos.id = %s
              AND regexp_replace(COALESCE(clientes.telefone, ''), '\D', '', 'g') = %s
            FOR UPDATE OF agendamentos""",
        (agendamento_id, tel_num)
    ).fetchone()
    if not row:
        conn.close()
        return jsonify({"erro": "Agendamento não encontrado para esse telefone"}), 404
    inicio = datetime.fromisoformat(f"{row['data']}T{row['hora']}").replace(tzinfo=FUSO_BR)
    if row["status"] in ("cancelado", "concluido") or inicio <= agora_br():
        conn.close()
        return jsonify({"erro": "Este agendamento não pode mais ser cancelado pelo site."}), 409
    # cancelado_por fica com o telefone: é o que identifica quem cancelou pelo
    # site (a pessoa não tem login).
    atualizado = conn.execute(
        """UPDATE agendamentos
           SET status = 'cancelado', cancelado_em = now(),
               cancelado_por = %s, cancelado_via = 'site'
           WHERE id = %s AND status NOT IN ('cancelado', 'concluido')
           RETURNING id""",
        (tel_num, agendamento_id)
    ).fetchone()
    if not atualizado:
        conn.close()
        return jsonify({"erro": "Este agendamento não pode mais ser cancelado pelo site."}), 409
    conn.commit()
    conn.close()

    notificacoes.avisar_cancelamento(
        cliente=row["cliente"], servico=row["servico"], barbeiro=row["barbeiro"],
        data_br=_data_br(row["data"]), hora=row["hora"],
    )
    return jsonify({"mensagem": "Agendamento cancelado com sucesso."})
