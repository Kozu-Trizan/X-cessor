import { test } from 'node:test';
import assert from 'node:assert/strict';
import { I8086 } from '../src/core/i8086/index.js';

function load(src, opts = {}) {
  const r = I8086.assemble(src, opts);
  assert.deepEqual(r.errors, [], 'assembly errors');
  const m = I8086.createMachine();
  let out = '';
  m.onConsole = (t) => { out += t; };
  m.load(r);
  return { m, r, out: () => out };
}

function run(src, { maxSteps = 100000, input, opts } = {}) {
  const ctx = load(src, opts);
  if (input) ctx.m.pushInput(input);
  let res;
  for (let i = 0; i < maxSteps; i++) {
    res = ctx.m.step();
    if (res.status !== 'ok') break;
  }
  return { ...ctx, res, s: ctx.m.getState(), f: flagsOf(ctx.m) };
}

function flagsOf(m) {
  const o = {};
  for (const f of m.flags()) o[f.label] = f.value;
  return o;
}
const pick = (f, keys) => Object.fromEntries([...keys].map((k) => [k, f[k]]));

test('power-on state, load(), flags() order and labels', () => {
  const m = I8086.createMachine();
  const s = m.getState();
  assert.deepEqual(s, { AX: 0, BX: 0, CX: 0, DX: 0, SI: 0, DI: 0, BP: 0, SP: 0, CS: 0, DS: 0, ES: 0, SS: 0, IP: 0, FLAGS: 0xf002 });
  assert.deepEqual(m.flags().map((f) => f.name), ['OF', 'DF', 'IF', 'TF', 'SF', 'ZF', 'AF', 'PF', 'CF']);
  assert.deepEqual(m.flags().map((f) => f.label).join(''), 'ODITSZAPC');
  assert.ok(m.flags().every((f) => typeof f.title === 'string' && f.title));
  assert.equal(m.memory.length, 1 << 20);
  assert.equal(m.outPorts.length, 65536);
  const r = I8086.assemble('NOP', { segment: 0x1234, origin: 0x200 });
  m.load(r);
  const t = m.getState();
  assert.equal(t.CS, 0x1234); assert.equal(t.DS, 0x1234); assert.equal(t.ES, 0x1234); assert.equal(t.SS, 0x1234);
  assert.equal(t.IP, 0x200); assert.equal(t.SP, 0xfffe);
  assert.equal(m.pc, 0x12340 + 0x200);
  assert.equal(m.stackTop(), 0x12340 + 0xfffe);
  assert.equal(m.memory[0x12540], 0x90);
});

test('setRegister (incl. halves), setFlag', () => {
  const m = I8086.createMachine();
  m.setRegister('AX', 0x1234);
  m.setRegister('AH', 0xab);
  m.setRegister('bl', 0xcd);
  m.setRegister('DS', 0x2000);
  m.setRegister('FLAGS', 0);
  assert.equal(m.getState().AX, 0xab34);
  assert.equal(m.getState().BX, 0x00cd);
  assert.equal(m.getState().DS, 0x2000);
  assert.equal(m.getState().FLAGS, 0xf002);
  m.setFlag('CF', 1);
  m.setFlag('ZF', 1);
  assert.equal(m.getState().FLAGS, 0xf043);
  m.setFlag('CF', 0);
  assert.equal(m.getState().FLAGS, 0xf042);
});

test('ADD/ADC flags edge cases', () => {
  let { s, f } = run('MOV AL, 7Fh\nADD AL, 1\nHLT');
  assert.equal(s.AX & 0xff, 0x80);
  assert.deepEqual(pick(f, 'OSZAPC'), { O: 1, S: 1, Z: 0, A: 1, P: 0, C: 0 });
  ({ s, f } = run('MOV AL, 0FFh\nADD AL, 1\nHLT'));
  assert.equal(s.AX & 0xff, 0);
  assert.deepEqual(pick(f, 'OSZAPC'), { O: 0, S: 0, Z: 1, A: 1, P: 1, C: 1 });
  ({ s, f } = run('MOV AX, 0FFFFh\nADD AX, 1\nHLT'));
  assert.equal(s.AX, 0);
  assert.deepEqual(pick(f, 'OSZAPC'), { O: 0, S: 0, Z: 1, A: 1, P: 1, C: 1 });
  ({ s, f } = run('MOV AX, 7FFFh\nADD AX, 1\nHLT'));
  assert.equal(s.AX, 0x8000);
  assert.deepEqual(pick(f, 'OSZAPC'), { O: 1, S: 1, Z: 0, A: 1, P: 1, C: 0 });
  ({ s, f } = run('MOV AL, 80h\nADD AL, 80h\nHLT'));
  assert.deepEqual(pick(f, 'OSZC'), { O: 1, S: 0, Z: 1, C: 1 });
  ({ s, f } = run('STC\nMOV AL, 0FFh\nADC AL, 0\nHLT'));
  assert.equal(s.AX & 0xff, 0);
  assert.deepEqual(pick(f, 'ZC'), { Z: 1, C: 1 });
  ({ s, f } = run('STC\nMOV AX, 1\nADC AX, 1\nHLT'));
  assert.equal(s.AX, 3);
});

