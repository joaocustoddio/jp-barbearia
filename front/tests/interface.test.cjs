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
  assert.equal(await page.getByRole('contentinfo').getByRole('link', {name: 'Área do barbeiro'}).getAttribute('href'), 'admin.html');
});

// ---------------------------------------------------------------- alerta

test('alerta: aparece antes do período com as datas', async t => {
  const inicio = dataISO(20), fim = dataISO(30);
  const {page} = await pagina(t, 'tests/fixtures/moldura.html', {'GET /api/fila/hoje': comPeriodo(inicio, fim)});
  const alerta = page.getByRole('dialog');
  await alerta.getByText(`De ${ddmm(inicio)} a ${ddmm(fim)}, sem hora marcada`, {exact: false}).waitFor();
  await alerta.getByText('Fila por ordem de chegada').waitFor();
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

// ---------------------------------------------------------------- Início

const SERVICOS = [
  {id: 1, nome: 'Degradê', preco: 40, duracao_min: 40, imagem: 'degrade.jpg', categoria: 'Cortes'},
  {id: 2, nome: 'Corte Social', preco: 35, duracao_min: 30, imagem: 'social.jpg', categoria: 'Cortes'},
  {id: 4, nome: 'Barba', preco: 25, duracao_min: 20, imagem: 'barba.jpg', categoria: 'Barba'},
  {id: 5, nome: 'Corte + Barba', preco: 60, duracao_min: 50, imagem: 'corte-barba.jpg', categoria: 'Combos'},
  {id: 9, nome: 'Corte + Progressiva', preco: 75, duracao_min: 60, imagem: null, categoria: 'Química'},
  {id: 6, nome: 'Sobrancelha', preco: 10, duracao_min: 10, imagem: null, categoria: 'Extras'},
];
const BARBEIROS = [{id: 1, nome: 'JP', foto: 'jp.jpg'}, {id: 2, nome: 'Rian', foto: 'rian.jpg'},
  {id: 3, nome: 'Gabriel Xeybão', foto: 'xeybao.jpg'}];
const SEMANA = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'].map((dia, i) => ({
  dia, fechado: i === 6, abertura: i === 6 ? null : (i === 4 ? '08:20' : i === 5 ? '08:00' : '09:00'),
  fechamento: i === 6 ? null : (i === 5 ? '19:00' : '20:00')}));
const FUNCIONAMENTO = {hoje: {data: dataISO(0), fechado: false, abertura: '09:00', fechamento: '20:00',
  aberto_agora: true}, semana: SEMANA};
const filaDeHoje = {dia_de_fila: true, periodo: {inicio: dataISO(-1), fim: dataISO(5)},
  barbeiros: [{id: 2, nome: 'Rian', aberta: true, esperando: 2, espera_min: 40}],
  qualquer_um: {aberta: true, esperando: 2, espera_min: 30}};

function apiInicio(extra = {}) {
  return {'GET /api/servicos': SERVICOS, 'GET /api/barbeiros': BARBEIROS,
    'GET /api/funcionamento': FUNCIONAMENTO, 'GET /api/fila/hoje': semPeriodo, ...extra};
}

test('início: serviços e barbeiros da API', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio());
  await page.getByRole('heading', {name: 'JP Barbearia'}).waitFor();
  await page.locator('#inicio-olho').getByText('Barbearia', {exact: true}).waitFor();
  assert.equal(await page.getByText('Padrão JP').count(), 0);
  for (const s of SERVICOS) await page.locator('.servico-item', {hasText: s.nome}).first().waitFor();
  for (const b of BARBEIROS) await page.locator('.equipe', {hasText: b.nome}).waitFor();
  await page.getByText('R$ 40,00').first().waitFor();
  await foto(page, 'inicio.png');
});

test('início: filtro Combos mostra só combos e Todos volta', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio());
  const itens = page.locator('#lista-servicos .servico-item');
  await itens.first().waitFor();
  assert.equal(await itens.count(), SERVICOS.length);
  assert.equal(await page.getByRole('button', {name: 'Todos'}).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', {name: 'Combos'}).click();
  assert.equal(await itens.count(), 1);
  await itens.filter({hasText: 'Corte + Barba'}).waitFor();
  await page.getByRole('button', {name: 'Química'}).click();
  assert.equal(await itens.count(), 1);
  await page.getByRole('button', {name: 'Todos'}).click();
  assert.equal(await itens.count(), SERVICOS.length);
});

