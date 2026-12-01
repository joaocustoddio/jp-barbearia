# Interface nova do site do cliente — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refazer Início, Agendar e Meus horários no layout do protótipo, com a paleta e as fontes do `main`, mais o alerta dos dias de fila, o filtro por categoria, o "achar meu lugar pelo WhatsApp" e o "Já vem vindo" por tempo.

**Architecture:**
- Páginas HTML separadas, que compartilham o mesmo topo, barra de baixo, botão de WhatsApp e rodapé (`layout.js` + `tema.css`).
- O Agendar **reaproveita o `script.js`**, trocando só a moldura e o estilo.
- No servidor entram três coisas aditivas: a coluna `categoria`, a rota `/api/funcionamento` e, na fila, o campo `periodo` e a rota `recuperar`.

**Tech Stack:** Flask/PostgreSQL e pytest com conexão falsa; JavaScript sem framework; Playwright com `node:test` e API simulada.

**Spec:** `docs/superpowers/specs/2026-12-01-interface-nova-design.md`

## Global Constraints

- **Cores** só pelos tokens do `:root` de `front/style.css` (`--bg #0a0c11`, `--card`, `--borda`, `--texto`, `--texto-suave`, `--acento #f5a623`, `--acento-texto`, `--erro`, `--sucesso`, `--raio-*`). Nenhuma cor nova solta.
- **Fontes:** títulos em `--fonte-titulo` (Sora) e texto em `--fonte-corpo` (Inter), carregadas pelo `@import` que já existe no `style.css`. Sai a Big Shoulders do protótipo.
- **`POST /api/agendamentos`** manda exatamente os mesmos campos de hoje (`nome_cliente, telefone, email, servico_id, barbeiro_id, data, hora, origem, campanha`).
- **Pixel:** os eventos `ViewContent`, `InitiateCheckout` e `Schedule` saem nos mesmos momentos de hoje. O `medicao.js` vai no `<head>` de todas as páginas.
- **Origem do anúncio:** chave `origem_visita`, janela de 30 dias, último clique. É a mesma regra de hoje, só que mudada para o `origem.js`.
- **Contatos:** WhatsApp `https://wa.me/5511972570084`, exibido como (11) 97257-0084; Instagram `https://instagram.com/jotapebarbearia_`.
- **Textos:** os do Apêndice A do spec, sem nenhuma menção a sinal, Pix antecipado, robô ou comprovante.
- **Alerta:** chave do aparelho `alerta-fila-<inicio>`; fecha com Entendi, X ou Esc.
- **"Já vem vindo":** aparece quando `status == "aguardando"` e `espera_min <= 15`.
- **Cache dos arquivos:** todo arquivo de front alterado tem o `?v=N` aumentado onde é carregado. O `sw.js` vai para `CACHE = "jp-barbearia-v2"`.
- **Commits** em português terminando com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Branch `interface-nova`. Não publicar nem fazer merge.

## Review Focus

1. **Quem chega pelo anúncio no Início e marca horário** precisa ter a origem enviada no agendamento. Hoje a origem só é lida no agendamento. Teste na Task 6.
2. **API fora do ar no Início:** cada seção mostra "Tentar de novo" e a página não quebra nem fica em branco. Teste na Task 5.
3. **Serviço sem categoria ou com categoria desconhecida:** aparece em "Todos", e um filtro sem nenhum serviço não aparece. Testes nas Tasks 1 e 5.
4. **Alerta fora do período, ou sem período cadastrado:** não aparece nunca. Teste na Task 4.
5. **Quem instalou o site como app** (abre `index.html`) cai no Início novo, e o Agendar continua a um toque. O teste de ponta a ponta na Task 6 começa no Início.

---

### Task 0: Branch e base
- [ ] `git switch -c interface-nova` a partir do `main` atualizado.
- [ ] Rodar `cd back && pytest -q`, esperado 413 passando, e `cd front && npm test`, esperado 36 passando.

