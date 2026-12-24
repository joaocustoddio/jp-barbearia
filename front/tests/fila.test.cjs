// Fila online de fim de ano. Browser isolado, API interceptada: nunca usa
// credenciais nem serviços reais.
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {readFile} = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require('playwright');
let browser;
const base = 'http://localhost:8766';
before(async () => {
  browser = await chromium.launch({headless:true,
    ...(process.env.TEST_BROWSER ? {executablePath:process.env.TEST_BROWSER} : {})});
});
after(async () => { if(browser) await browser.close(); });

// respostas: { 'GET /api/x': json | (req,url)=>json | {status, json} }
async function pagina(t, arquivo, respostas = {}, antes) {
  const context = await browser.newContext({viewport:{width:390,height:844},serviceWorkers:'block',
    timezoneId:'America/Sao_Paulo'});
  t.after(() => context.close());
  if (antes) await context.addInitScript(antes);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const requisicoes = [];
  await context.route('**/*', async route => {
    const req = route.request();
    const u = new URL(req.url());
    if(u.pathname.startsWith('/api/')) {
      let body = null;
      try { body = req.postDataJSON(); } catch { body = null; }
      requisicoes.push({url:u, method:req.method(), body});
      const chave = `${req.method()} ${u.pathname}`;
      let r = respostas[chave];
      if (typeof r === 'function') r = r(req, u);
      if (r && r.__status) return route.fulfill({status:r.__status, json:r.json || {}});
      return route.fulfill({json: r === undefined ? [] : r});
    }
    if(u.origin!==base) return route.fulfill({status:204});
    const name = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
    const root = path.resolve(__dirname,'..');
    const file = path.resolve(root,name);
    if(!file.startsWith(root+path.sep)) return route.fulfill({status:404});
    try {
      const type = {'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json'}[path.extname(file)] || 'application/octet-stream';
      return route.fulfill({body:await readFile(file),contentType:type});
    } catch { return route.fulfill({status:404}); }
  });
  await page.goto(`${base}/${arquivo}`);
  return {page, requisicoes};
}

function comoAdmin(papel) {
  return `localStorage.setItem('admin_token','x'); localStorage.setItem('admin_papel','${papel}');`;
}

// ---------------------------------------------------------------- bloqueios no painel

const diaISO = (n) => new Intl.DateTimeFormat('en-CA', {timeZone:'America/Sao_Paulo'})
  .format(new Date(Date.now() + n*86400000));

test('bloqueios: de hoje em diante primeiro, anteriores num botão e filtro por dia', async t => {
  const b = (id, dias, motivo) => ({id, data:diaISO(dias), hora:null, duracao_min:null, motivo,
    barbeiro_id:null, barbeiro_nome:null});
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/bloqueios': [b(1,-60,'velho'), b(2,-10,'recente'), b(3,0,'hoje'), b(4,5,'perto'), b(5,30,'longe')],
  }, comoAdmin('master'));
  await page.evaluate(() => renderHorarios());
  const motivos = () => page.locator('#lista-bloqueios td[data-label="Motivo"]').allInnerTexts();
  const anteriores = page.getByRole('button', {name:'Ver anteriores'});
  await anteriores.waitFor();
  assert.deepEqual(await motivos(), ['hoje', 'perto', 'longe']);
  await anteriores.click();
  assert.deepEqual(await motivos(), ['hoje', 'perto', 'longe', 'recente', 'velho']);
  assert.equal(await anteriores.isVisible(), false);
  const filtro = page.getByLabel('Filtrar por dia');
  await filtro.fill(diaISO(-60));
  assert.deepEqual(await motivos(), ['velho']);
  await filtro.fill(diaISO(1));
  await page.getByText('Nenhum bloqueio nesse dia.').waitFor();
  await filtro.fill(diaISO(5));
  await page.locator('#lista-bloqueios [data-bloqueio="4"]').click();
  await page.getByText('Nenhum bloqueio nesse dia.').waitFor();
  assert.ok(requisicoes.some(r => r.method === 'DELETE' && r.url.pathname.endsWith('/4')), 'deveria remover o 4');
  assert.equal(await filtro.inputValue(), diaISO(5), 'remover não limpa o filtro');
});

// ---------------------------------------------------------------- dias de fila no painel

test('dias de fila: master cria período', async t => {
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/expedientes': {fechado:true},
    'GET /api/admin/periodos-fila': [],
    'POST /api/admin/periodos-fila': {id:1},
  }, comoAdmin('master'));
  await page.evaluate(() => renderExpediente());
  await page.getByText('Dias de fila', {exact:true}).waitFor();
  await page.locator('#fila-inicio').fill('2099-12-21');
  await page.locator('#fila-fim').fill('2099-12-31');
  await page.getByRole('button', {name:'Salvar dias de fila'}).click();
  await page.waitForFunction(() => true);
  await new Promise(r => setTimeout(r, 300));
  const post = requisicoes.find(r => r.method === 'POST' && r.url.pathname === '/api/admin/periodos-fila');
  assert.ok(post, 'deveria ter enviado o período');
  assert.deepEqual(post.body, {inicio:'2099-12-21', fim:'2099-12-31'});
});

test('dias de fila: lista o período e apaga com confirmação na página', async t => {
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/expedientes': {fechado:true},
    'GET /api/admin/periodos-fila': [{id:4, inicio:'2099-12-21', fim:'2099-12-31'}],
    'DELETE /api/admin/periodos-fila/4': {mensagem:'ok'},
  }, comoAdmin('master'));
  await page.evaluate(() => renderExpediente());
  await page.getByText('21/12 a 31/12').waitFor();
  await page.getByRole('button', {name:'Apagar'}).click();
  assert.equal(requisicoes.filter(r => r.method === 'DELETE').length, 0, 'primeiro toque só pede confirmação');
  await page.getByRole('button', {name:'Confirmar'}).click();
  await new Promise(r => setTimeout(r, 300));
  assert.equal(requisicoes.filter(r => r.method === 'DELETE').length, 1);
});

test('dias de fila: barbeiro não vê o cartão', async t => {
  const {page} = await pagina(t, 'admin.html', {
    'GET /api/admin/expedientes': {fechado:true},
    'GET /api/admin/periodos-fila': [],
  }, comoAdmin('barbeiro'));
  await page.evaluate(() => renderExpediente());
  await new Promise(r => setTimeout(r, 300));
  assert.equal(await page.getByText('Dias de fila', {exact:true}).count(), 0);
});

