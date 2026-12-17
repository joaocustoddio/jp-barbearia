/* =====================================================
   api.js
   Isola TODA comunicação com o backend (fetch).
   Se a URL da API mudar (ex: indo pra produção), só
   precisa trocar BASE_URL aqui — nada mais no projeto
   precisa saber o endereço real do servidor.

   Cada função retorna uma Promise que resolve com os
   dados já tratados, ou lança um erro que o script.js
   trata (ex: mostrando mensagem de erro no chat).
   ===================================================== */

const API = (() => {

  // URL do backend: detecta automaticamente ambiente.
  // - Local (abrindo em localhost/127.0.0.1): usa o Flask local na porta 5000.
  // - Produção (Vercel): usa o backend hospedado no Render.
  // >>> Depois de criar o Web Service no Render, troque a URL de produção abaixo. <<<
  const URL_PRODUCAO = "https://jp-barbearia-r9lq.onrender.com";
  const ehLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
  const BASE_URL = ehLocal ? "http://127.0.0.1:5000" : URL_PRODUCAO;

  const CHAVE_TOKEN = "admin_token"; // onde o JWT do admin fica guardado

  function getToken()  { return localStorage.getItem(CHAVE_TOKEN); }
  function setToken(t)  { localStorage.setItem(CHAVE_TOKEN, t); }
  function limparToken() { localStorage.removeItem(CHAVE_TOKEN); }

  /** Cabeçalho de autorização com o token do admin (vazio se não logado). */
  function authHeaders() {
    const t = getToken();
    return t ? { "Authorization": `Bearer ${t}` } : {};
  }

  /* -----------------------------------------------------
     Reconexão automática

     O servidor fica hospedado num plano que hiberna quando ninguém usa, e
     também reinicia a cada atualização do sistema. Nessas janelas (de alguns
     segundos até ~1 minuto) ele responde erro de infraestrutura — e o
     navegador enxerga isso como "sem conexão".

     Em vez de jogar um erro na cara do cliente, tentamos de novo algumas
     vezes esperando o servidor subir. Só repetimos LEITURAS (GET): repetir um
     POST poderia criar o mesmo agendamento duas vezes.
     ----------------------------------------------------- */
  const TENTATIVAS = 4;
  const ESPERAS_MS = [1500, 4000, 9000];        // entre uma tentativa e outra
  const STATUS_SERVIDOR_SUBINDO = [502, 503, 504];

  const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * Função genérica de requisição.
   * Centraliza tratamento de erro para não repetir try/catch
   * em cada função abaixo.
   */
  async function request(path, options = {}) {
    const metodo = (options.method || "GET").toUpperCase();
    // repetir:false = quem chama já tenta de novo sozinho (ex.: a fila consulta a cada 15 s).
    const podeRepetir = metodo === "GET" && options.repetir !== false;
    let resposta;

    for (let tentativa = 0; ; tentativa++) {
      const ultima = tentativa >= (podeRepetir ? TENTATIVAS - 1 : 0);
      try {
        resposta = await fetch(`${BASE_URL}${path}`, {
          ...options,
          // headers do options são mesclados (não substituem o Content-Type)
          headers: { "Content-Type": "application/json", ...(options.headers || {}) }
        });
        // Servidor no ar, mas ainda inicializando: vale esperar e tentar de novo.
        if (STATUS_SERVIDOR_SUBINDO.includes(resposta.status) && !ultima) {
          await esperar(ESPERAS_MS[tentativa]);
          continue;
        }
        break;
      } catch (erroDeRede) {
        // Sem resposta nenhuma: servidor dormindo, reiniciando ou internet caiu.
        if (ultima) {
          throw new Error(
            "Não conseguimos falar com o servidor agora. Ele pode estar iniciando — "
            + "aguarde alguns segundos e tente novamente."
          );
        }
        await esperar(ESPERAS_MS[tentativa]);
      }
    }

    const dados = await resposta.json().catch(() => null);

    if (!resposta.ok) {
      // 401 = token ausente/expirado: sinaliza pra tela de admin voltar pro login
      if (resposta.status === 401) {
        const erro = new Error(dados?.erro || "Sessão expirada. Faça login novamente.");
        erro.naoAutorizado = true;
        throw erro;
      }
      // O backend manda { erro: "mensagem" } nos casos de erro (ver app.py)
      const mensagem = dados?.erro || "Ocorreu um erro inesperado.";
      const erro = new Error(mensagem);
      erro.status = resposta.status;
      throw erro;
    }

    return dados;
  }

  /** Atalho pra requisições autenticadas (injeta o Bearer token). */
  function requestAuth(path, options = {}) {
    return request(path, {
      ...options,
      headers: { ...authHeaders(), ...(options.headers || {}) }
    });
  }

  return {
    /** GET /api/servicos */
    listarServicos(data) {
      return request("/api/servicos" + (data ? `?data=${encodeURIComponent(data)}` : ""));
    },

    /** GET /api/barbeiros */
    listarBarbeiros() {
      return request("/api/barbeiros");
    },

    /** GET /api/horarios-disponiveis?data=&barbeiro_id=&servico_id= (slots pela duração do serviço) */
    listarHorariosDisponiveis(data, barbeiroId, servicoId) {
      const s = servicoId != null ? `&servico_id=${encodeURIComponent(servicoId)}` : "";
      return request(`/api/horarios-disponiveis?data=${encodeURIComponent(data)}&barbeiro_id=${barbeiroId}${s}`);
    },

    /**
     * GET /api/horarios-disponiveis-periodo — vários dias numa requisição só.
     * Devolve { barbeiro_id, dias: { "YYYY-MM-DD": { horarios_disponiveis: [...] } } }.
     * Mesmo cálculo do endpoint de um dia; existe pra tela de datas não precisar
     * de uma chamada por dia (a hospedagem gratuita cobra caro por requisição).
     */
    listarHorariosPeriodo(inicio, dias, barbeiroId, servicoId) {
      const s = servicoId != null ? `&servico_id=${encodeURIComponent(servicoId)}` : "";
      return request(`/api/horarios-disponiveis-periodo?inicio=${encodeURIComponent(inicio)}`
                     + `&dias=${dias}&barbeiro_id=${barbeiroId}${s}`);
    },

    /**
     * POST /api/agendamentos
     * dadosAgendamento = { nome_cliente, telefone, servico_id, data, hora }
     */
    criarAgendamento(dadosAgendamento) {
      return request("/api/agendamentos", {
        method: "POST",
        body: JSON.stringify(dadosAgendamento)
      });
    },

    /* Fila online (dias de fim de ano, por ordem de chegada). */
    fila: {
      /** GET /api/fila/hoje → por barbeiro e "qualquer um": aberta, quantos esperam, espera */
      hoje() { return request("/api/fila/hoje"); },
      /** POST /api/fila { nome, telefone, servico_id, barbeiro_id|null } → { token, posicao, espera_min } */
      entrar(dados) {
        return request("/api/fila", { method: "POST", body: JSON.stringify(dados) });
      },
      /** GET /api/fila/<token> → status, posição, espera. Sem repetir: a página já consulta de novo. */
      situacao(token) {
        return request(`/api/fila/${encodeURIComponent(token)}`, { repetir: false });
      },
      sair(token) {
        return request(`/api/fila/${encodeURIComponent(token)}/sair`, { method: "POST" });
      },
      /** POST /api/fila/<token>/indo — chamado avisa que está a caminho (aparece no painel) */
      indo(token) {
        return request(`/api/fila/${encodeURIComponent(token)}/indo`, { method: "POST" });
      },
      /** POST /api/fila/recuperar { telefone } → { token } do lugar de hoje (404 se não houver) */
      recuperar(telefone) {
        return request("/api/fila/recuperar", { method: "POST", body: JSON.stringify({ telefone }) });
      }
    },

    /** GET /api/funcionamento → horário da barbearia hoje e na semana */
    funcionamento() {
      return request("/api/funcionamento");
    },

    /** GET /api/agendamentos/consultar?telefone= → agendamentos futuros do cliente */
    consultarAgendamentos(telefone) {
      return request(`/api/agendamentos/consultar?telefone=${encodeURIComponent(telefone)}`);
    },

    /** POST /api/agendamentos/cancelar → cliente cancela o próprio (confere telefone) */
    cancelarAgendamentoCliente(agendamento_id, telefone) {
      return request("/api/agendamentos/cancelar", {
        method: "POST",
        body: JSON.stringify({ agendamento_id: Number(agendamento_id), telefone })
      });
    },

    /* =====================================================
       ÁREA ADMINISTRATIVA (painel do barbeiro)
       Todas as rotas abaixo exigem token JWT.
       ===================================================== */
    admin: {
      estaLogado() { return !!getToken(); },

      logout() {
        limparToken();
        localStorage.removeItem("admin_papel");
        localStorage.removeItem("admin_barbeiro_nome");
        localStorage.removeItem("admin_barbeiro_id");
      },

      /** POST /api/admin/login → guarda token + papel/barbeiro e devolve os dados. */
      async login(usuario, senha) {
        const dados = await request("/api/admin/login", {
          method: "POST",
          body: JSON.stringify({ usuario, senha })
        });
        if (dados?.token) {
          setToken(dados.token);
          localStorage.setItem("admin_papel", dados.papel || "");
          localStorage.setItem("admin_barbeiro_nome", dados.barbeiro_nome || "");
          localStorage.setItem("admin_barbeiro_id", dados.barbeiro_id ?? "");
        }
        return dados;
      },

      /** Papel do usuário logado ('master' | 'barbeiro') e atalhos. */
      papel() { return localStorage.getItem("admin_papel") || ""; },
      ehMaster() { return this.papel() === "master"; },
      podeVerValores() { return this.papel() !== "salao"; },
      barbeiroNome() { return localStorage.getItem("admin_barbeiro_nome") || ""; },
      barbeiroId() {
        const v = localStorage.getItem("admin_barbeiro_id");
        return v ? Number(v) : null;
      },

      /** GET /api/admin/agendamentos?data=&status= */
      listarAgendamentos({ data, status } = {}) {
        const params = new URLSearchParams();
        if (data) params.set("data", data);
        if (status) params.set("status", status);
        const qs = params.toString();
        return requestAuth(`/api/admin/agendamentos${qs ? "?" + qs : ""}`);
      },

      /** PATCH /api/admin/agendamentos/:id/cancelar */
      cancelarAgendamento(id) {
        return requestAuth(`/api/admin/agendamentos/${id}/cancelar`, { method: "PATCH" });
      },

      alterarAgendamento(id, campos) {
        return requestAuth(`/api/admin/agendamentos/${id}`, {
          method: "PATCH", body: JSON.stringify(campos)
        });
      },

      /** PATCH .../:id/pagamento → registra forma de pagamento (cartao|pix|dinheiro|"") */
      registrarPagamento(id, forma) {
        return requestAuth(`/api/admin/agendamentos/${id}/pagamento`, {
          method: "PATCH",
          body: JSON.stringify({ forma })
        });
      },

      /** PUT /api/admin/servicos/:id → edita preço e duração do serviço */
      atualizarServico(id, preco, duracao_min, inicio_vigencia) {
        return requestAuth(`/api/admin/servicos/${id}`, {
          method: "PUT",
          body: JSON.stringify({ preco, duracao_min, inicio_vigencia })
        });
      },

      listarVigencias() {
        return requestAuth("/api/admin/servicos-vigencias");
      },

      /** PUT /api/admin/barbeiros/:id/comissao → % que fica com o barbeiro */
      atualizarComissao(barbeiroId, comissao_pct) {
        return requestAuth(`/api/admin/barbeiros/${barbeiroId}/comissao`, {
          method: "PUT",
          body: JSON.stringify({ comissao_pct })
        });
      },

      /** PUT /api/admin/produtos/:id → edita nome e preço do adicional */
      atualizarProduto(id, nome, preco) {
        return requestAuth(`/api/admin/produtos/${id}`, {
          method: "PUT",
          body: JSON.stringify({ nome, preco })
        });
      },

      /** GET /api/admin/produtos → catálogo de adicionais (nome + preço) */
      listarProdutos() {
        return requestAuth("/api/admin/produtos");
      },

      /* --- Clientes bloqueados: quem não pode marcar sozinho pelo site.
         Não confundir com bloquearHorario/removerBloqueio, que são de AGENDA. --- */

      /** GET /api/admin/clientes-bloqueados */
      listarClientesBloqueados() {
        return requestAuth("/api/admin/clientes-bloqueados");
      },

      /** POST /api/admin/clientes-bloqueados → { telefone, nome?, motivo? } */
      bloquearCliente(telefone, nome, motivo) {
        return requestAuth("/api/admin/clientes-bloqueados", {
          method: "POST",
          body: JSON.stringify({ telefone, nome, motivo })
        });
      },

      /** DELETE /api/admin/clientes-bloqueados/:id */
      desbloquearCliente(id) {
        return requestAuth(`/api/admin/clientes-bloqueados/${id}`, { method: "DELETE" });
      },

      /** GET .../:id/consumos → adicionais já lançados no atendimento */
      listarConsumos(id) {
        return requestAuth(`/api/admin/agendamentos/${id}/consumos`);
      },

      /** PUT .../:id/consumos → substitui os adicionais { itens: [{produto_id, quantidade}] } */
      salvarConsumos(id, itens) {
        return requestAuth(`/api/admin/agendamentos/${id}/consumos`, {
          method: "PUT",
          body: JSON.stringify({ itens })
        });
      },

      /** POST /api/admin/agendamentos → registra agendamento pelo painel (walk-in) */
      criarAgendamento(dados) {
        return requestAuth("/api/admin/agendamentos", {
          method: "POST",
          body: JSON.stringify(dados)
        });
      },

      /** GET /api/admin/barbeiros → todos (inclui inativos) */
      listarBarbeiros() {
        return requestAuth("/api/admin/barbeiros");
      },

      /** PATCH /api/admin/barbeiros/:id → inativar/reativar */
      definirBarbeiroAtivo(id, ativo) {
        return requestAuth(`/api/admin/barbeiros/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ ativo })
        });
      },

      /**
       * GET /api/admin/relatorio
       * Atalho:      relatorio("mes")
       * Faixa livre: relatorio({ inicio: "2026-10-01", fim: "2026-10-31" })
       */
      relatorio(filtro = "dia") {
        const q = typeof filtro === "string"
          ? { periodo: filtro }
          : { inicio: filtro.inicio, fim: filtro.fim };
        return requestAuth("/api/admin/relatorio?" + new URLSearchParams(q));
      },

      /** GET /api/admin/clientes/:id → ficha com histórico */
      fichaCliente(id) {
        return requestAuth(`/api/admin/clientes/${id}`);
      },

      /** GET /api/admin/clientes/retorno → quem está atrasado pra voltar */
      clientesParaChamar() {
        return requestAuth("/api/admin/clientes/retorno");
      },

      /** GET /api/admin/bloqueios */
      listarBloqueios() {
        return requestAuth("/api/admin/bloqueios");
      },

      /** POST /api/admin/bloqueios → { data, hora?, motivo? } */
      criarBloqueio(dados) {
        return requestAuth("/api/admin/bloqueios", {
          method: "POST",
          body: JSON.stringify(dados)
        });
      },

      /** DELETE /api/admin/bloqueios/:id */
      removerBloqueio(id) {
        return requestAuth(`/api/admin/bloqueios/${id}`, { method: "DELETE" });
      },

      /** GET /api/admin/contagem?data= → fechamento do dia por barbeiro (comissão) */
      contagem(data) {
        const qs = data ? `?data=${encodeURIComponent(data)}` : "";
        return requestAuth(`/api/admin/contagem${qs}`);
      },

      /** GET /api/admin/meus-cortes?inicio=&fim= → cortes do barbeiro e quanto ele ganha */
      meusCortes(inicio, fim) {
        return requestAuth("/api/admin/meus-cortes?" + new URLSearchParams({ inicio, fim }));
      },

      /** PUT /api/admin/barbeiros/:id/login → master cria/edita login do barbeiro */
      definirLoginBarbeiro(id, usuario, senha) {
        return requestAuth(`/api/admin/barbeiros/${id}/login`, {
          method: "PUT",
          body: JSON.stringify({ usuario, senha })
        });
      },

      /** GET /api/admin/almoco?data= → almoço do barbeiro no dia (ou null) */
      obterAlmoco(data) {
        return requestAuth(`/api/admin/almoco?data=${encodeURIComponent(data)}`);
      },

      /** POST /api/admin/almoco → bloqueia 60min de almoço { data, hora } */
      marcarAlmoco(data, hora) {
        return requestAuth("/api/admin/almoco", {
          method: "POST",
          body: JSON.stringify({ data, hora })
        });
      },

      /** DELETE /api/admin/almoco?data= → libera o almoço do barbeiro no dia */
      liberarAlmoco(data) {
        return requestAuth(`/api/admin/almoco?data=${encodeURIComponent(data)}`, {
          method: "DELETE"
        });
      },

      /** GET /api/admin/almoco-fixo → almoço fixo (todo dia). Master/salão pode
       *  passar barbeiroId pra consultar o de outro barbeiro. */
      obterAlmocoFixo(barbeiroId) {
        const q = barbeiroId ? `?barbeiro_id=${encodeURIComponent(barbeiroId)}` : "";
        return requestAuth(`/api/admin/almoco-fixo${q}`);
      },

      /** PUT /api/admin/almoco-fixo → define almoço fixo { hora, barbeiro_id? } */
      definirAlmocoFixo(hora, barbeiroId) {
        const body = barbeiroId ? { hora, barbeiro_id: barbeiroId } : { hora };
        return requestAuth("/api/admin/almoco-fixo", {
          method: "PUT",
          body: JSON.stringify(body)
        });
      },

      /** DELETE /api/admin/almoco-fixo → remove o almoço fixo (barbeiroId opcional) */
      removerAlmocoFixo(barbeiroId) {
        const q = barbeiroId ? `?barbeiro_id=${encodeURIComponent(barbeiroId)}` : "";
        return requestAuth(`/api/admin/almoco-fixo${q}`, { method: "DELETE" });
      },

      /** GET /api/admin/almocos?data= → almoços do dia (fixo+manual) por barbeiro */
      listarAlmocos(data) {
        return requestAuth(`/api/admin/almocos?data=${encodeURIComponent(data)}`);
      },

      /** GET /api/admin/bloqueios-dia?data= → travas de horário pra desenhar na agenda */
      bloqueiosDoDia(data) {
        return requestAuth(`/api/admin/bloqueios-dia?data=${encodeURIComponent(data)}`);
      },

      /** A fila de hoje no painel: chamar, começar, concluir, não veio, remover. */
      fila: {
        listar() { return requestAuth("/api/admin/fila", { repetir: false }); },
        porNaFila(dados) {
          return requestAuth("/api/admin/fila", { method: "POST", body: JSON.stringify(dados) });
        },
        /** "Cheguei" (presente=true) ou "Sair da fila". Barbeiro manda só presente. */
        presenca(barbeiroId, presente) {
          const corpo = barbeiroId == null ? { presente } : { barbeiro_id: barbeiroId, presente };
          return requestAuth("/api/admin/fila/presenca", { method: "POST", body: JSON.stringify(corpo) });
        },
        chamarProximo(barbeiroId) {
          return requestAuth("/api/admin/fila/chamar-proximo", {
            method: "POST", body: JSON.stringify({ barbeiro_id: barbeiroId })
          });
        },
        /** acao: chamar | comecar | concluir | nao-veio | remover */
        acao(id, acao, barbeiroId) {
          return requestAuth(`/api/admin/fila/${encodeURIComponent(id)}/${acao}`, {
            method: "POST", body: JSON.stringify(barbeiroId ? { barbeiro_id: barbeiroId } : {})
          });
        }
      },

      /** Dias com horário especial (só o dono): abre domingo, muda o horário do dia. */
      diasEspeciais: {
        listar() { return requestAuth("/api/admin/dias-especiais"); },
        salvar(data, inicio, fim) {
          return requestAuth(`/api/admin/dias-especiais/${encodeURIComponent(data)}`, {
            method: "PUT", body: JSON.stringify({ inicio, fim })
          });
        },
        apagar(data) {
          return requestAuth(`/api/admin/dias-especiais/${encodeURIComponent(data)}`, { method: "DELETE" });
        }
      },

      /** Dias de fila (só o dono): nesses dias o site não marca horário. */
      periodosFila: {
        listar() { return requestAuth("/api/admin/periodos-fila"); },
        criar(inicio, fim) {
          return requestAuth("/api/admin/periodos-fila", {
            method: "POST", body: JSON.stringify({ inicio, fim })
          });
        },
        apagar(id) {
          return requestAuth(`/api/admin/periodos-fila/${encodeURIComponent(id)}`, { method: "DELETE" });
        }
      },

      /** GET /api/admin/expedientes?data= → jornada de cada barbeiro no dia (master) */
      listarExpedientes(data) {
        return requestAuth(`/api/admin/expedientes?data=${encodeURIComponent(data)}`);
      },

      /** PUT /api/admin/expediente → define jornada { barbeiro_id, data, inicio, fim } */
      /** PUT /api/admin/expediente { folga:true } → marca o dia como folga */
      marcarFolga(barbeiro_id, data) {
        return requestAuth("/api/admin/expediente", {
          method: "PUT",
          body: JSON.stringify({ barbeiro_id, data, folga: true })
        });
      },

      definirExpediente(barbeiro_id, data, inicio, fim) {
        return requestAuth("/api/admin/expediente", {
          method: "PUT",
          body: JSON.stringify({ barbeiro_id, data, inicio, fim })
        });
      },

      /** DELETE /api/admin/expediente?barbeiro_id=&data= → volta ao horário padrão */
      removerExpediente(barbeiro_id, data) {
        return requestAuth(`/api/admin/expediente?barbeiro_id=${encodeURIComponent(barbeiro_id)}&data=${encodeURIComponent(data)}`, {
          method: "DELETE"
        });
      },

      /** GET /api/admin/acessos → lista todos os logins (master) */
      listarAcessos() {
        return requestAuth("/api/admin/acessos");
      },

      /** PUT /api/admin/senha → master troca a senha de um login { usuario, senha } */
      trocarSenha(usuario, senha) {
        return requestAuth("/api/admin/senha", {
          method: "PUT",
          body: JSON.stringify({ usuario, senha })
        });
      },

      /** PUT /api/admin/minha-senha → usuário logado troca a própria senha */
      trocarMinhaSenha(senha_atual, nova_senha) {
        return requestAuth("/api/admin/minha-senha", {
          method: "PUT",
          body: JSON.stringify({ senha_atual, nova_senha })
        });
      }
    }
  };

})();
