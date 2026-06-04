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
  const clip = { x: 0, y: 470, width: 1920, height: 610 };

  // BUILD — character rolls to the house tile and builds it behind the tile.
  await hit('/api/admin/clear-houses');
  await hit('/api/test/house?username=TestViewer&action=build');
  await sleep(4700); // approach — mid-hop toward the tile, the "for sale" plot must STILL be visible
  await p.screenshot({ path: path.join(SHOTS, 'house-approach.png'), clip });
  await sleep(1300); // ~6000 stepped on + mid-build — plot gone, owner avatar NOT visible yet
  await p.screenshot({ path: path.join(SHOTS, 'house-build-mid.png'), clip });
  await sleep(1300); // finished — owner avatar drops in last
  await p.screenshot({ path: path.join(SHOTS, 'house-build.png'), clip });
  await sleep(2500); // let the panel slide away

  // RENT — a visitor pays rent: message should be RED + minus-money SFX.
  await hit('/api/test/house?username=Visitor&action=rent&die=3');
  await sleep(7000); // roll + rent payment
  await p.screenshot({ path: path.join(SHOTS, 'house-rent.png'), clip });
  await sleep(2500);

  // STEAL — a visitor rolls onto an owned house and seizes it (crumble + rebuild).
  await hit('/api/test/house?username=Robber&action=steal');
  await sleep(8600); // roll + crumble + rebuild
  await p.screenshot({ path: path.join(SHOTS, 'house-steal.png'), clip });
  await sleep(2500);

  // PERSISTENCE — a normal roll that passes the (now-owned) house tile: the house
  // should still be standing behind the tile.
  await p.evaluate(() => {
    // build a strip that includes house tile 3, player standing two tiles away (passing by)
    buildTileStrip(1, 5);
    document.getElementById('roll-panel').classList.add('visible');
    const pos = getStripTilePositions();
    if (pos.length) { positionTokenVertically(pos[1]); snapTokenX(pos[1].centerX); }
  });
  await sleep(700);
  await p.screenshot({ path: path.join(SHOTS, 'house-strip.png'), clip });

  await b.close();
  console.log('shots written to', SHOTS);
})().catch((e) => console.error('CRASH', e));