// ---------------------------------------------------------------- dias especiais no painel

const esperar = () => new Promise(r => setTimeout(r, 300));

test('dias especiais: master adiciona um domingo com o horário', async t => {
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/expedientes': {fechado:true},
    'GET /api/admin/dias-especiais': [],
    'PUT /api/admin/dias-especiais/2026-12-20': {mensagem:'Dia 20/12/2026 salvo: 09:00 às 14:00.'},
  }, comoAdmin('master'));
  await page.evaluate(() => renderExpediente());
  await page.getByText('Dias com horário especial', {exact:true}).waitFor();
  await page.getByText('Nenhum dia especial cadastrado.').waitFor();
  await page.locator('#esp-data').fill('2026-12-20');
  await page.locator('#esp-inicio').fill('09:00');
  await page.locator('#esp-fim').fill('14:00');
  await page.getByRole('button', {name:'Adicionar dia'}).click();
  await page.getByText('Dia 20/12/2026 salvo: 09:00 às 14:00.').waitFor();
  const put = requisicoes.find(r => r.method === 'PUT');
  assert.equal(put.url.pathname, '/api/admin/dias-especiais/2026-12-20');
  assert.deepEqual(put.body, {inicio:'09:00', fim:'14:00'});
  // O quadro de barbeiros do dia escolhido recarrega (o domingo pode ter aberto).
  assert.ok(requisicoes.filter(r => r.url.pathname === '/api/admin/expedientes').length >= 2);
});

test('dias especiais: fechar antes de abrir não envia', async t => {
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/expedientes': {fechado:true}, 'GET /api/admin/dias-especiais': [],
  }, comoAdmin('master'));
  await page.evaluate(() => renderExpediente());
  await page.locator('#esp-data').fill('2026-12-20');
  await page.locator('#esp-inicio').fill('14:00');
  await page.locator('#esp-fim').fill('09:00');
  await page.getByRole('button', {name:'Adicionar dia'}).click();
  await page.getByText('A hora de abrir tem que ser antes da de fechar.').waitFor();
  assert.equal(requisicoes.filter(r => r.method === 'PUT').length, 0);
});

test('dias especiais: lista e edita trocando a data e o horário', async t => {
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/expedientes': {fechado:true},
    'GET /api/admin/dias-especiais': [{data:'2026-12-20', inicio:'09:00', fim:'14:00'},
                                      {data:'2026-12-26', inicio:'08:00', fim:'15:00'}],
    'PUT /api/admin/dias-especiais/2026-12-27': {mensagem:'Dia 27/12/2026 salvo: 09:00 às 13:00.'},
    'DELETE /api/admin/dias-especiais/2026-12-20': {mensagem:'ok'},
  }, comoAdmin('master'));
  await page.evaluate(() => renderExpediente());
  const domingo = page.locator('.dias-esp-item', {hasText:'Dom 20/12'});
  await domingo.getByText('09:00 às 14:00').waitFor();
  await page.locator('.dias-esp-item', {hasText:'Sáb 26/12'}).getByText('08:00 às 15:00').waitFor();
  await domingo.getByRole('button', {name:'Editar'}).click();
  assert.equal(await page.locator('#esp-data').inputValue(), '2026-12-20');
  assert.equal(await page.locator('#esp-inicio').inputValue(), '09:00');
  await page.locator('#esp-data').fill('2026-12-27');
  await page.locator('#esp-fim').fill('13:00');
  await page.getByRole('button', {name:'Salvar alteração'}).click();
  await page.getByText('Dia 27/12/2026 salvo: 09:00 às 13:00.').waitFor();
  const mudancas = requisicoes.filter(r => r.method === 'PUT' || r.method === 'DELETE')
    .map(r => `${r.method} ${r.url.pathname}`);
  assert.deepEqual(mudancas, ['PUT /api/admin/dias-especiais/2026-12-27',
                              'DELETE /api/admin/dias-especiais/2026-12-20']);
  await page.getByRole('button', {name:'Adicionar dia'}).waitFor();   // formulário voltou ao normal
});

test('dias especiais: editar só o horário não apaga nada', async t => {
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/expedientes': {fechado:true},
    'GET /api/admin/dias-especiais': [{data:'2026-12-26', inicio:'08:00', fim:'15:00'}],
    'PUT /api/admin/dias-especiais/2026-12-26': {mensagem:'salvo'},
  }, comoAdmin('master'));
  await page.evaluate(() => renderExpediente());
  await page.getByRole('button', {name:'Editar'}).click();
  await page.locator('#esp-fim').fill('16:00');
  await page.getByRole('button', {name:'Salvar alteração'}).click();
  await page.getByText('salvo', {exact:true}).waitFor();
  assert.deepEqual(requisicoes.find(r => r.method === 'PUT').body, {inicio:'08:00', fim:'16:00'});
  assert.equal(requisicoes.filter(r => r.method === 'DELETE').length, 0);
});

test('dias especiais: remove com confirmação e mostra o aviso', async t => {
  const aviso = 'Dia 20/12/2026 voltou ao normal. Atenção: 2 agendamentos nesse dia ficam fora do horário. Confira a agenda.';
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/expedientes': {fechado:true},
    'GET /api/admin/dias-especiais': [{data:'2026-12-20', inicio:'09:00', fim:'14:00'}],
    'DELETE /api/admin/dias-especiais/2026-12-20': {mensagem: aviso},
  }, comoAdmin('master'));
  await page.evaluate(() => renderExpediente());
  await page.getByRole('button', {name:'Remover'}).click();
  await esperar();
  assert.equal(requisicoes.filter(r => r.method === 'DELETE').length, 0, 'primeiro toque só pede confirmação');
  await page.locator('.dias-esp-item').getByRole('button', {name:'Confirmar'}).click();
  await page.getByText(aviso).waitFor();
  assert.equal(requisicoes.filter(r => r.method === 'DELETE').length, 1);
});

test('dias especiais: barbeiro não vê o cartão', async t => {
  const {page} = await pagina(t, 'admin.html', {
    'GET /api/admin/expedientes': {fechado:true},
  }, comoAdmin('barbeiro'));
  await page.evaluate(() => renderExpediente());
  await esperar();
  assert.equal(await page.getByText('Dias com horário especial', {exact:true}).count(), 0);
});

// ---------------------------------------------------------------- site: dia de fila