### Task 1: Categoria dos serviços (servidor)
**Files:** `back/database.py` (coluna, preenchimento e `ajustar_servicos`), `back/precos.py` (`CATALOGO_SQL` com `s.categoria`), Test: `back/tests/test_categorias.py`

**Interfaces (Produces):**
- `database.categoria_por_nome(nome: str) -> str`, com a tabela do Apêndice B do spec; sem regra devolve `"Cortes"`.
- `GET /api/servicos`: cada item ganha `"categoria"`.

- [ ] **Testes que falham:**
  - `test_categoria_por_nome`: parametrizado com cada linha do Apêndice B, mais `"Serviço Novo" -> "Cortes"`;
  - `test_servicos_traz_categoria`: com a conexão falsa, como nos testes de serviços, o item traz `categoria`;
  - `test_preenchimento_nao_sobrescreve`: a SQL de preenchimento tem `WHERE categoria IS NULL`.
- [ ] Rodar `pytest tests/test_categorias.py -q`. Esperado: FAIL.
- [ ] **Implementar:**
  - `ALTER TABLE servicos ADD COLUMN IF NOT EXISTS categoria TEXT`;
  - para cada serviço com categoria vazia, `UPDATE ... SET categoria = %s WHERE id = %s AND categoria IS NULL` usando `categoria_por_nome`;
  - os INSERTs do `ajustar_servicos` passam a gravar a categoria.
- [ ] Rodar `pytest -q`. Esperado: tudo passando.
- [ ] Commit: "Serviços ganham categoria para o filtro do site".

### Task 2: Horário de funcionamento (servidor)
**Files:** `back/rotas_publicas.py`, Test: `back/tests/test_funcionamento.py`

**Interfaces (Produces):** `GET /api/funcionamento` com o formato da seção 9.2 do spec, usando `horario_do_dia`, `dia_fechado` e `agora_br`. Os dias da `semana` vão de segunda a domingo.

- [ ] **Testes que falham**, com o relógio fixado como em `test_horarios_periodo.congelar`:
  - `test_hoje_dia_normal_aberto`: terça às 10:00 → `aberto_agora` verdadeiro, 09:00 às 20:00;
  - `test_hoje_antes_de_abrir`: terça às 08:00 → `aberto_agora` falso;
  - `test_sexta_e_sabado`: sexta 08:20 às 20:00 e sábado 08:00 às 19:00;
  - `test_domingo_fechado`: `fechado` verdadeiro e `aberto_agora` falso;
  - `test_semana_tem_sete_dias`.
- [ ] Rodar. Esperado: FAIL.
- [ ] Implementar. Rodar `pytest -q`. Esperado: tudo passando.
- [ ] Commit: "Rota pública com o horário de funcionamento".

### Task 3: Período e "achar meu lugar" (servidor)
**Files:** `back/fila_dados.py`, `back/rotas_fila.py`, Test: `back/tests/test_rotas_fila.py` (novos testes)

**Interfaces (Produces):**
- `fila_dados.periodo_vigente(conn, hoje: str) -> dict | None`: `{inicio, fim}` do período em andamento ou, se não houver, do próximo (o de `inicio > hoje` mais cedo).
- `fila_dados.token_ativo_por_telefone(conn, data: str, telefone: str) -> str | None`.
- `GET /api/fila/hoje` ganha `periodo` em **todos** os retornos.
- `POST /api/fila/recuperar`: devolve 200 `{token}` ou 404 `{"erro": "Não achamos esse WhatsApp na fila de hoje."}`. Telefone inválido devolve 400. `@limiter.limit("5 per minute", key_func=_chave_telefone)`.

