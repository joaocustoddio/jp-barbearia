"""
Modo demonstração do site do cliente — pra ver e clicar na interface sem banco.

    python ferramentas/demo.py                 dia normal (fila em 22, 23, 24, 29 e 30/12)
    python ferramentas/demo.py --dia-de-fila   hoje é dia de fila

Abre em http://127.0.0.1:5000 . Serve os arquivos de front/ e responde à API
com DADOS DE EXEMPLO, na memória: nada vai pro banco, pro Telegram, pro e-mail
nem pra produção. Fechou o programa (Ctrl+C), tudo some.

Na fila, a posição anda sozinha (um lugar a cada 20 s) até "É sua vez!", pra
dar pra ver o "Já vem vindo" e o aviso de chamado.

O painel do barbeiro (admin.html) NÃO funciona aqui: ele precisa de login.
"""

import functools
import json
import re
import secrets
import sys
import time
from datetime import date, datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

FRONT = Path(__file__).resolve().parent.parent / "front"
PORTA = 5000
DIA_DE_FILA = "--dia-de-fila" in sys.argv

SERVICOS = [
    {"id": 1, "nome": "Degradê", "duracao_min": 40, "preco": 40.0, "imagem": "degrade.jpg", "categoria": "Cortes"},
    {"id": 2, "nome": "Corte Social", "duracao_min": 30, "preco": 35.0, "imagem": "social.jpg", "categoria": "Cortes"},
    {"id": 7, "nome": "Corte e penteado", "duracao_min": 50, "preco": 50.0, "imagem": None, "categoria": "Cortes"},
    {"id": 3, "nome": "Barba", "duracao_min": 20, "preco": 25.0, "imagem": "barba.jpg", "categoria": "Barba"},
    {"id": 4, "nome": "Corte + Barba", "duracao_min": 50, "preco": 60.0, "imagem": "corte-barba.jpg", "categoria": "Combos"},
    {"id": 9, "nome": "Corte + Progressiva", "duracao_min": 60, "preco": 75.0, "imagem": None, "categoria": "Química"},
    {"id": 10, "nome": "Corte + Alisamento", "duracao_min": 45, "preco": 55.0, "imagem": None, "categoria": "Química"},
    {"id": 11, "nome": "Corte + Botox", "duracao_min": 60, "preco": 65.0, "imagem": None, "categoria": "Química"},
    {"id": 12, "nome": "Corte + Hidratação Capilar", "duracao_min": 60, "preco": 60.0, "imagem": None, "categoria": "Química"},
    {"id": 14, "nome": "Corte + Luzes", "duracao_min": 60, "preco": 95.0, "imagem": None, "categoria": "Química"},
    {"id": 6, "nome": "Sobrancelha", "duracao_min": 10, "preco": 10.0, "imagem": None, "categoria": "Extras"},
    {"id": 13, "nome": "Acabamento", "duracao_min": 10, "preco": 10.0, "imagem": None, "categoria": "Extras"},
    {"id": 8, "nome": "Limpeza de pele", "duracao_min": 20, "preco": 25.0, "imagem": None, "categoria": "Extras"},
]
BARBEIROS = [
    {"id": 1, "nome": "JP", "foto": "jp.jpg"},
    {"id": 2, "nome": "Rian", "foto": "rian.jpg"},
    {"id": 3, "nome": "Gabriel Xeybão", "foto": "xeybao.jpg"},
]
DIAS = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"]

# Período de fila de exemplo: 21 a 31/12 (ou hoje, no modo --dia-de-fila).
HOJE = date.today()
if DIA_DE_FILA:
    PERIODO = {"inicio": (HOJE - timedelta(days=1)).isoformat(), "fim": (HOJE + timedelta(days=5)).isoformat()}
else:
    PERIODO = {"inicio": f"{HOJE.year}-12-22", "fim": f"{HOJE.year}-12-30"}
# Dias de fila confirmados pelo JP: 22, 23, 24, 29 e 30/12 (o resto é agendamento).
DIAS_FILA = ([HOJE.isoformat()] if DIA_DE_FILA else
             [f"{HOJE.year}-12-{d}" for d in ("22", "23", "24", "29", "30")])

AGENDAMENTOS = [   # (telefone só dígitos) -> lista
    {"id": 900, "telefone": "11999998888", "data": (HOJE + timedelta(days=3)).isoformat(), "hora": "10:00",
     "servico_nome": "Degradê", "barbeiro_nome": "Rian", "status": "confirmado"},
]
LUGARES = {}       # token -> lugar na fila