test('site: dia de fila mostra o caminho da fila', async t => {
  const todosDeFila = (req, u) => {
    const inicio = new Date(u.searchParams.get('inicio') + 'T12:00:00');
    const dias = {};
    for (let i = 0; i < Number(u.searchParams.get('dias')); i++) {
      const d = new Date(inicio); d.setDate(inicio.getDate() + i);
      dias[d.toISOString().slice(0,10)] = {horarios_disponiveis: [], modo_fila: true};
    }
    return {barbeiro_id: 2, dias};
  };
  const {page} = await pagina(t, 'agendar.html', {
    'GET /api/servicos': [{id:1, nome:'Corte', preco:40, duracao_min:30}],
    'GET /api/barbeiros': [{id:2, nome:'Rian'}],
    'GET /api/horarios-disponiveis-periodo': todosDeFila,
  });
  await page.locator('.card-opcao', {hasText:'Corte'}).first().click();
  await page.locator('.card-opcao', {hasText:'Rian'}).first().click();
  await page.getByText('Nesse dia o atendimento é por ordem de chegada').waitFor();
  const link = page.getByRole('link', {name:'Ver a fila'});
  assert.equal(await link.getAttribute('href'), 'fila.html');
});

// ---------------------------------------------------------------- página da fila

const HOJE_LOCAL = `(()=>{const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');})()`;
const comToken = (token='tok') =>
  `localStorage.setItem('fila_token', JSON.stringify({token:'${token}', data:${HOJE_LOCAL}}));`;

const filaHoje = {
  dia_de_fila: true,
  barbeiros: [
    {id:1, nome:'JP', foto:null, aberta:false, motivo:'De folga hoje', esperando:0, espera_min:null},
    {id:2, nome:'Rian', foto:null, aberta:true, motivo:null, esperando:2, espera_min:60},
  ],
  qualquer_um: {aberta:true, esperando:1, espera_min:30},
};
const servicos = [{id:1, nome:'Corte', preco:40, duracao_min:30}];
const situacao = (extra) => ({status:'aguardando', posicao:4, a_frente:3, espera_min:35,
  barbeiro:'Rian', servico:'Corte', chamado_em:null, tolerancia_min:10, ...extra});

test('fila: escolher barbeiro e entrar', async t => {
  const {page, requisicoes} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': filaHoje, 'GET /api/servicos': servicos,
    'POST /api/fila': {token:'tok', posicao:3, espera_min:60},
    'GET /api/fila/tok': situacao({posicao:3, a_frente:2, espera_min:60}),
  });
  await page.getByText('Rian').first().waitFor();
  await page.getByText('2 esperando', {exact:true}).waitFor();
  await page.getByText('Qualquer um').first().waitFor();
  await page.locator('.cartao-barbeiro', {hasText:'Rian'}).click();
  await page.locator('#fila-nome').fill('Ana');
  await page.locator('#fila-telefone').fill('11988887777');
  await page.getByRole('button', {name:'Entrar na fila'}).click();
  await page.getByText('3º').waitFor();
  await page.getByText('Pronto, seu lugar está guardado!').waitFor();
  await page.getByText('ela se atualiza sozinha, não precisa recarregar', {exact:false}).waitFor();
  await page.getByText('Depois disso você tem 10 min pra chegar.', {exact:false}).waitFor();
  await page.getByText(/^Atualizado às \d\d:\d\d$/).waitFor();
  assert.equal(await page.getByText('te chama no WhatsApp', {exact:false}).count(), 0);
  const post = requisicoes.find(r => r.method === 'POST' && r.url.pathname === '/api/fila');
  assert.deepEqual(post.body, {nome:'Ana', telefone:'11988887777', servico_id:1, barbeiro_id:2});
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('fila_token'))).token, 'tok');
});

test('fila: quem entra ganha um link próprio', async t => {
  const {page} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': filaHoje, 'GET /api/servicos': servicos,
    'POST /api/fila': {token:'tok', posicao:1, espera_min:0},
    'GET /api/fila/tok': situacao({posicao:1, a_frente:0, espera_min:0}),
  });
  await page.locator('#fila-nome').fill('Ana');
  await page.locator('#fila-telefone').fill('11988887777');
  await page.getByRole('button', {name:'Entrar na fila'}).click();
  await page.getByText('1º').waitFor();
  assert.match(page.url(), /fila\.html\?t=tok$/);
  // O lugar se acha pelo WhatsApp: ninguém precisa copiar link.
  assert.equal(await page.getByRole('button', {name:'Copiar meu link'}).count(), 0);
});

test('fila: link próprio abre o lugar em outro navegador', async t => {
  const {page} = await pagina(t, 'fila.html?t=tok', {'GET /api/fila/tok': situacao()});
  await page.getByText('4º').waitFor();
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('fila_token'))).token, 'tok');
});

test('fila: barbeiro de folga aparece apagado', async t => {
  const {page} = await pagina(t, 'fila.html', {'GET /api/fila/hoje': filaHoje, 'GET /api/servicos': servicos});
  const jp = page.locator('.cartao-barbeiro', {hasText:'JP'});
  await jp.waitFor();
  assert.equal(await jp.isDisabled(), true);
  await page.getByText('De folga hoje').waitFor();
});

test('fila: posição de quem já está na fila, sem estimativa de tempo', async t => {
  const {page} = await pagina(t, 'fila.html', {'GET /api/fila/tok': situacao()}, comToken());
  await page.getByText('4º').waitFor();
  await page.getByText('3 na sua frente', {exact:true}).waitFor();
  assert.equal(await page.getByText('Já vem vindo').count(), 0);
});

test('fila: barbeiro fora da fila, quem espera vê que o lugar está guardado', async t => {
  const {page} = await pagina(t, 'fila.html',
    {'GET /api/fila/tok': situacao({posicao:3, a_frente:2, espera_min:null})}, comToken());
  await page.getByText('2 na sua frente. Seu lugar está guardado.', {exact:true}).waitFor();
  await page.getByText('3º').waitFor();
  assert.equal(await page.getByText('indisponível', {exact:false}).count(), 0);
});

test('fila: Já vem vindo com 15 min', async t => {
  const {page} = await pagina(t, 'fila.html',
    {'GET /api/fila/tok': situacao({posicao:5, a_frente:4, espera_min:15})}, comToken());
  await page.getByText('Já vem vindo').waitFor();
});

