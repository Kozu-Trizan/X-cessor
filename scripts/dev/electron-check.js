import puppeteer from 'puppeteer-core';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let b;
for (let i = 0; i < 30; i++) {
  try { b = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9333', defaultViewport: null }); break; } catch { await sleep(500); }
}
if (!b) { console.log('could not connect'); process.exit(1); }
const pages = await b.pages();
const p = pages.find((x) => x.url().includes('index.html'));
console.log('url', p?.url());
await sleep(800);
const r = await p.evaluate(() => ({ bridge: !!window.microlab, version: window.microlab?.version, platform: window.microlab?.platform, app: !!window.app, title: document.title, arch: window.app?.archId, theme: document.documentElement.dataset.theme }));
console.log(JSON.stringify(r));
await p.screenshot({ path: '/tmp/claude-1000/s/405686919858/scratchpad/shots/electron.png' });
b.disconnect();
