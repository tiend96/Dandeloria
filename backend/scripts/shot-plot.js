const path = require('path'); const fs = require('fs');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = path.join(__dirname, '..', 'verify-shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const pup = (await import('puppeteer-core')).default;
  fs.mkdirSync(SHOTS, { recursive: true });
  const b = await pup.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'], defaultViewport: { width: 1920, height: 1080 } });
  const p = await b.newPage();
  await p.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
  await p.evaluate(() => { document.body.style.background = '#243'; });
  await sleep(600);

  await p.evaluate(() => {
    HOUSES[3] = { displayName: 'Owner', profileImage: '' }; // owned → deed badge
    delete HOUSES[9];                                       // unowned → for-sale sign
    buildTileStrip(2, 10); // strip includes house tiles 3 and 9
    document.getElementById('roll-panel').classList.add('visible');
    document.querySelectorAll('.strip-tile').forEach((el) => {
      el.classList.add('revealed');                        // all revealed
      if (el.dataset.tileId === '3' || el.dataset.tileId === '9') el.classList.add('landing'); // highlight house tiles
    });
    const pos = getStripTilePositions();
    if (pos.length) { positionTokenVertically(pos[0]); snapTokenX(pos[0].centerX); } // token off to the side
  });
  await sleep(300); // mid-highlight (peak brightness)
  await p.screenshot({ path: path.join(SHOTS, 'plot-highlight.png'), clip: { x: 0, y: 560, width: 1920, height: 520 } });

  await b.close();
  console.log('done');
})().catch((e) => console.error('CRASH', e));