test('fila: sem Já vem vindo com 20 min', async t => {
  const {page} = await pagina(t, 'fila.html',
    {'GET /api/fila/tok': situacao({posicao:2, a_frente:1, espera_min:20})}, comToken());
  await page.getByText('1 na sua frente', {exact:true}).waitFor();
  assert.equal(await page.getByText('Já vem vindo').count(), 0);
});

test('fila: ache seu lugar pelo WhatsApp', async t => {
  const {page, requisicoes} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': filaHoje, 'GET /api/servicos': servicos,
    'POST /api/fila/recuperar': {token:'tok'}, 'GET /api/fila/tok': situacao(),
  });
  assert.equal(await page.locator('#fila-achar-telefone').isVisible(), false, 'fechado até tocar no link');
  await page.getByRole('button', {name:'Já está na fila? Ache seu lugar'}).click();
  await page.locator('#fila-achar-telefone').fill('(11) 98888-7777');
  await page.getByRole('button', {name:'Achar meu lugar'}).click();
  await page.getByText('4º').waitFor();
  const post = requisicoes.find(r => r.url.pathname === '/api/fila/recuperar');
  assert.deepEqual(post.body, {telefone:'(11) 98888-7777'});
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem('fila_token'))).token, 'tok');
});

test('fila: ache seu lugar não encontrado', async t => {
  const {page} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': filaHoje, 'GET /api/servicos': servicos,
    'POST /api/fila/recuperar': {__status:404, json:{erro:'Não achamos esse WhatsApp na fila de hoje.'}},
  });
  await page.getByRole('button', {name:'Já está na fila? Ache seu lugar'}).click();
  await page.locator('#fila-achar-telefone').fill('11988887777');
  await page.getByRole('button', {name:'Achar meu lugar'}).click();
  await page.getByText('Não achamos esse WhatsApp na fila de hoje.').waitFor();
});

test('fila: telefone repetido oferece Ver minha posição', async t => {
  const {page, requisicoes} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': filaHoje, 'GET /api/servicos': servicos,
    'POST /api/fila': {__status:409, json:{erro:'Esse telefone já está na fila. Abra o link que você recebeu ou saia da fila antes de entrar de novo.'}},
    'POST /api/fila/recuperar': {token:'tok'}, 'GET /api/fila/tok': situacao(),
  });
  await page.locator('#fila-nome').fill('Ana');
  await page.locator('#fila-telefone').fill('11988887777');
  await page.getByRole('button', {name:'Entrar na fila'}).click();
  await page.getByRole('button', {name:'Ver minha posição'}).click();
  await page.getByText('4º').waitFor();
  const post = requisicoes.find(r => r.url.pathname === '/api/fila/recuperar');
  assert.deepEqual(post.body, {telefone:'11988887777'});
});

test('fila: chamado mostra "É sua vez!"', async t => {
  const {page} = await pagina(t, 'fila.html', {'GET /api/fila/tok': situacao({
    status:'chamado', posicao:1, a_frente:0, chamado_em:'2099-01-01T10:00:00-03:00'})}, comToken());
  await page.getByText('É sua vez!').waitFor();
  await page.getByText('Você tem até 10:10 para chegar').waitFor();
});

const chamado = () => situacao({status:'chamado', posicao:1, a_frente:0, chamado_em:'2099-01-01T10:00:00-03:00'});

test('fila: chamado pode desistir, com confirmação', async t => {
  const {page, requisicoes} = await pagina(t, 'fila.html', {
    'GET /api/fila/tok': chamado(), 'POST /api/fila/tok/sair': {mensagem:'ok'},
  }, comToken());
  await page.getByRole('button', {name:'Desistir'}).dblclick();
  await new Promise(r => setTimeout(r, 700));
  assert.equal(requisicoes.filter(r => r.method === 'POST').length, 0, 'toque duplo não desiste');
  await page.getByRole('button', {name:'Sim, desistir'}).click();
  await page.getByText('Você saiu da fila').waitFor();
  assert.equal(requisicoes.filter(r => r.url.pathname === '/api/fila/tok/sair').length, 1);
});

test('fila: Estou indo avisa o barbeiro e ainda deixa desistir', async t => {
  const {page, requisicoes} = await pagina(t, 'fila.html', {
    'GET /api/fila/tok': chamado(), 'POST /api/fila/tok/indo': {mensagem:'ok'},
  }, comToken());
  await page.getByRole('button', {name:'Estou indo'}).click();
  await page.getByText('Te esperamos!').waitFor();
  await page.getByRole('button', {name:'Desistir'}).waitFor();
  assert.equal(requisicoes.filter(r => r.url.pathname === '/api/fila/tok/indo').length, 1);
});

test('fila: sem o botão Ativar aviso sonoro', async t => {
  const {page} = await pagina(t, 'fila.html', {'GET /api/fila/tok': situacao()}, comToken());
  await page.getByText('4º').waitFor();
  assert.equal(await page.getByRole('button', {name:'Ativar aviso sonoro'}).count(), 0);
});

test('fila: sair pede confirmação na página', async t => {
  const {page, requisicoes} = await pagina(t, 'fila.html', {
    'GET /api/fila/tok': situacao(), 'POST /api/fila/tok/sair': {mensagem:'ok'},
    'GET /api/fila/hoje': filaHoje, 'GET /api/servicos': servicos,
  }, comToken());
  await page.getByRole('button', {name:'Sair da fila'}).click();
  assert.equal(requisicoes.filter(r => r.method === 'POST').length, 0);
  await new Promise(r => setTimeout(r, 600));   // toque duplo (< 0,5 s) não confirma
  await page.getByRole('button', {name:'Sim, sair da fila'}).click();
  await page.getByText('Você saiu da fila').waitFor();
  assert.equal(requisicoes.filter(r => r.url.pathname === '/api/fila/tok/sair').length, 1);
});

test('fila: toque duplo em Sair da fila não tira da fila', async t => {
  const {page, requisicoes} = await pagina(t, 'fila.html', {
    'GET /api/fila/tok': situacao(), 'POST /api/fila/tok/sair': {mensagem:'ok'},
  }, comToken());
  await page.getByRole('button', {name:'Sair da fila'}).dblclick();
  await new Promise(r => setTimeout(r, 800));
  assert.equal(requisicoes.filter(r => r.method === 'POST').length, 0);
  await page.getByText('4º').waitFor();
});