test('SUB/SBB/CMP/NEG flags edge cases', () => {
  let { s, f } = run('MOV AL, 80h\nSUB AL, 1\nHLT');
  assert.equal(s.AX & 0xff, 0x7f);
  assert.deepEqual(pick(f, 'OSZAPC'), { O: 1, S: 0, Z: 0, A: 1, P: 0, C: 0 });
  ({ s, f } = run('MOV AL, 0\nSUB AL, 1\nHLT'));
  assert.equal(s.AX & 0xff, 0xff);
  assert.deepEqual(pick(f, 'OSZAPC'), { O: 0, S: 1, Z: 0, A: 1, P: 1, C: 1 });
  ({ s, f } = run('MOV AX, 8000h\nSUB AX, 1\nHLT'));
  assert.equal(s.AX, 0x7fff);
  assert.deepEqual(pick(f, 'OSC'), { O: 1, S: 0, C: 0 });
  ({ s, f } = run('STC\nMOV AL, 0\nSBB AL, 0\nHLT'));
  assert.equal(s.AX & 0xff, 0xff);
  assert.equal(f.C, 1);
  ({ s, f } = run('MOV AX, 5\nMOV BX, 5\nCMP AX, BX\nHLT'));
  assert.equal(s.AX, 5);
  assert.deepEqual(pick(f, 'ZCSO'), { Z: 1, C: 0, S: 0, O: 0 });
  ({ s, f } = run('MOV AX, 3\nCMP AX, 5\nHLT'));
  assert.deepEqual(pick(f, 'ZCS'), { Z: 0, C: 1, S: 1 });
  ({ s, f } = run('MOV AL, 0\nNEG AL\nHLT'));
  assert.deepEqual(pick(f, 'ZC'), { Z: 1, C: 0 });
  ({ s, f } = run('MOV AL, 1\nNEG AL\nHLT'));
  assert.equal(s.AX & 0xff, 0xff);
  assert.deepEqual(pick(f, 'SC'), { S: 1, C: 1 });
  ({ s, f } = run('MOV AL, 80h\nNEG AL\nHLT'));
  assert.equal(s.AX & 0xff, 0x80);
  assert.deepEqual(pick(f, 'OC'), { O: 1, C: 1 });
});

test('INC/DEC preserve CF and set OF on overflow', () => {
  let { s, f } = run('STC\nMOV AL, 0FFh\nINC AL\nHLT');
  assert.equal(s.AX & 0xff, 0);
  assert.deepEqual(pick(f, 'ZCO'), { Z: 1, C: 1, O: 0 });
  ({ s, f } = run('MOV AL, 7Fh\nINC AL\nHLT'));
  assert.deepEqual(pick(f, 'OSC'), { O: 1, S: 1, C: 0 });
  ({ s, f } = run('MOV AL, 80h\nDEC AL\nHLT'));
  assert.equal(s.AX & 0xff, 0x7f);
  assert.equal(f.O, 1);
  ({ s, f } = run('CLC\nMOV CX, 0\nDEC CX\nHLT'));
  assert.equal(s.CX, 0xffff);
  assert.deepEqual(pick(f, 'CS'), { C: 0, S: 1 });
});

test('logic ops clear CF/OF and set parity', () => {
  const { s, f } = run('STC\nMOV AL, 0F0h\nAND AL, 33h\nHLT');
  assert.equal(s.AX & 0xff, 0x30);
  assert.deepEqual(pick(f, 'OCPZS'), { O: 0, C: 0, P: 1, Z: 0, S: 0 });
  const t = run('MOV AX, 1234h\nTEST AX, 0\nHLT');
  assert.equal(t.s.AX, 0x1234);
  assert.equal(t.f.Z, 1);
  const u = run('MOV AL, 0Fh\nNOT AL\nXOR AH, AH\nOR AH, 1\nHLT');
  assert.equal(u.s.AX, 0x01f0);
});