test('início: filtro sem serviço não aparece', async t => {
  const semExtras = SERVICOS.filter(s => s.categoria !== 'Extras').concat(
    [{id: 99, nome: 'Novo', preco: 30, duracao_min: 30, imagem: null, categoria: null}]);
  const {page} = await pagina(t, 'index.html', apiInicio({'GET /api/servicos': semExtras}));
  await page.getByRole('button', {name: 'Combos'}).waitFor();
  assert.equal(await page.getByRole('button', {name: 'Extras'}).count(), 0);
  assert.equal(await page.locator('#lista-servicos .servico-item').count(), semExtras.length);
});

test('topo: logo oficial dourada, sem o quadrado JP nem Padrão JP', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio());
  const logo = page.getByRole('banner').getByRole('img', {name: 'JP Barbearia'});
  await logo.waitFor();
  assert.equal(await logo.getAttribute('src'), 'img/logo-dourada.png');
  await page.waitForFunction(() => {
    const i = document.querySelector('.topo-logo');
    return i && i.complete && i.naturalWidth > 0;
  });
  assert.equal(await page.getByRole('banner').getByText('Padrão JP').count(), 0);
});

test('topo: área do barbeiro à direita da logo, cabe no celular pequeno', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio());
  await page.setViewportSize({width: 360, height: 740});
  const topo = page.getByRole('banner');
  const barbeiro = topo.getByRole('link', {name: 'Área do barbeiro'});
  await barbeiro.waitFor();
  assert.equal(await barbeiro.getAttribute('href'), 'admin.html');
  assert.equal(await topo.getByRole('link', {name: 'JP Barbearia'}).getAttribute('href'), 'index.html');
  const caixa = await barbeiro.boundingBox();
  const logo = await topo.getByRole('img', {name: 'JP Barbearia'}).boundingBox();
  assert.ok(caixa.height >= 40, `altura ${caixa.height}`);
  assert.ok(caixa.x > logo.x + logo.width, 'fica à direita da logo');
  assert.ok(caixa.x + caixa.width <= 360 - 12, 'não encosta na borda');
});

test('início: como funciona com as datas do cadastro', async t => {
  const inicio = dataISO(20), fim = dataISO(30);
  const {page} = await pagina(t, 'index.html', apiInicio({'GET /api/fila/hoje': comPeriodo(inicio, fim)}),
    `localStorage.setItem('alerta-fila-${inicio}-preco', '1');`);
  const como = page.locator('#como-funciona');
  await como.getByText('Escolha o serviço e o barbeiro.').waitFor();
  await como.getByText(`Nos dias de fila (de ${ddmm(inicio)} a ${ddmm(fim)})`, {exact: false}).waitFor();
  await como.getByText('Pague na cadeira: Pix, cartão ou dinheiro.').waitFor();
  assert.equal(await page.getByText('Simples assim').count(), 0);
});

test('início: como funciona sem período não mostra datas', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio());
  await page.locator('#como-funciona').getByText('Nos dias de fila, você acompanha', {exact: false}).waitFor();
});

test('início: títulos simples (Horário e Dúvidas frequentes)', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio());
  await page.locator('#horario-semana > div').first().waitFor();
  await page.getByText('Dúvidas frequentes', {exact: true}).waitFor();
  for (const fora of ['Quando abrimos', 'Perguntas', 'Simples assim']) {
    assert.equal(await page.getByText(fora, {exact: true}).count(), 0, fora);
  }
  await page.locator('.regra', {hasText: 'Atraso de até 10 min'}).getByText('Atendemos normal').waitFor();
});

test('datas de fila: dias soltos e virada de mês', async t => {
  const {page} = await pagina(t, 'tests/fixtures/moldura.html', {'GET /api/fila/hoje': semPeriodo});
  assert.equal(await page.evaluate(() => datasDeFila(['2099-12-22','2099-12-23','2099-12-24','2099-12-29','2099-12-30'])), '22, 23, 24, 29 e 30/12');
  assert.equal(await page.evaluate(() => datasDeFila(['2099-12-30','2099-12-31','2100-01-02'])), '30, 31/12 e 02/01');
  assert.equal(await page.evaluate(() => datasDeFila(['2099-12-22'])), '22/12');
});