test('fila: link velho', async t => {
  const {page} = await pagina(t, 'fila.html', {
    'GET /api/fila/velho': {__status:404, json:{erro:'Esse link não vale mais.'}},
  }, comToken('velho'));
  await page.getByText('Esse link não vale mais').waitFor();
  await page.getByRole('button', {name:'Entrar de novo'}).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('fila_token')), null);
});

test('fila: sem conexão mostra reconectando', async t => {
  const {page} = await pagina(t, 'fila.html', {
    'GET /api/fila/tok': {__status:503, json:{}},
  }, comToken());
  await page.getByText('Reconectando…').waitFor();
});

test('fila: fora do dia', async t => {
  const {page} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': {dia_de_fila:false, barbeiros:[], qualquer_um:{aberta:false}},
    'GET /api/servicos': servicos,
  });
  await page.getByText('Hoje o atendimento é com horário marcado').waitFor();
  assert.equal(await page.locator('#fila-nome').count(), 0);
  assert.equal(await page.getByRole('link', {name:'Agendar horário'}).first().getAttribute('href'), 'agendar.html');
});

test('fila: antes de abrir diz quando abre', async t => {
  const fechadaAinda = {dia_de_fila:true, abre_as:'09:00',
    barbeiros:[{id:2, nome:'Rian', foto:null, aberta:false, motivo:'Ainda não abriu', esperando:0, espera_min:null}],
    qualquer_um:{aberta:false, motivo:'Ainda não abriu', esperando:0, espera_min:null}};
  const {page} = await pagina(t, 'fila.html', {'GET /api/fila/hoje': fechadaAinda, 'GET /api/servicos': servicos});
  await page.getByText('A fila abre às 09:00').waitFor();
  assert.equal(await page.getByText('Fila fechada').count(), 0);
  await page.getByRole('dialog').getByRole('button', {name:'Entendi'}).click();   // alerta da fila fechada
  await page.locator('#fila-nome').fill('Ana');
  await page.locator('#fila-telefone').fill('11988887777');
  await page.getByRole('button', {name:'Entrar na fila'}).click();
  await page.getByText('A fila de hoje ainda não abriu.').waitFor();
});

test('fila: fora do dia mostra o próximo dia de fila', async t => {
  const {page} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': {dia_de_fila:false, fechado_hoje:false, proximo_dia_de_fila:'2026-12-21',
      barbeiros:[], qualquer_um:{aberta:false}},
    'GET /api/servicos': servicos,
  });
  await page.getByText('A fila online começa em 21/12').waitFor();
});

test('fila: fora do dia lista todos os dias de fila', async t => {
  const {page} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': {dia_de_fila:false, fechado_hoje:false, proximo_dia_de_fila:'2026-12-22',
      dias_fila:['2026-12-22','2026-12-23','2026-12-24','2026-12-29','2026-12-30'],
      barbeiros:[], qualquer_um:{aberta:false}},
    'GET /api/servicos': servicos,
  });
  await page.getByRole('heading', {name:'Fila de fim de ano'}).waitFor();
  await page.getByText('A fila online funciona nos dias 22, 23, 24, 29 e 30/12 e só abre no próprio dia, quando a barbearia abrir. Nos outros dias, marque seu horário pelo site.').waitFor();
  assert.equal(await page.getByRole('heading', {name:'Fila agora'}).count(), 0);
});

test('fila: domingo no meio do período', async t => {
  const {page} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': {dia_de_fila:false, fechado_hoje:true, proximo_dia_de_fila:'2026-12-28',
      barbeiros:[], qualquer_um:{aberta:false}},
    'GET /api/servicos': servicos,
  });
  await page.getByText('Hoje a barbearia está fechada. A fila volta em 28/12, quando a barbearia abrir.').waitFor();
  assert.equal(await page.getByText('Agendar horário').count(), 0);
});

test('site: cartão da fila no topo', async t => {
  const {page} = await pagina(t, 'agendar.html', {
    'GET /api/fila/hoje': filaHoje, 'GET /api/servicos': servicos, 'GET /api/barbeiros': [],
  });
  const link = page.getByRole('link', {name:'Entrar na fila'});
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), 'fila.html');
});

// ---------------------------------------------------------------- aba Fila no painel

const agoraISO = (minAtras=0) => new Date(Date.now() - minAtras*60000).toISOString();
const lugarFila = (extra) => ({id:5, nome:'Ana', telefone:'11988887777', servico:'Corte', barbeiro_id:2,
  atendido_por:null, status:'aguardando', entrou_em:agoraISO(12), chamado_em:null,
  inicio_estimado:'10:30', agendamento_id:null, origem:'site', whatsapp:null, ...extra});
const listagem = (lugares, barbeiros=[{id:2, nome:'Rian'}]) => ({dia_de_fila:true, lugares,
  barbeiros, indisponiveis:[], tolerancia_min:10});

test('painel fila: chamar próximo abre o WhatsApp', async t => {
  const estado = {chamado:false};
  const wa = 'https://wa.me/5511988887777?text=Fala';
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': () => listagem([estado.chamado
      ? lugarFila({status:'chamado', atendido_por:2, chamado_em:agoraISO(1), whatsapp:wa})
      : lugarFila()]),
    'POST /api/admin/fila/chamar-proximo': () => { estado.chamado = true;
      return {lugar: lugarFila({status:'chamado', atendido_por:2}), whatsapp: wa}; },
  }, comoAdmin('barbeiro'));
  await page.context().route('https://wa.me/**', r => r.fulfill({body: 'whatsapp'}));
  await page.evaluate(() => renderFila());
  const [aba] = await Promise.all([page.waitForEvent('popup'),
    page.getByRole('button', {name:'Chamar próximo'}).click()]);
  await aba.waitForURL(wa);
  const link = page.getByRole('link', {name:'WhatsApp'});
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), wa);
  const post = requisicoes.find(r => r.url.pathname === '/api/admin/fila/chamar-proximo');
  assert.deepEqual(post.body, {barbeiro_id:2});
});

