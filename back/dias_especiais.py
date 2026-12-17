"""
dias_especiais.py
-----------------
Dias com horário especial, que o dono cadastra no painel (Expediente): abrem
mesmo num dia fechado (domingo), trocam o horário de um dia normal, valem pra
todos os barbeiros e nunca são dia de fila. Quem não for trabalhar ganha folga
no painel, como em qualquer dia.

A lista é pequena, muda pouco e é lida em quase toda conta de horário, então
fica em memória: recarrega depois de cada mudança e, por garantia, a cada
RECARREGA_S segundos.
"""

import threading
import time

from database import get_connection

RECARREGA_S = 60
_trava = threading.Lock()
_cache = {"dias": None, "em": 0.0}


def todos():
    """{data 'YYYY-MM-DD': (inicio 'HH:MM', fim 'HH:MM')} de todos os dias cadastrados."""
    if _cache["dias"] is not None and time.monotonic() - _cache["em"] < RECARREGA_S:
        return _cache["dias"]
    # Uma thread só vai ao banco; as outras esperam e usam o que ela trouxe
    # (assim a recarga nunca pega mais de uma conexão extra do pool).
    with _trava:
        if _cache["dias"] is None or time.monotonic() - _cache["em"] >= RECARREGA_S:
            conn = get_connection()
            try:
                linhas = conn.execute("SELECT data, inicio, fim FROM dias_especiais").fetchall()
            finally:
                conn.close()
            _cache["dias"] = {l["data"]: (l["inicio"], l["fim"]) for l in linhas}
            _cache["em"] = time.monotonic()
        return _cache["dias"]


def esquecer():
    """Força a próxima leitura a vir do banco (chamar depois de gravar)."""
    _cache["dias"] = None


def salvar(conn, data, inicio, fim):
    conn.execute(
        """INSERT INTO dias_especiais (data, inicio, fim) VALUES (%s, %s, %s)
           ON CONFLICT (data) DO UPDATE SET inicio = EXCLUDED.inicio, fim = EXCLUDED.fim""",
        (data, inicio, fim))
    conn.commit()
    esquecer()


def apagar(conn, data):
    """True se apagou."""
    cur = conn.execute("DELETE FROM dias_especiais WHERE data = %s RETURNING data", (data,))
    apagou = cur.fetchone() is not None
    conn.commit()
    esquecer()
    return apagou


def almoco_fixo_no_dia(almoco_fixo, data):
    """O almoço fixo não vale em dia especial: são dias curtos e o pessoal
    almoça depois de fechar. Almoço marcado só pro dia continua valendo."""
    return None if data in todos() else almoco_fixo
