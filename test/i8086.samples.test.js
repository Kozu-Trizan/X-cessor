import { test } from 'node:test';
import assert from 'node:assert/strict';
import { I8086 } from '../src/core/i8086/index.js';

const GROUPS = ['Data Transfer', 'Arithmetic', 'Logical', 'Shift & Rotate', 'String', 'Control Transfer', 'Processor Control'];

function runSample(id, { input } = {}) {
  const s = I8086.samples.find((x) => x.id === id);
  assert.ok(s, id);
  const r = I8086.assemble(s.source, { origin: s.origin });
  assert.deepEqual(r.errors, [], `${id}: errors`);
  assert.deepEqual(r.warnings, [], `${id}: warnings`);
  const m = I8086.createMachine();
  let out = '';
  const outs = [];
  m.onConsole = (t) => { out += t; };
  m.onOut = (p, v, w) => outs.push([p, v, w]);
  m.load(r);
  if (input) m.pushInput(input);
  let res;
  let steps = 0;
  for (; steps < 1_000_000; steps++) {
    res = m.step();
    if (res.status !== 'ok') break;
  }
  assert.equal(res.status, 'halted', `${id}: ${res.status} ${res.message || ''}`);
  const sym = (name) => r.symbols.find((x) => x.name.toUpperCase() === name.toUpperCase());
  const byte = (name, i = 0) => m.memory[sym(name).addr + i];
  const word = (name) => byte(name) | (byte(name, 1) << 8);
  return { m, r, out, outs, res, byte, word, steps };
}

test('there are 8 samples with the required shape', () => {
  assert.equal(I8086.samples.length, 8);
  const ids = new Set();
  for (const s of I8086.samples) {
    assert.equal(typeof s.id, 'string'); assert.ok(!ids.has(s.id)); ids.add(s.id);
    assert.equal(typeof s.title, 'string');
    assert.equal(s.origin, 0x0100);
    assert.equal(typeof s.notes, 'string');
    assert.ok(!s.notes.includes('\n'));
    assert.deepEqual(s.data, []);
  }
});

test('sample: Hello World', () => {
  const t = runSample('hello');
  assert.equal(t.out, 'Hello, World!\r\n');
  assert.equal(t.res.message, 'Program exited with code 0');
});

test('sample: sum of an array', () => {
  const t = runSample('sum-array');
  assert.equal(t.word('total'), 1500);
});

test('sample: recursive factorial', () => {
  const t = runSample('factorial');
  assert.equal(t.word('result'), 5040);
  assert.equal(t.m.getState().SP, 0xfffe);
});

test('sample: reverse a string', () => {
  const t = runSample('reverse');
  assert.equal(t.out, 'rossecorporciM\r\n');
});

test('sample: bubble sort', () => {
  const t = runSample('bubble-sort');
  assert.deepEqual(Array.from({ length: 8 }, (_, i) => t.byte('arr', i)), [3, 11, 12, 22, 25, 47, 64, 90]);
});

test('sample: keyboard line to uppercase (input fed up-front)', () => {
  const t = runSample('uppercase', { input: 'Hello, 8086 world!\r' });
  assert.equal(t.out, 'Type something: Hello, 8086 world!\r\r\nHELLO, 8086 WORLD!');
});

test("sample: keyboard line waits with status 'input' until Enter", () => {
  const s = I8086.samples.find((x) => x.id === 'uppercase');
  const m = I8086.createMachine();
  m.load(I8086.assemble(s.source));
  let res;
  for (let i = 0; i < 1000; i++) { res = m.step(); if (res.status !== 'ok') break; }
  assert.equal(res.status, 'input');
  m.pushInput('ab');
  assert.equal(m.step().status, 'input');
  m.pushInput(13);
  for (let i = 0; i < 1000; i++) { res = m.step(); if (res.status !== 'ok') break; }
  assert.equal(res.status, 'halted');
  assert.ok(m.consoleText.endsWith('AB'));
});

test('sample: count bits and BCD add', () => {
  const t = runSample('bits-bcd');
  assert.equal(t.byte('ones'), 9);
  assert.equal(t.byte('bcdsum'), 0x85);
});

test('sample: port counter', () => {
  const t = runSample('port-counter');
  assert.equal(t.outs.length, 100);
  assert.deepEqual(t.outs[0], [0, 0, 8]);
  assert.deepEqual(t.outs[42], [0, 0x42, 8]);
  assert.deepEqual(t.outs[99], [0, 0x99, 8]);
  assert.equal(t.m.outPorts[0], 0x99);
});

test('instruction reference: one entry per mnemonic, valid groups, templates assemble', () => {
  const seen = new Set();
  for (const d of I8086.instructionSet) {
    for (const k of ['group', 'mnemonic', 'syntax', 'template', 'desc', 'flags', 'cycles']) {
      assert.equal(typeof d[k], 'string', `${d.mnemonic}.${k}`);
      assert.ok(d[k].length > 0, `${d.mnemonic}.${k}`);
    }
    assert.ok(GROUPS.includes(d.group), d.group);
    assert.ok(!seen.has(d.mnemonic), `duplicate ${d.mnemonic}`);
    seen.add(d.mnemonic);
    const r = I8086.assemble(d.template);
    const real = r.errors.filter((e) => !/Undefined symbol/.test(e.message));
    assert.deepEqual(real, [], `${d.mnemonic}: ${d.template}`);
  }
  for (const m of ['MOV', 'XLAT', 'LDS', 'AAD', 'CWD', 'SAR', 'RCR', 'SCASW', 'REPNE', 'JCXZ', 'LOOPNE', 'INTO', 'IRET', 'RETF', 'CMC', 'LOCK', 'WAIT']) {
    assert.ok(seen.has(m), m);
  }
  for (const g of GROUPS) assert.ok(I8086.instructionSet.some((d) => d.group === g), g);
});