test('painel fila: Chamar do cliente é verde e já abre o WhatsApp', async t => {
  const wa = 'https://wa.me/5511988887777?text=Fala';
  const {page} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': listagem([lugarFila({barbeiro_id:2})]),
    'POST /api/admin/fila/5/chamar': {lugar: lugarFila({status:'chamado', atendido_por:2}), whatsapp: wa},
  }, comoAdmin('barbeiro'));
  await page.context().route('https://wa.me/**', r => r.fulfill({body: 'whatsapp'}));
  await page.evaluate(() => renderFila());
  const chamar = page.locator('.pf-card', {hasText:'Ana'}).getByRole('button', {name:'Chamar', exact:true});
  assert.match(await chamar.getAttribute('class'), /pf-wa/);
  assert.ok((await chamar.boundingBox()).height >= 40);
  const [aba] = await Promise.all([page.waitForEvent('popup'), chamar.click()]);
  await aba.waitForURL(wa);
});

test('painel fila: sem telefone, a aba do WhatsApp fecha sozinha', async t => {
  const {page} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': listagem([lugarFila({barbeiro_id:2})]),
    'POST /api/admin/fila/5/chamar': {lugar: lugarFila({status:'chamado', atendido_por:2}), whatsapp: null},
  }, comoAdmin('barbeiro'));
  await page.evaluate(() => renderFila());
  const [aba] = await Promise.all([page.waitForEvent('popup'),
    page.locator('.pf-card', {hasText:'Ana'}).getByRole('button', {name:'Chamar', exact:true}).click()]);
  // Num computador lento a aba pode fechar antes de o teste começar a esperar.
  if (!aba.isClosed()) await aba.waitForEvent('close');
});

test('painel fila: mostra quem avisou que está indo', async t => {
  const {page} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': listagem([lugarFila({status: 'chamado', atendido_por: 2, chamado_em: agoraISO(2),
      confirmou_em: agoraISO(1)})]),
  }, comoAdmin('barbeiro'));
  await page.evaluate(() => renderFila());
  await page.locator('.pf-chamado').getByText('Está indo').waitFor();
});

test('painel fila: começar e concluir', async t => {
  const estado = {status:'chamado'};
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': () => listagem([lugarFila({status:estado.status, atendido_por:2,
      chamado_em:agoraISO(2)})]),
    'POST /api/admin/fila/5/comecar': () => { estado.status = 'atendendo'; return {agendamento_id:9}; },
    'POST /api/admin/fila/5/concluir': () => { estado.status = 'concluido'; return {}; },
  }, comoAdmin('barbeiro'));
  await page.evaluate(() => renderFila());
  await page.getByRole('button', {name:'Começar'}).click();
  await page.getByRole('button', {name:'Concluir'}).click();
  await page.getByText('Concluído').first().waitFor();
  const caminhos = requisicoes.filter(r => r.method === 'POST').map(r => r.url.pathname);
  assert.deepEqual(caminhos, ['/api/admin/fila/5/comecar', '/api/admin/fila/5/concluir']);
});

test('painel fila: passou da tolerância', async t => {
  const {page} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': listagem([lugarFila({status:'chamado', atendido_por:2, chamado_em:agoraISO(11)})]),
  }, comoAdmin('barbeiro'));
  await page.evaluate(() => renderFila());
  await page.getByText('Passou da tolerância').waitFor();
});

test('painel fila: salão chama pelo barbeiro escolhido', async t => {
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': listagem([lugarFila()], [{id:1, nome:'JP'}, {id:2, nome:'Rian'}]),
    'POST /api/admin/fila/chamar-proximo': {lugar: lugarFila({status:'chamado', atendido_por:2}), whatsapp:null},
  }, comoAdmin('salao'));
  await page.evaluate(() => renderFila());
  const botoes = page.getByRole('button', {name:'Chamar próximo'});
  await botoes.first().waitFor();
  assert.equal(await botoes.count(), 2);
  await page.locator('.fila-bloco', {hasText:'Rian'}).getByRole('button', {name:'Chamar próximo'}).click();
  await new Promise(r => setTimeout(r, 300));
  const post = requisicoes.find(r => r.url.pathname === '/api/admin/fila/chamar-proximo');
  assert.deepEqual(post.body, {barbeiro_id:2});
});

// Dia de fila: JP ainda sem "Cheguei"; Rian e Gabriel já chegaram.
const presencaDia = [{id:1, nome:'JP', presente:false, desde:null},
  {id:2, nome:'Rian', presente:true, desde:agoraISO(60)},
  {id:3, nome:'Gabriel', presente:true, desde:agoraISO(50)}];
const nomes3 = {'1':'JP', '2':'Rian', '3':'Gabriel'};

test('painel fila: dono começa cliente do JP antes do Cheguei e vai pro JP', async t => {
  // 22/12: o seletor só tinha quem chegou e caía no Rian, o primeiro da lista.
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': {...listagem([lugarFila({barbeiro_id:1})], [{id:2, nome:'Rian'}, {id:3, nome:'Gabriel'}]),
      indisponiveis:[1], nomes:nomes3, presenca:presencaDia},
    'POST /api/admin/fila/5/comecar': {lugar: lugarFila({status:'atendendo', atendido_por:1}), agendamento_id:9},
  }, comoAdmin('master'));
  await page.evaluate(() => renderFila());
  const card = page.locator('.pf-card', {hasText:'Ana'});
  await card.locator('.pf-quem').waitFor();
  assert.equal(await card.locator('.pf-quem').inputValue(), '1');
  await card.getByRole('button', {name:'Começar'}).click();
  await new Promise(r => setTimeout(r, 300));
  const post = requisicoes.find(r => r.url.pathname === '/api/admin/fila/5/comecar');
  assert.deepEqual(post.body, {barbeiro_id:1});
});

test('painel fila: cliente do JP ausente dá pra passar pro Rian no seletor', async t => {
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': {...listagem([lugarFila({barbeiro_id:1})], [{id:2, nome:'Rian'}, {id:3, nome:'Gabriel'}]),
      indisponiveis:[1], nomes:nomes3, presenca:presencaDia},
    'POST /api/admin/fila/5/chamar': {lugar: lugarFila({status:'chamado', atendido_por:2}), whatsapp:null},
  }, comoAdmin('master'));
  await page.evaluate(() => renderFila());
  const card = page.locator('.pf-card', {hasText:'Ana'});
  await card.getByText('Barbeiro fora da fila').waitFor();
  await card.locator('.pf-quem').selectOption('2');
  await card.getByRole('button', {name:'Chamar', exact:true}).click();
  await new Promise(r => setTimeout(r, 300));
  const post = requisicoes.find(r => r.url.pathname === '/api/admin/fila/5/chamar');
  assert.deepEqual(post.body, {barbeiro_id:2});
});