test('alerta: quem fechou o aviso antes do preço vê de novo uma vez', async t => {
  const inicio = dataISO(20), fim = dataISO(30);
  const {page} = await pagina(t, 'tests/fixtures/moldura.html', {'GET /api/fila/hoje': comPeriodo(inicio, fim)},
    `localStorage.setItem('alerta-fila-${inicio}', '1');`);
  await page.getByRole('dialog').getByText('corte a partir de R$ 50', {exact: false}).waitFor();
});

test('alerta: avisa dos preços de fim de ano até 30/12', async t => {
  const inicio = dataISO(20), fim = dataISO(30);
  const {page} = await pagina(t, 'tests/fixtures/moldura.html', {'GET /api/fila/hoje': comPeriodo(inicio, fim)});
  await page.getByRole('dialog').getByRole('heading', {name: 'Fim de ano na JP'}).waitFor();
  await page.getByRole('dialog').getByText('De 14/12 a 30/12, corte a partir de R$ 50.').waitFor();
  assert.equal(await page.evaluate(() => avisoDePrecos('2026-12-03')), 'De 14/12 a 30/12, corte a partir de R$ 50');
  assert.equal(await page.evaluate(() => avisoDePrecos('2026-12-30')), 'De 14/12 a 30/12, corte a partir de R$ 50');
  assert.equal(await page.evaluate(() => avisoDePrecos('2026-12-31')), '');
});

test('alerta e início com os dias de fila soltos', async t => {
  const hoje = {...comPeriodo(dataISO(20), dataISO(30)), dias_fila: ['2099-12-22','2099-12-23','2099-12-24','2099-12-29','2099-12-30']};
  const {page} = await pagina(t, 'index.html', apiInicio({'GET /api/fila/hoje': hoje}));
  await page.getByRole('dialog').getByText('Nos dias 22, 23, 24, 29 e 30/12, sem hora marcada', {exact: false}).waitFor();
  await page.getByRole('button', {name: 'Entendi'}).click();
  await page.getByText('Fila online: 22, 23, 24, 29 e 30/12').waitFor();
  await page.locator('#como-funciona').getByText('Nos dias de fila (22, 23, 24, 29 e 30/12)', {exact: false}).waitFor();
});

test('início: dia normal mostra Hora marcada', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio());
  const hora = page.getByRole('link', {name: /Hora marcada/});
  await hora.waitFor();
  assert.equal(await hora.getAttribute('href'), 'agendar.html');
  assert.equal(await page.getByRole('link', {name: /Fila agora/}).count(), 0);
});

test('início: dia normal com período cadastrado avisa da fila', async t => {
  const inicio = dataISO(20), fim = dataISO(30);
  const {page} = await pagina(t, 'index.html', apiInicio({'GET /api/fila/hoje': comPeriodo(inicio, fim)}),
    `localStorage.setItem('alerta-fila-${inicio}-preco', '1');`);
  await page.getByText(`Fila online: de ${ddmm(inicio)} a ${ddmm(fim)}`).first().waitFor();
  await page.getByRole('link', {name: /Hora marcada/}).waitFor();
  await page.getByRole('link', {name: /Fila de fim de ano/}).waitFor();
  assert.equal(await page.getByRole('link', {name: /Fila agora/}).count(), 0);
});

test('início: dia de fila mostra Fila agora e apaga Hora marcada', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio({'GET /api/fila/hoje': filaDeHoje}));
  await page.getByRole('button', {name: 'Agora não'}).click();
  const fila = page.getByRole('link', {name: /Fila agora/});
  await fila.waitFor();
  assert.equal(await fila.getAttribute('href'), 'fila.html');
  await fila.getByText('4 esperando · uns 30 min').waitFor();
  const hora = page.locator('.cartao-acao', {hasText: 'Hora marcada'});
  assert.match(await hora.getAttribute('class'), /apagado/);
  await hora.getByText('Hoje o atendimento é por ordem de chegada').waitFor();
  await foto(page, 'inicio-fila.png');
});

test('início: resumo com horário e a partir de R$ sem contar os Extras', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio());
  const status = page.locator('.resumo-item').first();
  await status.getByText('Aberto', {exact: true}).waitFor();
  await status.getByText('Hoje 09:00 às 20:00').waitFor();
  // Sobrancelha (R$ 10, Extras) não conta: o "a partir de" é a Barba, R$ 25.
  await page.locator('.resumo-item', {hasText: 'A partir de'}).getByText('R$ 25,00').waitFor();
  await page.locator('.resumo-item', {hasText: 'Barbeiros'}).getByText('3').waitFor();
  const sabado = page.locator('#horario-semana > div', {hasText: 'Sábado'});
  await sabado.getByText('08:00 às 19:00').waitFor();
  await page.locator('#horario-semana > div', {hasText: 'Domingo'}).getByText('Fechado').waitFor();
});

