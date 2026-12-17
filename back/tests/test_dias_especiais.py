"""
Dias especiais (painel → Expediente): o dono cadastra, altera e apaga uma data
com horário próprio. Conexão falsa: nada de banco.
"""
import json
from datetime import date, datetime, timedelta, timezone

import jwt
import pytest

import app
import dias_especiais
import rotas_admin_agenda
import validacoes

TODOS = dias_especiais.todos   # o de verdade (o conftest troca por "nenhum dia")
HOJE = date(2026, 12, 17)


class Conexao:
    def __init__(self, agendamentos=(), dias=()):
        self.sql = []
        self.agendamentos = list(agendamentos)   # horas 'HH:MM' do dia
        self.dias = list(dias)                    # linhas de dias_especiais
        self.commits = 0

    def execute(self, sql, params=None):
        texto = " ".join(sql.split()).lower()
        self.sql.append((texto, params))
        if texto.startswith("select hora from agendamentos"):
            linhas = [{"hora": h} for h in self.agendamentos]
        elif texto.startswith("select data, inicio, fim from dias_especiais"):
            linhas = self.dias
        elif texto.startswith("delete from dias_especiais"):
            linhas = [{"data": params[0]}] if any(d["data"] == params[0] for d in self.dias) else []
        else:
            linhas = []

        class _C:
            def fetchall(self_inner):
                return linhas

            def fetchone(self_inner):
                return linhas[0] if linhas else None
        return _C()

    def commit(self):
        self.commits += 1

    def close(self):
        pass


def cabecalho(papel="master", barbeiro_id=None):
    token = jwt.encode(
        {"admin_id": 1, "papel": papel, "barbeiro_id": barbeiro_id,
         "exp": datetime.now(timezone.utc) + timedelta(hours=1)},
        app.app.config["SECRET_KEY"], algorithm="HS256")
    return {"Authorization": "Bearer %s" % token}


@pytest.fixture
def ambiente(monkeypatch):
    conn = Conexao()
    monkeypatch.setattr(rotas_admin_agenda, "get_connection", lambda: conn)
    monkeypatch.setattr(rotas_admin_agenda, "data_hoje", lambda: HOJE)
    monkeypatch.setattr(validacoes, "data_hoje", lambda: HOJE)
    return conn


@pytest.fixture
def cliente():
    return app.app.test_client()


def salvar(cliente, data, inicio="09:00", fim="14:00", papel="master"):
    r = cliente.put(f"/api/admin/dias-especiais/{data}", json={"inicio": inicio, "fim": fim},
                    headers=cabecalho(papel, None if papel == "master" else 2))
    return r.status_code, json.loads(r.data)


def test_salva_o_dia_e_esquece_a_lista_em_memoria(cliente, ambiente):
    dias_especiais._cache["dias"] = {"velho": ("09:00", "10:00")}
    status, corpo = salvar(cliente, "2026-12-20")
    assert status == 200
    assert corpo["mensagem"] == "Dia 20/12/2026 salvo: 09:00 às 14:00."
    sql, params = next(s for s in ambiente.sql if s[0].startswith("insert into dias_especiais"))
    assert "on conflict (data) do update" in sql
    assert params == ("2026-12-20", "09:00", "14:00")
    assert ambiente.commits == 1
    assert dias_especiais._cache["dias"] is None


@pytest.mark.parametrize("data, inicio, fim", [
    ("2026-12-16", "09:00", "14:00"),   # passou
    ("2026-13-40", "09:00", "14:00"),   # data que não existe
    ("2026-12-20", "14:00", "09:00"),   # fecha antes de abrir
    ("2026-12-20", "09:00", "09:00"),
    ("2026-12-20", "9h", "14:00"),
])
def test_recusa_dado_ruim(cliente, ambiente, data, inicio, fim):
    status, corpo = salvar(cliente, data, inicio, fim)
    assert status == 400 and corpo["erro"]
    assert not any(s[0].startswith("insert") for s in ambiente.sql)


def test_barbeiro_nao_mexe(cliente, ambiente):
    status, _ = salvar(cliente, "2026-12-20", papel="barbeiro")
    assert status == 403
    r = cliente.get("/api/admin/dias-especiais", headers=cabecalho("barbeiro", 2))
    assert r.status_code == 403


def test_avisa_do_agendamento_que_fica_fora_do_horario_novo(cliente, ambiente):
    ambiente.agendamentos = ["09:00", "13:30", "14:00"]
    _, corpo = salvar(cliente, "2026-12-20", "09:00", "14:00")
    assert corpo["mensagem"].endswith("Atenção: 1 agendamento nesse dia fica fora do horário. Confira a agenda.")


