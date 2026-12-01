// Interface nova do site do cliente: moldura, alerta, Início, Agendar e Meus horários.
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {abrirNavegador, fecharNavegador, pagina, foto, dataISO, ddmm, espera} = require('./apoio.cjs');

before(abrirNavegador);
after(fecharNavegador);

const semPeriodo = {dia_de_fila: false, periodo: null, barbeiros: [], qualquer_um: {aberta: false}};
const comPeriodo = (inicio, fim, diaDeFila = false) => ({...semPeriodo, dia_de_fila: diaDeFila,
  periodo: {inicio, fim}});

// ---------------------------------------------------------------- moldura

test('layout: barra marca a página atual', async t => {
  const {page} = await pagina(t, 'tests/fixtures/moldura.html?pagina=fila', {'GET /api/fila/hoje': semPeriodo});
  const nav = page.getByRole('navigation', {name: 'Navegação'});
  await nav.waitFor();
  for (const nome of ['Início', 'Fila', 'Agendar', 'Meus horários']) {
    await nav.getByRole('link', {name: nome}).waitFor();
  }
  assert.equal(await nav.getByRole('link', {name: 'Fila'}).getAttribute('aria-current'), 'page');
  assert.equal(await nav.getByRole('link', {name: 'Início'}).getAttribute('aria-current'), null);
  assert.equal(await nav.getByRole('link', {name: 'Agendar'}).getAttribute('href'), 'agendar.html');
});

test('layout: WhatsApp e Instagram com os endereços certos', async t => {
  const {page} = await pagina(t, 'tests/fixtures/moldura.html', {'GET /api/fila/hoje': semPeriodo});
  const wa = page.getByRole('link', {name: 'Falar com a JP no WhatsApp'});
  assert.equal(await wa.getAttribute('href'), 'https://wa.me/5511972570084');
  const ig = page.getByRole('link', {name: '@jotapebarbearia_'});
  assert.equal(await ig.getAttribute('href'), 'https://instagram.com/jotapebarbearia_');
  assert.equal(await page.getByRole('link', {name: 'Área do barbeiro'}).getAttribute('href'), 'admin.html');
});

// ---------------------------------------------------------------- alerta

test('alerta: aparece antes do período com as datas', async t => {
  const inicio = dataISO(20), fim = dataISO(30);
  const {page} = await pagina(t, 'tests/fixtures/moldura.html', {'GET /api/fila/hoje': comPeriodo(inicio, fim)});
  const alerta = page.getByRole('dialog');
  await alerta.getByText(`De ${ddmm(inicio)} a ${ddmm(fim)} não teremos horário marcado`).waitFor();
  await foto(page, 'alerta.png');
});

test('alerta: não volta depois de Entendi', async t => {
  const inicio = dataISO(20), fim = dataISO(30);
  const {page} = await pagina(t, 'tests/fixtures/moldura.html', {'GET /api/fila/hoje': comPeriodo(inicio, fim)});
  await page.getByRole('button', {name: 'Entendi'}).click();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.reload();
  await espera(500);
  assert.equal(await page.getByRole('dialog').count(), 0);
});

test('alerta: durante o período leva à fila', async t => {
  const {page} = await pagina(t, 'tests/fixtures/moldura.html',
    {'GET /api/fila/hoje': comPeriodo(dataISO(-1), dataISO(5), true)});
  const alerta = page.getByRole('dialog');
  await alerta.getByText('Hoje o atendimento é por ordem de chegada.').waitFor();
  assert.equal(await alerta.getByRole('link', {name: 'Entrar na fila'}).getAttribute('href'), 'fila.html');
});

test('alerta: some sem período e depois do fim', async t => {
  const semNada = await pagina(t, 'tests/fixtures/moldura.html', {'GET /api/fila/hoje': semPeriodo});
  await espera(500);
  assert.equal(await semNada.page.getByRole('dialog').count(), 0);
  const acabou = await pagina(t, 'tests/fixtures/moldura.html',
    {'GET /api/fila/hoje': comPeriodo(dataISO(-10), dataISO(-1))});
  await espera(500);
  assert.equal(await acabou.page.getByRole('dialog').count(), 0);
});

test('alerta: Esc fecha', async t => {
  const {page} = await pagina(t, 'tests/fixtures/moldura.html',
    {'GET /api/fila/hoje': comPeriodo(dataISO(20), dataISO(30))});
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('dialog').count(), 0);
});

test('alerta: API fora não mostra nada nem quebra a página', async t => {
  const {page} = await pagina(t, 'tests/fixtures/moldura.html',
    {'GET /api/fila/hoje': {__status: 500, json: {}}});
  await espera(800);
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.getByRole('heading', {name: 'Teste'}).waitFor();
});