test('início: tocar no serviço abre agendar.html?servico=ID', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio());
  await page.locator('.servico-item', {hasText: 'Corte + Barba'}).click();
  await page.waitForURL(/agendar\.html\?servico=5$/);
});

test('início: no dia de fila o serviço leva para a fila', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio({'GET /api/fila/hoje': filaDeHoje}));
  await page.getByRole('button', {name: 'Agora não'}).click();
  assert.equal(await page.locator('.servico-item', {hasText: 'Barba'}).first().getAttribute('href'), 'fila.html');
});

// ---------------------------------------------------------------- Agendar

const capturarPixel = `window.__pixel = [];
  Object.defineProperty(window, 'pixel', {configurable: false,
    get() { return (nome, dados) => window.__pixel.push(nome); }, set() {}});`;

function apiAgendar(extra = {}) {
  const diasComVaga = (req, u) => {
    const inicio = new Date(u.searchParams.get('inicio') + 'T12:00:00');
    const dias = {};
    for (let i = 0; i < Number(u.searchParams.get('dias')); i++) {
      const d = new Date(inicio); d.setDate(inicio.getDate() + i);
      dias[d.toISOString().slice(0, 10)] = {horarios_disponiveis: ['10:00', '11:00']};
    }
    return {barbeiro_id: 2, dias};
  };
  return {...apiInicio(), 'GET /api/horarios-disponiveis-periodo': diasComVaga,
    'GET /api/horarios-disponiveis': {horarios_disponiveis: ['10:00', '11:00']},
    'POST /api/agendamentos': {agendamento_id: 77, preco: 60}, ...extra};
}

test('agendar: do Início ao fim manda o mesmo corpo de hoje', async t => {
  const {page, requisicoes} = await pagina(t, 'index.html?utm_source=meta&utm_campaign=natal', apiAgendar(),
    capturarPixel);
  await page.locator('.servico-item', {hasText: 'Corte + Barba'}).click();
  await page.waitForURL(/agendar\.html\?servico=5$/);
  await page.locator('.card-opcao', {hasText: 'Rian'}).first().click();
  await foto(page, 'agendar-data.png');
  await page.getByRole('button', {name: 'Ver horários disponíveis'}).click();
  await page.getByRole('button', {name: '10:00', exact: true}).click();
  await foto(page, 'agendar-dados.png');
  await page.locator('#input-nome').fill('Ana Teste');
  await page.locator('#input-telefone').fill('11988887777');
  await page.getByRole('button', {name: 'Confirmar agendamento'}).click();
  await page.getByText('Agendamento confirmado').first().waitFor();
  const post = requisicoes.find(r => r.method === 'POST' && r.url.pathname === '/api/agendamentos');
  assert.deepEqual(Object.keys(post.body).sort(),
    ['barbeiro_id', 'campanha', 'data', 'email', 'hora', 'nome_cliente', 'origem', 'servico_id', 'telefone']);
  assert.equal(post.body.servico_id, 5);
  assert.equal(post.body.barbeiro_id, 2);
  assert.equal(post.body.hora, '10:00');
  assert.equal(post.body.origem, 'meta');
  assert.equal(post.body.campanha, 'natal');
  assert.deepEqual(await page.evaluate(() => window.__pixel.filter(n => n !== 'PageView')),
    ['ViewContent', 'InitiateCheckout', 'Schedule']);
});

test('agendar: ?servico= já vem escolhido', async t => {
  const {page} = await pagina(t, 'agendar.html?servico=4', apiAgendar());
  await page.locator('.card-opcao', {hasText: 'Rian'}).first().waitFor();
  assert.equal(await page.evaluate(() => state.servico && state.servico.nome), 'Barba');
});

