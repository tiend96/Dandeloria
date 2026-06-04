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

  await hit('/api/test/house?username=Renter&action=rent&die=4');
  await sleep(6300); // house die rolling
  await p.screenshot({ path: path.join(SHOTS, 'house-rent-die.png'), clip: { x: 560, y: 200, width: 800, height: 880 } });
  await sleep(2200); // rent outcome
  await p.screenshot({ path: path.join(SHOTS, 'house-rent-out.png'), clip: { x: 0, y: 200, width: 1920, height: 880 } });

  await b.close();
  console.log('done');
})().catch((e) => console.error('CRASH', e));
