// Dev-only: watch a 🗝️ always-steal OVERRIDE a 🏡 protected house.
// A landlord builds + owns the house, then a thief with the always-steal card seizes it
// even though the owner is protected (protection only stops a natural die-6, not the card).
// Run against your `npm run dev` server:  node scripts/shot-housesteal.js
const path = require('path'); const fs = require('fs'); const http = require('http');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = path.join(__dirname, '..', 'verify-shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hit = (p) => new Promise((res) => http.get('http://localhost:3000' + p, (r) => { r.on('data', () => {}); r.on('end', res); }));
(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const pup = (await import('puppeteer-core')).default;
  const b = await pup.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'], defaultViewport: { width: 1920, height: 1080 } });
  const p = await b.newPage();
  await p.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
  await p.evaluate(() => { document.body.style.background = '#243'; });
  await sleep(600);

  // 1) Landlord builds + owns the house.
  await hit('/api/test/house?username=Landlord&action=build');
  await sleep(3200);
  await p.screenshot({ path: path.join(SHOTS, 'house-1-built.png'), clip: { x: 0, y: 560, width: 1920, height: 520 } });

  // 2) Thief with the 🗝️ always-steal card seizes the protected house (card override).
  await hit('/api/test/house?username=Thief&action=steal&card=1');
  await sleep(1400);
  await p.screenshot({ path: path.join(SHOTS, 'house-2-crumble.png'), clip: { x: 0, y: 560, width: 1920, height: 520 } });
  await sleep(2600);
  await p.screenshot({ path: path.join(SHOTS, 'house-3-stolen.png'), clip: { x: 0, y: 560, width: 1920, height: 520 } });

  await b.close();
  console.log('done — see verify-shots/house-1-built.png, house-2-crumble.png, house-3-stolen.png');
})().catch((e) => console.error('CRASH', e));