test('agendar: domingo cadastrado no painel abre, os outros domingos não', async t => {
  const especiais = [{data: '2026-12-20', inicio: '09:00', fim: '14:00'},
                     {data: '2026-12-26', inicio: '08:00', fim: '15:00'},
                     {data: '2026-12-27', inicio: '09:00', fim: '14:00'}];
  const {page} = await pagina(t, 'agendar.html?servico=4',
    apiAgendar({'GET /api/funcionamento': {...FUNCIONAMENTO, dias_especiais: especiais}}));
  await page.locator('.card-opcao', {hasText: 'Rian'}).first().waitFor();
  await page.waitForFunction(() => datasAbertasFront.length === 3);
  const fechado = await page.evaluate(() => [[2026, 11, 20], [2026, 11, 27], [2026, 11, 13], [2027, 0, 3], [2026, 11, 26]]
    .map(([a, m, d]) => diaEstaFechado(new Date(a, m, d))));
  assert.deepEqual(fechado, [false, false, true, true, false]);
});

test('agendar: sem resposta do funcionamento, domingo continua fechado', async t => {
  const {page} = await pagina(t, 'agendar.html?servico=4',
    apiAgendar({'GET /api/funcionamento': {__status: 500}}));
  await page.locator('.card-opcao', {hasText: 'Rian'}).first().waitFor();
  assert.equal(await page.evaluate(() => diaEstaFechado(new Date(2026, 11, 20))), true);
});

// O passo 1 mostra o preço de hoje; o dia escolhido pode ter outra tabela.
const degradeNaData = (preco) => (req, u) => u.searchParams.get('data')
  ? SERVICOS.map(s => s.id === 1 ? {...s, preco} : s) : SERVICOS;

async function horariosDoDegrade(t, preco) {
  const {page} = await pagina(t, 'agendar.html?servico=1',
    apiAgendar({'GET /api/servicos': degradeNaData(preco)}));
  await page.locator('.card-opcao', {hasText: 'Rian'}).first().click();
  await page.getByRole('button', {name: 'Ver horários disponíveis'}).click();
  await page.getByRole('button', {name: '10:00', exact: true}).waitFor();
  return page;
}

test('agendar: dia com outro preço avisa antes do horário', async t => {
  const page = await horariosDoDegrade(t, 50);
  const aviso = page.locator('.aviso-preco');
  await aviso.waitFor();
  assert.match((await aviso.innerText()).replace(/\s+/g, ' ').trim(),
    /^Preço diferente nesse dia: Degradê sai por R\$ 50,00/);
  await foto(page, 'agendar-aviso-preco.png');
  await page.getByRole('button', {name: '10:00', exact: true}).click();
  await page.locator('.resumo-linha.total', {hasText: 'R$ 50,00'}).waitFor();
});

test('agendar: dia com o mesmo preço não avisa', async t => {
  const page = await horariosDoDegrade(t, 40);
  assert.equal(await page.locator('.aviso-preco').count(), 0);
});

test('agendar: dia mais barato também avisa', async t => {
  const page = await horariosDoDegrade(t, 35);
  await page.locator('.aviso-preco', {hasText: /sai por R\$\s35,00/}).waitFor();
});

test('agendar: aviso de preço diz o período', async t => {
  const {page} = await pagina(t, 'agendar.html', apiAgendar());
  await page.locator('.card-opcao').first().waitFor();
  const texto = (html) => html.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ');
  const dentro = await page.evaluate(() => textoAvisoPreco({nome: 'Degradê', preco: 50}, '2026-12-15'));
  assert.equal(texto(dentro), 'Preço diferente nesse dia: Degradê sai por R$ 50,00 de 14/12 a 30/12.');
  const primeiro = await page.evaluate(() => textoAvisoPreco({nome: 'Barba', preco: 35}, '2026-12-14'));
  assert.equal(texto(primeiro), 'Preço diferente nesse dia: Barba sai por R$ 35,00 de 14/12 a 30/12.');
  const fora = await page.evaluate(() => textoAvisoPreco({nome: 'Degradê', preco: 40}, '2026-12-31'));
  assert.equal(texto(fora), 'Preço diferente nesse dia: Degradê sai por R$ 40,00.');
});

test('agendar: ?servico= que não existe começa do passo 1', async t => {
  const {page} = await pagina(t, 'agendar.html?servico=999', apiAgendar());
  await page.getByRole('heading', {name: 'Escolha o serviço'}).waitFor();
  assert.equal(await page.evaluate(() => state.servico), null);
});

