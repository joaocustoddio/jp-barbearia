"""
O JP não quer barbeiro vendo faturamento: ele vê o preço de cada cliente
(é o que cobra na cadeira) e o que ele mesmo ganha, mas nenhuma soma da casa.
Aqui ficam a ficha do cliente e a lista da agenda; contagem, relatório e
alterar preço têm os testes nos arquivos deles.

Conexão falsa, como nos outros testes — não precisa de banco.
"""
import json

import app
import rotas_admin_agenda
import rotas_admin_gestao
from test_criar_cancelar import cabecalho_admin


class _Cursor:
    def __init__(self, linhas):
        self._linhas = list(linhas)

    def fetchall(self):
        return self._linhas

    def fetchone(self):
        return self._linhas[0] if self._linhas else None


class ConexaoFalsa:
    def __init__(self, respostas):
        self.respostas = respostas   # [(trecho do sql, linhas)]
        self.executados = []

    def execute(self, sql, params=None):
        consulta = " ".join(sql.split()).lower()
        self.executados.append(consulta)
        for trecho, linhas in self.respostas:
            if trecho in consulta:
                return _Cursor(linhas)
        raise AssertionError("consulta inesperada: %s" % consulta)

    def close(self):
        pass


HISTORICO = [
    {"id": 1, "data": "2026-11-20", "hora": "10:00", "status": "confirmado",
     "forma_pagamento": "pix", "servico": "Degradê", "preco": 40.0, "barbeiro": "Rian"},
    {"id": 2, "data": "2026-11-01", "hora": "10:00", "status": "confirmado",
     "forma_pagamento": None, "servico": "Degradê", "preco": 40.0, "barbeiro": "Rian"},
]


def ficha(monkeypatch, papel, barbeiro_id=None):
    conn = ConexaoFalsa([
        ("from clientes where id", [{"id": 7, "nome": "Ana", "telefone": "11999990000",
                                     "email": None, "criado_em": None}]),
        ("select 1 from agendamentos", [{"?column?": 1}]),
        ("as servico", HISTORICO),
    ])
    monkeypatch.setattr(rotas_admin_gestao, "get_connection", lambda: conn)
    r = app.app.test_client().get("/api/admin/clientes/7", headers=cabecalho_admin(papel, barbeiro_id))
    assert r.status_code == 200
    return json.loads(r.data)


def test_ficha_barbeiro_nao_ve_quanto_o_cliente_ja_gastou(monkeypatch):
    corpo = ficha(monkeypatch, "barbeiro", 2)
    assert "total_gasto" not in corpo
    assert corpo["historico"][0]["preco"] == 40.0     # o preço de cada vez continua


def test_ficha_dono_ve_quanto_o_cliente_ja_gastou(monkeypatch):
    assert ficha(monkeypatch, "master")["total_gasto"] == 80.0


def agenda(monkeypatch, papel, barbeiro_id=None):
    linha = {"id": 1, "data": "2026-12-04", "hora": "10:00", "status": "confirmado",
             "barbeiro_id": 2, "servico_id": 1, "encaixe": False, "forma_pagamento": None,
             "cliente_id": 7, "cliente_nome": "Ana", "cliente_telefone": "",
             "servico_nome": "Degradê", "servico_preco": 50.0, "servico_duracao": 40,
             "comissao_pct": 60, "barbeiro_nome": "Rian"}
    conn = ConexaoFalsa([("from consumos", []), ("from agendamentos", [linha])])
    monkeypatch.setattr(rotas_admin_agenda, "get_connection", lambda: conn)
    r = app.app.test_client().get("/api/admin/agendamentos?data=2026-12-04",
                                  headers=cabecalho_admin(papel, barbeiro_id))
    assert r.status_code == 200
    return json.loads(r.data)[0], conn.executados[0]


def test_agenda_traz_a_comissao_de_cada_atendimento(monkeypatch):
    """É com ela que o painel mostra 'Você ganha hoje' ao barbeiro."""
    item, sql = agenda(monkeypatch, "barbeiro", 2)
    assert "coalesce(agendamentos.comissao_pct, barbeiros.comissao_pct) as comissao_pct" in sql
    assert item["servico_preco"] == 50.0 and item["comissao_pct"] == 60


def test_agenda_do_salao_nao_traz_comissao(monkeypatch):
    item, _ = agenda(monkeypatch, "salao")
    assert "servico_preco" not in item and "comissao_pct" not in item
