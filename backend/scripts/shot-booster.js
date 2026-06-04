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
  await p.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
  await p.evaluate(() => { document.body.style.background = '#243'; });
  await sleep(600);
  const clip = { x: 0, y: 0, width: 520, height: 1080 };

  // 3-card pull, forced rarity 2 for predictable timing.
  await hit('/api/test/booster?username=BoostTest&count=3&rarity=2');
  await sleep(10400); // mid flip-through (one card big)
  await p.screenshot({ path: path.join(SHOTS, 'booster-flip.png'), clip });
  await sleep(2600);  // fanned out
  await p.screenshot({ path: path.join(SHOTS, 'booster-fan.png'), clip });

  await b.close();
  console.log('done');
})().catch((e) => console.error('CRASH', e));
