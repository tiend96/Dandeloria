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
  await hit('/api/admin/reset-dice');
  await hit('/api/roll?username=StripTest');
  await sleep(2600); // strip shown, character on LEFT, die spinning, 6 dimmed tiles ahead
  await p.screenshot({ path: path.join(SHOTS, 'strip-normal.png'), clip: { x: 0, y: 560, width: 1920, height: 520 } });
  await sleep(4200); // after the hop to the landing
  await p.screenshot({ path: path.join(SHOTS, 'strip-normal-landed.png'), clip: { x: 0, y: 560, width: 1920, height: 520 } });
  await b.close();
  console.log('done');
})().catch((e) => console.error('CRASH', e));
