const path = require('path'); const fs = require('fs'); const http = require('http');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = path.join(__dirname, '..', 'verify-shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hit = (p) => new Promise((res) => http.get('http://localhost:3000' + p, (r) => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(d)); }));
(async () => {
  const pup = (await import('puppeteer-core')).default;
  fs.mkdirSync(SHOTS, { recursive: true });
  const b = await pup.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'], defaultViewport: { width: 1920, height: 1080 } });
  const p = await b.newPage();
  await p.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
  await p.evaluate(() => { document.body.style.background = '#243'; });
  await sleep(600);
  const clip = { x: 0, y: 120, width: 1920, height: 960 };

  await hit('/api/test/jackpot?username=JackpotTest&fill=2500'); // big pot for the demo
  await sleep(6000); // money bag shaking above the character
  await p.screenshot({ path: path.join(SHOTS, 'jackpot-bag.png'), clip });
  await sleep(1300); // burst → coins raining + payout banner
  await p.screenshot({ path: path.join(SHOTS, 'jackpot-rain.png'), clip });

  await b.close();
  console.log('done');
})().catch((e) => console.error('CRASH', e));
