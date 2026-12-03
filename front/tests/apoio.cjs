// Apoio dos testes de interface: navegador isolado e API simulada.
// Nunca usa credenciais nem serviços reais.
const {readFile, mkdir} = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require('playwright');

const base = 'http://localhost:8767';
let browser;

async function abrirNavegador() {
  if (process.env.TEST_SCREENSHOT_DIR) await mkdir(process.env.TEST_SCREENSHOT_DIR, {recursive: true});
  browser = await chromium.launch({headless: true,
    ...(process.env.TEST_BROWSER ? {executablePath: process.env.TEST_BROWSER} : {})});
}

async function fecharNavegador() { if (browser) await browser.close(); }

// respostas: { 'GET /api/x': json | (req, url) => json | {__status, json} }
async function pagina(t, arquivo, respostas = {}, antes) {
  const context = await browser.newContext({viewport: {width: 390, height: 844}, serviceWorkers: 'block',
    timezoneId: 'America/Sao_Paulo'});
  t.after(() => context.close());
  if (antes) await context.addInitScript(antes);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const requisicoes = [];
  await context.route('**/*', async route => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.pathname.startsWith('/api/')) {
      let body = null;
      try { body = req.postDataJSON(); } catch { body = null; }
      requisicoes.push({url: u, method: req.method(), body});
      let r = respostas[`${req.method()} ${u.pathname}`];
      if (typeof r === 'function') r = await r(req, u);   // pode demorar (servidor acordando)
      if (r && r.__status) return route.fulfill({status: r.__status, json: r.json || {}});
      return route.fulfill({json: r === undefined ? [] : r});
    }
    if (u.origin !== base) return route.fulfill({status: 204});
    const nome = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
    const raiz = path.resolve(__dirname, '..');
    const arq = path.resolve(raiz, nome);
    if (!arq.startsWith(raiz + path.sep)) return route.fulfill({status: 404});
    try {
      const tipo = {'.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css',
        '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png'}[path.extname(arq)]
        || 'application/octet-stream';
      return route.fulfill({body: await readFile(arq), contentType: tipo});
    } catch { return route.fulfill({status: 404}); }
  });
  await page.goto(`${base}/${arquivo}`);
  return {page, requisicoes};
}

async function foto(page, nome) {
  if (!process.env.TEST_SCREENSHOT_DIR) return;
  await page.waitForTimeout(300);
  await page.screenshot({path: path.join(process.env.TEST_SCREENSHOT_DIR, nome), fullPage: true});
}

// Datas relativas a hoje (no fuso de São Paulo), no formato da API.
function dataISO(diasAFrente = 0) {
  const d = new Date(Date.now() + diasAFrente * 86400000);
  return new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Sao_Paulo'}).format(d);
}

function ddmm(iso) { const [, m, d] = iso.split('-'); return `${d}/${m}`; }

const espera = (ms) => new Promise(r => setTimeout(r, ms));

module.exports = {abrirNavegador, fecharNavegador, pagina, foto, dataISO, ddmm, espera};
