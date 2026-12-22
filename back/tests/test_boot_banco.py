"""
O init_db roda a cada deploy com o servidor antigo ainda atendendo clientes.
Por isso usa uma conexão só dele, em autocommit: cada ALTER solta a tabela na
hora. Numa transação só, segurava as tabelas até o fim e deu deadlock com um
pedido de cliente (22/12).
"""
import database


class _Cursor:
    def __init__(self, pg):
        self.pg = pg

    def execute(self, sql, params=None):
        self.pg.comandos.append(self.pg.autocommit)

    def executemany(self, sql, linhas):
        self.pg.comandos.append(self.pg.autocommit)

    def fetchone(self):
        return {"n": 1, "nova": False}   # banco já existe: não semeia nada

    def fetchall(self):
        return []


class _PgConn:
    def __init__(self):
        self.autocommit = False
        self.comandos = []       # o autocommit de quando cada comando rodou
        self.closed = 0

    def cursor(self, cursor_factory=None):
        return _Cursor(self)

    def commit(self):
        pass

    def rollback(self):
        pass

    def close(self):
        self.closed = 1


def test_init_db_usa_conexao_propria_em_autocommit(monkeypatch):
    pg = _PgConn()
    monkeypatch.setattr(database.psycopg2, "connect", lambda *a, **kw: pg)

    def sem_pool():
        raise AssertionError("o init_db não pode usar conexão do pool")
    monkeypatch.setattr(database, "get_connection", sem_pool)

    database.init_db()
    assert len(pg.comandos) > 50
    assert all(pg.comandos)      # todo comando já rodou em autocommit
    assert pg.closed             # e a conexão foi fechada no fim