test('painel fila: qualquer um pede pra escolher quem atende', async t => {
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': {...listagem([lugarFila({barbeiro_id:null})], [{id:1, nome:'JP'}, {id:2, nome:'Rian'}]),
      nomes:nomes3},
    'POST /api/admin/fila/5/comecar': {lugar: lugarFila({status:'atendendo', atendido_por:2}), agendamento_id:9},
  }, comoAdmin('salao'));
  await page.evaluate(() => renderFila());
  const card = page.locator('.pf-card', {hasText:'Ana'});
  await card.locator('.pf-quem').waitFor();
  assert.equal(await card.locator('.pf-quem').inputValue(), '');
  await card.getByRole('button', {name:'Começar'}).click();
  await page.getByText('Escolha quem atende.').waitFor();
  assert.equal(requisicoes.filter(r => r.method === 'POST').length, 0);
  await card.locator('.pf-quem').selectOption('2');
  await card.getByRole('button', {name:'Começar'}).click();
  await new Promise(r => setTimeout(r, 300));
  const post = requisicoes.find(r => r.url.pathname === '/api/admin/fila/5/comecar');
  assert.deepEqual(post.body, {barbeiro_id:2});
});

test('painel fila: a escolha de quem atende fica depois de atualizar', async t => {
  const {page} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': {...listagem([lugarFila({barbeiro_id:1})], [{id:1, nome:'JP'}, {id:2, nome:'Rian'}]),
      nomes:nomes3},
  }, comoAdmin('master'));
  await page.evaluate(() => renderFila());
  const quem = page.locator('.pf-card', {hasText:'Ana'}).locator('.pf-quem');
  await quem.waitFor();
  await quem.focus();
  assert.equal(await page.evaluate(() => escolhendoQuemAtende()), true, 'aberto: não redesenha');
  await quem.selectOption('2');
  assert.equal(await page.evaluate(() => escolhendoQuemAtende()), false, 'escolheu: volta a atualizar');
  await page.evaluate(() => atualizarFila());
  assert.equal(await quem.inputValue(), '2');
});

test('painel fila: chamado de barbeiro indisponível aparece', async t => {
  const {page} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': {...listagem([lugarFila({status:'chamado', atendido_por:1, barbeiro_id:null,
      chamado_em:agoraISO(3)})]), indisponiveis:[1], nomes:{'1':'JP', '2':'Rian'}},
  }, comoAdmin('master'));
  await page.evaluate(() => renderFila());
  const bloco = page.locator('.fila-bloco', {hasText:'JP'});
  await bloco.getByText('fora da fila').waitFor();
  await bloco.getByRole('button', {name:'Não veio'}).waitFor();
  assert.equal(await bloco.getByRole('button', {name:'Chamar próximo'}).count(), 0);
});

test('painel fila: barbeiro chama um cliente específico', async t => {
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': listagem([lugarFila({barbeiro_id:null})]),
    'POST /api/admin/fila/5/chamar': {lugar: lugarFila({status:'chamado', atendido_por:2}), whatsapp:null},
  }, comoAdmin('barbeiro'));
  await page.evaluate(() => renderFila());
  await page.locator('.pf-card', {hasText:'Ana'}).getByRole('button', {name:'Chamar', exact:true}).click();
  await new Promise(r => setTimeout(r, 300));
  const post = requisicoes.find(r => r.url.pathname === '/api/admin/fila/5/chamar');
  assert.deepEqual(post.body, {barbeiro_id:2});
});

test('painel fila: pôr na fila sem telefone', async t => {
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': listagem([]),
    'GET /api/servicos': [{id:1, nome:'Corte', preco:40, duracao_min:30}],
    'POST /api/admin/fila': {id:7},
  }, comoAdmin('master'));
  await page.evaluate(() => renderFila());
  await page.getByRole('button', {name:'+ Pôr na fila'}).click();
  await page.locator('#pf-nome').fill('Seu Zé');
  await page.getByRole('button', {name:'Pôr na fila', exact:true}).click();
  await new Promise(r => setTimeout(r, 300));
  const post = requisicoes.find(r => r.method === 'POST' && r.url.pathname === '/api/admin/fila');
  assert.deepEqual(post.body, {nome:'Seu Zé', servico_id:1, barbeiro_id:null});
});

test('painel fila: pôr na fila lista quem ainda não tocou em Cheguei', async t => {
  // 23/12: formulário aberto antes do "Cheguei" do Rian ficava sem ele.
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': {...listagem([], [{id:2, nome:'Rian'}, {id:3, nome:'Gabriel'}]),
      indisponiveis:[1], nomes:nomes3, presenca:presencaDia},
    'GET /api/servicos': [{id:1, nome:'Corte', preco:40, duracao_min:30}],
    'POST /api/admin/fila': {id:7},
  }, comoAdmin('master'));
  await page.evaluate(() => renderFila());
  await page.getByRole('button', {name:'+ Pôr na fila'}).click();
  await page.locator('#pf-nome').fill('Seu Zé');
  assert.deepEqual(await page.locator('#pf-barbeiro option').allTextContents(),
    ['Qualquer um', 'JP', 'Rian', 'Gabriel']);
  await page.locator('#pf-barbeiro').selectOption('1');
  await page.getByRole('button', {name:'Pôr na fila', exact:true}).click();
  await new Promise(r => setTimeout(r, 300));
  const post = requisicoes.find(r => r.method === 'POST' && r.url.pathname === '/api/admin/fila');
  assert.deepEqual(post.body, {nome:'Seu Zé', servico_id:1, barbeiro_id:1});
});

test('painel fila: quem espera aparece sem horário previsto', async t => {
  const {page} = await pagina(t, 'admin.html', {'GET /api/admin/fila': listagem([lugarFila()])}, comoAdmin('master'));
  await page.evaluate(() => renderFila());
  await page.locator('.pf-card', {hasText:'Ana'}).getByText('há 12 min', {exact:false}).waitFor();
  assert.equal(await page.getByText('Previsto', {exact:false}).count(), 0);
});

test('painel: no dia de fila a Fila vai pra frente da barra e abre primeiro', async t => {
  const {page} = await pagina(t, 'admin.html', {
    'GET /api/fila/hoje': {dia_de_fila: true},
    'GET /api/admin/fila': listagem([]),
  }, comoAdmin('barbeiro'));
  await page.locator('#painel-fila').waitFor();
  const barra = await page.locator('.barra .aba').allInnerTexts();
  assert.deepEqual(barra.map(s => s.trim()), ['Fila', 'Agenda', 'Caderninho', 'Meus cortes', 'Mais']);
  assert.equal(await page.locator('.barra .aba.ativa').innerText(), 'Fila');
});