def horario_do_dia(d):
    wd = d.weekday()
    if wd == 6:
        return None
    if wd == 4:
        return "08:20", "20:00"
    if wd == 5:
        return "08:00", "19:00"
    return "09:00", "20:00"


def eh_dia_de_fila(iso):
    return iso in DIAS_FILA and horario_do_dia(date.fromisoformat(iso))


def so_digitos(txt):
    return re.sub(r"\D", "", txt or "")


def situacao(lugar):
    """A fila anda sozinha: um lugar a cada 20 s, depois "chamado"."""
    if lugar["status"] in ("saiu", "concluido"):
        return {"status": lugar["status"], "posicao": None, "a_frente": None, "espera_min": None,
                "barbeiro": lugar["barbeiro"], "servico": lugar["servico"], "chamado_em": None,
                "tolerancia_min": 10}
    passos = int((time.time() - lugar["entrou"]) // 20)
    a_frente = max(0, 3 - passos)
    chamado = passos >= 4
    if chamado and not lugar.get("chamado_em"):
        lugar["chamado_em"] = datetime.now().astimezone().isoformat()
    return {"status": "chamado" if chamado else "aguardando", "posicao": a_frente + 1,
            "a_frente": a_frente, "espera_min": a_frente * 15,
            "barbeiro": lugar["barbeiro"], "servico": lugar["servico"],
            "chamado_em": lugar.get("chamado_em"), "tolerancia_min": 10}


class Demo(SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        if "/api/" in (args[0] if args else ""):
            sys.stderr.write("  " + (fmt % args) + "\n")

    def _json(self, corpo, status=200):
        dados = json.dumps(corpo, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(dados)))
        self.end_headers()
        self.wfile.write(dados)

    def _corpo(self):
        n = int(self.headers.get("Content-Length") or 0)
        try:
            return json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            return {}

    def do_GET(self):
        url = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        p = url.path
        if not p.startswith("/api/"):
            return super().do_GET()
        if p == "/api/servicos":
            return self._json(SERVICOS)
        if p == "/api/barbeiros":
            return self._json(BARBEIROS)
        if p == "/api/funcionamento":
            agora = datetime.now()
            h = horario_do_dia(HOJE)
            aberto = bool(h) and h[0] <= agora.strftime("%H:%M") < h[1]
            segunda = HOJE - timedelta(days=HOJE.weekday())
            semana = []
            for i in range(7):
                hd = horario_do_dia(segunda + timedelta(days=i))
                semana.append({"dia": DIAS[i], "fechado": hd is None,
                               "abertura": hd and hd[0], "fechamento": hd and hd[1]})
            return self._json({"hoje": {"data": HOJE.isoformat(), "fechado": h is None,
                                        "abertura": h and h[0], "fechamento": h and h[1],
                                        "aberto_agora": aberto}, "semana": semana})
        if p == "/api/fila/hoje":
            if not eh_dia_de_fila(HOJE.isoformat()):
                return self._json({"dia_de_fila": False, "fechado_hoje": False,
                                   "proximo_dia_de_fila": DIAS_FILA[0], "periodo": PERIODO, "dias_fila": DIAS_FILA,
                                   "barbeiros": [], "qualquer_um": {"aberta": False, "motivo": "Fila fechada",
                                                                    "esperando": 0, "espera_min": None}})
            barbeiros = [dict(b, aberta=b["id"] != 1, motivo="De folga hoje" if b["id"] == 1 else None,
                              esperando=b["id"], espera_min=b["id"] * 15) for b in BARBEIROS]
            return self._json({"dia_de_fila": True, "periodo": PERIODO, "dias_fila": DIAS_FILA, "abre_as": None,
                               "barbeiros": barbeiros,
                               "qualquer_um": {"aberta": True, "motivo": None, "esperando": 2, "espera_min": 20}})
        if p == "/api/horarios-disponiveis-periodo":
            inicio = date.fromisoformat(q["inicio"])
            dias = {}
            for i in range(int(q.get("dias", 8))):
                d = inicio + timedelta(days=i)
                iso = d.isoformat()
                if eh_dia_de_fila(iso):
                    dias[iso] = {"horarios_disponiveis": [], "modo_fila": True}
                elif horario_do_dia(d) is None:
                    dias[iso] = {"horarios_disponiveis": [], "fechado": True}
                else:
                    dias[iso] = {"horarios_disponiveis": ["10:00", "11:00", "14:30", "16:00", "18:20"]}
            return self._json({"barbeiro_id": q.get("barbeiro_id"), "dias": dias})
        if p == "/api/horarios-disponiveis":
            if eh_dia_de_fila(q.get("data", "")):
                return self._json({"horarios_disponiveis": [], "modo_fila": True})
            return self._json({"data": q.get("data"), "horarios_disponiveis": ["10:00", "11:00", "14:30", "16:00", "18:20"]})
        if p == "/api/agendamentos/consultar":
            tel = so_digitos(q.get("telefone"))
            return self._json([a for a in AGENDAMENTOS if a["telefone"] == tel and a["status"] == "confirmado"])
        m = re.fullmatch(r"/api/fila/([\w-]+)", p)
        if m:
            lugar = LUGARES.get(m.group(1))
            if not lugar:
                return self._json({"erro": "Esse link não vale mais."}, 404)
            return self._json(situacao(lugar))
        return self._json({"erro": "Rota não existe no modo demonstração."}, 404)

    def do_POST(self):
        p = urlparse(self.path).path
        dados = self._corpo()
        if p == "/api/agendamentos":
            serv = next((s for s in SERVICOS if s["id"] == dados.get("servico_id")), None)
            barb = next((b for b in BARBEIROS if b["id"] == dados.get("barbeiro_id")), None)
            novo = {"id": 1000 + len(AGENDAMENTOS), "telefone": so_digitos(dados.get("telefone")),
                    "data": dados.get("data"), "hora": dados.get("hora"),
                    "servico_nome": serv and serv["nome"], "barbeiro_nome": barb and barb["nome"],
                    "status": "confirmado"}
            AGENDAMENTOS.append(novo)
            return self._json({"mensagem": "Agendamento criado com sucesso!", "agendamento_id": novo["id"],
                               "preco": serv and serv["preco"], "duracao_min": serv and serv["duracao_min"]}, 201)
        if p == "/api/agendamentos/cancelar":
            for a in AGENDAMENTOS:
                if a["id"] == dados.get("agendamento_id") and a["telefone"] == so_digitos(dados.get("telefone")):
                    a["status"] = "cancelado"
                    return self._json({"mensagem": "Agendamento cancelado."})
            return self._json({"erro": "Agendamento não encontrado."}, 404)
        if p == "/api/fila":
            tel = so_digitos(dados.get("telefone"))
            if any(l["telefone"] == tel and l["status"] == "aguardando" for l in LUGARES.values()):
                return self._json({"erro": "Esse telefone já está na fila."}, 409)
            serv = next((s for s in SERVICOS if s["id"] == dados.get("servico_id")), SERVICOS[0])
            barb = next((b for b in BARBEIROS if b["id"] == dados.get("barbeiro_id")), None)
            token = secrets.token_urlsafe(12)
            LUGARES[token] = {"telefone": tel, "status": "aguardando", "entrou": time.time(),
                              "servico": serv["nome"], "barbeiro": barb["nome"] if barb else "Qualquer um"}
            return self._json({"token": token, "posicao": 4, "espera_min": 45}, 201)
        if p == "/api/fila/recuperar":
            tel = so_digitos(dados.get("telefone"))
            for token, l in LUGARES.items():
                if l["telefone"] == tel and l["status"] == "aguardando":
                    return self._json({"token": token})
            return self._json({"erro": "Não achamos esse WhatsApp na fila de hoje."}, 404)
        m = re.fullmatch(r"/api/fila/([\w-]+)/indo", p)
        if m and m.group(1) in LUGARES:
            return self._json({"mensagem": "Te esperamos!"})
        m = re.fullmatch(r"/api/fila/([\w-]+)/sair", p)
        if m and m.group(1) in LUGARES:
            LUGARES[m.group(1)]["status"] = "saiu"
            return self._json({"mensagem": "Você saiu da fila."})
        return self._json({"erro": "Rota não existe no modo demonstração."}, 404)


if __name__ == "__main__":
    servidor = ThreadingHTTPServer(("127.0.0.1", PORTA), functools.partial(Demo, directory=str(FRONT)))
    print(f"Modo demonstração ({'hoje é dia de fila' if DIA_DE_FILA else 'dia normal'}).")
    print(f"Abra no navegador: http://127.0.0.1:{PORTA}/index.html")
    print("Dados de exemplo, só na memória. Ctrl+C para fechar.")
    try:
        servidor.serve_forever()
    except KeyboardInterrupt:
        pass
