"""
GET /api/funcionamento: horário DA BARBEARIA (não de cada barbeiro), pro
"Aberto agora · hoje 09:00 às 20:00" e a tabela da semana na página inicial.
Mesmas regras do resto do sistema: horario_do_dia e DIAS_FECHADOS.
"""
import json
from datetime import datetime, timedelta, timezone

import pytest

import app
import rotas_publicas

FUSO = timezone(timedelta(hours=-3))


def pedir(monkeypatch, quando):
    monkeypatch.setattr(rotas_publicas, "agora_br", lambda: quando)
    monkeypatch.setattr(rotas_publicas, "data_hoje", lambda: quando.date())
    r = app.app.test_client().get("/api/funcionamento")
    assert r.status_code == 200
    return json.loads(r.data)


def test_hoje_dia_normal_aberto(monkeypatch):
    corpo = pedir(monkeypatch, datetime(2026, 12, 1, 10, 0, tzinfo=FUSO))   # terça
    assert corpo["hoje"] == {"data": "2026-12-01", "fechado": False, "abertura": "09:00",
                             "fechamento": "20:00", "aberto_agora": True}


def test_hoje_antes_de_abrir(monkeypatch):
    corpo = pedir(monkeypatch, datetime(2026, 12, 1, 8, 0, tzinfo=FUSO))
    assert corpo["hoje"]["aberto_agora"] is False


def test_hoje_depois_de_fechar(monkeypatch):
    corpo = pedir(monkeypatch, datetime(2026, 12, 1, 20, 0, tzinfo=FUSO))
    assert corpo["hoje"]["aberto_agora"] is False


def test_sexta_e_sabado(monkeypatch):
    sexta = pedir(monkeypatch, datetime(2026, 12, 4, 8, 30, tzinfo=FUSO))["hoje"]
    assert (sexta["abertura"], sexta["fechamento"], sexta["aberto_agora"]) == ("08:20", "20:00", True)
    sabado = pedir(monkeypatch, datetime(2026, 12, 5, 19, 30, tzinfo=FUSO))["hoje"]
    assert (sabado["abertura"], sabado["fechamento"], sabado["aberto_agora"]) == ("08:00", "19:00", False)


def test_domingo_fechado(monkeypatch):
    hoje = pedir(monkeypatch, datetime(2026, 12, 6, 10, 0, tzinfo=FUSO))["hoje"]
    assert hoje["fechado"] is True
    assert hoje["aberto_agora"] is False


def test_semana_tem_sete_dias_de_segunda_a_domingo(monkeypatch):
    semana = pedir(monkeypatch, datetime(2026, 12, 1, 10, 0, tzinfo=FUSO))["semana"]
    assert [d["dia"] for d in semana] == ["segunda", "terça", "quarta", "quinta",
                                          "sexta", "sábado", "domingo"]
    assert semana[4]["abertura"] == "08:20"
    assert semana[6]["fechado"] is True


# Dias especiais do painel (fixture dias_do_jp: 20, 26 e 27/12/2026).

def test_domingo_aberto_por_data(monkeypatch, dias_do_jp):
    hoje = pedir(monkeypatch, datetime(2026, 12, 20, 10, 0, tzinfo=FUSO))["hoje"]
    assert (hoje["fechado"], hoje["abertura"], hoje["fechamento"], hoje["aberto_agora"]) == \
        (False, "09:00", "14:00", True)
    depois = pedir(monkeypatch, datetime(2026, 12, 20, 14, 0, tzinfo=FUSO))["hoje"]
    assert depois["aberto_agora"] is False


def test_semana_mostra_o_domingo_aberto_e_o_sabado_curto(monkeypatch, dias_do_jp):
    semana = pedir(monkeypatch, datetime(2026, 12, 22, 10, 0, tzinfo=FUSO))["semana"]
    assert (semana[5]["abertura"], semana[5]["fechamento"]) == ("08:00", "15:00")
    assert (semana[6]["fechado"], semana[6]["abertura"], semana[6]["fechamento"]) == \
        (False, "09:00", "14:00")


def test_outros_domingos_continuam_fechados(monkeypatch, dias_do_jp):
    hoje = pedir(monkeypatch, datetime(2027, 1, 3, 10, 0, tzinfo=FUSO))["hoje"]
    assert hoje["fechado"] is True


def test_horario_de_cada_barbeiro_nas_datas_especiais(dias_do_jp):
    from validacoes import horario_efetivo_de
    assert horario_efetivo_de("2026-12-20", 1, None) == ("09:00", "14:00")   # dono
    assert horario_efetivo_de("2026-12-20", 2, None) == ("09:00", "14:00")
    assert horario_efetivo_de("2026-12-26", 1, None) == ("08:00", "15:00")   # dono abre 8h
    assert horario_efetivo_de("2026-12-26", 2, None) == ("09:00", "15:00")   # piso dos outros
    # Expediente manual no painel continua valendo acima de tudo.
    assert horario_efetivo_de("2026-12-20", 2, {"inicio": "10:00", "fim": "12:00"}) == ("10:00", "12:00")


def test_funcionamento_lista_os_dias_especiais_daqui_pra_frente(monkeypatch, dias_do_jp):
    corpo = pedir(monkeypatch, datetime(2026, 12, 21, 10, 0, tzinfo=FUSO))
    assert corpo["dias_especiais"] == [{"data": "2026-12-26", "inicio": "08:00", "fim": "15:00"},
                                       {"data": "2026-12-27", "inicio": "09:00", "fim": "14:00"}]


def test_sem_dia_especial_o_domingo_fecha(monkeypatch):
    hoje = pedir(monkeypatch, datetime(2026, 12, 20, 10, 0, tzinfo=FUSO))
    assert hoje["hoje"]["fechado"] is True
    assert hoje["dias_especiais"] == []
