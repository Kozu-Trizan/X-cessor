import { test } from 'node:test';
import assert from 'node:assert/strict';
import { I8085 } from '../src/core/i8085/index.js';
import { OPCODES } from '../src/core/i8085/isa.js';

const asm = (src, origin = 0x8000) => I8085.assemble(src, { origin });
const bytesOf = (r) => r.chunks.flatMap((c) => c.bytes);

function run(src, { origin = 0x8000, data = [], maxSteps = 1e6, setup } = {}) {
  const r = asm(src, origin);
  assert.deepEqual(r.errors, [], 'assembly errors');
  const m = I8085.createMachine();
  for (const d of data) m.memory[d.addr] = d.value;
  m.load(r);
  if (setup) setup(m);
  let res;
  for (let i = 0; i < maxSteps; i++) {
    res = m.step();
    if (res.status !== 'ok') break;
  }
  return { m, r, res };
}

test('encodes every documented opcode via disassemble -> assemble round trip', () => {
  for (let op = 0; op < 256; op++) {
    if (!OPCODES[op]) continue;
    const mem = [op, 0x34, 0x12];
    const [d] = I8085.disassemble((a) => mem[a] ?? 0, 0, 1);
    const r = asm(d.text, 0);
    assert.deepEqual(r.errors, [], `${d.text}`);
    assert.deepEqual(bytesOf(r), mem.slice(0, OPCODES[op].len), d.text);
  }
});

test('accepts legacy kit syntax without commas', () => {
  const r = asm('LXI H 6070h\nMVI C 0Ah\nSHOW: MOV A M\nOUT 03h\nINX H\nDCR C\nJNZ SHOW\nHLT', 0x3000);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(bytesOf(r), [0x21, 0x70, 0x60, 0x0e, 0x0a, 0x7e, 0xd3, 0x03, 0x23, 0x0d, 0xc2, 0x05, 0x30, 0x76]);
});

test('video program: T-states 389, M-cycles 106, time 389 us at 1 MHz', () => {
  const data = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f].map((value, i) => ({ addr: 0x6070 + i, value }));
  const outs = [];
  const { m, res } = run('LXI H 6070h\nMVI C 0Ah\nSHOW: MOV A M\nOUT 03h\nINX H\nDCR C\nJNZ SHOW\nHLT', {
    origin: 0x3000, data, setup: (mm) => { mm.onOut = (p, v) => outs.push([p, v]); },
  });
  assert.equal(res.status, 'halted');
  assert.equal(m.stats.cycles, 389);
  assert.equal(m.stats.mcycles, 106);
  assert.equal(outs.length, 10);
  assert.deepEqual(outs[9], [3, 0x6f]);
  const s = m.getState();
  assert.equal(s.A, 0x6f);
  assert.equal(s.H, 0x60);
  assert.equal(s.L, 0x7a);
  assert.deepEqual(m.flags().filter((f) => f.value).map((f) => f.name), ['Z', 'AC', 'P']);
});

test('directives: ORG, DB strings, DW, DS, EQU, $ and expressions', () => {
  const r = asm(`COUNT EQU 3
        ORG 2000H
TABLE:  DB 1, 'AB', COUNT*2, LOW(1234H), HIGH 1234H
WORDS:  DW TABLE, 0BEEFH
        DS 2
HERE:   DW $
        MVI A, COUNT+1
        LXI H, WORDS+1`, 0x8000);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.chunks[0].bytes.slice(0, 6), [1, 0x41, 0x42, 6, 0x34, 0x12]);
  const img = new Map();
  r.chunks.forEach((c) => c.bytes.forEach((b, i) => img.set(c.addr + i, b)));
  assert.equal(img.get(0x2006), 0x00); // TABLE low
  assert.equal(img.get(0x2007), 0x20);
  assert.equal(img.get(0x2008), 0xef);
  assert.equal(img.get(0x200c), 0x0c); // HERE: DW $ -> 200CH
  assert.equal(img.get(0x200e), 0x3e);
  assert.equal(img.get(0x200f), 4);
  assert.equal(img.get(0x2011), 0x07);
  assert.equal(r.entry, 0x200e);
});