test('agendar: depois de confirmar, OK recomeça do zero sem repetir o Pixel', async t => {
  const {page} = await pagina(t, 'agendar.html?servico=5', apiAgendar(), capturarPixel);
  await page.locator('.card-opcao', {hasText: 'Rian'}).first().click();
  await page.getByRole('button', {name: 'Ver horários disponíveis'}).click();
  await page.getByRole('button', {name: '10:00', exact: true}).click();
  await page.locator('#input-nome').fill('Ana Teste');
  await page.locator('#input-telefone').fill('11988887777');
  await page.getByRole('button', {name: 'Confirmar agendamento'}).click();
  await page.getByRole('button', {name: 'OK'}).click();
  await page.getByRole('heading', {name: 'Escolha o serviço'}).waitFor();
  assert.match(page.url(), /agendar\.html$/);
  assert.deepEqual(await page.evaluate(() => window.__pixel.filter(n => n !== 'PageView')), []);
});

test('agendar: filtro no passo 1', async t => {
  const {page} = await pagina(t, 'agendar.html', apiAgendar());
  const cards = page.locator('#step-content .card-opcao');
  await cards.first().waitFor();
  assert.equal(await cards.count(), SERVICOS.length);
  await page.getByRole('button', {name: 'Combos'}).click();
  assert.equal(await cards.count(), 1);
  await cards.filter({hasText: 'Corte + Barba'}).waitFor();
  await foto(page, 'agendar-servico.png');
});

test('agendar: tem a moldura nova e o atalho para Meus horários', async t => {
  const {page} = await pagina(t, 'agendar.html', apiAgendar());
  await page.locator('#step-content .card-opcao').first().waitFor();
  const nav = page.getByRole('navigation', {name: 'Navegação'});
  assert.equal(await nav.getByRole('link', {name: 'Agendar'}).getAttribute('aria-current'), 'page');
  assert.equal(await page.getByRole('link', {name: 'Ver meus horários'}).getAttribute('href'), 'meus.html');
});

// ---------------------------------------------------------------- Meus horários

const MEUS = [{id: 31, data: '2099-12-03', hora: '10:00:00', servico_nome: 'Degradê', barbeiro_nome: 'Rian'},
  {id: 32, data: '2099-12-10', hora: '15:30', servico_nome: 'Barba', barbeiro_nome: 'JP'}];

async function buscarMeus(page, telefone = '11988887777') {
  await page.locator('#meus-telefone').fill(telefone);
  await page.getByRole('button', {name: 'Ver meus horários'}).click();
}

test('meus: busca e lista', async t => {
  const {page, requisicoes} = await pagina(t, 'meus.html', {'GET /api/fila/hoje': semPeriodo,
    'GET /api/agendamentos/consultar': MEUS});
  await buscarMeus(page);
  await page.getByText('03/12/2099 às 10:00').waitFor();
  await page.getByText('Degradê · Rian').waitFor();
  await page.getByText('10/12/2099 às 15:30').waitFor();
  const get = requisicoes.find(r => r.url.pathname === '/api/agendamentos/consultar');
  assert.equal(get.url.searchParams.get('telefone'), '11988887777');
  const nav = page.getByRole('navigation', {name: 'Navegação'});
  assert.equal(await nav.getByRole('link', {name: 'Meus horários'}).getAttribute('aria-current'), 'page');
  await foto(page, 'meus.png');
});

test('meus: cancelar pede confirmação na página e chama a rota', async t => {
  const {page, requisicoes} = await pagina(t, 'meus.html', {'GET /api/fila/hoje': semPeriodo,
    'GET /api/agendamentos/consultar': MEUS, 'POST /api/agendamentos/cancelar': {mensagem: 'ok'}});
  let abriuJanela = false;
  page.on('dialog', d => { abriuJanela = true; d.dismiss(); });
  await buscarMeus(page);
  const item = page.locator('.canc-item', {hasText: '03/12/2099'});
  await item.getByRole('button', {name: 'Cancelar'}).click();
  assert.equal(requisicoes.filter(r => r.method === 'POST').length, 0, 'primeiro toque só pede confirmação');
  await espera(600);   // gente lê a pergunta; toque duplo (< 0,5 s) não confirma
  await item.getByRole('button', {name: 'Sim, cancelar'}).click();
  await item.getByText('Cancelado').waitFor();
  const post = requisicoes.find(r => r.url.pathname === '/api/agendamentos/cancelar');
  assert.deepEqual(post.body, {agendamento_id: 31, telefone: '11988887777'});
  assert.equal(abriuJanela, false, 'sem janela do navegador');
});

