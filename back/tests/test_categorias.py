"""
Categoria dos serviços: alimenta o filtro do site (Todos, Cortes, Barba,
Combos, Química, Extras). Não existe cadastro de categoria no painel; ela sai
do nome do serviço, uma vez, e fica gravada.

Conexão falsa: nada de banco.
"""
import json

import pytest

import app
import database
import rotas_publicas
from test_servicos import Conexao as ConexaoCardapio


@pytest.mark.parametrize("nome,categoria", [
    ("Degradê", "Cortes"),
    ("Corte Social", "Cortes"),
    ("Corte e penteado", "Cortes"),
    ("Navalhado", "Cortes"),
    ("Barba", "Barba"),
    ("Corte + Barba", "Combos"),
    ("Corte + Progressiva", "Química"),
    ("Corte + Alisamento", "Química"),
    ("Corte + Botox", "Química"),
    ("Corte + Hidratação Capilar", "Química"),
    ("Corte + Luzes", "Química"),
    ("Sobrancelha", "Extras"),
    ("Acabamento", "Extras"),
    ("Limpeza de pele", "Extras"),
    ("Serviço Novo", "Cortes"),
])
def test_categoria_por_nome(nome, categoria):
    assert database.categoria_por_nome(nome) == categoria


def test_servicos_traz_categoria(monkeypatch):
    conn = ConexaoCardapio([{"id": 1, "nome": "Degradê", "preco": 40.0, "ativo": 1,
                             "categoria": "Cortes"}])
    monkeypatch.setattr(rotas_publicas, "get_connection", lambda: conn)
    corpo = json.loads(app.app.test_client().get("/api/servicos?data=2099-01-05").data)
    assert corpo[0]["categoria"] == "Cortes"
    assert any("s.categoria" in c for c in conn.consultas)


class ConexaoPreenche:
    def __init__(self, sem_categoria):
        self.sem_categoria = sem_categoria
        self.executados = []

    def execute(self, sql, params=None):
        consulta = " ".join(sql.split()).lower()
        self.executados.append((consulta, params))
        linhas = self.sem_categoria if consulta.startswith("select") else []

        class _C:
            def fetchall(self_inner):
                return linhas
        return _C()


def test_preenchimento_so_onde_esta_vazio():
    conn = ConexaoPreenche([{"id": 7, "nome": "Corte + Barba"}, {"id": 9, "nome": "Barba"}])
    database.preencher_categorias(conn)
    select = conn.executados[0][0]
    assert "categoria is null" in select
    updates = [(s, p) for s, p in conn.executados if s.startswith("update")]
    assert [p for _, p in updates] == [("Combos", 7), ("Barba", 9)]
    assert all("categoria is null" in s for s, _ in updates)
