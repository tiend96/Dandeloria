const path = require('path'); const fs = require('fs'); const http = require('http');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = path.join(__dirname, '..', 'verify-shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hit = (p) => new Promise((res) => http.get('http://localhost:3000' + p, (r) => { r.on('data', () => {}); r.on('end', res); }));
(async () => {
  const pup = (await import('puppeteer-core')).default;
  fs.mkdirSync(SHOTS, { recursive: true });
  const b = await pup.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'], defaultViewport: { width: 1920, height: 1080 } });
  const p = await b.newPage();
  const errors = [];
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  await p.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
  await p.evaluate(() => { document.body.style.background = '#2b3a2b'; });
  await sleep(500);
  const clip = { x: 220, y: 300, width: 760, height: 780 };

  // Each tier's finished build (distinct look).
  for (const lv of [3, 4, 5]) {
    await hit('/api/admin/clear-houses');
    await hit('/api/test/house?username=Lev&action=build&level=' + lv);
    await sleep(7600);
    await p.screenshot({ path: path.join(SHOTS, `tier-house-${lv}.png`), clip });
    await sleep(1800);
  }

  // A level-up: capture the smoke + "UPGRADING" moment, then the finished rebuild.
  await hit('/api/test/house?username=Lev&action=collect&level=4&levelup=1');
  await sleep(6600); // ~ smoke billowing + UPGRADING banner
  await p.screenshot({ path: path.join(SHOTS, 'levelup-smoke.png'), clip });
  await sleep(3200); // rebuilt bigger
  await p.screenshot({ path: path.join(SHOTS, 'levelup-done.png'), clip });
  await sleep(1500);

  // Grand Cafe.
  await hit('/api/admin/clear-cafes');
  await hit('/api/test/cafe?username=Lev&action=build&level=5');
  await sleep(7600);
  await p.screenshot({ path: path.join(SHOTS, 'tier-cafe-5.png'), clip });

  await b.close();
  console.log('CONSOLE ERRORS:', errors.length ? JSON.stringify([...new Set(errors)], null, 2) : 'none');
})().catch((e) => console.error('CRASH', e));