// ---------------------------------------------------------------- "Cheguei" e 19h

test('fila: barbeiro que não chegou aparece apagado e diz até que horas entra', async t => {
  const {page} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': {...filaHoje, ultima_entrada:'19:00', barbeiros:[
      {id:1, nome:'JP', foto:null, aberta:false, motivo:'Ainda não chegou', esperando:0, espera_min:null},
      filaHoje.barbeiros[1]]},
    'GET /api/servicos': servicos,
  });
  const jp = page.locator('.cartao-barbeiro', {hasText:'JP'});
  await jp.getByText('Não está recebendo agora', {exact:true}).waitFor();
  assert.equal(await jp.isDisabled(), true);
  await page.getByText('Dá pra entrar na fila até as 19:00 (antes, se ela encher).').waitFor();
});

const comPresenca = (presenca, extra={}) => ({...listagem([]), presenca, ...extra});

test('painel fila: barbeiro toca em Cheguei e depois sai da fila', async t => {
  const estado = {presente:false};
  const desde = '2026-12-22T11:52:00+00:00';   // 08:52 em Brasília
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': () => comPresenca([{id:2, nome:'Rian', presente:estado.presente,
      desde:estado.presente ? desde : null}]),
    'POST /api/admin/fila/presenca': (req) => { estado.presente = req.postDataJSON().presente;
      return {barbeiro_id:2, presente:estado.presente}; },
  }, comoAdmin('barbeiro'));
  await page.evaluate(() => renderFila());
  await page.getByText('Você ainda não está disponível para a fila').waitFor();
  assert.equal(await page.getByText('Nenhum barbeiro trabalhando hoje.').count(), 0);
  await page.getByRole('button', {name:'Cheguei, estou disponível'}).click();
  await page.getByText('Você está na fila desde 08:52').waitFor();
  const sair = page.getByRole('button', {name:'Sair da fila'});
  await sair.click();
  await page.getByRole('button', {name:'Confirmar'}).click();
  await page.getByRole('button', {name:'Cheguei, estou disponível'}).waitFor();
  const posts = requisicoes.filter(r => r.url.pathname === '/api/admin/fila/presenca').map(r => r.body);
  assert.deepEqual(posts, [{presente:true}, {presente:false}]);
});

test('painel fila: dono marca quem chegou', async t => {
  const {page, requisicoes} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': comPresenca([
      {id:1, nome:'JP', presente:true, desde:'2026-12-22T12:01:00+00:00'},
      {id:2, nome:'Rian', presente:false, desde:null}]),
    'POST /api/admin/fila/presenca': {barbeiro_id:2, presente:true},
  }, comoAdmin('master'));
  await page.evaluate(() => renderFila());
  const jp = page.locator('.pf-presenca-item', {hasText:'JP'});
  await jp.getByText('Na fila desde 09:01').waitFor();
  const rian = page.locator('.pf-presenca-item', {hasText:'Rian'});
  await rian.getByText('Ainda não chegou').waitFor();
  await rian.getByRole('button', {name:'Cheguei'}).click();
  await new Promise(r => setTimeout(r, 300));
  const post = requisicoes.find(r => r.url.pathname === '/api/admin/fila/presenca');
  assert.deepEqual(post.body, {barbeiro_id:2, presente:true});
});

test('painel fila: fora do dia de fila não tem Cheguei', async t => {
  const {page} = await pagina(t, 'admin.html', {
    'GET /api/admin/fila': {...listagem([]), dia_de_fila:false, presenca:[]},
  }, comoAdmin('barbeiro'));
  await page.evaluate(() => renderFila());
  await page.getByText('Hoje não é dia de fila.').waitFor();
  assert.equal(await page.locator('.pf-presenca').count(), 0);
});

// ---------------------------------------------------------------- alerta: fila ainda fechada

test('fila: dia sem fila avisa que ela só abre quando a barbearia abrir', async t => {
  const {page} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': {dia_de_fila:false, dias_fila:['2026-12-22','2026-12-23'], barbeiros:[],
      qualquer_um:{aberta:false}},
    'GET /api/servicos': servicos,
  });
  const alerta = page.getByRole('dialog');
  await alerta.getByRole('heading', {name:'A fila só começa quando a barbearia abrir'}).waitFor();
  await alerta.getByText('22 e 23/12', {exact:false}).waitFor();
  await alerta.getByText('Não dá pra entrar antes', {exact:false}).waitFor();
  await alerta.getByRole('button', {name:'Entendi'}).click();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.reload();
  await page.getByRole('heading', {name:'Fila de fim de ano'}).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);   // uma vez por dia
});

test('fila: dia de fila antes de abrir avisa o horário', async t => {
  const {page} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': {...filaHoje, abre_as:'08:00',
      qualquer_um:{aberta:false, motivo:'Ainda não abriu', esperando:0, espera_min:null}},
    'GET /api/servicos': servicos,
  });
  const alerta = page.getByRole('dialog');
  await alerta.getByText('A fila de hoje abre às 08:00', {exact:false}).waitFor();
});

test('fila: fila aberta não mostra o alerta', async t => {
  const {page} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': filaHoje, 'GET /api/servicos': servicos,
  });
  await page.getByRole('heading', {name:'Fila agora'}).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
});

// ---------------------------------------------------------------- química

test('fila: química não aparece', async t => {
  const {page} = await pagina(t, 'fila.html', {
    'GET /api/fila/hoje': {...filaHoje, barbeiros:[
      {id:2, nome:'Rian', foto:null, aberta:true, motivo:null, esperando:0, espera_min:0}]},
    'GET /api/servicos': [{id:1, nome:'Degradê', preco:50, duracao_min:40, categoria:'Cortes'},
      {id:9, nome:'Corte + Progressiva', preco:90, duracao_min:60, categoria:'Química'}],
  });
  await page.locator('.cartao-barbeiro', {hasText:'Rian'}).getByText('0 esperando', {exact:true}).waitFor();
  const opcoes = await page.locator('#fila-servico option').allTextContents();
  assert.equal(opcoes.length, 1);
  assert.ok(opcoes[0].startsWith('Degradê'));
});
