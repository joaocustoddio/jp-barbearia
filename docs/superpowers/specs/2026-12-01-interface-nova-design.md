# Interface nova do site do cliente — Design

**Data:** 01/12/2026
**Status:** decisões aprovadas em conversa; aguardando revisão deste documento
**Prazo:** o alerta dos dias de fila precisa estar no ar **antes de 14/12** (o site abre 7 dias à frente; em 14/12 já daria para marcar o dia 21). Se a interface atrasar, o alerta sai antes, num PR separado.

## 1. Contexto

O João trouxe um protótipo (`JP Barbearia.html`, fora do repositório), gerado por IA a partir do site atual. Ele gostou da organização: página inicial com cards "Fila agora" e "Hora marcada", serviços, barbeiros, regras, dúvidas, barra de navegação embaixo e botão de WhatsApp. O protótipo foi feito quando o plano ainda era cobrar sinal no Pix, então tem robô, comprovante e sinal, que não existem mais.

A fila de fim de ano já está publicada (PR #1). Os dias de fila ainda **não foram cadastrados** em produção.

## 2. Decisões

| Tema | Decisão |
|---|---|
| Escopo | Site do cliente: **Início, Agendar e Meus horários**, mais ajustes na página da Fila. O painel do barbeiro **não muda**. |
| Visual | **Paleta e fontes do `main`**: os tokens de `front/style.css` (fundo `#0a0c11`, acento `#f5a623`…), títulos em **Sora** e texto em **Inter**. Do protótipo vem a **organização das telas e os componentes**, não as cores nem a fonte. |
| Navegação | Barra fixa embaixo com **Início · Fila · Agendar · Meus horários**. Botão flutuante de WhatsApp. Rodapé com Instagram e "Área do barbeiro". |
| Alerta | **Janela ao abrir o site**, com as datas puxadas do cadastro **Dias de fila**. Aparece **uma vez por pessoa** por período. |
| Fila | **Achar meu lugar pelo WhatsApp**, no lugar do "Copiar meu link". O aviso **"Já vem vindo"** passa a valer quando a espera cai para **15 min ou menos**. |
| Serviços | Lista completa por padrão, com **filtro por categoria**: Todos, Cortes, Barba, Combos, Química, Extras. |
| Textos | "Como funciona", "Regras da casa" e "Dúvidas" **reescritos sem sinal** (Apêndice A). O João revisa antes de publicar. |
| Contatos | WhatsApp **(11) 97257-0084** e Instagram **@jotapebarbearia_**. |
| Testes | Automáticos para cada página e para as mudanças no servidor, mais **imagens de cada tela no celular** para o João aprovar antes do PR. |

## 3. Fora do escopo

- Painel do barbeiro (fica para um próximo projeto).
- Robô, sinal, comprovante, notificação push.
- Editar a categoria de um serviço pelo painel. Os serviços só são criados pelo código (`ajustar_servicos`), então a categoria vai junto ali.

## 4. Páginas e navegação

| Página | Arquivo | O que é |
|---|---|---|
| Início | `index.html` + `inicio.js` | Página nova. É onde o anúncio e quem digita o endereço chegam. |
| Agendar | `agendar.html` + `script.js` | O passo a passo de hoje (serviço → barbeiro → data → horário → dados), com a **mesma lógica** e só a aparência nova. |
| Meus horários | `meus.html` + `meus.js` | Busca pelo WhatsApp e cancelamento. Hoje é uma janela dentro do agendamento. |
| Fila | `fila.html` + `fila.js` | Já existe. Passa para a paleta e as fontes do `main` e ganha o "achar pelo WhatsApp". |

**Partes comuns a todas as páginas** (`layout.js` + `tema.css`):
- topo com a marca "JP" e "JP Barbearia · Padrão JP";
- barra de navegação embaixo, com a página atual marcada;
- botão flutuante de WhatsApp (`https://wa.me/5511972570084`);
- rodapé com o @jotapebarbearia_ e o link "Área do barbeiro" (`admin.html`).

**Origem do anúncio (UTM) e Pixel:**
- Hoje só o `script.js` guarda o `?utm_source` de quem chega. Como o anúncio vai cair no Início, essa leitura sai para um `origem.js` carregado em **todas** as páginas. A regra continua igual (30 dias, último clique, mesma chave no aparelho).
- O `medicao.js` (Pixel) vai no `<head>` de todas as páginas. Os eventos **ViewContent, InitiateCheckout e Schedule** continuam no Agendar, sem mudança.

**App instalado:** o `sw.js` passa a guardar as páginas novas (`CACHE` vai para `v2`). O `manifest.json` continua começando em `index.html`.

## 5. Início

De cima para baixo:

1. **Alerta de fila** (seção 8).
2. **Topo:** "BARBEARIA · AGENDAMENTO ONLINE" e o título **PADRÃO JP**, com um texto curto que muda conforme o dia:
   - num dia normal: horário marcado;
   - num dia de fila: ordem de chegada.
3. **Cards de ação:**
   - **Dia de fila:** "Fila agora", com "X esperando · uns Y min" vindos de `/api/fila/hoje`, leva para `fila.html`. "Hora marcada" aparece apagado, com "Hoje o atendimento é por ordem de chegada".
   - **Dia normal:** "Hora marcada" leva para `agendar.html`. "Fila agora" só aparece se existir um período de fila cadastrado, com o texto "Fila online de DD/MM a DD/MM".
4. **Resumo:**
   - "Aberto agora · hoje 09:00 às 20:00" ou "Fechado agora", de `/api/funcionamento`;
   - número de barbeiros, de `/api/barbeiros`;
   - "a partir de R$ X", o menor preço de `/api/servicos`.
5. **Fim de ano** (só quando existe período de fila): "Nos dias DD/MM a DD/MM o atendimento é por ordem de chegada. No dia, entre na fila pelo celular e acompanhe sua vez."
6. **Serviços:**
   - os botões de filtro (Todos, Cortes, Barba, Combos, Química, Extras), começando em **Todos**; um botão sem nenhum serviço não aparece;
   - cada card mostra nome, duração, preço e foto quando houver;
   - tocar num serviço abre `agendar.html?servico=ID` com o serviço já escolhido (num dia de fila, abre `fila.html`).
7. **Equipe:** foto e nome de cada barbeiro ativo.
8. **Como funciona**, **Regras da casa** e **Dúvidas** (Apêndice A). As dúvidas abrem e fecham ao tocar.
9. **Horário de funcionamento:** a semana inteira, de `/api/funcionamento`.

Se a API não responder, cada seção mostra "Não deu para carregar agora" com "Tentar de novo". O site já tenta reconectar quando o servidor está acordando.

## 6. Agendar e Meus horários

**Agendar (`agendar.html`):**
- É o `index.html` de hoje, com o topo, a barra de baixo e o rodapé novos.
- O `script.js` continua fazendo tudo, com as mesmas chamadas e o mesmo corpo do `POST /api/agendamentos`. As únicas mudanças:
  - **passo 1:** os mesmos botões de filtro por categoria do Início;
  - **`?servico=ID`:** já começa com o serviço marcado e vai para o passo do barbeiro;
  - o link "Meus agendamentos" passa a apontar para `meus.html`.
- O estilo dos passos usa os componentes novos, com os tokens do `main`.

**Meus horários (`meus.html`):**
- Campo do WhatsApp → "Ver meus horários" → lista dos próximos agendamentos, com "Cancelar".
- Usa as mesmas rotas de hoje (`consultar` e `cancelar`).
- A confirmação do cancelamento passa a ser na própria página, em vez da janelinha do navegador.

## 7. Fila

- **Visual:** o `tema.css` deixa as cores e a fonte do protótipo (Big Shoulders) e usa os tokens e as fontes do `main`.
- **Achar meu lugar:** na tela de entrar, aparece o link "Já está na fila? Ache seu lugar". Ele pede o WhatsApp e chama `POST /api/fila/recuperar`. Se achar, salva o token e mostra a posição.
  - Quando a pessoa tenta entrar de novo com um telefone que já está na fila, o erro passa a ter o botão **"Ver minha posição"**, que faz a mesma busca.
- **Sai o botão "Copiar meu link".** O token continua no endereço da página e no aparelho.
- **"Já vem vindo":** aparece quando `espera_min <= 15` e a pessoa ainda está aguardando. Vibra uma vez, como hoje.

## 8. Alerta dos dias de fila

- `GET /api/fila/hoje` passa a devolver **`periodo`**: `{inicio, fim}` do período em andamento ou do próximo, ou `null`.
- **Aparece** no Início, no Agendar e em Meus horários quando existe `periodo` e hoje ≤ `fim`.
- **Uma vez por pessoa por período:** o aparelho guarda `alerta-fila-<inicio>` depois que a pessoa toca em "Entendi". Sem memória no aparelho (aba anônima), ele aparece em toda visita, o que é aceitável.
- **Antes do período:** *"De DD/MM a DD/MM não teremos horário marcado. O atendimento será por ordem de chegada: no dia, entre na fila pelo site e acompanhe sua vez pelo celular."* Botões: **"Entendi"** e "Como funciona a fila".
- **Durante o período:** *"Hoje o atendimento é por ordem de chegada."* Botões: **"Entrar na fila"** (vai para `fila.html`) e "Agora não".
- Fecha com "Entendi", com o X ou com Esc. O foco vai para a janela ao abrir e volta para a página ao fechar.

## 9. Servidor

Todas as mudanças são aditivas. Nada existente é alterado ou removido.

1. **`servicos.categoria`** (TEXT):
   - preenchida uma vez pela regra do Apêndice B, só onde estiver vazia;
   - o `ajustar_servicos` grava a categoria dos serviços que cria;
   - `/api/servicos` passa a devolver o campo.
2. **`GET /api/funcionamento`:** horário **da barbearia** (não de cada barbeiro), com as mesmas regras de `horario_do_dia` e `DIAS_FECHADOS`:
   ```json
   {"hoje": {"data": "2026-12-01", "fechado": false, "abertura": "09:00", "fechamento": "20:00", "aberto_agora": true},
    "semana": [{"dia": "segunda", "fechado": false, "abertura": "09:00", "fechamento": "20:00"}, …]}
   ```
3. **`GET /api/fila/hoje`:** ganha o campo `periodo` (seção 8).
4. **`POST /api/fila/recuperar`** `{telefone}`:
   - devolve `200 {"token"}` quando há um lugar `aguardando` ou `chamado` hoje para aquele número;
   - devolve `404 {"erro": "Não achamos esse WhatsApp na fila de hoje."}` quando não há;
   - limite de 5 por minuto por telefone, como a entrada.
   - **Segurança:** quem souber o número da pessoa consegue ver a posição dela e tirá-la da fila. É o mesmo nível do "Meus agendamentos" (decisão de 21/10).

## 10. Testes

**Servidor (pytest):**
- a categoria aparece no `/api/servicos`;
- o preenchimento segue o Apêndice B e não sobrescreve uma categoria que já existe;
- `/api/funcionamento` em dia normal, sexta, sábado e domingo; "aberto agora" antes, durante e depois do expediente;
- `periodo` antes, durante e depois do período, e sem período nenhum;
- `recuperar` com e sem máscara no telefone, telefone sem lugar (404), lugar de outro dia (404) e lugar que já saiu (404).

**Telas (Playwright, API simulada, tela 390×844):**
- **Início:**
  - mostra os serviços e barbeiros da API;
  - o filtro "Combos" mostra só os combos e "Todos" volta a lista;
  - os cards mudam em dia de fila e em dia normal;
  - o resumo mostra horário e "a partir de R$";
  - tocar num serviço leva ao Agendar com ele escolhido.
- **Alerta:**
  - aparece com as datas da API;
  - não volta depois de "Entendi";
  - durante o período, leva à fila;
  - não aparece sem período ou depois do `fim`.
- **Agendar:**
  - marcar um horário do começo ao fim manda **o mesmo corpo de hoje**, incluindo a origem do anúncio;
  - `?servico=` já vem escolhido;
  - o filtro funciona no passo 1;
  - os eventos do Pixel continuam saindo;
  - em dia de fila, a data mostra o caminho da fila (teste atual, adaptado).
- **Meus horários:** busca, lista e cancelamento com confirmação na página.
- **Fila:**
  - "Ache seu lugar" com sucesso e com 404;
  - o botão "Ver minha posição" depois de um telefone repetido;
  - "Já vem vindo" com espera de 15 min e sem ele com 20 min;
  - não existe mais "Copiar meu link".
- **Origem do anúncio:** chegar no Início com `?utm_source=meta`, ir até o fim do agendamento e conferir que a origem foi enviada.
- **Imagens:** com `TEST_SCREENSHOT_DIR`, os testes salvam um PNG de cada tela, que é o material para o João aprovar.

**Antes do PR:** suíte completa do servidor e das telas passando, mais as imagens aprovadas pelo João.

## 11. Entrega

1. Branch `interface-nova`.
2. Imagens das telas mandadas ao João.
3. Ajustes que ele pedir.
4. PR.
5. Merge pelo João, seguindo o checklist (backup do Supabase, merge, conferir o servidor, Dias de fila cadastrados).

Se o prazo do alerta apertar, o alerta e o `periodo` saem antes, num PR pequeno.

---

## Apêndice A — Textos (rascunho para o João revisar)

**Como funciona** (3 passos):
1. **Escolha o serviço e o barbeiro.** Leva menos de um minuto, direto pelo celular.
2. **Marque o horário ou entre na fila.** Nos dias de fila, você acompanha sua vez pelo celular e chega perto da hora.
3. **Pague na cadeira.** Pix, cartão ou dinheiro.

**Regras da casa:**
| Situação | O que acontece |
|---|---|
| Atraso de até 10 min | Atendemos normal |
| Atraso maior | Pode ser preciso remarcar, se o próximo cliente já chegou |
| Não vai conseguir vir | Cancele em Meus horários, para liberar o horário para outra pessoa |
| Dia de fila, chamado e não chegou em 10 min | Passa para o próximo; dá para entrar de novo na fila |

**Dúvidas:**
- **Como funciona a fila?** Nos dias de fila você entra pelo site, escolhe o barbeiro (ou qualquer um) e acompanha sua posição pelo celular. Quando faltar pouco, a página avisa.
- **Perdi a página da fila, e agora?** Abra a fila e toque em "Já está na fila? Ache seu lugar". Digite seu WhatsApp e você volta para a sua posição.
- **Posso remarcar?** Cancele em Meus horários e marque de novo no horário que preferir.
- **Como pago?** Na barbearia, depois do corte: Pix, cartão ou dinheiro.

## Apêndice B — Categoria de cada serviço

| Categoria | Serviços |
|---|---|
| Cortes | Degradê, Corte Social, Corte e penteado, Navalhado |
| Barba | Barba |
| Combos | Corte + Barba |
| Química | Corte + Progressiva, Corte + Alisamento, Corte + Botox, Corte + Hidratação Capilar, Corte + Luzes |
| Extras | Sobrancelha, Acabamento, Limpeza de pele |

Serviço sem regra fica em **Cortes**. Confirmado com o João em 01/12: os "Corte + química" ficam em **Química**, e Combos só com Corte + Barba.
