// Painel: topo com a conta, barra de baixo, gaveta "Mais" e o que o barbeiro
// vê de dinheiro (só a comissão). API simulada; nunca usa serviços reais.
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {abrirNavegador, fecharNavegador, pagina, foto, dataISO} = require('./apoio.cjs');

before(abrirNavegador);
after(fecharNavegador);

const como = (papel, nome = '') =>
  `localStorage.setItem('admin_token','x'); localStorage.setItem('admin_papel','${papel}');` +
  `localStorage.setItem('admin_barbeiro_nome','${nome}');`;
const textos = async (loc) => (await loc.allInnerTexts()).map(s => s.trim());

test('barra do dono: 4 telas + Mais; Mais abre Almoço e o Gerenciar', async t => {
  const {page} = await pagina(t, 'admin.html', {}, como('master', 'JP'));
  await page.locator('.barra .aba').first().waitFor();
  assert.deepEqual(await textos(page.locator('.barra .aba')), ['Agenda', 'Fila', 'Caderninho', 'Contagem', 'Mais']);
  assert.equal(await page.locator('.barra .aba.ativa').innerText(), 'Agenda');
  assert.equal(await page.locator('#mais-folha').isVisible(), false);

  await page.getByRole('button', {name: 'Mais'}).click();
  const folha = page.getByRole('dialog', {name: 'Mais telas'});
  await folha.waitFor();
  assert.deepEqual(await textos(folha.locator('.mais-item')),
    ['Almoço', 'Expediente', 'Dashboard', 'Barbeiros', 'Clientes', 'Preços', 'Horários']);
  await foto(page, 'painel-mais.png');

  await folha.getByRole('button', {name: 'Preços'}).click();
  await page.getByRole('heading', {name: 'Preços'}).first().waitFor();
  assert.equal(await folha.isVisible(), false);
  assert.equal(await page.locator('.barra .aba.ativa').innerText(), 'Mais');   // tela mora no Mais

  await page.getByRole('button', {name: 'Mais'}).click();
  await page.locator('#mais-fundo').click({position: {x: 10, y: 10}});   // toque fora fecha
  assert.equal(await folha.isVisible(), false);
  await page.getByRole('button', {name: 'Fila'}).click();
  assert.equal(await page.locator('.barra .aba.ativa').innerText(), 'Fila');
});

test('barra do barbeiro: Meus ganhos na barra, Almoço e Ausência no Mais', async t => {
  const {page} = await pagina(t, 'admin.html', {}, como('barbeiro', 'Rian'));
  await page.locator('.barra .aba').first().waitFor();
  assert.deepEqual(await textos(page.locator('.barra .aba')), ['Agenda', 'Caderninho', 'Fila', 'Meus ganhos', 'Mais']);
  await page.getByRole('button', {name: 'Mais'}).click();
  assert.deepEqual(await textos(page.locator('#mais-folha .mais-item')), ['Almoço', 'Ausência']);
  assert.equal(await page.locator('.mais-titulo').count(), 0);   // nada de Gerenciar
});

test('barra do tablet do salão: 4 telas e nenhum Mais', async t => {
  const {page} = await pagina(t, 'admin.html', {}, como('salao'));
  await page.locator('.barra .aba').first().waitFor();
  assert.deepEqual(await textos(page.locator('.barra .aba')), ['Agenda', 'Caderninho', 'Cortes', 'Fila']);
  assert.equal(await page.locator('#aba-mais').count(), 0);
});

test('conta: mostra quem entrou, abre Trocar senha e Sair; Sair volta pro login', async t => {
  const {page} = await pagina(t, 'admin.html', {}, como('barbeiro', 'Rian'));
  const conta = page.locator('#btn-conta');
  await conta.waitFor();
  assert.match(await conta.innerText(), /R\s*Rian/);
  assert.equal(await page.locator('#conta-menu').isVisible(), false);
  await conta.click();
  assert.equal(await page.locator('#conta-papel').innerText(), 'Barbeiro');
  await page.getByRole('button', {name: 'Trocar minha senha'}).waitFor();
  await foto(page, 'painel-conta.png');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#conta-menu').isVisible(), false);
  await conta.click();
  await page.locator('main').click({position: {x: 5, y: 5}});   // toque fora fecha
  assert.equal(await page.locator('#conta-menu').isVisible(), false);
  await conta.click();
  await page.getByRole('button', {name: 'Sair'}).click();
  await page.locator('#tela-login').waitFor();
  assert.equal(await page.locator('#tela-painel').isVisible(), false);
});

test('conta do salão: sem Trocar minha senha', async t => {
  const {page} = await pagina(t, 'admin.html', {}, como('salao'));
  await page.locator('#btn-conta').click();
  assert.equal(await page.locator('#conta-nome').innerText(), 'Salão');
  assert.equal(await page.getByRole('button', {name: 'Trocar minha senha'}).isVisible(), false);
  await page.getByRole('button', {name: 'Sair'}).waitFor();
});