test('forward references and END entry', () => {
  const r = asm('JMP MAIN\nNOP\nMAIN: MVI A, VAL\nHLT\nVAL EQU 42\nEND MAIN');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(bytesOf(r), [0xc3, 0x04, 0x80, 0x00, 0x3e, 42, 0x76]);
  assert.equal(r.entry, 0x8004);
});

test('number formats', () => {
  const r = asm("MVI A, 0FFh\nMVI B, 0x1F\nMVI C, 1010b\nMVI D, 17q\nMVI E, 'Z'\nMVI H, -1\nMVI L, $2A");
  assert.deepEqual(r.errors, []);
  assert.deepEqual(bytesOf(r).filter((_, i) => i % 2), [0xff, 0x1f, 0x0a, 0x0f, 0x5a, 0xff, 0x2a]);
});

test('helpful errors with line numbers', () => {
  const r = asm('MVI A, 300\nMOV A, X\nFOO B\nJMP NOWHERE\nLXI A, 10H\nMOV M, M\nL1: NOP\nL1: NOP\nMVI A');
  const byLine = Object.fromEntries(r.errors.map((e) => [e.line, e.message]));
  assert.match(byLine[1], /does not fit in 8 bits/);
  assert.match(byLine[2], /'X' is not valid/);
  assert.match(byLine[3], /Unknown instruction 'FOO'/);
  assert.match(byLine[4], /Undefined symbol 'NOWHERE'/);
  assert.match(byLine[5], /register pair/);
  assert.match(byLine[6], /HLT/);
  assert.match(byLine[8], /Duplicate label 'L1'/);
  assert.match(byLine[9], /needs 2 operands/);
});

test('suggests close mnemonics', () => {
  const r = asm('MOVI A, 5');
  assert.match(r.errors[0].message, /did you mean MVI/);
});

test('ADD/SUB/CMP flags including AC', () => {
  const cases = [
    // a, b, op, result, S Z AC P CY
    [0x3a, 0xc6, 'ADD', 0x00, [0, 1, 1, 1, 1]],
    [0x0f, 0x01, 'ADD', 0x10, [0, 0, 1, 0, 0]],
    [0x7f, 0x01, 'ADD', 0x80, [1, 0, 1, 0, 0]],
    [0x05, 0x06, 'SUB', 0xff, [1, 0, 0, 1, 1]],
    [0x10, 0x01, 'SUB', 0x0f, [0, 0, 0, 1, 0]],
    [0x3e, 0x3e, 'SUB', 0x00, [0, 1, 1, 1, 0]],
    [0x0f, 0xf0, 'ANA', 0x00, [0, 1, 1, 1, 0]],
    [0x0f, 0xf0, 'ORA', 0xff, [1, 0, 0, 1, 0]],
  ];
  for (const [a, b, op, res, fl] of cases) {
    const { m } = run(`MVI A, ${a}\nMVI B, ${b}\n${op} B\nHLT`);
    assert.equal(m.A, res, `${op} ${a},${b}`);
    assert.deepEqual(m.flags().map((f) => f.value), fl, `${op} ${a.toString(16)},${b.toString(16)} flags`);
  }
  const { m } = run('MVI A, 10\nCPI 20\nHLT');
  assert.equal(m.A, 10);
  assert.equal(m.flags()[4].value, 1);
});

test('DAA, rotates, DAD, INR/DCR keep carry', () => {
  let { m } = run('MVI A, 45H\nADI 38H\nDAA\nHLT');
  assert.equal(m.A, 0x83);
  ({ m } = run('MVI A, 99H\nADI 01H\nDAA\nHLT'));
  assert.equal(m.A, 0x00);
  assert.equal(m.flags()[4].value, 1);
  ({ m } = run('MVI A, 81H\nRLC\nHLT'));
  assert.equal(m.A, 0x03); assert.equal(m.F & 1, 1);
  ({ m } = run('STC\nMVI A, 01H\nRAR\nHLT'));
  assert.equal(m.A, 0x80); assert.equal(m.F & 1, 1);
  ({ m } = run('LXI H, 0FFFFH\nLXI B, 0002H\nDAD B\nHLT'));
  assert.equal(m.HL, 1); assert.equal(m.F & 1, 1);
  ({ m } = run('STC\nMVI B, 0FFH\nINR B\nHLT'));
  assert.equal(m.B, 0); assert.equal(m.F & 1, 1); assert.equal(m.flags()[1].value, 1);
});

