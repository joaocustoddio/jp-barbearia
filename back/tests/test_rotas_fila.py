"""
Rotas da fila online. O banco fica de fora: fila_dados e os helpers que as
rotas usam são trocados por monkeypatch, e o "dia" é montado no próprio teste.
"""
import json
from datetime import date, datetime, timedelta, timezone

import jwt
import psycopg2.errors
import pytest

import app
import fila_dados
import rotas_fila
from fila import BarbeiroDia, Lugar
from fila_dados import DiaFila
from extensoes import limiter

HOJE = date(2026, 12, 21)                 # segunda, dia de fila
TEL = "11988887777"
MSG_REPETIDO = ("Esse telefone já está na fila. Abra o link que você recebeu "
                "ou saia da fila antes de entrar de novo.")


class Conexao:
    def __init__(self):
        self.executados = []
        self.commits = 0
        self.rollbacks = 0

    def execute(self, sql, params=None):
        self.executados.append(" ".join(sql.split()).lower())

        class _C:
            def fetchall(self_inner):
                return []

            def fetchone(self_inner):
                return None
        return _C()

    def commit(self):
        self.commits += 1

    def rollback(self):
        self.rollbacks += 1

    def close(self):
        pass


def barbeiro(id=1, livre=600, abertura=540, fechamento=1200, ocupadas=()):
    return BarbeiroDia(id=id, abertura=abertura, fechamento=fechamento,
                       livre_a_partir=livre, ocupadas=tuple(ocupadas))


def lugar(id, barbeiro_id=1, dur=30, status="aguardando", atendido_por=None):
    return Lugar(id=id, barbeiro_id=barbeiro_id, atendido_por=atendido_por,
                 status=status, duracao_min=dur)


def dia(barbeiros=None, lugares=(), indisponiveis=(), abertos=None, agora=600,
        ausentes=None, presentes=None):
    barbeiros = [barbeiro()] if barbeiros is None else barbeiros
    return DiaFila(
        ausentes={b.id: b for b in (ausentes or [])}, presentes=presentes or {},
        agora_min=agora, barbeiros=barbeiros, lugares=list(lugares),
        indisponiveis=set(indisponiveis),
        nomes={1: "JP", 2: "Rian", 3: "Gabriel"},
        fotos={1: None, 2: None, 3: None},
        abertos_agora=set(b.id for b in barbeiros) if abertos is None else set(abertos),
    )


@pytest.fixture
def cliente():
    return app.app.test_client()


@pytest.fixture
def ambiente(monkeypatch):
    """Hoje 10:00 de um dia de fila, serviço de 30 min, ninguém bloqueado."""
    conn = Conexao()
    estado = {"dia": dia(), "inseridos": [], "repetido": False}
    monkeypatch.setattr(limiter, "enabled", False)
    monkeypatch.setattr(rotas_fila, "get_connection", lambda: conn)
    monkeypatch.setattr(rotas_fila, "data_hoje", lambda: HOJE)
    monkeypatch.setattr(rotas_fila, "agora_br",
                        lambda: datetime(2026, 12, 21, 10, 0, tzinfo=timezone(timedelta(hours=-3))))
    monkeypatch.setattr(fila_dados, "dia_de_fila", lambda c, d: True)
    monkeypatch.setattr(fila_dados, "carregar_dia", lambda c, d, a: estado["dia"])
    monkeypatch.setattr(fila_dados, "telefone_na_fila", lambda c, d, t: estado["repetido"])
    monkeypatch.setattr(fila_dados, "eh_telefone_generico", lambda c, t: t == "11972570084")
    monkeypatch.setattr(rotas_fila, "servico_na_data",
                        lambda c, sid, d: {"duracao_min": 30, "valor_centavos": 4000} if sid == 1 else None)
    monkeypatch.setattr(rotas_fila, "cliente_esta_bloqueado", lambda c, t: False)
    monkeypatch.setattr(rotas_fila, "buscar_ou_criar_cliente", lambda c, n, t, e: 77)

    def inserir(c, **kw):
        estado["inseridos"].append(kw)
        return 99, "tok-novo"
    monkeypatch.setattr(fila_dados, "inserir_lugar", inserir)
    estado["conn"] = conn
    return estado


def entrar(cliente, **troca):
    corpo = {"nome": "Ana", "telefone": TEL, "servico_id": 1, "barbeiro_id": 1}
    corpo.update(troca)
    r = cliente.post("/api/fila", json=corpo)
    return r.status_code, json.loads(r.data)


# ---------------------------------------------------------------- GET /api/fila/hoje