// Celular pequeno, celular, tablet em pé e deitado, computador.
for (const largura of [360, 390, 768, 1024, 1280]) {
  for (const papel of ['master', 'barbeiro', 'salao']) {
    test(`cabe na tela (${largura}px, ${papel}): barra, topo e nada rolando pro lado`, async t => {
      const {page} = await pagina(t, 'admin.html', {}, como(papel, 'Maximiliano Albuquerque'));
      await page.setViewportSize({width: largura, height: largura < 700 ? 740 : 800});
      await page.locator('.barra .aba').first().waitFor();
      const m = await page.evaluate(() => {
        const r = (el) => el.getBoundingClientRect();
        return {
          rola: document.documentElement.scrollWidth, tela: innerWidth, altura: innerHeight,
          abas: [...document.querySelectorAll('.barra .aba')].map((a) => {
            const b = r(a); const s = a.querySelector('span');
            return {l: b.left, r: b.right, h: b.height, top: b.top, cortado: s.scrollWidth > s.clientWidth + 1};
          }),
          conta: r(document.getElementById('btn-conta')),
          logo: r(document.querySelector('.painel-logo')),
        };
      });
      assert.ok(m.rola <= m.tela, `rolagem pro lado: ${m.rola} > ${m.tela}`);
      for (const a of m.abas) {
        assert.ok(a.l >= 0 && a.r <= m.tela + 0.5, JSON.stringify(a));
        assert.ok(a.h >= 44, `aba baixa demais pra tocar: ${a.h}`);
        assert.ok(a.top < m.altura && a.top > m.altura - 120, 'barra fora do pé da tela');
        assert.equal(a.cortado, false, 'nome da aba cortado');
      }
      assert.ok(m.conta.right <= m.tela && m.conta.left > m.logo.right, JSON.stringify(m));
      assert.ok(m.conta.height >= 44);
      if (papel === 'master') await foto(page, `painel-${largura}.png`);
    });
  }
}

// ------------------------------------------------- dinheiro: barbeiro só vê a comissão

const hoje = dataISO(0);
const ag = (id, hora, preco, pct) => ({id, data: hoje, hora, status: 'confirmado', barbeiro_id: 2,
  barbeiro_nome: 'Rian', servico_id: 1, servico_nome: 'Degradê', servico_preco: preco,
  servico_duracao: 30, comissao_pct: pct, cliente_id: id, cliente_nome: `Cliente ${id}`,
  cliente_telefone: '', consumos: [], consumos_total_centavos: id === 1 ? 2000 : 0});

test('agenda do barbeiro: "Você ganha hoje" com a comissão, sem Total do dia', async t => {
  const {page} = await pagina(t, 'admin.html',
    {'GET /api/admin/agendamentos': [ag(1, '23:00', 50, 60), ag(2, '23:30', 40, 60)]}, como('barbeiro', 'Rian'));
  const resumo = page.locator('.resumo-dia');
  await resumo.waitFor();
  const texto = await resumo.innerText();
  assert.match(texto, /Você ganha hoje\s*R\$\s*54,00/i);   // 60% de 90; o produto não entra
  assert.doesNotMatch(texto, /Total do dia/i);
  await foto(page, 'painel-barbeiro-agenda.png');
});

test('agenda do dono continua com o Total do dia', async t => {
  const {page} = await pagina(t, 'admin.html',
    {'GET /api/admin/agendamentos': [ag(1, '23:00', 50, 60), ag(2, '23:30', 40, 60)]}, como('master', 'JP'));
  const resumo = page.locator('.resumo-dia');
  await resumo.waitFor();
  const texto = await resumo.innerText();
  assert.match(texto, /Total do dia\s*R\$\s*110,00/i);
  assert.doesNotMatch(texto, /Você ganha/i);
});

test('agenda do barbeiro com API antiga (sem comissão): não mostra conta errada', async t => {
  const velho = (id) => { const a = ag(id, '23:00', 50, 60); delete a.comissao_pct; return a; };
  const {page} = await pagina(t, 'admin.html', {'GET /api/admin/agendamentos': [velho(1)]}, como('barbeiro', 'Rian'));
  const resumo = page.locator('.resumo-dia');
  await resumo.waitFor();
  assert.doesNotMatch(await resumo.innerText(), /Você ganha|Total do dia/i);
});

test('Meus ganhos: só o que o barbeiro recebe e quantos atendeu', async t => {
  const {page} = await pagina(t, 'admin.html', {
    'GET /api/admin/contagem': {data: hoje, ver_valores: true, so_comissao: true,
      barbeiros: [{barbeiro_id: 2, barbeiro_nome: 'Rian', clientes: 3, comissao_pct: 60, barbeiro_recebe: 84,
        servicos: [{nome: 'Degradê', quantidade: 2}, {nome: 'Barba', quantidade: 1}]}],
      totais: {clientes: 3}},
  }, como('barbeiro', 'Rian'));
  await page.getByRole('button', {name: 'Meus ganhos'}).click();
  await page.locator('.ganhos').waitFor();
  const texto = await page.locator('#contagem-corpo').innerText();
  assert.match(texto, /Você recebe \(60%\)\s*R\$\s*84,00/i);
  assert.match(texto, /Clientes\s*3/i);
  assert.match(texto, /2× Degradê/);
  assert.doesNotMatch(texto, /Barbearia|Total|Produtos/i);
  await foto(page, 'painel-meus-ganhos.png');
});
