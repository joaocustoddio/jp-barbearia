"""
Modo demonstração — site do cliente e painel do barbeiro, sem banco.

    python ferramentas/demo.py                 dia normal (fila em 22, 23, 24, 29 e 30/12)
    python ferramentas/demo.py --dia-de-fila   hoje é dia de fila

Abre em http://127.0.0.1:5000 . Serve os arquivos de front/ e responde à API
com DADOS DE EXEMPLO, na memória: nada vai pro banco, pro Telegram, pro e-mail
nem pra produção. Fechou o programa (Ctrl+C), tudo some.

Site do cliente: http://127.0.0.1:5000/index.html
Painel:          http://127.0.0.1:5000/admin.html
  usuário "dono" (vê tudo), "rian" (barbeiro) ou "salao" (tablet); qualquer senha.

A fila é uma só: o cliente entra pelo site, o barbeiro vê no painel e chama;
a página do cliente mostra "É sua vez!". No modo --dia-de-fila já começam 3
clientes de exemplo esperando. No painel funcionam a aba Fila, a Agenda do dia
e o cartão Dias de fila (Gerenciar → Expediente); as outras abas abrem vazias.
"""

import functools
import itertools
import json
import re
import secrets
import sys
from datetime import date, datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

FRONT = Path(__file__).resolve().parent.parent / "front"
PORTA = 5000
DIA_DE_FILA = "--dia-de-fila" in sys.argv
TOLERANCIA = 10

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
NOMES = {b["id"]: b["nome"] for b in BARBEIROS}
LOGINS = {"dono": ("master", 1), "rian": ("barbeiro", 2), "salao": ("salao", None)}
DIAS = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"]
HOJE = date.today()

# Dias de fila confirmados pelo JP: 22, 23, 24, 29 e 30/12 (o resto é agendamento).
DIAS_FILA = ([HOJE.isoformat()] if DIA_DE_FILA else
             [f"{HOJE.year}-12-{d}" for d in ("22", "23", "24", "29", "30")])
PERIODOS = ([{"id": 1, "inicio": HOJE.isoformat(), "fim": HOJE.isoformat()}] if DIA_DE_FILA else
            [{"id": 1, "inicio": f"{HOJE.year}-12-22", "fim": f"{HOJE.year}-12-24"},
             {"id": 2, "inicio": f"{HOJE.year}-12-29", "fim": f"{HOJE.year}-12-30"}])
ids = itertools.count(1000)

AGENDAMENTOS = [
    {"id": 900, "telefone": "11999998888", "nome": "Cliente Exemplo", "data": (HOJE + timedelta(days=3)).isoformat(),
     "hora": "10:00", "servico_id": 1, "barbeiro_id": 2, "status": "confirmado"},
]
if not DIA_DE_FILA:
    AGENDAMENTOS += [
        {"id": 901, "telefone": "11911110001", "nome": "Bruno Exemplo", "data": HOJE.isoformat(), "hora": "10:00",
         "servico_id": 1, "barbeiro_id": 2, "status": "confirmado"},
        {"id": 902, "telefone": "11911110002", "nome": "Diego Exemplo", "data": HOJE.isoformat(), "hora": "14:30",
         "servico_id": 4, "barbeiro_id": 1, "status": "confirmado"},
    ]

FILA = []   # lugares na ordem de entrada


def novo_lugar(nome, telefone, servico_id, barbeiro_id, minutos_atras=0):
    serv = next((s for s in SERVICOS if s["id"] == servico_id), SERVICOS[0])
    lugar = {"id": next(ids), "token": secrets.token_urlsafe(12), "nome": nome, "telefone": telefone,
             "servico_id": serv["id"], "servico": serv["nome"], "duracao": serv["duracao_min"],
             "barbeiro_id": barbeiro_id, "atendido_por": None, "status": "aguardando",
             "entrou_em": (datetime.now().astimezone() - timedelta(minutes=minutos_atras)).isoformat(),
             "chamado_em": None, "confirmou_em": None, "agendamento_id": None}
    FILA.append(lugar)
    return lugar