test('MUL/IMUL', () => {
  let { s, f } = run('MOV AL, 80h\nMOV BL, 2\nMUL BL\nHLT');
  assert.equal(s.AX, 0x100);
  assert.deepEqual(pick(f, 'CO'), { C: 1, O: 1 });
  ({ s, f } = run('MOV AL, 2\nMOV BL, 3\nMUL BL\nHLT'));
  assert.equal(s.AX, 6);
  assert.deepEqual(pick(f, 'CO'), { C: 0, O: 0 });
  ({ s, f } = run('MOV AX, 1234h\nMOV BX, 100h\nMUL BX\nHLT'));
  assert.equal(s.AX, 0x3400); assert.equal(s.DX, 0x12);
  assert.equal(f.C, 1);
  ({ s, f } = run('MOV AX, 0FFFFh\nMOV BX, 0FFFFh\nMUL BX\nHLT'));
  assert.equal(s.AX, 0x0001); assert.equal(s.DX, 0xfffe);
  ({ s, f } = run('MOV AL, -2\nMOV BL, 3\nIMUL BL\nHLT'));
  assert.equal(s.AX, 0xfffa);
  assert.deepEqual(pick(f, 'CO'), { C: 0, O: 0 });
  ({ s, f } = run('MOV AL, 40h\nMOV BL, 2\nIMUL BL\nHLT'));
  assert.equal(s.AX, 0x0080);
  assert.deepEqual(pick(f, 'CO'), { C: 1, O: 1 });
  ({ s, f } = run('MOV AX, -1\nMOV BX, -1\nIMUL BX\nHLT'));
  assert.equal(s.AX, 1); assert.equal(s.DX, 0);
  ({ s, f } = run('MOV AX, -300\nMOV BX, 300\nIMUL BX\nHLT'));
  assert.equal(((s.DX << 16) | s.AX) | 0, -90000);
  assert.equal(f.C, 1);
});

test('DIV/IDIV and divide errors', () => {
  let { s, res } = run('MOV AX, 100\nMOV BL, 7\nDIV BL\nHLT');
  assert.equal(s.AX & 0xff, 14); assert.equal(s.AX >> 8, 2);
  ({ s } = run('MOV DX, 1\nMOV AX, 0\nMOV BX, 2\nDIV BX\nHLT'));
  assert.equal(s.AX, 0x8000); assert.equal(s.DX, 0);
  ({ s } = run('MOV AX, -7\nMOV BL, 2\nIDIV BL\nHLT'));
  assert.equal(s.AX, 0xfffd); // AL = -3, AH = -1
  ({ s } = run('MOV AX, -1000\nCWD\nMOV BX, 7\nIDIV BX\nHLT'));
  assert.equal(s.AX, (-142) & 0xffff); assert.equal(s.DX, (-6) & 0xffff);
  // divide by zero with an empty vector 0 -> error, IP left on the DIV
  const c = load('MOV AX, 10\nMOV BL, 0\nDIV BL\nHLT');
  c.m.step(); c.m.step();
  const pc = c.m.pc;
  res = c.m.step();
  assert.equal(res.status, 'error');
  assert.equal(res.message, 'Divide error');
  assert.equal(c.m.pc, pc);
  assert.equal(c.m.getState().AX, 10);
  // quotient overflow
  ({ res } = run('MOV AX, 1000h\nMOV BL, 1\nDIV BL\nHLT'));
  assert.equal(res.status, 'error');
  ({ res } = run('MOV AX, -256\nMOV BL, 2\nIDIV BL\nHLT'));
  assert.equal(res.status, 'error'); // -128 is out of range on the 8086
  ({ res } = run('MOV AL, 5\nAAM 0\nHLT'));
  assert.equal(res.status, 'error');
});

test('divide error with a program-installed INT 0 handler', () => {
  const { s, res } = run(`        XOR AX, AX
        MOV ES, AX
        MOV WORD PTR ES:[0], OFFSET handler
        MOV ES:[2], CS
        MOV AX, 10
        MOV BL, 0
        DIV BL
        HLT            ; the 8086 returns to the instruction after DIV
handler: MOV CX, 1234h
        IRET`);
  assert.equal(res.status, 'halted');
  assert.equal(s.CX, 0x1234);
  assert.equal(s.SP, 0xfffe);
});

