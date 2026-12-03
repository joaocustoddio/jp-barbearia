# JP Barbearia — sistema de agendamento

Site onde o cliente marca o horário e painel onde os barbeiros tocam o dia:
agenda, caderninho de encaixes, almoço, produtos e fechamento do caixa.

**Este documento serve pra duas pessoas:**

- quem **não programa** e precisa resolver um problema ou pedir uma mudança → comece pelas duas primeiras seções;
- quem **vai mexer no código** (ou o Claude numa sessão nova) → o resto do documento.

---

## 🚨 Deu problema? Comece aqui

### Passo 1 — descubra ONDE está o problema

Abra este endereço no navegador (celular serve):

**https://jp-barbearia-r9lq.onrender.com/**

| O que aparece | O que significa | O que fazer |
|---|---|---|
| `{"status":"ok"}` | O servidor está de pé | Vá para o Passo 2 |
| Demora e depois abre | Estava "dormindo" e acordou | **Normal.** Espere 1 minuto e use o site |
| Erro / não abre | O servidor está fora | Vá para o Passo 3 |

### Passo 2 — o servidor está ok, mas o site reclama

Peça pra pessoa **recarregar segurando Shift** (ou fechar e abrir o navegador).
O site guarda uma cópia dos arquivos e às vezes fica com a versão velha.

Se continuar, veja **Passo 3**.

### Passo 3 — servidor fora do ar

1. Entre em **render.com** → serviço **jp-barbearia** → aba **Logs**
2. Procure linhas em vermelho ou a palavra `Error`
3. Abra o **claude.ai/code** (veja a próxima seção), conecte neste repositório e escreva:

> *"O site está fora do ar. Confere o que está acontecendo."*

O Claude sabe testar o sistema sozinho e vai te dizer o que houve.

### O que provavelmente NÃO é

- **Não é o Supabase** só porque apareceu algum alerta lá. O sistema usa o banco direto, não usa a "API REST" do Supabase — alertas sobre `PostgREST` ou `schemas expostos` **não afetam** o site.
- **Não é preciso mexer em código** na maioria das quedas. Quase sempre é o servidor hibernando ou reiniciando.

---

## 💬 Precisa mudar alguma coisa e não sabe programar?

**Você não vai escrever código. Você vai pedir.**

1. Acesse **claude.ai/code**
2. Conecte no repositório **`joaocustoddio/jp-barbearia`**
3. Escreva o que precisa, em português normal. Exemplos:

> *"Muda o preço do Degradê para R$ 45."*
> *"O Rian vai tirar folga na segunda dia 25, marca isso pra ele."*
> *"Adiciona um serviço novo: Corte infantil, R$ 30, 30 minutos."*

O Claude altera os arquivos, testa e publica. **O site se atualiza sozinho em uns 2 minutos.**

### ⚠️ Antes de pedir: dá pra fazer sozinho pelo painel?

Muita coisa **não precisa de programador nenhum**. Entre no painel
(`/admin.html`) com o login de dono e veja as abas:

| O que você quer | Onde fazer |
|---|---|
| Mudar preço de serviço ou produto | aba **Preços** |
| Mudar a comissão de um barbeiro | aba **Barbeiros** → *editar* |
| Marcar folga de alguém | aba **Expediente** → botão **Folga** |
| Mudar horário de entrada/saída num dia | aba **Expediente** |
| Marcar almoço | aba **Almoço** |
| Anotar corte de encaixe | aba **Caderninho** |
| Ver quanto entrou no dia | aba **Contagem** |

### 🚫 Não mexa nisso sem falar com alguém

- Variáveis no **Render** (as senhas do sistema moram lá)
- Qualquer coisa dentro do **Supabase** (é o banco de dados — apagar algo ali é irreversível)
- Configurações de segurança do **Brevo** (o envio de e-mail para de funcionar)

---

## 🧩 Como o sistema é montado

São três serviços gratuitos conversando entre si:

```
Cliente/Barbeiro (navegador)
        │
        ▼
   VERCEL  ── o site e o painel (as telas)
        │
        ▼
   RENDER  ── o cérebro: horários, agendamentos, contas
        │
        ▼
  SUPABASE ── o banco: onde tudo fica guardado
```

E dois ajudantes:

- **Brevo** → envia os e-mails para o cliente
- **Telegram** → avisa os barbeiros de agendamento novo, resumo do dia e lembretes

### Como uma alteração chega no ar

```
alterou o código → git push → Render publica sozinho (~2 min)
```

Ninguém precisa "subir" nada manualmente.

### Onde fica cada coisa no repositório