if DIA_DE_FILA:
    novo_lugar("Carlos Exemplo", "11911110003", 1, 2, 25)
    novo_lugar("Bruno Exemplo", "11911110004", 4, None, 18)
    novo_lugar("Diego Exemplo", "11911110005", 3, 3, 9)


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


def periodo_vigente():
    hoje = HOJE.isoformat()
    futuros = sorted((p for p in PERIODOS if p["fim"] >= hoje), key=lambda p: p["inicio"])
    return {"inicio": futuros[0]["inicio"], "fim": futuros[0]["fim"]} if futuros else None


def so_digitos(txt):
    return re.sub(r"\D", "", txt or "")


def ativos():
    return [l for l in FILA if l["status"] in ("aguardando", "chamado")]


def concorre(outro, meu):
    """`outro` está na frente de `meu` (mesmo barbeiro, ou alguém de "qualquer um")?"""
    if meu["barbeiro_id"] is None:
        return True
    dono = outro["atendido_por"] if outro["status"] == "chamado" else outro["barbeiro_id"]
    return dono in (None, meu["barbeiro_id"])


def situacao(lugar):
    corpo = {"status": lugar["status"], "posicao": None, "a_frente": None, "espera_min": None,
             "barbeiro": NOMES.get(lugar["atendido_por"] or lugar["barbeiro_id"], "Qualquer um"),
             "servico": lugar["servico"], "chamado_em": lugar["chamado_em"], "tolerancia_min": TOLERANCIA}
    if lugar["status"] == "aguardando":
        frente = [o for o in ativos() if o is not lugar and FILA.index(o) < FILA.index(lugar) and concorre(o, lugar)]
        corpo.update(posicao=len(frente) + 1, a_frente=len(frente), espera_min=len(frente) * 15)
    elif lugar["status"] == "chamado":
        corpo.update(posicao=1, a_frente=0, espera_min=0)
    return corpo


def whatsapp(lugar):
    if not lugar["telefone"]:
        return None
    primeiro = lugar["nome"].split(" ")[0]
    texto = (f"Fala, {primeiro}! Chegou sua vez na JP Barbearia com o {NOMES.get(lugar['atendido_por'], '')}. "
             f"Você tem {TOLERANCIA} min pra chegar. Veja sua vez: http://127.0.0.1:{PORTA}/fila.html?t={lugar['token']}")
    return f"https://wa.me/55{lugar['telefone']}?text={quote(texto)}"


