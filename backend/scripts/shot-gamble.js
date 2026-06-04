const path = require('path'); const fs = require('fs'); const http = require('http');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = path.join(__dirname, '..', 'verify-shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hit = (p) => new Promise((res) => http.get('http://localhost:3000' + p, (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res(d)); }));
(async () => {
  const pup = (await import('puppeteer-core')).default;
  fs.mkdirSync(SHOTS, { recursive: true });
  // Give GambleTest a coin balance BEFORE the page connects (so these rolls don't queue animations).
  for (let r = 0; r < 4; r++) { await hit('/api/admin/reset-dice'); for (let i = 0; i < 6; i++) await hit('/api/roll?username=GambleTest'); }

  const b = await pup.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'], defaultViewport: { width: 1920, height: 1080 } });
  const p = await b.newPage();
  await p.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
  await p.evaluate(() => { document.body.style.background = '#243'; });
  await sleep(600);
  const clip = { x: 560, y: 280, width: 800, height: 800 };

  // The gamble die spinning (mid-event)
  await hit('/api/test/gamble?username=GambleTest&die=1');
  await sleep(6500);
  await p.screenshot({ path: path.join(SHOTS, 'gamble-die.png'), clip });
  await sleep(3200); // outcome (a -50% bust)
  await p.screenshot({ path: path.join(SHOTS, 'gamble-loss.png'), clip });
  await sleep(2500);

  // A +50% jackpot
  await hit('/api/test/gamble?username=GambleTest&die=6');
  await sleep(9700);
  await p.screenshot({ path: path.join(SHOTS, 'gamble-win.png'), clip });

  await b.close();
  console.log('done');
})().catch((e) => console.error('CRASH', e));