```
back/          o cérebro (Python)
  app.py                 ponto de entrada (horários disponíveis + tarefas)
  config.py              variáveis de ambiente e constantes de negócio
  extensoes.py           objeto Flask, CORS, rate limit, logs, erros
  validacoes.py          validação dos campos e horário efetivo do barbeiro
  auth.py                login do painel, JWT e escopo de cada papel
  agendamentos.py        núcleo do agendamento (janelas ocupadas, criação)
  rotas_publicas.py      rotas do site do cliente
  rotas_admin_agenda.py  painel: agenda, bloqueios, almoço, expediente
  rotas_admin_gestao.py  painel: barbeiros, produtos, preços, senhas
  relatorios.py          relatórios e contagem do dia
  horarios.py      toda a matemática da agenda
  database.py      banco de dados e criação das tabelas
  emails.py        e-mails do cliente
  notificacoes.py  avisos no Telegram
  tests/           91 testes automáticos

front/         as telas (HTML/CSS/JS)
  index.html     site do cliente: página inicial (inicio.js)
  agendar.html   marcar horário, passo a passo (script.js)
  meus.html      meus horários: consultar e cancelar (meus.js)
  fila.html      fila dos dias de fim de ano (fila.js)
  tema.css       visual das páginas do cliente (usa as cores do style.css)
  layout.js      topo, barra de baixo, WhatsApp e rodapé das páginas do cliente
  alerta.js      janela avisando dos dias de fila
  origem.js      guarda de qual anúncio o cliente veio
  admin.html     painel do barbeiro

.github/       tarefas automáticas (avisos e lembretes)
```

---

## 🔑 Onde ficam as senhas

**Nenhuma senha está neste repositório** — e não pode estar, porque ele é público.

| Serviço | O que guarda |
|---|---|
| **Render** → *Environment* | senha do banco, chave de e-mail, token do Telegram |
| **GitHub** → *Settings → Secrets* | token usado pelas tarefas automáticas |

O arquivo `back/.env.example` lista **quais** variáveis existem e o que cada uma faz — mas sem valores reais. É a referência quando precisar configurar algo.

---

## 📋 Regras de negócio que não são óbvias

Coisas que o sistema faz de propósito e podem parecer bug:

- **Domingo é fechado.** Nenhum horário aparece.
- **O dono folga na segunda**, automaticamente. Os outros barbeiros trabalham.
- **Só o dono entra antes das 9h** (sexta 08:20, sábado 08:00). Os demais começam 09:00.
- **Última entrada é 10 min antes de fechar** (19:50 nos dias que fecham 20:00).
- **Cortes longos podem passar 10 min do fechamento** — pra não perder o último corte do dia. Serviços de até 20 min não passam.
- **Os horários se encaixam nas brechas:** se um corte termina 18:10, o próximo é oferecido às 18:10 (não às 18:40).
- **O barbeiro pode encaixar em cima de qualquer horário** pelo Caderninho, sem restrição. O cliente pelo site, não.
- **Telefone é obrigatório** pro cliente; e-mail é opcional (quem não informa, não recebe confirmação nem lembrete).
- **Comissão do dono é 0%** — o corte dele não vira repasse, o valor fica todo com a barbearia.
- **Produtos não entram na comissão** de ninguém; vão direto pro caixa.
- **Preço gravado no consumo é uma "foto"**: mudar o preço hoje não altera o fechamento de ontem.

### Fila online (fim de ano)

- **Dias de fila** são cadastrados pelo dono em **Gerenciar → Expediente → Dias de fila**. Nesses dias o site **não marca horário**: o cliente entra na fila em `fila.html`, por barbeiro ou "qualquer um".
- **Só no dia e com a barbearia aberta.** A fila de um barbeiro fecha sozinha quando o próximo corte não cabe mais no expediente dele.
- **Um lugar por telefone por dia.** O número da barbearia (lista de telefones genéricos) não conta.
- O cliente acompanha a vez pelo **link próprio** (`fila.html?t=...`), que também fica salvo no aparelho.
- No painel, aba **Fila**: Chamar próximo (abre o WhatsApp com a mensagem pronta), Começar, Concluir, Não veio e Remover.
- **Começar cria um atendimento normal**, então caixa, comissão e relatórios seguem iguais.
- Depois de chamado, o cliente tem **10 min** (`TOLERANCIA_FILA_MINUTOS`). Ninguém sai sozinho: o barbeiro marca "Não veio".
- **Deu problema num dia de fila?** Apague o período em Dias de fila: a agenda normal volta na hora.
- Detalhes em `docs/superpowers/specs/2026-11-27-fila-online-design.md`.

### Ver o site e o painel sem banco (modo demonstração)

```bash
python ferramentas/demo.py                 # dia normal (fila em 22, 23, 24, 29 e 30/12)
python ferramentas/demo.py --dia-de-fila   # hoje é dia de fila
```

Abre em http://127.0.0.1:5000/index.html com **dados de exemplo, só na memória**:
nada vai pro banco, pro Telegram, pro e-mail nem pra produção. O painel fica em
http://127.0.0.1:5000/admin.html: usuário `dono`, `rian` ou `salao`, qualquer senha.
A fila é uma só: o cliente entra pelo site, o barbeiro chama no painel e a página
do cliente mostra "É sua vez!". No painel funcionam a Fila, a Agenda e o cartão
Dias de fila (Gerenciar → Expediente); as outras abas abrem vazias.
**Não rode `back/app.py` direto pra isso**:
ele usa o `.env`, que aponta pro banco de produção.