def test_hoje_fora_do_periodo(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(fila_dados, "dia_de_fila", lambda c, d: False)
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert corpo["dia_de_fila"] is False
    assert corpo["barbeiros"] == []


def test_hoje_lista_espera_por_barbeiro(cliente, ambiente):
    ambiente["dia"] = dia(lugares=[lugar(1), lugar(2)])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    jp = next(b for b in corpo["barbeiros"] if b["id"] == 1)
    assert jp["aberta"] is True
    assert jp["esperando"] == 2
    assert jp["espera_min"] == 80   # 40 min por pessoa
    assert corpo["qualquer_um"]["aberta"] is True


def test_hoje_antes_de_abrir(cliente, ambiente):
    ambiente["dia"] = dia(barbeiros=[barbeiro(1, abertura=540), barbeiro(2, abertura=600)],
                          abertos=[], agora=480)
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert corpo["qualquer_um"]["aberta"] is False
    assert corpo["qualquer_um"]["motivo"] == "Ainda não abriu"
    assert corpo["abre_as"] == "09:00"
    assert next(b for b in corpo["barbeiros"] if b["id"] == 1)["motivo"] == "Ainda não abriu"


def test_hoje_fora_do_periodo_mostra_o_proximo_dia(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(fila_dados, "dia_de_fila", lambda c, d: False)
    monkeypatch.setattr(fila_dados, "proximo_dia_de_fila", lambda c, desde: "2026-12-22")
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert corpo["dia_de_fila"] is False
    assert corpo["fechado_hoje"] is False
    assert corpo["proximo_dia_de_fila"] == "2026-12-22"


def test_hoje_domingo_dentro_do_periodo(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(rotas_fila, "data_hoje", lambda: date(2027, 1, 3))   # domingo
    monkeypatch.setattr(fila_dados, "proximo_dia_de_fila", lambda c, desde: "2026-12-28")
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert corpo["dia_de_fila"] is False
    assert corpo["fechado_hoje"] is True
    assert corpo["proximo_dia_de_fila"] == "2026-12-28"


PERIODO = {"inicio": "2026-12-21", "fim": "2026-12-31"}


def test_hoje_traz_periodo_fora_do_dia(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(fila_dados, "dia_de_fila", lambda c, d: False)
    monkeypatch.setattr(fila_dados, "periodo_vigente", lambda c, hoje: PERIODO)
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert corpo["periodo"] == PERIODO


def test_hoje_traz_periodo_no_dia_de_fila(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(fila_dados, "periodo_vigente", lambda c, hoje: PERIODO)
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert corpo["dia_de_fila"] is True
    assert corpo["periodo"] == PERIODO


def test_hoje_sem_periodo(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(fila_dados, "dia_de_fila", lambda c, d: False)
    monkeypatch.setattr(fila_dados, "periodo_vigente", lambda c, hoje: None)
    assert json.loads(cliente.get("/api/fila/hoje").data)["periodo"] is None


def test_periodo_vigente_pega_o_que_ainda_nao_acabou():
    class C:
        def __init__(self):
            self.sql = None

        def execute(self, sql, params=None):
            self.sql, self.params = " ".join(sql.split()).lower(), params

            class R:
                def fetchone(self_inner):
                    return {"inicio": "2026-12-21", "fim": "2026-12-31"}
            return R()
    c = C()
    assert fila_dados.periodo_vigente(c, "2026-12-01") == PERIODO
    assert "fim >= %s" in c.sql and "order by inicio" in c.sql
    assert c.params == ("2026-12-01",)


def test_hoje_barbeiro_de_folga(cliente, ambiente):
    ambiente["dia"] = dia(barbeiros=[barbeiro(1)])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    rian = next(b for b in corpo["barbeiros"] if b["id"] == 2)
    assert rian["aberta"] is False
    assert rian["motivo"] == "De folga hoje"


# ---------------------------------------------------------------- POST /api/fila

def test_entrar_ok(cliente, ambiente):
    status, corpo = entrar(cliente, telefone="(11) 98888-7777")
    assert status == 201
    assert corpo["token"] == "tok-novo"
    assert corpo["posicao"] == 1
    assert ambiente["inseridos"][0]["telefone"] == TEL
    assert ambiente["inseridos"][0]["barbeiro_id"] == 1
    assert ambiente["conn"].commits == 1


def test_entrar_qualquer_um(cliente, ambiente):
    status, _ = entrar(cliente, barbeiro_id=None)
    assert status == 201
    assert ambiente["inseridos"][0]["barbeiro_id"] is None


def test_entrar_mascara_e_sem_mascara_e_o_mesmo_telefone(cliente, ambiente, monkeypatch):
    vistos = []

    def na_fila(c, d, t):
        vistos.append(t)
        return True
    monkeypatch.setattr(fila_dados, "telefone_na_fila", na_fila)
    status, corpo = entrar(cliente, telefone="(11) 98888-7777")
    assert status == 409
    assert corpo["erro"] == MSG_REPETIDO
    assert vistos == [TEL]
    assert ambiente["inseridos"] == []


def test_entrar_corrida_vira_409(cliente, ambiente, monkeypatch):
    def duplicado(c, **kw):
        raise psycopg2.errors.UniqueViolation("ux_fila_telefone_ativo")
    monkeypatch.setattr(fila_dados, "inserir_lugar", duplicado)
    status, corpo = entrar(cliente)
    assert status == 409
    assert corpo["erro"] == MSG_REPETIDO
    assert ambiente["conn"].rollbacks == 1


def test_entrar_cliente_bloqueado(cliente, ambiente, monkeypatch):
    from agendamentos import MENSAGEM_CLIENTE_BLOQUEADO
    monkeypatch.setattr(rotas_fila, "cliente_esta_bloqueado", lambda c, t: True)
    status, corpo = entrar(cliente)
    assert status == 403
    assert corpo["erro"] == MENSAGEM_CLIENTE_BLOQUEADO


def test_entrar_perto_de_fechar(cliente, ambiente, monkeypatch):
    # sábado, fecha 19:00; barbeiro livre às 18:45; Degradê de 40 min
    monkeypatch.setattr(rotas_fila, "servico_na_data", lambda c, sid, d: {"duracao_min": 40})
    ambiente["dia"] = dia(barbeiros=[barbeiro(1, livre=1125, abertura=480, fechamento=1140)],
                          agora=1125)
    status, corpo = entrar(cliente)
    assert status == 409
    assert corpo["erro"] == "A fila de hoje já fechou para esse barbeiro."


def test_entrar_qualquer_um_com_tudo_fechado(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(rotas_fila, "servico_na_data", lambda c, sid, d: {"duracao_min": 40})
    ambiente["dia"] = dia(barbeiros=[barbeiro(1, livre=1125, abertura=480, fechamento=1140)],
                          agora=1125)
    status, corpo = entrar(cliente, barbeiro_id=None)
    assert status == 409
    assert corpo["erro"] == "A fila de hoje já fechou."


def test_entrar_barbeiro_de_folga(cliente, ambiente):
    ambiente["dia"] = dia(barbeiros=[barbeiro(1)])
    status, corpo = entrar(cliente, barbeiro_id=2)
    assert status == 409
    assert corpo["erro"] == "A fila de hoje já fechou para esse barbeiro."


def test_entrar_antes_de_abrir(cliente, ambiente):
    ambiente["dia"] = dia(barbeiros=[barbeiro(1, abertura=660)], abertos=[])
    status, corpo = entrar(cliente)
    assert status == 409
    assert corpo["erro"] == "A fila de hoje ainda não abriu."


def test_telefone_generico_nao_conta_como_repetido(cliente, ambiente, monkeypatch):
    def nao_deveria(c, d, t):
        raise AssertionError("telefone genérico não passa pela regra de repetido")
    monkeypatch.setattr(fila_dados, "telefone_na_fila", nao_deveria)
    status, _ = entrar(cliente, telefone="11972570084")
    assert status == 201
    assert ambiente["inseridos"][0]["telefone"] is None


def test_entrar_fora_do_dia_de_fila(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(fila_dados, "dia_de_fila", lambda c, d: False)
    status, _ = entrar(cliente)
    assert status == 409


def test_entrar_sem_telefone(cliente, ambiente):
    status, _ = entrar(cliente, telefone="")
    assert status == 400


# ---------------------------------------------------------------- GET /api/fila/<token>

def registro(status="aguardando", id=2, barbeiro_id=1, atendido_por=None, data=HOJE.isoformat(),
             chamado_em=None):
    return {"id": id, "data": data, "status": status, "barbeiro_id": barbeiro_id,
            "atendido_por": atendido_por, "chamado_em": chamado_em, "duracao_min": 30,
            "nome": "Ana", "servico": "Corte", "barbeiro_nome": "JP" if barbeiro_id == 1 else None,
            "atendido_por_nome": None}


def test_situacao_token_inexistente(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(fila_dados, "buscar_por_token", lambda c, t: None)
    assert cliente.get("/api/fila/abc").status_code == 404


def test_situacao_de_outro_dia_e_404(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(fila_dados, "buscar_por_token", lambda c, t: registro(data="2026-12-20"))
    assert cliente.get("/api/fila/abc").status_code == 404


# ---------------------------------------------------------------- cópia curta da fila

def contar_leituras(monkeypatch, ambiente):
    leituras = []

    def carregar(c, d, agora):
        leituras.append(agora)
        return ambiente["dia"]
    monkeypatch.setattr(fila_dados, "carregar_dia", carregar)
    return leituras


def test_hoje_le_o_banco_uma_vez_para_varios_clientes(cliente, ambiente, monkeypatch):
    leituras = contar_leituras(monkeypatch, ambiente)
    primeira = cliente.get("/api/fila/hoje").data
    assert cliente.get("/api/fila/hoje").data == primeira
    assert len(leituras) == 1


def test_situacao_reusa_o_dia_mas_le_o_proprio_lugar(cliente, ambiente, monkeypatch):
    ambiente["dia"] = dia(lugares=[lugar(1), lugar(2)])
    leituras = contar_leituras(monkeypatch, ambiente)
    tokens = []
    monkeypatch.setattr(fila_dados, "buscar_por_token",
                        lambda c, t: tokens.append(t) or registro())
    cliente.get("/api/fila/a")
    cliente.get("/api/fila/b")
    assert len(leituras) == 1
    assert tokens == ["a", "b"]


def test_escrita_apaga_a_copia(cliente, ambiente):
    assert json.loads(cliente.get("/api/fila/hoje").data)["barbeiros"][0]["esperando"] == 0
    ambiente["dia"] = dia(lugares=[lugar(1)])
    entrar(cliente)
    assert json.loads(cliente.get("/api/fila/hoje").data)["barbeiros"][0]["esperando"] == 1


def test_minuto_novo_le_de_novo(cliente, ambiente, monkeypatch):
    leituras = contar_leituras(monkeypatch, ambiente)
    cliente.get("/api/fila/hoje")
    monkeypatch.setattr(rotas_fila, "agora_br",
                        lambda: datetime(2026, 12, 21, 10, 1, tzinfo=timezone(timedelta(hours=-3))))
    cliente.get("/api/fila/hoje")
    assert leituras == [600, 601]


def test_copia_vence_em_segundos(cliente, ambiente, monkeypatch):
    leituras = contar_leituras(monkeypatch, ambiente)
    relogio = [1000.0]
    monkeypatch.setattr(rotas_fila, "_relogio", lambda: relogio[0])
    cliente.get("/api/fila/hoje")
    relogio[0] += rotas_fila._CACHE_SEGUNDOS - 1
    cliente.get("/api/fila/hoje")
    relogio[0] += 2
    cliente.get("/api/fila/hoje")
    assert len(leituras) == 2


def test_nao_guarda_o_que_mudou_enquanto_lia():
    def lendo_enquanto_alguem_escreve():
        rotas_fila.esquecer_cache_fila()
        return "velho"
    assert rotas_fila._do_cache(("x", 1), lendo_enquanto_alguem_escreve) == "velho"
    assert rotas_fila._do_cache(("x", 1), lambda: "novo") == "novo"


def test_situacao_posicao_e_espera(cliente, ambiente, monkeypatch):
    ambiente["dia"] = dia(lugares=[lugar(1), lugar(2)])
    monkeypatch.setattr(fila_dados, "buscar_por_token", lambda c, t: registro())
    corpo = json.loads(cliente.get("/api/fila/tok").data)
    assert corpo["status"] == "aguardando"
    assert corpo["posicao"] == 2
    assert corpo["a_frente"] == 1
    assert corpo["espera_min"] == 40
    assert corpo["barbeiro"] == "JP"
    assert corpo["servico"] == "Corte"
    assert corpo["tolerancia_min"] == 10


def test_situacao_barbeiro_indisponivel(cliente, ambiente, monkeypatch):
    ambiente["dia"] = dia(barbeiros=[barbeiro(1)], lugares=[lugar(2, barbeiro_id=3)],
                          indisponiveis=[3])
    monkeypatch.setattr(fila_dados, "buscar_por_token", lambda c, t: registro(barbeiro_id=3))
    r = cliente.get("/api/fila/tok")
    corpo = json.loads(r.data)
    assert r.status_code == 200
    assert corpo["status"] == "aguardando"
    assert corpo["espera_min"] is None


def test_situacao_finalizado_nao_calcula_fila(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(fila_dados, "buscar_por_token", lambda c, t: registro(status="nao_veio"))
    corpo = json.loads(cliente.get("/api/fila/tok").data)
    assert corpo["status"] == "nao_veio"
    assert corpo["posicao"] is None


# ---------------------------------------------------------------- POST /api/fila/<token>/sair

def test_sair_duas_vezes(cliente, ambiente, monkeypatch):
    atual = {"status": "aguardando"}
    monkeypatch.setattr(fila_dados, "buscar_por_token", lambda c, t: registro(status=atual["status"]))

    def mudar(c, lugar_id, acao, barbeiro_id=None, agendamento_id=None):
        from fila import proximo_status
        atual["status"] = proximo_status(atual["status"], acao)
        return {"id": lugar_id, "status": atual["status"]}
    monkeypatch.setattr(fila_dados, "mudar_status", mudar)
    assert cliente.post("/api/fila/tok/sair").status_code == 200
    assert cliente.post("/api/fila/tok/sair").status_code == 409


@pytest.fixture
def limite_ligado(monkeypatch):
    monkeypatch.setattr(limiter, "enabled", True)
    limiter.reset()
    yield
    limiter.reset()


def test_limite_da_situacao_e_por_lugar_nao_por_ip(cliente, ambiente, monkeypatch, limite_ligado):
    """Atrás do proxy do Render todo cliente tem o mesmo IP: 10 pessoas
    consultando a cada 15 s não podem se bloquear umas às outras."""
    monkeypatch.setattr(fila_dados, "buscar_por_token", lambda c, t: registro(status="saiu"))
    codigos = [cliente.get(f"/api/fila/tok{i % 10}").status_code for i in range(60)]
    assert 429 not in codigos


def test_limite_da_situacao_segura_um_lugar_abusando(cliente, ambiente, monkeypatch, limite_ligado):
    monkeypatch.setattr(fila_dados, "buscar_por_token", lambda c, t: registro(status="saiu"))
    codigos = [cliente.get("/api/fila/tok").status_code for _ in range(31)]
    assert codigos[-1] == 429


def test_limite_de_entrada_e_por_telefone(cliente, ambiente, limite_ligado):
    codigos = [entrar(cliente, telefone=f"119888877{i:02d}")[0] for i in range(8)]
    assert 429 not in codigos


def recuperar(cliente, telefone):
    r = cliente.post("/api/fila/recuperar", json={"telefone": telefone})
    return r.status_code, json.loads(r.data)


def test_recuperar_com_mascara(cliente, ambiente, monkeypatch):
    vistos = []

    def achar(c, data, tel):
        vistos.append((data, tel))
        return "tok-da-ana"
    monkeypatch.setattr(fila_dados, "token_ativo_por_telefone", achar)
    status, corpo = recuperar(cliente, "(11) 98888-7777")
    assert status == 200
    assert corpo == {"token": "tok-da-ana"}
    assert vistos == [(HOJE.isoformat(), TEL)]


def test_recuperar_sem_lugar_404(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(fila_dados, "token_ativo_por_telefone", lambda c, d, t: None)
    status, corpo = recuperar(cliente, TEL)
    assert status == 404
    assert corpo["erro"] == "Não achamos esse WhatsApp na fila de hoje."


def test_recuperar_telefone_invalido_400(cliente, ambiente):
    assert recuperar(cliente, "12")[0] == 400
    assert recuperar(cliente, "")[0] == 400


def test_token_ativo_so_aguardando_ou_chamado_de_hoje():
    class C:
        def execute(self, sql, params=None):
            self.sql, self.params = " ".join(sql.split()).lower(), params

            class R:
                def fetchone(self_inner):
                    return {"token": "t1"}
            return R()
    c = C()
    assert fila_dados.token_ativo_por_telefone(c, "2026-12-21", TEL) == "t1"
    assert "status in ('aguardando', 'chamado')" in c.sql
    assert c.params == ("2026-12-21", TEL)


def test_recuperar_limite_e_por_telefone(cliente, ambiente, monkeypatch, limite_ligado):
    monkeypatch.setattr(fila_dados, "token_ativo_por_telefone", lambda c, d, t: None)
    codigos = [recuperar(cliente, f"119888877{i:02d}")[0] for i in range(8)]
    assert 429 not in codigos
    mesmos = [recuperar(cliente, TEL)[0] for _ in range(6)]
    assert mesmos[-1] == 429


def test_recuperar_tem_teto_geral_contra_varredura(cliente, ambiente, monkeypatch, limite_ligado):
    """Por telefone, cada número tem 5 tentativas; mas varrer uma lista de números
    (cada um com um token que permite tirar a pessoa da fila) precisa de um teto."""
    monkeypatch.setattr(fila_dados, "token_ativo_por_telefone", lambda c, d, t: None)
    codigos = [recuperar(cliente, f"1198{i:07d}")[0] for i in range(61)]
    assert codigos[-1] == 429


def test_hoje_traz_os_proximos_dias_de_fila(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(fila_dados, "dia_de_fila", lambda c, d: False)
    monkeypatch.setattr(fila_dados, "proximos_dias_de_fila", lambda c, desde: ["2026-12-22", "2026-12-29"])
    assert json.loads(cliente.get("/api/fila/hoje").data)["dias_fila"] == ["2026-12-22", "2026-12-29"]


def test_proximos_dias_de_fila_pula_dia_fechado(monkeypatch):
    # 03/01/2027 é domingo: mesmo dentro de um período, não é dia de fila.
    monkeypatch.setattr(fila_dados, "dias_de_fila",
                        lambda c, i, f: {"2026-12-22", "2027-01-03", "2026-12-29"})
    assert fila_dados.proximos_dias_de_fila(None, "2026-12-01") == ["2026-12-22", "2026-12-29"]


def test_estou_indo_marca_o_lugar_chamado(cliente, ambiente, monkeypatch):
    marcados = []
    monkeypatch.setattr(fila_dados, "buscar_por_token", lambda c, t: registro(status="chamado"))
    monkeypatch.setattr(fila_dados, "marcar_indo", lambda c, lugar_id: marcados.append(lugar_id))
    assert cliente.post("/api/fila/tok/indo").status_code == 200
    assert marcados == [2]


def test_estou_indo_so_vale_para_chamado(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(fila_dados, "buscar_por_token", lambda c, t: registro(status="aguardando"))
    monkeypatch.setattr(fila_dados, "marcar_indo", lambda c, lugar_id: None)
    assert cliente.post("/api/fila/tok/indo").status_code == 409
    monkeypatch.setattr(fila_dados, "buscar_por_token", lambda c, t: None)
    assert cliente.post("/api/fila/tok/indo").status_code == 404


def test_painel_mostra_quem_esta_indo(cliente, painel):
    painel["adicionar"](1, status="chamado", atendido_por=1)
    painel["regs"][1]["confirmou_em"] = datetime(2026, 12, 22, 10, 2, tzinfo=timezone.utc)
    lugar = json.loads(cliente.get("/api/admin/fila", headers=cabecalho()).data)["lugares"][0]
    assert lugar["confirmou_em"].startswith("2026-12-22T10:02")


def test_sair_token_inexistente(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(fila_dados, "buscar_por_token", lambda c, t: None)
    assert cliente.post("/api/fila/abc/sair").status_code == 404


# ================================================================ PAINEL

def cabecalho(papel="master", barbeiro_id=None):
    token = jwt.encode(
        {"admin_id": 1, "papel": papel, "barbeiro_id": barbeiro_id,
         "exp": datetime.now(timezone.utc) + timedelta(hours=1)},
        app.app.config["SECRET_KEY"], algorithm="HS256")
    return {"Authorization": "Bearer %s" % token}


@pytest.fixture
def painel(ambiente, monkeypatch):
    """Fila em memória: registros por id, e o dia montado a partir deles."""
    regs = {}

    def remontar():
        ambiente["dia"] = dia(
            barbeiros=[barbeiro(1), barbeiro(2)],
            lugares=[lugar(r["id"], r["barbeiro_id"], status=r["status"],
                           atendido_por=r["atendido_por"])
                     for r in regs.values() if r["status"] in ("aguardando", "chamado")])

    def adicionar(id, barbeiro_id=1, status="aguardando", atendido_por=None, telefone=TEL,
                  nome="Ana"):
        regs[id] = {"id": id, "data": HOJE.isoformat(), "status": status,
                    "barbeiro_id": barbeiro_id, "atendido_por": atendido_por,
                    "chamado_em": None, "duracao_min": 30, "nome": nome, "telefone": telefone,
                    "servico_id": 1, "entrou_em": None, "agendamento_id": None,
                    "origem": "site", "servico": "Corte",
                    "barbeiro_nome": {1: "JP", 2: "Rian"}.get(barbeiro_id),
                    "atendido_por_nome": None}
        remontar()

    def mudar(c, lugar_id, acao, barbeiro_id=None, agendamento_id=None):
        from fila import proximo_status
        r = regs.get(lugar_id)
        if not r:
            return None
        r["status"] = proximo_status(r["status"], acao)
        if acao == "chamar":
            r["atendido_por"] = barbeiro_id
        if acao == "comecar":
            r["atendido_por"] = r["atendido_por"] or barbeiro_id
            r["agendamento_id"] = agendamento_id
        remontar()
        return dict(r)

    monkeypatch.setattr(fila_dados, "lugares_do_dia", lambda c, d: [dict(r) for r in regs.values()])
    monkeypatch.setattr(fila_dados, "buscar_por_id", lambda c, i: dict(regs[i]) if i in regs else None)
    monkeypatch.setattr(fila_dados, "mudar_status", mudar)
    ambiente["regs"] = regs
    ambiente["adicionar"] = adicionar
    return ambiente


def post(cliente, url, corpo=None, papel="master", barbeiro_id=None):
    r = cliente.post(url, json=corpo or {}, headers=cabecalho(papel, barbeiro_id))
    return r.status_code, json.loads(r.data)


def test_barbeiro_ve_so_o_dele_e_qualquer_um(cliente, painel):
    painel["adicionar"](1, barbeiro_id=1)
    painel["adicionar"](2, barbeiro_id=2)
    painel["adicionar"](3, barbeiro_id=None)
    r = cliente.get("/api/admin/fila", headers=cabecalho("barbeiro", 1))
    ids = [l["id"] for l in json.loads(r.data)["lugares"]]
    assert ids == [1, 3]


def test_master_ve_tudo_com_estimativa(cliente, painel):
    painel["adicionar"](1, barbeiro_id=1)
    painel["adicionar"](2, barbeiro_id=1)
    corpo = json.loads(cliente.get("/api/admin/fila", headers=cabecalho()).data)
    assert [l["inicio_estimado"] for l in corpo["lugares"]] == ["10:00", "10:30"]
    assert corpo["tolerancia_min"] == 10


def test_listagem_traz_whatsapp_do_chamado(cliente, painel):
    painel["adicionar"](1, status="chamado", atendido_por=2, nome="Ana Paula")
    painel["adicionar"](2)
    lugares = json.loads(cliente.get("/api/admin/fila", headers=cabecalho()).data)["lugares"]
    assert "wa.me" in lugares[0]["whatsapp"]
    assert "Rian" in lugares[0]["whatsapp"]
    assert lugares[1]["whatsapp"] is None


def test_whatsapp_leva_o_link_do_lugar_no_site_do_painel(cliente, painel):
    from urllib.parse import unquote
    painel["adicionar"](1, nome="Ana Paula")
    painel["regs"][1]["token"] = "tok-ana"
    r = cliente.post("/api/admin/fila/chamar-proximo", json={"barbeiro_id": 1},
                     headers={**cabecalho(), "Origin": "https://jp.exemplo.com"})
    texto = unquote(json.loads(r.data)["whatsapp"])
    assert texto.endswith("Você tem 10 min pra chegar. Veja sua vez: https://jp.exemplo.com/fila.html?t=tok-ana")
    lugares = json.loads(cliente.get("/api/admin/fila", headers={**cabecalho(), "Origin": "https://jp.exemplo.com"}).data)["lugares"]
    assert "fila.html?t=tok-ana" in unquote(lugares[0]["whatsapp"])


def test_whatsapp_sem_link_quando_a_origem_nao_e_um_site(cliente, painel):
    from urllib.parse import unquote
    painel["adicionar"](1)
    painel["regs"][1]["token"] = "tok-ana"
    r = cliente.post("/api/admin/fila/chamar-proximo", json={"barbeiro_id": 1},
                     headers={**cabecalho(), "Origin": "null"})
    assert unquote(json.loads(r.data)["whatsapp"]).endswith("Você tem 10 min pra chegar.")


def test_listagem_traz_o_nome_de_todos_os_barbeiros(cliente, painel):
    corpo = json.loads(cliente.get("/api/admin/fila", headers=cabecalho()).data)
    assert corpo["nomes"] == {"1": "JP", "2": "Rian", "3": "Gabriel"}


def test_chamar_proximo_ordem(cliente, painel):
    painel["adicionar"](1, barbeiro_id=2)
    painel["adicionar"](2, barbeiro_id=None)
    painel["adicionar"](3, barbeiro_id=1)
    status, corpo = post(cliente, "/api/admin/fila/chamar-proximo", papel="barbeiro", barbeiro_id=1)
    assert status == 200
    assert corpo["lugar"]["id"] == 2
    assert painel["regs"][2]["status"] == "chamado"
    assert painel["regs"][2]["atendido_por"] == 1


def test_chamar_proximo_com_chamado_pendente(cliente, painel):
    painel["adicionar"](1, status="chamado", atendido_por=1)
    painel["adicionar"](2)
    status, corpo = post(cliente, "/api/admin/fila/chamar-proximo", papel="barbeiro", barbeiro_id=1)
    assert status == 409
    assert corpo["erro"] == "Resolva o cliente chamado antes de chamar outro."


def test_chamar_proximo_sem_ninguem(cliente, painel):
    status, corpo = post(cliente, "/api/admin/fila/chamar-proximo", papel="barbeiro", barbeiro_id=1)
    assert status == 404
    assert corpo["erro"] == "Ninguém esperando."


def test_chamar_devolve_whatsapp(cliente, painel):
    from urllib.parse import unquote
    painel["adicionar"](1, nome="Ana Paula")
    painel["adicionar"](2, telefone=None)
    _, corpo = post(cliente, "/api/admin/fila/chamar-proximo", {"barbeiro_id": 1})
    assert "wa.me" in corpo["whatsapp"]
    texto = unquote(corpo["whatsapp"])
    assert "Fala, Ana! Chegou sua vez na JP Barbearia com o JP." in texto
    assert "Você tem 10 min pra chegar." in texto
    post(cliente, "/api/admin/fila/1/nao-veio")
    _, corpo = post(cliente, "/api/admin/fila/chamar-proximo", {"barbeiro_id": 1})
    assert corpo["lugar"]["id"] == 2
    assert corpo["whatsapp"] is None


def test_barbeiro_nao_mexe_na_fila_de_outro(cliente, painel):
    painel["adicionar"](1, barbeiro_id=2)
    status, _ = post(cliente, "/api/admin/fila/1/chamar", papel="barbeiro", barbeiro_id=1)
    assert status == 403
    status, _ = post(cliente, "/api/admin/fila/1/remover", papel="barbeiro", barbeiro_id=1)
    assert status == 403
    assert painel["regs"][1]["status"] == "aguardando"


def test_qualquer_um_chamado_por_outro_some_do_painel_do_barbeiro(cliente, painel):
    """Cliente de "qualquer um" que o JP chamou é do JP: não aparece no painel do Rian."""
    painel["adicionar"](1, barbeiro_id=None, status="chamado", atendido_por=1)
    painel["adicionar"](2, barbeiro_id=None)
    r = cliente.get("/api/admin/fila", headers=cabecalho("barbeiro", 2))
    assert [l["id"] for l in json.loads(r.data)["lugares"]] == [2]
    r = cliente.get("/api/admin/fila", headers=cabecalho("barbeiro", 1))
    assert [l["id"] for l in json.loads(r.data)["lugares"]] == [1, 2]


def test_barbeiro_nao_mexe_no_chamado_de_outro(cliente, painel):
    painel["adicionar"](1, barbeiro_id=None, status="chamado", atendido_por=1)
    for acao in ("nao-veio", "comecar", "remover"):
        status, corpo = post(cliente, f"/api/admin/fila/1/{acao}", papel="barbeiro", barbeiro_id=2)
        assert status == 403, acao
        assert corpo["erro"] == rotas_fila.MSG_ESCOPO
    assert painel["regs"][1]["status"] == "chamado"
    status, _ = post(cliente, "/api/admin/fila/1/nao-veio", papel="salao")
    assert status == 200


def test_comecar_cria_agendamento_da_fila(cliente, painel, monkeypatch):
    chamadas = []

    def criar(dados, **kw):
        chamadas.append((dados, kw))
        return {"agendamento_id": 555}, 201
    monkeypatch.setattr(rotas_fila, "_processar_novo_agendamento", criar)
    painel["adicionar"](1, status="chamado", atendido_por=2, barbeiro_id=None)
    status, corpo = post(cliente, "/api/admin/fila/1/comecar")
    assert status == 200
    assert corpo["agendamento_id"] == 555
    dados, kw = chamadas[0]
    assert kw == {"exigir_antecedencia": False, "permitir_conflito": True}
    assert dados["origem"] == "fila"
    assert dados["data"] == HOJE.isoformat()
    assert dados["hora"] == "10:00"
    assert dados["barbeiro_id"] == 2
    assert dados["servico_id"] == 1
    assert dados["nome_cliente"] == "Ana"
    assert painel["regs"][1]["status"] == "atendendo"


def test_comecar_trava_o_lugar_antes_de_criar_o_agendamento(cliente, painel, monkeypatch):
    """Dois toques em Começar: o segundo espera o primeiro e não duplica o caixa."""
    conn = painel["conn"]
    vistos = []

    def criar(dados, **kw):
        vistos.append(any("from fila" in s and "for update" in s for s in conn.executados))
        return {"agendamento_id": 1}, 201
    monkeypatch.setattr(rotas_fila, "_processar_novo_agendamento", criar)
    painel["adicionar"](1, status="chamado", atendido_por=1)
    post(cliente, "/api/admin/fila/1/comecar")
    assert vistos == [True]


def test_comecar_direto_de_aguardando(cliente, painel, monkeypatch):
    monkeypatch.setattr(rotas_fila, "_processar_novo_agendamento",
                        lambda dados, **kw: ({"agendamento_id": 9}, 201))
    painel["adicionar"](1, barbeiro_id=None)
    status, _ = post(cliente, "/api/admin/fila/1/comecar", papel="barbeiro", barbeiro_id=2)
    assert status == 200
    assert painel["regs"][1]["atendido_por"] == 2


def test_comecar_com_erro_no_agendamento_nao_muda_o_lugar(cliente, painel, monkeypatch):
    monkeypatch.setattr(rotas_fila, "_processar_novo_agendamento",
                        lambda dados, **kw: ({"erro": "Serviço indisponível."}, 400))
    painel["adicionar"](1, status="chamado", atendido_por=1)
    status, _ = post(cliente, "/api/admin/fila/1/comecar")
    assert status == 400
    assert painel["regs"][1]["status"] == "chamado"


def test_comecar_de_quem_saiu_nao_cria_agendamento(cliente, painel, monkeypatch):
    def nao_pode(dados, **kw):
        raise AssertionError("não deveria criar agendamento")
    monkeypatch.setattr(rotas_fila, "_processar_novo_agendamento", nao_pode)
    painel["adicionar"](1, status="saiu")
    status, _ = post(cliente, "/api/admin/fila/1/comecar")
    assert status == 409


def test_concluir_sem_comecar(cliente, painel):
    painel["adicionar"](1)
    status, corpo = post(cliente, "/api/admin/fila/1/concluir")
    assert status == 409
    assert "concluir" in corpo["erro"]


def test_salao_chama_por_qualquer_barbeiro(cliente, painel):
    painel["adicionar"](1, barbeiro_id=2)
    status, corpo = post(cliente, "/api/admin/fila/chamar-proximo", {"barbeiro_id": 2}, papel="salao")
    assert status == 200
    assert corpo["lugar"]["id"] == 1


def test_por_na_fila_sem_telefone(cliente, painel):
    status, _ = post(cliente, "/api/admin/fila",
                     {"nome": "Seu Zé", "servico_id": 1, "barbeiro_id": None})
    assert status == 201
    assert painel["inseridos"][0]["telefone"] is None
    assert painel["inseridos"][0]["origem"] == "painel"


def test_lugar_inexistente(cliente, painel):
    status, _ = post(cliente, "/api/admin/fila/42/remover")
    assert status == 404


# ================================================================ CHEGOU / 19h

def test_barbeiro_que_nao_chegou_tem_a_fila_fechada(cliente, ambiente):
    ambiente["dia"] = dia(barbeiros=[barbeiro(1)], ausentes=[barbeiro(2)])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    rian = next(b for b in corpo["barbeiros"] if b["id"] == 2)
    assert rian["aberta"] is False
    assert rian["motivo"] == "Ainda não chegou"
    assert corpo["qualquer_um"]["aberta"] is True
    status, resp = entrar(cliente, barbeiro_id=2)
    assert status == 409
    assert "ainda não chegou" in resp["erro"]


def test_qualquer_um_conta_so_quem_chegou(cliente, ambiente):
    # O JP chegou e tem 2 esperando; o Rian não chegou: quem entra espera o JP.
    ambiente["dia"] = dia(barbeiros=[barbeiro(1)], ausentes=[barbeiro(2)],
                          lugares=[lugar(1, None), lugar(2, None)])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert corpo["qualquer_um"]["espera_min"] == 80


def test_ninguem_chegou_ainda_nao_abriu(cliente, ambiente):
    ambiente["dia"] = dia(barbeiros=[], abertos=[], ausentes=[barbeiro(1), barbeiro(2)])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert corpo["qualquer_um"]["motivo"] == "Ainda não abriu"
    status, resp = entrar(cliente, barbeiro_id=None)
    assert status == 409
    assert resp["erro"] == "A fila de hoje ainda não abriu."


def test_antes_das_9_mostra_a_hora_mesmo_sem_ninguem(cliente, ambiente):
    ambiente["dia"] = dia(barbeiros=[], abertos=[], agora=500,
                          ausentes=[barbeiro(1, abertura=540), barbeiro(2, abertura=600)])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert corpo["abre_as"] == "09:00"
    assert next(b for b in corpo["barbeiros"] if b["id"] == 1)["motivo"] == "Ainda não abriu"


def test_ausente_depois_do_expediente_e_fila_fechada(cliente, ambiente):
    ambiente["dia"] = dia(barbeiros=[barbeiro(1)], agora=1150,
                          ausentes=[barbeiro(2, abertura=540, fechamento=1080)])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert next(b for b in corpo["barbeiros"] if b["id"] == 2)["motivo"] == "Fila fechada"


def relogio_em(monkeypatch, minutos):
    """Leva o relógio da rota junto com o dia falso (na vida real andam juntos)."""
    monkeypatch.setattr(rotas_fila, "agora_br",
                        lambda: datetime(2026, 12, 21, minutos // 60, minutos % 60,
                                         tzinfo=timezone(timedelta(hours=-3))))


def test_fila_fecha_1h_antes_do_expediente_mesmo_vazia(cliente, ambiente, monkeypatch):
    # Expediente até 20:00: última entrada 19:00.
    relogio_em(monkeypatch, 1139)
    ambiente["dia"] = dia(agora=1139)                     # 18:59
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert corpo["qualquer_um"]["aberta"] is True
    assert corpo["ultima_entrada"] == "19:00"
    relogio_em(monkeypatch, 1140)
    ambiente["dia"] = dia(agora=1140)                     # 19:00
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert corpo["qualquer_um"]["aberta"] is False
    assert corpo["qualquer_um"]["motivo"] == "Fila fechada"
    assert next(b for b in corpo["barbeiros"] if b["id"] == 1)["motivo"] == "Fila fechada"
    status, resp = entrar(cliente, barbeiro_id=None)
    assert status == 409
    assert resp["erro"] == "A fila de hoje já fechou."


def test_dia_ate_as_21h_fecha_as_20h(cliente, ambiente, monkeypatch):
    relogio_em(monkeypatch, 1170)
    ambiente["dia"] = dia(agora=1170, barbeiros=[barbeiro(livre=1170, abertura=420, fechamento=1260)])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)    # 19:30
    assert corpo["qualquer_um"]["aberta"] is True
    assert corpo["ultima_entrada"] == "20:00"
    relogio_em(monkeypatch, 1200)
    ambiente["dia"] = dia(agora=1200, barbeiros=[barbeiro(livre=1200, abertura=420, fechamento=1260)])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)    # 20:00
    assert corpo["qualquer_um"]["aberta"] is False
    assert corpo["qualquer_um"]["motivo"] == "Fila fechada"


def test_cada_barbeiro_fecha_pelo_proprio_expediente(cliente, ambiente):
    # 19:30: o Rian sai às 20:00 (fechou às 19:00); o Gabriel sai às 21:00.
    ambiente["dia"] = dia(agora=1170, barbeiros=[barbeiro(2, livre=1170, fechamento=1200),
                                                  barbeiro(3, livre=1170, fechamento=1260)])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    motivo = {b["id"]: b["motivo"] for b in corpo["barbeiros"]}
    assert motivo[2] == "Fila fechada"
    assert motivo[3] is None
    assert corpo["qualquer_um"]["aberta"] is True
    assert corpo["ultima_entrada"] == "20:00"
    status, _ = entrar(cliente, barbeiro_id=2)
    assert status == 409


def test_fila_cheia_fecha_antes_das_19h(cliente, ambiente):
    # 17:00, um barbeiro até 20:00 e 6 cortes de 30 min na frente: não cabe mais.
    ambiente["dia"] = dia(agora=1020, barbeiros=[barbeiro(livre=1020)],
                          lugares=[lugar(i, None) for i in range(1, 7)])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert corpo["qualquer_um"]["aberta"] is False


def test_painel_por_na_fila_vale_depois_das_19h(cliente, painel):
    painel["dia"] = dia(agora=1170)
    status, _ = post(cliente, "/api/admin/fila", {"nome": "Seu Zé", "servico_id": 1})
    assert status == 201


@pytest.fixture
def presenca(painel, monkeypatch):
    marcados = []

    def marcar(c, data, barbeiro_id, presente):
        if barbeiro_id not in (1, 2, 3):
            return False
        marcados.append((data, barbeiro_id, presente))
        return True
    monkeypatch.setattr(fila_dados, "marcar_presenca", marcar)
    painel["marcados"] = marcados
    return painel


def test_barbeiro_marca_que_chegou(cliente, presenca):
    status, corpo = post(cliente, "/api/admin/fila/presenca", {"presente": True},
                         papel="barbeiro", barbeiro_id=2)
    assert status == 200
    assert corpo == {"barbeiro_id": 2, "presente": True}
    assert presenca["marcados"] == [("2026-12-21", 2, True)]
    assert presenca["conn"].commits == 1


def test_barbeiro_so_marca_ele_mesmo(cliente, presenca):
    status, _ = post(cliente, "/api/admin/fila/presenca", {"presente": False, "barbeiro_id": 3},
                     papel="barbeiro", barbeiro_id=2)
    assert status == 200
    assert presenca["marcados"] == [("2026-12-21", 2, False)]


def test_dono_e_salao_marcam_qualquer_um(cliente, presenca):
    for papel in ("master", "salao"):
        status, _ = post(cliente, "/api/admin/fila/presenca", {"presente": True, "barbeiro_id": 3},
                         papel=papel)
        assert status == 200
    assert [m[1] for m in presenca["marcados"]] == [3, 3]
    status, corpo = post(cliente, "/api/admin/fila/presenca", {"presente": True})
    assert status == 400
    assert corpo["erro"] == "Escolha o barbeiro."


def test_presenca_valida_o_pedido(cliente, presenca, monkeypatch):
    status, _ = post(cliente, "/api/admin/fila/presenca", {"presente": "sim", "barbeiro_id": 1})
    assert status == 400
    status, _ = post(cliente, "/api/admin/fila/presenca", {"presente": True, "barbeiro_id": 9})
    assert status == 404
    monkeypatch.setattr(fila_dados, "dia_de_fila", lambda c, d: False)
    status, corpo = post(cliente, "/api/admin/fila/presenca", {"presente": True, "barbeiro_id": 1})
    assert status == 409
    assert presenca["marcados"] == []
    assert cliente.post("/api/admin/fila/presenca", json={"presente": True}).status_code == 401


def test_painel_mostra_quem_chegou(cliente, painel):
    desde = datetime(2026, 12, 21, 11, 52, tzinfo=timezone.utc)
    painel["dia"] = dia(barbeiros=[barbeiro(1)], ausentes=[barbeiro(2)], presentes={1: desde})
    corpo = json.loads(cliente.get("/api/admin/fila", headers=cabecalho()).data)
    assert corpo["presenca"] == [
        {"id": 1, "nome": "JP", "presente": True, "desde": "2026-12-21T11:52:00+00:00"},
        {"id": 2, "nome": "Rian", "presente": False, "desde": None},
    ]
    corpo = json.loads(cliente.get("/api/admin/fila", headers=cabecalho("barbeiro", 2)).data)
    assert [p["id"] for p in corpo["presenca"]] == [2]


def test_painel_sem_dia_de_fila_nao_tem_presenca(cliente, painel, monkeypatch):
    monkeypatch.setattr(fila_dados, "dia_de_fila", lambda c, d: False)
    corpo = json.loads(cliente.get("/api/admin/fila", headers=cabecalho()).data)
    assert corpo["presenca"] == []


def test_so_presentes_separa_quem_nao_chegou():
    jp, rian = barbeiro(1), barbeiro(2)
    trabalhando, abertos, ausentes = fila_dados.so_presentes([jp, rian], {1, 2}, {1: "x"})
    assert trabalhando == [jp]
    assert abertos == {1}
    assert ausentes == {2: rian}


# ================================================================ QUÍMICA / ESPERA SIMPLES

def test_quimica_nao_entra_na_fila(cliente, ambiente, monkeypatch):
    monkeypatch.setattr(rotas_fila, "servico_na_data",
                        lambda c, sid, d: {"duracao_min": 60, "valor_centavos": 9000, "categoria": "Química"})
    status, resp = entrar(cliente)
    assert status == 400
    assert "química" in resp["erro"]
    assert ambiente["inseridos"] == []


def test_espera_corte_e_barba_conta_50(cliente, ambiente):
    ambiente["dia"] = dia(lugares=[lugar(1), lugar(2, dur=50)])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    jp = next(b for b in corpo["barbeiros"] if b["id"] == 1)
    assert jp["espera_min"] == 90   # 40 + 50


def test_espera_qualquer_um_divide_pelos_barbeiros(cliente, ambiente):
    ambiente["dia"] = dia(barbeiros=[barbeiro(1), barbeiro(2)], lugares=[lugar(1, None), lugar(2, None)])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    assert corpo["qualquer_um"]["espera_min"] == 40   # 80 / 2


def test_espera_ninguem_na_frente_e_zero(cliente, ambiente):
    ambiente["dia"] = dia(lugares=[])
    corpo = json.loads(cliente.get("/api/fila/hoje").data)
    jp = next(b for b in corpo["barbeiros"] if b["id"] == 1)
    assert jp["espera_min"] == 0