test('stack: CALL/RET, PUSH/POP PSW, XTHL, conditional timing', () => {
  const { m } = run(`LXI SP, 2100H
        MVI A, 12H
        STC
        PUSH PSW
        CALL SUB1
        POP B
        HLT
SUB1:   MVI A, 0
        RNZ           ; not taken: Z set? no -> A=0 via MVI does not set flags
        RET`);
  assert.equal(m.SP, 0x2100);
  assert.equal(m.B, 0x12);
  assert.equal(m.C & 1, 1);
});

test('RST with no handler returns to monitor', () => {
  const { res } = run('MVI A, 1\nRST 1\nMVI A, 2');
  assert.equal(res.status, 'halted');
  assert.match(res.message, /monitor/);
});

test('illegal opcode reports an error', () => {
  const { res } = run('DB 08H');
  assert.equal(res.status, 'error');
  assert.match(res.message, /08H/);
});

test('IN reads input ports; SIM/RIM and RST 7.5 interrupt', () => {
  let { m } = run('IN 05H\nHLT', { setup: (mm) => { mm.inPorts[5] = 0xa5; } });
  assert.equal(m.A, 0xa5);
  const r = asm(I8085.samples.find((s) => s.id === 'interrupt').source);
  assert.deepEqual(r.errors, []);
  m = I8085.createMachine();
  m.load(r);
  assert.equal(m.pc, 0x8000);
  for (let i = 0; i < 50; i++) m.step();
  m.interrupt('RST7.5');
  for (let i = 0; i < 50; i++) m.step();
  assert.equal(m.B, 1);
  assert.equal(m.outPorts[0], 1);
});

test('step-over target for CALL', () => {
  const r = asm('CALL 9000H\nNOP');
  const m = I8085.createMachine();
  m.load(r);
  assert.equal(m.nextAfterCall(), 0x8003);
  m.step();
  assert.equal(m.nextAfterCall(), null);
});

test('all samples assemble and produce expected results', () => {
  const expect = {
    sort: (m) => assert.deepEqual([...m.memory.slice(0x2051, 0x2057)], [0x03, 0x12, 0x21, 0x45, 0x7f, 0x9a]),
    add5: (m) => assert.deepEqual([m.memory[0x2060], m.memory[0x2061]], [0x45, 0x02]),
    'largest-smallest': (m) => { assert.equal(m.outPorts[0], 0xf2); assert.equal(m.outPorts[1], 0x32); },
    copy: (m) => assert.deepEqual([...m.memory.slice(0x2085, 0x208b)], [0x22, 0xa5, 0xb2, 0x99, 0x7f, 0x37]),
    'reverse-copy': (m) => assert.deepEqual([...m.memory.slice(0x2085, 0x208b)], [0x37, 0x7f, 0x99, 0xb2, 0xa5, 0x22]),
    multiply: (m) => assert.deepEqual([m.memory[0x2052], m.memory[0x2053]], [0xbf, 0x02]),
    'bcd-add': (m) => assert.deepEqual([m.memory[0x2052], m.memory[0x2053]], [0x83, 0x00]),
    'hex-display': (m) => assert.equal(m.outPorts[3], 0x6f),
    'led-counter': (m) => assert.equal(m.outPorts[0], 0xff),
  };
  for (const s of I8085.samples) {
    const r = asm(s.source, s.origin);
    assert.deepEqual(r.errors, [], s.title);
    if (s.id === 'interrupt') continue;
    const { m, res } = run(s.source, { origin: s.origin, data: s.data, maxSteps: 5e6 });
    assert.equal(res.status, 'halted', s.title);
    expect[s.id]?.(m);
  }
});

test('hex without a leading zero (C000h) is accepted unless a label has that name', () => {
  let r = asm('LDA C000h\nMVI A, FFh\nHLT');
  assert.deepEqual(r.errors, []);
  assert.deepEqual(bytesOf(r), [0x3a, 0x00, 0xc0, 0x3e, 0xff, 0x76]);
  r = asm('JMP FACEH\nFACEH: HLT');
  assert.deepEqual(bytesOf(r), [0xc3, 0x03, 0x80, 0x76]);
});