test('shifts and rotates incl. OF for count 1', () => {
  const sh = (ins, al, pre = '') => run(`${pre}\nMOV AL, ${al}\n${ins}\nHLT`);
  let t = sh('SHL AL, 1', '81h');
  assert.equal(t.s.AX & 0xff, 0x02); assert.deepEqual(pick(t.f, 'CO'), { C: 1, O: 1 });
  t = sh('SHL AL, 1', '40h');
  assert.equal(t.s.AX & 0xff, 0x80); assert.deepEqual(pick(t.f, 'COS'), { C: 0, O: 1, S: 1 });
  t = sh('SHR AL, 1', '81h');
  assert.equal(t.s.AX & 0xff, 0x40); assert.deepEqual(pick(t.f, 'CO'), { C: 1, O: 1 });
  t = sh('SAR AL, 1', '81h');
  assert.equal(t.s.AX & 0xff, 0xc0); assert.deepEqual(pick(t.f, 'COS'), { C: 1, O: 0, S: 1 });
  t = sh('ROL AL, 1', '81h');
  assert.equal(t.s.AX & 0xff, 0x03); assert.deepEqual(pick(t.f, 'CO'), { C: 1, O: 1 });
  t = sh('ROR AL, 1', '81h');
  assert.equal(t.s.AX & 0xff, 0xc0); assert.deepEqual(pick(t.f, 'CO'), { C: 1, O: 0 });
  t = sh('RCL AL, 1', '81h', 'CLC');
  assert.equal(t.s.AX & 0xff, 0x02); assert.deepEqual(pick(t.f, 'CO'), { C: 1, O: 1 });
  t = sh('RCR AL, 1', '01h', 'STC');
  assert.equal(t.s.AX & 0xff, 0x80); assert.deepEqual(pick(t.f, 'CO'), { C: 1, O: 1 });
  t = run('MOV AX, 1234h\nMOV CL, 4\nSHL AX, CL\nHLT');
  assert.equal(t.s.AX, 0x2340); assert.equal(t.f.C, 1);
  t = run('MOV AX, 8001h\nMOV CL, 4\nROR AX, CL\nHLT');
  assert.equal(t.s.AX, 0x1800); assert.equal(t.f.C, 0);
  t = run('MOV AX, 0F000h\nMOV CL, 8\nSAR AX, CL\nHLT');
  assert.equal(t.s.AX, 0xfff0);
  t = run('STC\nMOV AL, 0\nMOV CL, 9\nRCL AL, CL\nHLT');
  assert.equal(t.s.AX & 0xff, 0); assert.equal(t.f.C, 1); // 9-bit rotate: full circle
  t = run('MOV AL, 55h\nMOV CL, 0\nSTC\nSHL AL, CL\nHLT');
  assert.equal(t.s.AX & 0xff, 0x55); assert.equal(t.f.C, 1); // count 0: flags unchanged
});

test('DAA/DAS/AAA/AAS/AAM/AAD', () => {
  let t = run('MOV AL, 47h\nADD AL, 38h\nDAA\nHLT');
  assert.equal(t.s.AX & 0xff, 0x85); assert.deepEqual(pick(t.f, 'CA'), { C: 0, A: 1 });
  t = run('MOV AL, 99h\nADD AL, 1\nDAA\nHLT');
  assert.equal(t.s.AX & 0xff, 0x00); assert.deepEqual(pick(t.f, 'CZ'), { C: 1, Z: 1 });
  t = run('MOV AL, 47h\nSUB AL, 38h\nDAS\nHLT');
  assert.equal(t.s.AX & 0xff, 0x09); assert.equal(t.f.C, 0);
  t = run('MOV AL, 10h\nSUB AL, 20h\nDAS\nHLT');
  assert.equal(t.s.AX & 0xff, 0x90); assert.equal(t.f.C, 1);
  t = run("MOV AX, 0\nMOV AL, '9'\nADD AL, '5'\nAAA\nHLT");
  assert.equal(t.s.AX, 0x0104); assert.deepEqual(pick(t.f, 'CA'), { C: 1, A: 1 });
  t = run("MOV AX, 0\nMOV AL, '3'\nSUB AL, '5'\nAAS\nHLT");
  assert.equal(t.s.AX, 0xff08); assert.equal(t.f.C, 1);
  t = run("MOV AX, 0\nMOV AL, '4'\nADD AL, '3'\nAAA\nHLT");
  assert.equal(t.s.AX, 0x0007); assert.equal(t.f.C, 0);
  t = run('MOV AL, 7\nMOV BL, 9\nMUL BL\nAAM\nHLT');
  assert.equal(t.s.AX, 0x0603);
  t = run('MOV AX, 0605h\nAAD\nHLT');
  assert.equal(t.s.AX, 0x0041);
  t = run('MOV AX, 0FFh\nAAM 16\nHLT');
  assert.equal(t.s.AX, 0x0f0f);
});

test('CBW/CWD, XCHG, XLAT, LEA, LDS/LES, LAHF/SAHF', () => {
  let t = run('MOV AL, 80h\nCBW\nCWD\nHLT');
  assert.equal(t.s.AX, 0xff80); assert.equal(t.s.DX, 0xffff);
  t = run(`ORG 100h
JMP start
tbl DB '0123456789ABCDEF'
fp  DW 1234h, 5678h
start: LEA BX, tbl
MOV AL, 0Ch
XLAT
MOV DX, 1
XCHG DX, AX
LDS SI, DWORD PTR fp
HLT`);
  assert.equal(t.s.DX & 0xff, 0x43); // 'C'
  assert.equal(t.s.AX, 1);
  assert.equal(t.s.SI, 0x1234); assert.equal(t.s.DS, 0x5678);
  t = run('MOV AH, 0D5h\nSAHF\nMOV AH, 0\nLAHF\nHLT');
  assert.equal(t.s.AX >> 8, 0xd7);
  assert.deepEqual(pick(t.f, 'SZAPC'), { S: 1, Z: 1, A: 1, P: 1, C: 1 });
  t = run('MOV BX, 10h\nMOV SI, 3\nLEA AX, [BX+SI+7]\nHLT');
  assert.equal(t.s.AX, 0x1a);
});

