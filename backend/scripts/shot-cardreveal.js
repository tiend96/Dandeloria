const path = require('path'); const fs = require('fs'); const http = require('http');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = path.join(__dirname, '..', 'verify-shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hit = (p) => new Promise((res) => http.get('http://localhost:3000' + p, (r) => { r.on('data', () => {}); r.on('end', res); }));
(async () => {
  const pup = (await import('puppeteer-core')).default;
  const b = await pup.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'], defaultViewport: { width: 1920, height: 1080 } });
  const p = await b.newPage();
  await p.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
  await p.evaluate(() => { document.body.style.background = '#243'; });
  await sleep(600);
  // single forced card (2★ for moderate timing) — should show effect, NO ×count badge
  await hit('/api/test/booster?username=RevealTest&card=card9&count=1');
  await sleep(9600);
  await p.screenshot({ path: path.join(SHOTS, 'card-reveal.png'), clip: { x: 0, y: 0, width: 520, height: 1080 } });
  // also: the bigger booster tile on the strip
  await p.evaluate(() => { buildTileStrip(4, 4); document.getElementById('roll-panel').classList.add('visible'); });
  await sleep(700);
  await p.screenshot({ path: path.join(SHOTS, 'booster-tile.png'), clip: { x: 0, y: 560, width: 1920, height: 520 } });
  await b.close();
  console.log('done');
})().catch((e) => console.error('CRASH', e));
