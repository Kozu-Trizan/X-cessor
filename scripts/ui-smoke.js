// Headless UI smoke test: loads app/index.html in Chromium, drives the main flows,
// fails on any page error, and writes screenshots to ./build/screens (or $SHOTS).
import puppeteer from 'puppeteer-core';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.env.SHOTS || path.join(root, 'build', 'screens');
fs.mkdirSync(shots, { recursive: true });
const exe = process.env.CHROME || ['/usr/bin/chromium', '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
if (!exe) { console.error('No Chromium found; set CHROME=/path/to/chrome'); process.exit(2); }

const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-sandbox', '--allow-file-access-from-files'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });

const url = pathToFileURL(path.join(root, 'app', 'index.html')).href;
let failures = 0;
const check = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); } else console.log(`  ✓ ${msg}`); };
const snap = (name) => page.screenshot({ path: path.join(shots, `${name}.png`) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = async (k, mods = []) => {
  for (const m of mods) await page.keyboard.down(m);
  await page.keyboard.press(k);
  for (const m of mods.reverse()) await page.keyboard.up(m);
};
const state = () => page.evaluate(() => ({ st: app.runner.state, msg: app.runner.message, regs: app.machine.getState(), status: document.querySelector('.statusbar .msg')?.textContent }));

await page.goto(url);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForSelector('.editor');
const theme = process.env.THEME || 'dark';
await page.evaluate((t) => { app.settings.theme = t; app.applyTheme(); }, theme);

console.log('8085: first run shows the first sample');
check(await page.evaluate(() => app.archId === '8085' && app.editor.value.includes('LXI H')), 'sample loaded on first run');
await snap(`01-8085-start-${theme}`);

console.log('8085: run hex display (real time)');
await page.evaluate(() => app.showTab('io'));
await key('F5');
await sleep(600);
let s = await state();
check(s.st === 'running', `running state (${s.st})`);
await snap(`02-8085-running-${theme}`);
await sleep(2600);
s = await state();
check(s.st === 'halted', `halted after ~2.5 s of real time (${s.st}: ${s.msg})`);
check(await page.evaluate(() => document.querySelector('.gl.exec')?.textContent === '12'), 'halted marker on the HLT line');
check(await page.evaluate(() => app.machine.outPorts[3] === 0x6f), 'port 03 shows last digit');
await snap(`03-8085-halted-io-${theme}`);

console.log('8085: step with F8');
await page.evaluate(() => app.showTab('listing'));
await key('F8');
s = await state();
check(s.st === 'ready' && s.regs.PC === 0x3000, `ready at entry (${s.st} PC=${s.regs.PC?.toString(16)})`);
await key('F8'); await key('F8'); await key('F8');
s = await state();
check(s.st === 'paused' && s.regs.C === 0x0a && s.regs.A === 0x3f, `after 3 steps C=0A A=3F (${s.regs.C}, ${s.regs.A})`);
check(await page.evaluate(() => document.querySelector('.gl.exec')?.textContent === '7'), 'execution arrow on line 7');
await snap(`04-8085-stepping-${theme}`);
await key('F10'); // OUT: plain step
await key('F10'); // step over CALL DELAY (~0.24 s real time)
await sleep(1500);
s = await state();
check(s.st === 'paused' && s.regs.PC === 0x300b, `step over CALL returns to 300B (${s.st} ${s.regs.PC?.toString(16)})`);
await key('F5', ['Shift']);
s = await state();
check(s.st === 'idle', 'stopped');

console.log('8085: errors are reported');
await page.evaluate(() => { app.editor.value = 'MVI A, 300\nFOO B\nHLT'; app.onSourceChanged(app.editor.value); });
await key('b', ['Control']);
await sleep(100);
const probs = await page.$$eval('.problem', (els) => els.map((e) => e.textContent));
check(probs.length === 2, `2 problems listed (${probs.join(' | ')})`);
await snap(`05-8085-errors-${theme}`);

console.log('Mnemonic builder, formatter, converter');
const clickText = (sel, text) => page.evaluate((sel, text) => {
  const el = [...document.querySelectorAll(sel)].reverse().find((e) => e.textContent.trim().startsWith(text));
  if (!el) return false;
  el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  el.click();
  return true;
}, sel, text);
await clickText('.menubar button', 'Tools');
await sleep(80);
check(await clickText('.mi', 'Mnemonic builder'), 'mnemonic builder menu item');
await sleep(80);
await clickText('.dialog .segmented button', 'Paste bytes');
await page.type('.dialog textarea', '3E 05 06 03 80 C2 00 30 76');
await sleep(50);
const preview = await page.$eval('.code-preview', (e) => e.textContent);
check(/MVI A, 05H/.test(preview) && /ADD B/.test(preview) && /JNZ L1/.test(preview) && /^L1:/m.test(preview), 'disassembly preview with labels');
await clickText('.dialog .btn', 'Replace code');
await sleep(80);
await clickText('.overlay:last-child .btn', 'Replace');
await sleep(80);
check(await page.evaluate(() => /ADD\s+B/.test(app.editor.value) && !document.querySelector('.dialog')), 'editor replaced with generated code');
await page.evaluate(() => { app.editor.value = 'start:mvi a,5 ;x\n  add   b\nhlt'; app.onSourceChanged(app.editor.value); });
await key('f', ['Control', 'Shift']);
await sleep(50);
check(await page.evaluate(() => app.editor.value.split('\n')[0] === 'start:  mvi   a, 5              ;x'), 'format code aligns columns');
await clickText('.menubar button', 'Tools');
await sleep(80);
await clickText('.mi', 'Number converter');
await sleep(80);
check(await page.evaluate(() => /11111111|1111 1111/.test(document.querySelector('.conv-out')?.textContent || '') === false && /127/.test(document.querySelector('.conv-out').textContent)), 'converter shows 7FH = 127');
await key('Escape');

console.log('8085: data grid + sorting sample');
await page.evaluate(() => { app.workspaces['8085'].dirty = false; });
await page.evaluate(() => app.loadSample('8085', app.arch.samples.find((x) => x.id === 'sort')));
await sleep(100);
await page.evaluate(() => app.setClock({ hz: 1e6, realtime: false }));
await key('F5');
await sleep(400);
s = await state();
check(s.st === 'halted', `sort halted (${s.st})`);
check(await page.evaluate(() => [...app.machine.memory.slice(0x2051, 0x2057)].join(',') === '3,18,33,69,127,154'), 'memory sorted');
await page.evaluate(() => app.showTab('data'));
await sleep(50);
await snap(`06-8085-data-${theme}`);
await page.evaluate(() => app.showTab('memory'));
await sleep(100);
await snap(`07-8085-memory-${theme}`);

console.log('Dialogs');
await key('k', ['Control']);
await sleep(150);
check(await page.$('.dialog') !== null, 'clock dialog opens');
await snap(`08-clock-dialog-${theme}`);
await key('Escape');
await page.evaluate(() => document.querySelectorAll('.menubar button')[3].dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
await sleep(100);
await snap(`09-tools-menu-${theme}`);
await page.keyboard.press('Escape');
await page.mouse.click(700, 500);

console.log('8086');
await page.evaluate(() => app.switchArch('8086'));
await sleep(100);
const samples86 = await page.evaluate(() => app.arch.samples.map((x) => x.id));
check(samples86.length >= 6, `8086 samples available (${samples86.length})`);
await page.evaluate(() => { app.workspaces['8086'].dirty = false; app.loadSample('8086', app.arch.samples[0]); });
await sleep(100);
await page.evaluate(() => app.setClock({ hz: 5e6, realtime: false }));
await key('F5');
await sleep(500);
s = await state();
check(s.st === 'halted', `hello world halted (${s.st}: ${s.msg})`);
const out = await page.evaluate(() => app.panels.console.text);
check(/hello/i.test(out), `console output: ${JSON.stringify(out.slice(0, 40))}`);
await page.evaluate(() => app.showTab('console'));
await sleep(50);
await snap(`10-8086-console-${theme}`);
await page.evaluate(() => app.showTab('listing'));
await key('F8'); await key('F8'); await key('F8');
await sleep(50);
await snap(`11-8086-stepping-${theme}`);

console.log('8086: keyboard input sample');
const kb = await page.evaluate(() => app.arch.samples.find((x) => /keyboard|uppercase/i.test(x.title))?.id);
if (kb) {
  await page.evaluate((id) => { app.workspaces['8086'].dirty = false; app.loadSample('8086', app.arch.samples.find((x) => x.id === id)); }, kb);
  await sleep(100);
  await key('F5');
  await sleep(300);
  s = await state();
  check(s.st === 'input', `waits for input (${s.st})`);
  await page.focus('.console');
  await page.keyboard.type('hello');
  await page.keyboard.press('Enter');
  await sleep(500);
  s = await state();
  const text = await page.evaluate(() => app.panels.console.text);
  check(s.st === 'halted' && /HELLO/.test(text), `uppercased echo (${s.st}): ${JSON.stringify(text.slice(-60))}`);
  await snap(`12-8086-input-${theme}`);
}

console.log('Light theme');
await page.evaluate(() => { app.settings.theme = 'light'; app.applyTheme(); app.switchArch('8085'); });
await sleep(100);
await snap('13-8085-light');

check(errors.length === 0, `no page errors${errors.length ? ':\n    ' + errors.join('\n    ') : ''}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll UI checks passed');
process.exit(failures ? 1 : 0);