test('BP-based addressing defaults to SS, overrides honoured', () => {
  const { m } = load(`MOV AX, 2000h
MOV SS, AX
MOV AX, 3000h
MOV DS, AX
MOV BP, 10h
MOV BYTE PTR [BP], 11h
MOV BYTE PTR [BP+SI], 22h
MOV BYTE PTR DS:[BP+1], 33h
MOV BX, 10h
MOV BYTE PTR [BX+2], 44h
MOV BYTE PTR SS:[BX+3], 55h
HLT`);
  for (let i = 0; i < 20 && m.step().status === 'ok';);
  assert.equal(m.memory[0x20010], 0x22); // [BP] then [BP+SI] (SI=0) both in SS
  assert.equal(m.memory[0x30011], 0x33);
  assert.equal(m.memory[0x30012], 0x44);
  assert.equal(m.memory[0x20013], 0x55);
});

test('string ops: REP MOVSB forward/backward, REPE CMPSB, REPNE SCASB, STOSW, LODSB', () => {
  let t = run(`ORG 100h
JMP start
src DB 'HELLO'
dst DB 5 DUP(0)
start: CLD
LEA SI, src
LEA DI, dst
MOV CX, 5
REP MOVSB
HLT`);
  const base = 0x7000;
  assert.equal(String.fromCharCode(...t.m.memory.slice(base + 0x107, base + 0x10c)), 'HELLO');
  assert.equal(t.s.CX, 0); assert.equal(t.s.SI, 0x107); assert.equal(t.s.DI, 0x10c);

  t = run(`ORG 100h
JMP start
src DB 'ABCDE'
dst DB 5 DUP(0)
start: STD
LEA SI, src+4
LEA DI, dst+4
MOV CX, 5
REP MOVSB
HLT`);
  assert.equal(String.fromCharCode(...t.m.memory.slice(base + 0x107, base + 0x10c)), 'ABCDE');
  assert.equal(t.s.SI, 0x101); assert.equal(t.f.D, 1);

  t = run(`ORG 100h
JMP start
a DB 'ABCDE'
b DB 'ABXDE'
start: CLD
LEA SI, a
LEA DI, b
MOV CX, 5
REPE CMPSB
HLT`);
  assert.equal(t.s.CX, 2); assert.equal(t.f.Z, 0); assert.equal(t.s.SI, 0x105);

  t = run(`ORG 100h
JMP start
s DB 'ABCDE'
start: CLD
LEA DI, s
MOV AL, 'D'
MOV CX, 5
REPNE SCASB
HLT`);
  assert.equal(t.s.CX, 1); assert.equal(t.f.Z, 1); assert.equal(t.s.DI, 0x106);

  t = run(`ORG 100h
JMP start
buf DW 4 DUP(0)
start: LEA DI, buf
MOV AX, 0BEEFh
MOV CX, 4
REP STOSW
LEA SI, buf
LODSB
HLT`);
  assert.deepEqual([...t.m.memory.slice(base + 0x102, base + 0x10a)], [0xef, 0xbe, 0xef, 0xbe, 0xef, 0xbe, 0xef, 0xbe]);
  assert.equal(t.s.AX, 0xbeef);
  assert.equal(t.s.SI, 0x103);

  // REP with CX = 0 does nothing
  t = run('MOV CX, 0\nMOV DI, 200h\nMOV AL, 1\nREP STOSB\nHLT');
  assert.equal(t.s.DI, 0x200);
  // segment override on the source
  t = run(`MOV AX, 3000h
MOV ES, AX
MOV SI, 0
MOV DI, 0
MOV CX, 2
REP CS: MOVSB
HLT`);
  assert.deepEqual([...t.m.memory.slice(0x30000, 0x30002)], [0xcd, 0x20]); // CS:0000 = INT 20h stub
});

test('REP executes one iteration per step and costs 9 + n*per-iteration', () => {
  const { m } = load('MOV CX, 3\nREP MOVSB\nHLT');
  m.step();
  const before = m.stats.cycles;
  const repPc = m.pc;
  assert.equal(m.nextAfterCall(), repPc + 2);
  let steps = 0;
  while (m.pc === repPc || steps === 0) { m.step(); steps++; if (steps > 10) break; }
  assert.equal(steps, 3);
  assert.equal(m.stats.cycles - before, 9 + 3 * 17);
});

