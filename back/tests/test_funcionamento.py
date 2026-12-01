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