- [ ] **Testes que falham:**
  - `test_hoje_traz_periodo_fora_do_dia`;
  - `test_hoje_traz_periodo_no_dia_de_fila`;
  - `test_hoje_sem_periodo`;
  - `test_recuperar_com_mascara` (`"(11) 98888-7777"` chega como `11988887777`);
  - `test_recuperar_sem_lugar_404`;
  - `test_recuperar_telefone_invalido_400`;
  - `test_recuperar_nao_conta_como_limite_de_outro_telefone`.
- [ ] Rodar. Esperado: FAIL.
- [ ] **Implementar.** Em `token_ativo_por_telefone`: `status IN ('aguardando','chamado')` e `data = hoje`, que é o mesmo critério do índice único.
- [ ] Rodar `pytest -q`. Esperado: tudo passando. Atualizar o número de rotas no `.github/workflows/testes.yml` (+2: `/api/funcionamento` e `/api/fila/recuperar`).
- [ ] Commit: "Fila informa o período e acha o lugar pelo WhatsApp".

### Task 4: Moldura comum, origem e alerta (front)
**Files:**
- Create: `front/layout.js`, `front/origem.js`, `front/alerta.js`
- Modify: `front/tema.css`, reescrito com os tokens e as fontes do `main` e os componentes da seção 4 do spec: topo, barra de baixo, botão de WhatsApp, rodapé, botões de filtro, cartões e a janela do alerta.
- Test: `front/tests/interface.test.cjs`

**Interfaces (Produces):**
- `montarLayout(pagina: "inicio"|"fila"|"agendar"|"meus"): void` coloca o topo, a barra de baixo (com `aria-current="page"` na atual), o botão de WhatsApp e o rodapé em volta do `<main>`.
- `guardarOrigem()` e `origemDaVisita()` são movidas **sem mudança** do `script.js`. O `origem.js` chama `guardarOrigem()` ao carregar.
- `mostrarAlertaFila(): Promise<void>` lê `API.fila.hoje().periodo` e mostra a janela conforme a seção 8 do spec.
- `API.funcionamento()` em `api.js`.

- [ ] **Testes que falham:**
  - `layout: barra marca a página atual`;
  - `layout: WhatsApp e Instagram com os endereços certos`;
  - `alerta: aparece antes do período com as datas`;
  - `alerta: não volta depois de Entendi`;
  - `alerta: durante o período leva à fila`;
  - `alerta: some sem período e depois do fim`;
  - `alerta: Esc fecha`.
- [ ] Rodar `npm test`. Esperado: os novos falham.
- [ ] Implementar. Rodar `npm test`. Esperado: tudo passando.
- [ ] Commit: "Moldura comum, origem do anúncio e alerta dos dias de fila".

### Task 5: Início (front)
**Files:**
- Modify: `front/index.html`, reescrita para o Início
- Create: `front/inicio.js`
- Test: `front/tests/interface.test.cjs`

**Interfaces (Consumes):** Tasks 1, 2 e 4, `/api/barbeiros` e `/api/fila/hoje`.

**Interfaces (Produces):** `CATEGORIAS = ["Todos","Cortes","Barba","Combos","Química","Extras"]` e `montarFiltroServicos(container, servicos, aoEscolher)`, também usada no Agendar.

- [ ] **Testes que falham:**
  - `início: serviços e barbeiros da API`;
  - `início: filtro Combos mostra só combos e Todos volta`;
  - `início: filtro sem serviço não aparece`;
  - `início: dia normal mostra Hora marcada`;
  - `início: dia de fila mostra Fila agora e apaga Hora marcada`;
  - `início: resumo com horário e a partir de R$`;
  - `início: tocar no serviço abre agendar.html?servico=ID`;
  - `início: API fora mostra Tentar de novo`.
  - Com `TEST_SCREENSHOT_DIR`, salvar `inicio.png` e `inicio-fila.png`.
- [ ] Rodar. Esperado: FAIL.
- [ ] Implementar com os textos do Apêndice A. Rodar `npm test`. Esperado: tudo passando.
- [ ] Commit: "Página inicial nova".