def lugar_painel(l):
    return {"id": l["id"], "nome": l["nome"], "telefone": l["telefone"], "servico": l["servico"],
            "barbeiro_id": l["barbeiro_id"], "atendido_por": l["atendido_por"], "status": l["status"],
            "entrou_em": l["entrou_em"], "chamado_em": l["chamado_em"], "confirmou_em": l["confirmou_em"],
            "inicio_estimado": None, "agendamento_id": l["agendamento_id"], "origem": "site",
            "whatsapp": whatsapp(l) if l["status"] == "chamado" else None}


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

    def _login(self):
        """(papel, barbeiro_id) do token "demo-<usuário>", ou None."""
        token = (self.headers.get("Authorization") or "").replace("Bearer ", "")
        return LOGINS.get(token[5:]) if token.startswith("demo-") else None

    # ------------------------------------------------------------------ GET
    def do_GET(self):
        url = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(url.query).items()}
        p = url.path
        if not p.startswith("/api/"):
            return super().do_GET()
        if p.startswith("/api/admin/"):
            return self._admin_get(p, q)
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
            futuros = [d for d in DIAS_FILA if d >= HOJE.isoformat()]
            if not eh_dia_de_fila(HOJE.isoformat()):
                return self._json({"dia_de_fila": False, "fechado_hoje": False,
                                   "proximo_dia_de_fila": futuros[0] if futuros else None,
                                   "periodo": periodo_vigente(), "dias_fila": futuros,
                                   "barbeiros": [], "qualquer_um": {"aberta": False, "motivo": "Fila fechada",
                                                                    "esperando": 0, "espera_min": None}})
            espera = lambda bid: sum(1 for l in ativos() if l["status"] == "aguardando" and l["barbeiro_id"] == bid)
            barbeiros = [dict(b, aberta=True, motivo=None, esperando=espera(b["id"]),
                              espera_min=espera(b["id"]) * 15) for b in BARBEIROS]
            return self._json({"dia_de_fila": True, "periodo": periodo_vigente(), "dias_fila": futuros,
                               "abre_as": None, "barbeiros": barbeiros,
                               "qualquer_um": {"aberta": True, "motivo": None, "esperando": espera(None),
                                               "espera_min": 15}})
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
            return self._json([{"id": a["id"], "data": a["data"], "hora": a["hora"],
                                "servico_nome": next(s["nome"] for s in SERVICOS if s["id"] == a["servico_id"]),
                                "barbeiro_nome": NOMES[a["barbeiro_id"]]}
                               for a in AGENDAMENTOS if a["telefone"] == tel and a["status"] == "confirmado"])
        m = re.fullmatch(r"/api/fila/([\w-]+)", p)
        if m:
            lugar = next((l for l in FILA if l["token"] == m.group(1)), None)
            if not lugar:
                return self._json({"erro": "Esse link não vale mais."}, 404)
            return self._json(situacao(lugar))
        return self._json({"erro": "Rota não existe no modo demonstração."}, 404)

    def _admin_get(self, p, q):
        login = self._login()
        if not login:
            return self._json({"erro": "Sessão expirada. Faça login novamente."}, 401)
        papel, meu = login
        if p == "/api/admin/fila":
            escopo = meu if papel == "barbeiro" else None
            visiveis = [l for l in FILA if escopo is None or l["barbeiro_id"] in (None, escopo)
                        or l["atendido_por"] == escopo]
            return self._json({"dia_de_fila": bool(eh_dia_de_fila(HOJE.isoformat())),
                               "lugares": [lugar_painel(l) for l in visiveis],
                               "barbeiros": [{"id": b["id"], "nome": b["nome"]} for b in BARBEIROS
                                             if escopo is None or b["id"] == escopo],
                               "indisponiveis": [], "nomes": {str(k): v for k, v in NOMES.items()},
                               "tolerancia_min": TOLERANCIA})
        if p == "/api/admin/agendamentos":
            lista = []
            for a in AGENDAMENTOS:
                if q.get("data") and a["data"] != q["data"]:
                    continue
                if papel == "barbeiro" and a["barbeiro_id"] != meu:
                    continue
                s = next(x for x in SERVICOS if x["id"] == a["servico_id"])
                lista.append({"id": a["id"], "data": a["data"], "hora": a["hora"], "status": a["status"],
                              "barbeiro_id": a["barbeiro_id"], "servico_id": s["id"], "encaixe": False,
                              "forma_pagamento": None, "cliente_id": a["id"], "cliente_nome": a["nome"],
                              "cliente_telefone": a["telefone"], "servico_nome": s["nome"],
                              "servico_preco": s["preco"], "servico_duracao": s["duracao_min"],
                              "barbeiro_nome": NOMES[a["barbeiro_id"]]})
            return self._json(sorted(lista, key=lambda a: (a["data"], a["hora"])))
        if p == "/api/admin/periodos-fila":
            return self._json([{"id": x["id"], "inicio": x["inicio"], "fim": x["fim"]} for x in PERIODOS])
        if p == "/api/admin/expedientes":
            h = horario_do_dia(date.fromisoformat(q.get("data", HOJE.isoformat())))
            if not h:
                return self._json({"fechado": True})
            return self._json({"padrao": {"inicio": h[0], "fim": h[1]},
                               "barbeiros": [{"barbeiro_id": b["id"], "barbeiro_nome": b["nome"], "inicio": h[0],
                                              "fim": h[1], "folga": False, "personalizado": False}
                                             for b in BARBEIROS]})
        return self._json([])   # abas que o modo demonstração não cobre abrem vazias

    # ------------------------------------------------------------------ POST
    def do_POST(self):
        p = urlparse(self.path).path
        dados = self._corpo()
        if p == "/api/admin/login":
            usuario = (dados.get("usuario") or "").strip().lower()
            if usuario not in LOGINS:
                return self._json({"erro": "No modo demonstração use dono, rian ou salao (qualquer senha)."}, 401)
            papel, bid = LOGINS[usuario]
            return self._json({"token": f"demo-{usuario}", "papel": papel, "barbeiro_id": bid,
                               "barbeiro_nome": NOMES.get(bid, "")})
        if p.startswith("/api/admin/"):
            return self._admin_post(p, dados)
        if p == "/api/agendamentos":
            novo = {"id": next(ids), "telefone": so_digitos(dados.get("telefone")), "nome": dados.get("nome_cliente"),
                    "data": dados.get("data"), "hora": dados.get("hora"), "servico_id": dados.get("servico_id"),
                    "barbeiro_id": dados.get("barbeiro_id"), "status": "confirmado"}
            AGENDAMENTOS.append(novo)
            serv = next((s for s in SERVICOS if s["id"] == novo["servico_id"]), SERVICOS[0])
            return self._json({"mensagem": "Agendamento criado com sucesso!", "agendamento_id": novo["id"],
                               "preco": serv["preco"], "duracao_min": serv["duracao_min"]}, 201)
        if p == "/api/agendamentos/cancelar":
            for a in AGENDAMENTOS:
                if a["id"] == dados.get("agendamento_id") and a["telefone"] == so_digitos(dados.get("telefone")):
                    a["status"] = "cancelado"
                    return self._json({"mensagem": "Agendamento cancelado."})
            return self._json({"erro": "Agendamento não encontrado."}, 404)
        if p == "/api/fila":
            tel = so_digitos(dados.get("telefone"))
            if any(l["telefone"] == tel for l in ativos()):
                return self._json({"erro": "Esse telefone já está na fila."}, 409)
            lugar = novo_lugar(dados.get("nome") or "Cliente", tel, dados.get("servico_id"), dados.get("barbeiro_id"))
            s = situacao(lugar)
            return self._json({"token": lugar["token"], "posicao": s["posicao"], "espera_min": s["espera_min"]}, 201)
        if p == "/api/fila/recuperar":
            tel = so_digitos(dados.get("telefone"))
            lugar = next((l for l in ativos() if l["telefone"] == tel), None)
            if not lugar:
                return self._json({"erro": "Não achamos esse WhatsApp na fila de hoje."}, 404)
            return self._json({"token": lugar["token"]})
        m = re.fullmatch(r"/api/fila/([\w-]+)/(indo|sair)", p)
        lugar = m and next((l for l in FILA if l["token"] == m.group(1)), None)
        if lugar:
            if m.group(2) == "indo" and lugar["status"] == "chamado":
                lugar["confirmou_em"] = datetime.now().astimezone().isoformat()
                return self._json({"mensagem": "Te esperamos!"})
            if m.group(2) == "sair" and lugar["status"] in ("aguardando", "chamado"):
                lugar["status"] = "saiu"
                return self._json({"mensagem": "Você saiu da fila."})
            return self._json({"erro": "Esse lugar não está mais na fila."}, 409)
        return self._json({"erro": "Rota não existe no modo demonstração."}, 404)

    def _admin_post(self, p, dados):
        login = self._login()
        if not login:
            return self._json({"erro": "Sessão expirada. Faça login novamente."}, 401)
        papel, meu = login
        if p == "/api/admin/periodos-fila":
            novo = {"id": next(ids), "inicio": dados.get("inicio"), "fim": dados.get("fim")}
            PERIODOS.append(novo)
            return self._json({"id": novo["id"]}, 201)
        if p == "/api/admin/fila":
            lugar = novo_lugar(dados.get("nome") or "Cliente", so_digitos(dados.get("telefone")) or None,
                               dados.get("servico_id"), dados.get("barbeiro_id"))
            return self._json({"id": lugar["id"]}, 201)
        if p == "/api/admin/fila/chamar-proximo":
            bid = meu if papel == "barbeiro" else dados.get("barbeiro_id")
            if any(l["status"] == "chamado" and l["atendido_por"] == bid for l in FILA):
                return self._json({"erro": "Resolva o cliente chamado antes de chamar outro."}, 409)
            proximo = next((l for l in FILA if l["status"] == "aguardando" and l["barbeiro_id"] in (None, bid)), None)
            if not proximo:
                return self._json({"erro": "Ninguém esperando."}, 404)
            proximo.update(status="chamado", atendido_por=bid, chamado_em=datetime.now().astimezone().isoformat())
            return self._json({"lugar": lugar_painel(proximo), "whatsapp": whatsapp(proximo)})
        m = re.fullmatch(r"/api/admin/fila/(\d+)/(chamar|comecar|concluir|nao-veio|remover)", p)
        if m:
            lugar = next((l for l in FILA if l["id"] == int(m.group(1))), None)
            if not lugar:
                return self._json({"erro": "Cliente não encontrado na fila de hoje."}, 404)
            acao = m.group(2)
            bid = meu if papel == "barbeiro" else (dados.get("barbeiro_id") or lugar["atendido_por"] or lugar["barbeiro_id"])
            validas = {"chamar": ("aguardando",), "comecar": ("aguardando", "chamado"), "concluir": ("atendendo",),
                       "nao-veio": ("chamado",), "remover": ("aguardando", "chamado")}
            if lugar["status"] not in validas[acao]:
                return self._json({"erro": "Essa ação não vale pra esse cliente agora."}, 409)
            if acao == "chamar":
                lugar.update(status="chamado", atendido_por=bid, chamado_em=datetime.now().astimezone().isoformat())
                return self._json({"lugar": lugar_painel(lugar), "whatsapp": whatsapp(lugar)})
            if acao == "comecar":
                ag = {"id": next(ids), "telefone": lugar["telefone"] or "", "nome": lugar["nome"],
                      "data": HOJE.isoformat(), "hora": datetime.now().strftime("%H:%M"),
                      "servico_id": lugar["servico_id"], "barbeiro_id": bid or 1, "status": "confirmado"}
                AGENDAMENTOS.append(ag)
                lugar.update(status="atendendo", atendido_por=lugar["atendido_por"] or bid, agendamento_id=ag["id"])
                return self._json({"lugar": lugar_painel(lugar), "agendamento_id": ag["id"]})
            lugar["status"] = {"concluir": "concluido", "nao-veio": "nao_veio", "remover": "removido"}[acao]
            return self._json({"lugar": lugar_painel(lugar)})
        return self._json({"mensagem": "Ok (modo demonstração: nada foi gravado)."})

    def do_DELETE(self):
        p = urlparse(self.path).path
        m = re.fullmatch(r"/api/admin/periodos-fila/(\d+)", p)
        if m and self._login():
            PERIODOS[:] = [x for x in PERIODOS if x["id"] != int(m.group(1))]
            return self._json({"mensagem": "Período apagado."})
        return self._json({"mensagem": "Ok (modo demonstração: nada foi gravado)."})

    do_PUT = do_PATCH = do_DELETE


if __name__ == "__main__":
    servidor = ThreadingHTTPServer(("127.0.0.1", PORTA), functools.partial(Demo, directory=str(FRONT)))
    print(f"Modo demonstração ({'hoje é dia de fila' if DIA_DE_FILA else 'dia normal'}).")
    print(f"  Site:   http://127.0.0.1:{PORTA}/index.html")
    print(f"  Painel: http://127.0.0.1:{PORTA}/admin.html  (usuário dono, rian ou salao; qualquer senha)")
    print("Dados de exemplo, só na memória. Ctrl+C para fechar.")
    try:
        servidor.serve_forever()
    except KeyboardInterrupt:
        pass