test('CALL/RET near, far, indirect; RET n', () => {
  const t = run(`ORG 100h
JMP start
nptr DW sub1
fptr DD fsub
start: CALL sub1
CALL FAR PTR fsub
MOV BX, OFFSET sub2
CALL BX
CALL WORD PTR nptr
CALL DWORD PTR fptr
CALL 0700h:fsub2
PUSH AX
CALL popper
HLT
sub1: INC AX
RET
sub2: ADD AX, 10h
RET
fsub: ADD AX, 100h
RETF
fsub2: ADD AX, 1000h
RETF
popper: RET 2`);
  assert.equal(t.res.status, 'halted');
  assert.equal(t.s.AX, 0x1212);
  assert.equal(t.s.SP, 0xfffe);
});

test('JMP indirect and far; Jcc taken/not taken; LOOPs; JCXZ', () => {
  let t = run(`ORG 100h
MOV BX, OFFSET there
JMP BX
HLT
there: MOV CX, 5
XOR AX, AX
again: ADD AX, CX
LOOP again
JCXZ ok1
HLT
ok1: MOV CX, 10
MOV DX, 0
l2: INC DX
CMP DX, 3
LOOPNE l2
HLT`);
  assert.equal(t.s.AX, 15);
  assert.equal(t.s.DX, 3); assert.equal(t.s.CX, 7);
  t = run(`MOV CX, 5
MOV SI, 0
l: INC SI
CMP SI, 100
LOOPE l
HLT`);
  assert.equal(t.s.SI, 1); assert.equal(t.s.CX, 4);
  // signed vs unsigned conditions
  t = run(`MOV AX, -1
CMP AX, 1
JL less
HLT
less: MOV BX, 1
CMP AX, 1
JA above
HLT
above: MOV CX, 1
HLT`);
  assert.equal(t.s.BX, 1); assert.equal(t.s.CX, 1);
});

test('PUSH/POP/PUSHF/POPF, PUSH SP, segment registers', () => {
  let t = run('MOV AX, 1234h\nPUSH AX\nPOP BX\nHLT');
  assert.equal(t.s.BX, 0x1234); assert.equal(t.s.SP, 0xfffe);
  t = run('STC\nSTD\nPUSHF\nCLC\nCLD\nPOPF\nHLT');
  assert.deepEqual(pick(t.f, 'CD'), { C: 1, D: 1 });
  t = run('PUSH SP\nPOP AX\nHLT');
  assert.equal(t.s.AX, 0xfffc); // 8086 pushes the decremented SP
  t = run('PUSH CS\nPOP ES\nMOV AX, 0\nPUSH AX\nPOPF\nPUSHF\nPOP BX\nHLT');
  assert.equal(t.s.ES, 0x0700);
  assert.equal(t.s.BX, 0xf002);
  t = run('ORG 100h\nJMP s\nv DW 0ABCDh\ns: PUSH v\nPOP WORD PTR [v+2]\nMOV AX, [v+2]\nHLT');
  assert.equal(t.s.AX, 0xabcd);
});

test('INT/IRET through a program-installed vector', () => {
  const { m } = load(`        XOR AX, AX
        MOV ES, AX
        MOV WORD PTR ES:[60h*4], OFFSET isr
        MOV ES:[60h*4+2], CS
        STI
        INT 60h
        HLT
isr:    MOV DX, 0BEEFh
        IRET`);
  for (let i = 0; i < 5; i++) m.step();
  const sp = m.getState().SP;
  assert.equal(m.nextAfterCall(), m.pc + 2);
  const r = m.step(); // INT 60h
  assert.equal(r.status, 'ok');
  assert.equal(r.cycles, 51);
  const st = m.getState();
  assert.equal(st.SP, sp - 6);
  assert.equal(m.flags().find((f) => f.name === 'IF').value, 0);
  assert.equal(st.CS, 0x0700);
  m.step(); m.step(); // MOV DX / IRET
  assert.equal(m.flags().find((f) => f.name === 'IF').value, 1);
  assert.equal(m.getState().SP, sp);
  assert.equal(m.step().status, 'halted');
  assert.equal(m.getState().DX, 0xbeef);
});

test('HLE INT 21h output services: 02h, 09h, 06h, exit code', () => {
  const t = run(`.MODEL SMALL
.DATA
m DB 'Hi $there'
.CODE
MOV AX, @DATA
MOV DS, AX
MOV AH, 2
MOV DL, 'A'
INT 21h
MOV AH, 9
LEA DX, m
INT 21h
MOV AH, 6
MOV DL, '!'
INT 21h
MOV AX, 4C05h
INT 21h
NOP`);
  assert.equal(t.out(), 'AHi !');
  assert.equal(t.res.status, 'halted');
  assert.equal(t.res.message, 'Program exited with code 5');
  assert.equal(t.m.halted, true);
  assert.equal(t.m.step().status, 'halted');
  assert.equal(t.m.consoleText, 'AHi !');
});