### Task 6: Agendar (front)
**Files:**
- Create: `front/agendar.html`, com o markup de passos do `index.html` antigo mais a moldura
- Modify: `front/script.js`:
  - tirar o bloco de origem, que agora vem do `origem.js`;
  - botões de filtro no `renderPassoServico`;
  - ler `?servico=` no início;
  - `#link-cancelar` aponta para `meus.html`.
- Modify: `front/style.css`, só onde o passo a passo precisa da aparência nova
- Test: `front/tests/interface.test.cjs`, mais a adaptação de `fila.test.cjs` (os testes do site passam a abrir `agendar.html`)

- [ ] **Testes que falham:**
  - `agendar: do Início ao fim manda o mesmo corpo de hoje`: entra no Início com `?utm_source=meta&utm_campaign=natal`, escolhe serviço, barbeiro, data, horário e dados, e confere o corpo do POST com `origem:"meta", campanha:"natal"`;
  - `agendar: ?servico= já vem escolhido`;
  - `agendar: filtro no passo 1`;
  - `agendar: eventos do Pixel saem` (simular `window.pixel` e conferir `ViewContent`, `InitiateCheckout` e `Schedule`).
  - Imagens: `agendar-servico.png`, `agendar-horario.png` e `agendar-dados.png`.
- [ ] Rodar. Esperado: FAIL.
- [ ] Implementar. Rodar `npm test`. Esperado: tudo passando, inclusive os testes antigos do passo a passo e do dia de fila.
- [ ] Commit: "Agendar no visual novo, com filtro por categoria".

### Task 7: Meus horários (front)
**Files:** Create `front/meus.html` e `front/meus.js`. Test: `front/tests/interface.test.cjs`

- [ ] **Testes que falham:**
  - `meus: busca e lista`;
  - `meus: cancelar pede confirmação na página e chama a rota`;
  - `meus: telefone sem agendamento mostra a mensagem`.
  - Imagem: `meus.png`.
- [ ] Implementar com as rotas `consultarAgendamentos` e `cancelarAgendamentoCliente` que já existem. Rodar `npm test`. Esperado: tudo passando.
- [ ] Commit: "Meus horários em página própria".

### Task 8: Fila (front)
**Files:** `front/fila.html` (moldura, tirar a Big Shoulders), `front/fila.js`, `front/api.js` (`API.fila.recuperar`). Test: `front/tests/fila.test.cjs`

- [ ] **Testes que falham:**
  - `fila: ache seu lugar pelo WhatsApp`;
  - `fila: ache seu lugar não encontrado`;
  - `fila: telefone repetido oferece Ver minha posição`;
  - `fila: Já vem vindo com 15 min`;
  - `fila: sem Já vem vindo com 20 min`;
  - `fila: não tem Copiar meu link`.
  - Ajustar os testes antigos de "Já vem vindo" e do link próprio para a regra nova.
  - Imagens: `fila.png` e `fila-posicao.png`.
- [ ] Implementar. Rodar `npm test`. Esperado: tudo passando.
- [ ] Commit: "Fila acha o lugar pelo WhatsApp e avisa por tempo".

### Task 9: Fechamento
- [ ] `sw.js`: `CACHE = "jp-barbearia-v2"`, com `index.html`, `agendar.html`, `meus.html`, `fila.html`, `tema.css`, `layout.js`, `origem.js`, `alerta.js` e `inicio.js` em `ARQUIVOS_BASE`.
- [ ] README: as páginas novas e onde mudar os textos.
- [ ] Rodar as suítes completas, `pytest -q` e `npm test`. Esperado: tudo passando.
- [ ] Gerar as imagens: `TEST_SCREENSHOT_DIR=../docs/telas npm test`, numa pasta **fora do git**, e mandar para o João.
- [ ] **Parar e esperar a aprovação do João.** Ajustes pedidos entram em commits novos. O PR só é aberto depois do ok.
