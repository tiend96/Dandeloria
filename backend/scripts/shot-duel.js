const path = require('path'); const fs = require('fs');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = path.join(__dirname, '..', 'verify-shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const D = { opponent: { displayName: 'TestViewer', profileImage: '' }, attackerDie: 6, defenderDie: 2, win: true, amount: 12 };
(async () => {
  const pup = (await import('puppeteer-core')).default;
  fs.mkdirSync(SHOTS, { recursive: true });
  const b = await pup.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'], defaultViewport: { width: 1920, height: 1080 } });
  const p = await b.newPage();
  // dark bg so we can see the overlay layout clearly
  await p.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
  await p.evaluate(() => { document.body.style.background = '#222'; });
  await sleep(600);
  p.evaluate((d) => { animateDuel(d, 'TestViewer', ''); }, D);
  await sleep(6000); // crown + banner shown
  // also check banner centering: its centre-x vs viewport centre
  const c = await p.evaluate(() => { const r = document.getElementById('duel-result').getBoundingClientRect(); return Math.round(r.left + r.width / 2); });
  console.log('banner centre x:', c, '(viewport centre 960)');
  await p.screenshot({ path: path.join(SHOTS, 'duel-winner.png'), clip: { x: 660, y: 380, width: 600, height: 700 } });
  await b.close();
})().catch((e) => console.error('CRASH', e));