### Textos do site e filtro de serviços

- **Textos da página inicial** ("Como funciona", "Regras da casa", "Dúvidas") ficam direto no `front/index.html`.
- **Texto do alerta dos dias de fila:** `front/alerta.js`. As datas vêm do cadastro Dias de fila.
- **Categoria de cada serviço** (filtro Cortes, Barba, Combos, Química, Extras): `categoria_por_nome` em `back/database.py`. Ela vale para os serviços que ainda não têm categoria; para mudar a de um serviço que já tem, altere direto no banco ou peça ao Claude.
- **WhatsApp e Instagram** do botão flutuante e do rodapé: no topo do `front/layout.js`.

Quase tudo isso é ajustável por variável de ambiente — veja `back/.env.example`.

---

## ⚠️ Armadilhas já resolvidas (não repita)

Cada uma dessas custou horas pra descobrir:

- **O servidor hiberna.** No plano gratuito ele dorme após 15 min parado. Uma tarefa automática o mantém acordado das **06h à meia-noite**. Fora disso, o primeiro acesso demora ~40s — e o site já tenta reconectar sozinho.
- **SMTP não funciona no Render.** As portas de e-mail (25/465/587) são bloqueadas. Por isso o envio usa a **API HTTP** do Brevo. Se alguém trocar de volta pra SMTP, vai dar *timeout* eterno.
- **O Brevo bloqueia por IP.** Se ligarem a trava de IPs autorizados, o e-mail para de sair — o Render não tem IP fixo.
- **Alertas de PostgREST no Supabase são irrelevantes.** O sistema não usa essa API.
- **Mudar dado direto no banco não adianta** para preço, comissão e nomes: use o painel.

Se o e-mail parar de sair, existe um diagnóstico pronto — peça ao Claude:
*"Roda o teste de e-mail e me diz o erro."*

---

## 🧪 Para quem for mexer no código

```bash
cd back
pip install -r requirements.txt -r requirements-dev.txt
pytest
```

Os testes cobrem o motor de horários (a parte mais delicada), o cálculo do
fechamento e os avisos. **Rode antes e depois de qualquer mudança.**

Há uma proteção específica contra o bug mais recorrente do projeto: um teste
percorre centenas de combinações garantindo que **todo horário exibido ao
cliente é aceito no agendamento** — nada de "vejo na tela mas não consigo
marcar".

O arquivo `CLAUDE.md` traz as diretrizes de como escrever código aqui.

### Edição de atendimento e reajustes

- Na agenda, **⋮ → Alterar** permite mudar valor e duração de um atendimento.
  Cada barbeiro edita os próprios; o master pode editar todos. O login do salão
  não tem essa permissão. Atendimentos de dias passados e cancelados/concluídos
  não podem ser editados por essa ação.
- Um preço manual vale só para aquele corte e fica protegido contra reajustes.
  Reduzir 50 para 20 minutos libera os 30 restantes para serviços que caibam,
  respeitando a antecedência e os bloqueios. Aumentos não podem invadir outro
  atendimento, almoço, bloqueio ou o expediente.
- Em **Preços**, o master informa **Válido a partir de** e confirma o reajuste.
  Vale pela data do atendimento, inclusive para reservas já feitas; preserva o
  passado e preços manuais. Uma revisão na mesma data substitui a anterior.
  A duração do catálogo vale para novas reservas; as já marcadas mantêm sua duração.
- Preço, duração e comissão ficam registrados no atendimento. Faturamento,
  fechamento e ficha usam esse preço; produtos continuam separados da comissão.
  Alterações individuais e valores modificados por reajuste são auditados em
  `agendamento_alteracoes` com autor, valores anteriores/novos e horário.

### Consulta e cancelamento pelo site

O cliente precisa do telefone e do **código do comprovante** mostrado ao confirmar.
O código também acompanha o e-mail de confirmação quando informado. Sem o código
(inclusive reservas antigas), deve contatar a barbearia; o painel segue podendo
cancelar. O site não cancela atendimentos que já começaram ou foram concluídos.
As antigas rotas públicas de listagem geral e faturamento foram removidas.

### Testes da interface

```bash
cd front
npm ci
npx playwright install chromium
npm test
```

Os testes usam um navegador isolado e interceptam toda a API. Não acessam o banco,
credenciais ou serviços reais. Para usar um navegador já instalado, defina
`TEST_BROWSER` com o caminho do executável. O CI executa backend e interface.

### Implantação desta alteração

Publique primeiro o backend e depois o frontend. O `init_db()` cria as novas
tabelas/colunas de forma aditiva e preenche snapshots ausentes com os valores
atualmente disponíveis. Reexecutar não sobrescreve snapshots. Antes da implantação,
faça backup e valide a migração no ambiente de homologação. Não é possível recuperar
preços históricos que já tenham sido perdidos em reajustes anteriores.
O ambiente de produção não foi alterado durante esta implementação.