def test_lista_so_de_hoje_em_diante_em_ordem(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(dias_especiais, "todos", lambda: {
        "2026-12-27": ("09:00", "14:00"), "2026-12-10": ("09:00", "12:00"),
        "2026-12-20": ("09:00", "14:00")})
    r = cliente.get("/api/admin/dias-especiais", headers=cabecalho())
    assert json.loads(r.data) == [{"data": "2026-12-20", "inicio": "09:00", "fim": "14:00"},
                                  {"data": "2026-12-27", "inicio": "09:00", "fim": "14:00"}]


def test_apagar_domingo_avisa_de_quem_tinha_marcado(cliente, ambiente):
    ambiente.dias = [{"data": "2026-12-20", "inicio": "09:00", "fim": "14:00"}]
    ambiente.agendamentos = ["10:00", "11:00"]
    r = cliente.delete("/api/admin/dias-especiais/2026-12-20", headers=cabecalho())
    assert r.status_code == 200
    assert json.loads(r.data)["mensagem"] == (
        "Dia 20/12/2026 voltou ao normal. Atenção: 2 agendamentos nesse dia ficam fora do horário. "
        "Confira a agenda.")


def test_apagar_sabado_nao_avisa(cliente, ambiente):
    ambiente.dias = [{"data": "2026-12-26", "inicio": "08:00", "fim": "15:00"}]
    ambiente.agendamentos = ["10:00"]
    r = cliente.delete("/api/admin/dias-especiais/2026-12-26", headers=cabecalho())
    assert json.loads(r.data)["mensagem"] == "Dia 26/12/2026 voltou ao normal."


def test_apagar_dia_que_nao_existe(cliente, ambiente):
    r = cliente.delete("/api/admin/dias-especiais/2026-12-21", headers=cabecalho())
    assert r.status_code == 404


def test_lista_em_memoria_vai_ao_banco_uma_vez_e_de_novo_depois_de_mudar(monkeypatch):
    conn = Conexao(dias=[{"data": "2026-12-20", "inicio": "09:00", "fim": "14:00"}])
    idas = []
    monkeypatch.setattr(dias_especiais, "get_connection", lambda: idas.append(1) or conn)
    dias_especiais.esquecer()
    assert TODOS() == {"2026-12-20": ("09:00", "14:00")}
    assert TODOS() == {"2026-12-20": ("09:00", "14:00")}
    assert len(idas) == 1
    dias_especiais.salvar(conn, "2026-12-27", "09:00", "14:00")
    conn.dias.append({"data": "2026-12-27", "inicio": "09:00", "fim": "14:00"})
    assert "2026-12-27" in TODOS()
    assert len(idas) == 2
    dias_especiais.esquecer()


# ------------------------------------------- almoço fixo fora nos dias especiais

def test_almoco_fixo_nao_vale_em_dia_especial(dias_do_jp):
    assert dias_especiais.almoco_fixo_no_dia("12:00", "2026-12-20") is None
    assert dias_especiais.almoco_fixo_no_dia("12:00", "2026-12-21") == "12:00"
    assert dias_especiais.almoco_fixo_no_dia(None, "2026-12-21") is None


class ConexaoAgenda:
    """Barbeiro com almoço fixo às 12:00 e um almoço marcado só pro dia 27 às 10:00."""

    def execute(self, sql, params=None):
        texto = " ".join(sql.split()).lower()
        if "almoco_fixo from barbeiros where id" in texto:
            linhas = [{"almoco_fixo": "12:00"}]
        elif texto.startswith("select hora, duracao_min, motivo from bloqueios"):
            linhas = [{"hora": "10:00", "duracao_min": 60, "motivo": "Almoço"}] if params[0] == "2026-12-27" else []
        else:
            linhas = []

        class _C:
            def fetchall(self_inner):
                return linhas

            def fetchone(self_inner):
                return linhas[0] if linhas else None
        return _C()


def test_janelas_sem_almoco_fixo_no_domingo_aberto(dias_do_jp):
    import agendamentos
    motivos = lambda data: [(j.inicio, j.motivo) for j in agendamentos.janelas_ocupadas(ConexaoAgenda(), data, 2, 30)[0]]
    assert motivos("2026-12-20") == []                       # dia especial: livre de 9h às 14h
    assert motivos("2026-12-21") == [(12 * 60, "almoco")]     # dia normal: almoço fixo
    assert motivos("2026-12-27") == [(10 * 60, "almoco")]     # almoço marcado no dia continua