test("HLE input: INT 21h/01h waits with status 'input' and does not advance", () => {
  const { m, out } = load('MOV AH, 1\nINT 21h\nMOV BL, AL\nMOV AH, 8\nINT 21h\nHLT');
  m.step();
  const pc = m.pc;
  let r = m.step();
  assert.equal(r.status, 'input');
  assert.equal(m.pc, pc);
  assert.equal(m.getState().AX >> 8, 1);
  m.pushInput(0x61);
  r = m.step();
  assert.equal(r.status, 'ok');
  assert.equal(m.getState().AX & 0xff, 0x61);
  assert.equal(out(), 'a');
  m.step(); m.step();
  assert.equal(m.step().status, 'input');
  m.pushInput('z');
  assert.equal(m.step().status, 'ok');
  assert.equal(m.getState().AX & 0xff, 0x7a);
  assert.equal(out(), 'a'); // 08h does not echo
});

test('HLE INT 21h/0Ah buffered line input and 06h input check, INT 16h', () => {
  const { m, out } = load(`ORG 100h
JMP s
buf DB 6, 0, 8 DUP(0)
s: MOV AH, 0Ah
LEA DX, buf
INT 21h
MOV AH, 6
MOV DL, 0FFh
INT 21h
MOV BL, AL
MOV AH, 1
INT 16h
MOV AH, 0
INT 16h
HLT`);
  m.step(); m.step(); m.step();
  m.pushInput('abc');
  assert.equal(m.step().status, 'input'); // no Enter yet
  m.pushInput('d\b');
  m.pushInput('efgh\r');
  assert.equal(m.step().status, 'ok');
  const b = 0x7000 + 0x102;
  // max 6 -> at most 5 chars: abc + (d erased) + ef ; g,h dropped
  assert.deepEqual([...m.memory.slice(b, b + 8)], [6, 5, 0x61, 0x62, 0x63, 0x65, 0x66, 0x0d]);
  assert.equal(out(), 'abcd\b \bef\r');
  m.step(); m.step();
  assert.equal(m.step().status, 'ok'); // 06h with no input
  assert.equal(m.flags().find((f) => f.name === 'ZF').value, 1);
  m.step(); m.step();
  assert.equal(m.step().status, 'ok'); // INT 16h/01 no key
  assert.equal(m.flags().find((f) => f.name === 'ZF').value, 1);
  m.step();
  assert.equal(m.step().status, 'input'); // INT 16h/00 waits
  m.pushInput('K');
  m.step(); // AH=1 check? no: we are at INT 16h/00
  assert.equal(m.getState().AX, 0x4b);
  assert.equal(m.step().status, 'halted');
});

test('INT 20h, INT 3 breakpoint, HLT, unhandled vectors are no-ops, INT 10h teletype', () => {
  let t = run('INT 20h\nNOP');
  assert.equal(t.res.status, 'halted');
  const { m, out } = load('MOV AH, 0Eh\nMOV AL, 41h\nINT 10h\nINT 3\nINT 77h\nINT 21h\nHLT');
  m.setRegister('AH', 0x0e);
  m.step(); m.step(); m.step();
  assert.equal(out(), 'A');
  const pc = m.pc;
  const r = m.step();
  assert.equal(r.status, 'breakpoint');
  assert.equal(m.pc, pc + 1);
  assert.equal(m.step().status, 'ok'); // INT 77h: empty vector -> no-op
  assert.equal(m.step().status, 'ok'); // INT 21h AH=0Eh (unhandled) -> no-op
  assert.equal(m.step().status, 'halted');
  assert.equal(m.step().status, 'halted');
  // final RET returns to CS:0000 = INT 20h (DOS-like environment set up by load)
  t = run('ORG 100h\nMOV AX, 1\nRET');
  assert.equal(t.res.status, 'halted');
});

test('illegal opcodes stop with an error and leave PC unchanged', () => {
  for (const op of [0x0f, 0x60, 0x6f, 0xc0, 0xc8, 0xd6, 0xd8, 0xf1]) {
    const m = I8086.createMachine();
    m.load({ chunks: [{ addr: 0x7100, bytes: [op, 0, 0, 0] }], segment: 0x0700, entryIP: 0x100, entry: 0x7100 });
    const r = m.step();
    assert.equal(r.status, 'error', op.toString(16));
    assert.equal(r.message, `Illegal opcode ${op.toString(16).toUpperCase().padStart(2, '0')}h at 0700:0100`);
    assert.equal(m.pc, 0x7100);
  }
  const m = I8086.createMachine();
  m.load({ chunks: [{ addr: 0x7100, bytes: [0xfe, 0x38] }], segment: 0x0700, entryIP: 0x100 });
  assert.equal(m.step().status, 'error'); // FE /7
});