test('meus: telefone sem agendamento mostra a mensagem', async t => {
  const {page} = await pagina(t, 'meus.html', {'GET /api/fila/hoje': semPeriodo,
    'GET /api/agendamentos/consultar': []});
  await buscarMeus(page);
  await page.getByText('Nenhum agendamento futuro para esse WhatsApp.').waitFor();
});

test('meus: telefone inválido não consulta', async t => {
  const {page, requisicoes} = await pagina(t, 'meus.html', {'GET /api/fila/hoje': semPeriodo});
  await buscarMeus(page, '1199');
  await page.getByText('Digite o WhatsApp com DDD.').waitFor();
  assert.equal(requisicoes.filter(r => r.url.pathname === '/api/agendamentos/consultar').length, 0);
});

// ---------------------------------------------------------------- Fila (imagens para aprovação)

test('fila: tela de entrar e tela de posição na moldura nova', async t => {
  const hojeFila = {...filaDeHoje, barbeiros: BARBEIROS.map((b, i) => ({...b, aberta: i > 0,
    motivo: i === 0 ? 'De folga hoje' : null, esperando: i, espera_min: i * 20}))};
  const entrar = await pagina(t, 'fila.html', {'GET /api/fila/hoje': hojeFila, 'GET /api/servicos': SERVICOS});
  await entrar.page.getByRole('button', {name: 'Já está na fila? Ache seu lugar'}).waitFor();
  const nav = entrar.page.getByRole('navigation', {name: 'Navegação'});
  assert.equal(await nav.getByRole('link', {name: 'Fila'}).getAttribute('aria-current'), 'page');
  await foto(entrar.page, 'fila.png');
  const naFila = await pagina(t, 'fila.html?t=tok', {'GET /api/fila/tok': {status: 'aguardando', posicao: 3,
    a_frente: 2, espera_min: 15, barbeiro: 'Rian', servico: 'Degradê', chamado_em: null, tolerancia_min: 10}});
  await naFila.page.getByText('Já vem vindo').waitFor();
  await foto(naFila.page, 'fila-posicao.png');
});

test('início: aparece sem esperar a resposta da fila', async t => {
  let liberar;
  const filaDemora = new Promise(r => { liberar = r; });
  const {page} = await pagina(t, 'index.html', apiInicio({
    'GET /api/fila/hoje': () => filaDemora.then(() => filaDeHoje)}));
  await page.getByRole('link', {name: /Hora marcada/}).waitFor({timeout: 1500});
  await page.locator('.servico-item', {hasText: 'Degradê'}).waitFor({timeout: 1500});
  await page.locator('.equipe', {hasText: 'Rian'}).waitFor({timeout: 1500});
  liberar();
  await page.getByRole('button', {name: 'Agora não'}).click();
  await page.getByRole('link', {name: /Fila agora/}).waitFor();
  assert.equal(await page.locator('.servico-item', {hasText: 'Degradê'}).getAttribute('href'), 'fila.html');
});

test('início: servidor acordando mostra Carregando e o aviso', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio({
    'GET /api/servicos': () => espera(6000).then(() => SERVICOS)}));
  await page.locator('#servicos').getByText('Carregando serviços…').waitFor({timeout: 1500});
  await page.locator('#servicos').getByText('Iniciando o servidor', {exact: false}).waitFor({timeout: 5500});
  await page.locator('.servico-item', {hasText: 'Degradê'}).waitFor({timeout: 3000});
});

test('início: dia de fila antes de abrir diz quando abre', async t => {
  const antesDeAbrir = {...filaDeHoje, abre_as: '09:00',
    qualquer_um: {aberta: false, motivo: 'Ainda não abriu', esperando: 0, espera_min: null}};
  const {page} = await pagina(t, 'index.html', apiInicio({'GET /api/fila/hoje': antesDeAbrir}));
  await page.getByRole('button', {name: 'Agora não'}).click();
  await page.getByRole('link', {name: /Fila agora/}).getByText('A fila abre às 09:00').waitFor();
  assert.equal(await page.getByText('Fila fechada').count(), 0);
});

test('alerta: "Como funciona a fila" leva à explicação da página inicial', async t => {
  const {page} = await pagina(t, 'tests/fixtures/moldura.html',
    {'GET /api/fila/hoje': comPeriodo(dataISO(20), dataISO(30))});
  const link = page.getByRole('dialog').getByRole('link', {name: 'Como funciona a fila'});
  assert.equal(await link.getAttribute('href'), 'index.html#como-funciona');
});

