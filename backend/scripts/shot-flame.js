const path = require('path'); const http = require('http');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOTS = path.join(__dirname, '..', 'verify-shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const pup = (await import('puppeteer-core')).default;
  const b = await pup.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox'], defaultViewport: { width: 1920, height: 1080 } });
  const p = await b.newPage();
  await p.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
  await p.evaluate(() => { document.body.style.background = '#243'; });
  await sleep(2000); // let animals manifest + tile strip load
  // Directly show the roll panel + force an animal skin + top-rank flame on the token (idle).
  await p.evaluate(() => {
    document.getElementById('roll-panel').classList.add('visible');
    const tok = document.getElementById('strip-token');
    tok.style.left = '960px';
    tok.style.bottom = '170px';
    document.getElementById('strip-avatar').src = 'assets/avatar-fallback.svg';
    setStripName('FlameKing', 'flame1');
    setTokenSkin('cat', 'assets/avatar-fallback.svg');
    if (tokenSprite) tokenSprite.idle();
    document.getElementById('strip-avatar-wrap').classList.add('gold-rank');
    document.getElementById('strip-token').classList.add('gold-rank');
  });
  await sleep(1200);
  await p.screenshot({ path: path.join(SHOTS, 'flame-a.png'), clip: { x: 700, y: 520, width: 520, height: 560 } });
  await sleep(400);
  await p.screenshot({ path: path.join(SHOTS, 'flame-b.png'), clip: { x: 700, y: 520, width: 520, height: 560 } });
  await b.close();
  console.log('done');
})().catch((e) => console.error('CRASH', e));