test('OUT calls onOut and stores bytes; IN reads inPorts', () => {
  const { m } = load('MOV AL, 5Ah\nOUT 10h, AL\nMOV DX, 300h\nMOV AX, 1234h\nOUT DX, AX\nIN AL, 20h\nMOV DX, 21h\nIN AX, DX\nHLT');
  const outs = [];
  m.onOut = (p, v, w) => outs.push([p, v, w]);
  m.inPorts[0x20] = 0x77;
  m.inPorts[0x21] = 0x11;
  m.inPorts[0x22] = 0x22;
  for (let i = 0; i < 6; i++) m.step();
  assert.deepEqual(outs, [[0x10, 0x5a, 8], [0x300, 0x1234, 16]]);
  assert.equal(m.outPorts[0x10], 0x5a);
  assert.equal(m.outPorts[0x300], 0x34);
  assert.equal(m.outPorts[0x301], 0x12);
  assert.equal(m.getState().AX & 0xff, 0x77);
  m.step(); m.step();
  assert.equal(m.getState().AX, 0x2211);
  m.reset();
  assert.equal(m.outPorts[0x10], 0);
});

test('nextAfterCall for CALL, INT, LOOP, REP; null otherwise', () => {
  const { m } = load('ORG 100h\nCALL s\nINT 21h\nl: LOOP l\nREP STOSB\nMOV AX, BX\ns: RET');
  const at = (ip) => { m.setRegister('IP', ip); return m.nextAfterCall(); };
  assert.equal(at(0x100), 0x7103);
  assert.equal(at(0x103), 0x7105);
  assert.equal(at(0x105), 0x7107);
  assert.equal(at(0x107), 0x7109);
  assert.equal(at(0x109), null);
  assert.equal(at(0x10b), null);
});

test('cycle counts (Intel 8086 tables incl. EA clocks)', () => {
  const cyc = (src, setup) => {
    const { m } = load(src);
    if (setup) setup(m);
    return m.step().cycles;
  };
  assert.equal(cyc('MOV AX, BX'), 2);
  assert.equal(cyc('MOV AX, 5'), 4);
  assert.equal(cyc('MOV AX, [BX]'), 13);
  assert.equal(cyc('MOV AX, [BX+SI+4]'), 19);
  assert.equal(cyc('MOV AX, [BP+SI]'), 16);
  assert.equal(cyc('MOV AX, ES:[BX]'), 15);
  assert.equal(cyc('MOV AX, [1234h]'), 10);
  assert.equal(cyc('MOV BX, [1234h]'), 14);
  assert.equal(cyc('MOV [BX+2], AX'), 18);
  assert.equal(cyc('ADD [BX], AX'), 21);
  assert.equal(cyc('ADD AX, BX'), 3);
  assert.equal(cyc('CMP WORD PTR [BX], 5'), 15);
  assert.equal(cyc('INC AX'), 2);
  assert.equal(cyc('INC AL'), 3);
  assert.equal(cyc('PUSH AX'), 11);
  assert.equal(cyc('POP AX'), 8);
  assert.equal(cyc('MUL BL'), 70);
  assert.equal(cyc('SHL AX, 1'), 2);
  assert.equal(cyc('MOV CL, 3\nSHL AX, CL') && (() => { const { m } = load('MOV CL, 3\nSHL AX, CL'); m.step(); return m.step().cycles; })(), 20);
  assert.equal(cyc('L: JZ L', (m) => m.setFlag('ZF', 1)), 16);
  assert.equal(cyc('L: JZ L'), 4);
  assert.equal(cyc('L: LOOP L', (m) => m.setRegister('CX', 2)), 17);
  assert.equal(cyc('L: LOOP L', (m) => m.setRegister('CX', 1)), 5);
  assert.equal(cyc('CALL L\nL: NOP'), 19);
  assert.equal(cyc('RET'), 8);
  assert.equal(cyc('NOP'), 3);
  assert.equal(cyc('HLT'), 2);
  const { m } = load('MOV AX, BX\nMOV AX, [BX]\nHLT');
  m.step(); m.step(); m.step();
  assert.deepEqual(m.stats, { cycles: 17, instructions: 3 });
});

test('trap flag single-steps through an installed INT 1 handler', () => {
  const t = run(`XOR AX, AX
MOV ES, AX
MOV WORD PTR ES:[4], OFFSET tf
MOV ES:[6], CS
PUSHF
POP AX
OR AX, 100h
PUSH AX
POPF            ; TF on
NOP
NOP
PUSHF
POP AX
AND AX, 0FEFFh
PUSH AX
POPF
HLT
tf: INC BX
IRET`);
  assert.equal(t.res.status, 'halted');
  assert.ok(t.s.BX >= 7, `trap count ${t.s.BX}`);
});
