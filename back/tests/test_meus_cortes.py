"""
GET /api/admin/meus-cortes — a tela "Meus cortes" do barbeiro: os cortes dele
num período (dia ou semana) e quanto ele ganha em cada um. Só barbeiro usa;
o dono tem a Contagem e o Dashboard. Conexão falsa, sem banco.
"""
import json

import app
import relatorios
from test_criar_cancelar import cabecalho_admin


class _Cursor:
    def __init__(self, linhas):
        self._linhas = list(linhas)

    def fetchall(self):
        return self._linhas


class Conexao:
    def __init__(self, linhas=()):
        self.linhas = linhas
        self.executados = []

    def execute(self, sql, params=None):
        self.executados.append((" ".join(sql.split()).lower(), params))
        return _Cursor(self.linhas)

    def close(self):
        pass


LINHAS = [
    {"data": "2026-12-04", "hora": "10:00", "cliente_nome": "Bruno", "servico_nome": "Corte + Barba", "ganho": 30.0},
    {"data": "2026-12-04", "hora": "16:00", "cliente_nome": "Pedro", "servico_nome": "Degradê", "ganho": 21.0},
    {"data": "2026-12-03", "hora": "09:00", "cliente_nome": "Carlos", "servico_nome": "Barba", "ganho": 12.0},
]


def pedir(monkeypatch, papel="barbeiro", barbeiro_id=2, qs="inicio=2026-11-30&fim=2026-12-04", linhas=LINHAS):
    conn = Conexao(linhas)
    monkeypatch.setattr(relatorios, "get_connection", lambda: conn)
    r = app.app.test_client().get("/api/admin/meus-cortes?" + qs, headers=cabecalho_admin(papel, barbeiro_id))
    return r.status_code, json.loads(r.data), conn


def test_lista_os_cortes_e_soma_o_que_ele_ganha(monkeypatch):
    status, corpo, _ = pedir(monkeypatch)
    assert status == 200
    assert corpo["quantidade"] == 3
    assert corpo["total_ganho"] == 63.0
    assert corpo["cortes"][0] == {"data": "2026-12-04", "hora": "10:00", "cliente_nome": "Bruno",
                                  "servico_nome": "Corte + Barba", "ganho": 30.0}
    assert (corpo["inicio"], corpo["fim"]) == ("2026-11-30", "2026-12-04")


def test_so_do_proprio_barbeiro_sem_cancelados_e_com_a_comissao_do_atendimento(monkeypatch):
    _, _, conn = pedir(monkeypatch)
    sql, params = conn.executados[0]
    assert "agendamentos.barbeiro_id = %s" in sql
    assert "status != 'cancelado'" in sql
    assert "coalesce(agendamentos.comissao_pct, barbeiros.comissao_pct)" in sql
    assert list(params) == [2, "2026-11-30", "2026-12-04"]


def test_nao_manda_preco_nem_total_da_casa(monkeypatch):
    _, corpo, conn = pedir(monkeypatch)
    assert set(corpo) == {"inicio", "fim", "cortes", "quantidade", "total_ganho"}
    assert "servico_preco" not in conn.executados[0][0].split(" from ")[0]


def test_dia_sem_corte(monkeypatch):
    status, corpo, _ = pedir(monkeypatch, linhas=[], qs="inicio=2026-12-04&fim=2026-12-04")
    assert status == 200 and corpo["cortes"] == [] and corpo["total_ganho"] == 0


def test_dono_e_salao_nao_usam(monkeypatch):
    for papel, bid in (("master", None), ("salao", None)):
        status, _, conn = pedir(monkeypatch, papel=papel, barbeiro_id=bid)
        assert status == 403 and conn.executados == []


def test_datas_invalidas(monkeypatch):
    for qs in ("inicio=2026-12-04", "inicio=ontem&fim=2026-12-04", "inicio=2026-12-05&fim=2026-12-04",
               "inicio=2026-10-01&fim=2026-12-04"):   # faixa ao contrário ou grande demais
        status, _, conn = pedir(monkeypatch, qs=qs)
        assert status == 400, qs
        assert conn.executados == []