test('meus: toque duplo em Cancelar não cancela', async t => {
  const {page, requisicoes} = await pagina(t, 'meus.html', {'GET /api/fila/hoje': semPeriodo,
    'GET /api/agendamentos/consultar': MEUS, 'POST /api/agendamentos/cancelar': {mensagem: 'ok'}});
  await buscarMeus(page);
  const item = page.locator('.canc-item', {hasText: '03/12/2099'});
  await item.getByRole('button', {name: 'Cancelar'}).dblclick();
  await espera(800);
  assert.equal(requisicoes.filter(r => r.method === 'POST').length, 0);
  await item.getByText('Não dá pra desfazer.', {exact: false}).waitFor();
});

test('meus: Não desiste do cancelamento', async t => {
  const {page, requisicoes} = await pagina(t, 'meus.html', {'GET /api/fila/hoje': semPeriodo,
    'GET /api/agendamentos/consultar': MEUS});
  await buscarMeus(page);
  const item = page.locator('.canc-item', {hasText: '03/12/2099'});
  await item.getByRole('button', {name: 'Cancelar'}).click();
  await item.getByRole('button', {name: 'Não'}).click();
  await item.getByRole('button', {name: 'Cancelar'}).waitFor();
  assert.equal(requisicoes.filter(r => r.method === 'POST').length, 0);
});

test('início: API fora mostra Tentar de novo', async t => {
  let falhar = true;
  const {page} = await pagina(t, 'index.html', apiInicio({
    'GET /api/servicos': () => falhar ? {__status: 500, json: {}} : SERVICOS}));
  const tentar = page.locator('#servicos').getByRole('button', {name: 'Tentar de novo'});
  await tentar.waitFor();
  await page.locator('.equipe', {hasText: 'Rian'}).waitFor();
  falhar = false;
  await tentar.click();
  await page.locator('.servico-item', {hasText: 'Degradê'}).waitFor();
});

// ---------------------------------------------------------------- revisão de 12/2026

test('início: título da lista, ícone nos serviços sem foto e dúvida da fila', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio());
  await page.getByRole('heading', {name: 'Escolha o serviço'}).waitFor();
  await page.locator('.servico-item', {hasText: 'Sobrancelha'}).locator('.servico-icone').waitFor();
  assert.equal(await page.locator('.servico-item', {hasText: 'Degradê'}).locator('.servico-icone').count(), 0);
  assert.equal(await page.locator('details', {hasText: 'Como funciona a fila?'})
    .getByText('aparece "É sua vez!" na tela', {exact: false}).count(), 1);
  assert.equal(await page.getByText('te chama no WhatsApp', {exact: false}).count(), 0);
  assert.equal(await page.locator('details', {hasText: 'Posso entrar na fila antes do dia?'})
    .getByText('A fila só abre no próprio dia, quando a barbearia abrir.', {exact: false}).count(), 1);
});

test('celular pequeno (360): resumo sem quebra e botões do tamanho do dedo', async t => {
  const {page} = await pagina(t, 'index.html', apiInicio());
  await page.setViewportSize({width: 360, height: 740});
  await page.locator('.resumo-item b').first().waitFor();
  await page.getByText('R$ 25,00').first().waitFor();
  const cabem = await page.$$eval('.resumo-item b', (bs) => bs.map((b) =>
    b.getBoundingClientRect().width <= b.parentElement.clientWidth && b.getClientRects().length === 1));
  assert.ok(cabem.length === 3 && cabem.every(Boolean), JSON.stringify(cabem));
  const chips = await page.$$eval('.filtro-chip', (cs) => cs.map((c) => c.getBoundingClientRect().height));
  assert.ok(chips.every((h) => h >= 40), JSON.stringify(chips));
});

test('agendar no celular pequeno (360): as etapas cabem na tela', async t => {
  const {page} = await pagina(t, 'agendar.html', apiInicio());
  await page.setViewportSize({width: 360, height: 740});
  await page.locator('.stepper .step').first().waitFor();
  const m = await page.$eval('.stepper', (s) => ({rola: s.scrollWidth, cabe: s.clientWidth,
    etapas: s.querySelectorAll('.step').length}));
  assert.equal(m.etapas, 5);
  assert.ok(m.rola <= m.cabe, JSON.stringify(m));
});
