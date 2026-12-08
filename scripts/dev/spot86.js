import { I8086 } from '../../src/core/i8086/index.js';
const cases = [
  ['MOV AX, [BX+SI+4]', '8B 40 04'], ['MOV BYTE PTR [0010h], 5', 'C6 06 10 00 05'], ['ADD BX, 5', '83 C3 05'],
  ['MOV [BP], AL', '88 46 00'], ['XCHG AX, BX', '93'], ['IN AL, DX', 'EC'], ['OUT 80h, AL', 'E6 80'], ['SHL AX, CL', 'D3 E0'],
  ['MOV ES:[DI], AL', '26 88 05'], ['LEA SI, [BX+DI+100h]', '8D B1 00 01'], ['PUSH CS', '0E'], ['INT 21h', 'CD 21'],
  ['MUL BYTE PTR [SI]', 'F6 24'], ['REP MOVSB', 'F3 A4'], ['TEST AL, 1', 'A8 01'], ['MOV CL, \'a\'', 'B1 61'],
  ['ADD AX, 1234h', '05 34 12'], ['SUB WORD PTR [BX], 300h', '81 2F 00 03'], ['CMP AL, 0FFh', '3C FF'], ['MOV DS, AX', '8E D8'],
  ['MOV AX, CS', '8C C8'], ['POP DX', '5A'], ['INC BYTE PTR [DI]', 'FE 05'], ['DEC CX', '49'], ['NEG AX', 'F7 D8'],
  ['IMUL CX', 'F7 E9'], ['IDIV BL', 'F6 FB'], ['ROR BYTE PTR [BX+2], 1', 'D0 4F 02'], ['XLAT', 'D7'], ['LDS SI, [BX]', 'C5 37'],
  ['MOV AL, [1234h]', 'A0 34 12'], ['MOV [1234h], AX', 'A3 34 12'], ['AND DL, 0Fh', '80 E2 0F'], ['CWD', '99'], ['RET 4', 'C2 04 00'],
  ['CALL 1234h:5678h', '9A 78 56 34 12'], ['JMP WORD PTR [BX]', 'FF 27'], ['MOV AX, [BP+DI-2]', '8B 43 FE'],
];
let bad = 0;
for (const [src, want] of cases) {
  const r = I8086.assemble(`ORG 100h\n${src}`, { origin: 0x100, segment: 0 });
  const got = r.chunks.flatMap((c) => c.bytes).map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  if (r.errors.length || got !== want) { bad++; console.log(`✗ ${src.padEnd(28)} want ${want}  got ${got} ${r.errors.map((e) => e.message).join(';')}`); }
}
// CPU behaviour
const run = (src, steps = 1000) => {
  const r = I8086.assemble(`ORG 100h\n${src}\nHLT`, { origin: 0x100, segment: 0x700 });
  if (r.errors.length) throw new Error(r.errors[0].message);
  const m = I8086.createMachine(); m.load(r);
  let s; for (let i = 0; i < steps; i++) { s = m.step(); if (s.status !== 'ok') break; }
  return { m, s, st: m.getState(), f: Object.fromEntries(m.flags().map((x) => [x.label, x.value])) };
};
const expect = (name, cond, info) => { if (!cond) { bad++; console.log(`✗ ${name}`, info ?? ''); } };
let t = run('MOV AL, 7Fh\nADD AL, 1'); expect('7F+1 OF SF AF', t.f.O === 1 && t.f.S === 1 && t.f.A === 1 && t.f.C === 0 && (t.st.AX & 0xff) === 0x80, t.f);
t = run('MOV AX, 0FFFFh\nADD AX, 1'); expect('FFFF+1 CF ZF', t.f.C === 1 && t.f.Z === 1 && t.f.O === 0, t.f);
t = run('MOV AL, 80h\nSUB AL, 1'); expect('80-1 OF', t.f.O === 1 && (t.st.AX & 0xff) === 0x7f, t.f);
t = run('MOV AX, 0\nNEG AX'); expect('NEG 0 CF=0', t.f.C === 0 && t.f.Z === 1, t.f);
t = run('MOV AL, 5\nNEG AL'); expect('NEG 5', (t.st.AX & 0xff) === 0xfb && t.f.C === 1, t.f);
t = run('MOV AX, 1000\nMOV BL, 7\nDIV BL'); expect('DIV 1000/7', t.st.AX === ((1000 % 7) << 8 | 142), t.st.AX.toString(16));
t = run('MOV AX, -1000\nCWD\nMOV BX, 7\nIDIV BX'); expect('IDIV -1000/7', t.st.AX === ((-142) & 0xffff) && t.st.DX === ((-6) & 0xffff), [t.st.AX, t.st.DX]);
t = run('MOV AX, 300\nMOV BL, 0\nDIV BL'); expect('divide by zero -> error', t.s.status === 'error', t.s);
t = run('MOV AL, 15h\nADD AL, 27h\nDAA'); expect('DAA 15+27=42', (t.st.AX & 0xff) === 0x42, t.st.AX.toString(16));
t = run('MOV AX, 0FFh\nMOV BX, 0FFh\nIMUL BL'); expect('IMUL -1*-1 = 1', t.st.AX === 1 && t.f.C === 0, t.st.AX);
t = run('MOV AL, 0B4h\nMOV BL, 2\nMUL BL'); expect('MUL B4*2', t.st.AX === 0x168 && t.f.C === 1, t.st.AX);
t = run('MOV AX, 8000h\nSHL AX, 1'); expect('SHL 8000 OF CF', t.st.AX === 0 && t.f.C === 1 && t.f.O === 1, t.f);
t = run('MOV AL, 81h\nSAR AL, 1'); expect('SAR 81 -> C0', (t.st.AX & 0xff) === 0xc0 && t.f.C === 1, t.st.AX);
t = run('STC\nMOV AL, 1\nRCR AL, 1'); expect('RCR', (t.st.AX & 0xff) === 0x80 && t.f.C === 1, t.st.AX);
t = run('MOV AX, 1234h\nPUSH AX\nPOP BX'); expect('PUSH/POP', t.st.BX === 0x1234 && t.st.SP === 0xfffe);
t = run('MOV CX, 3\nMOV AX, 0\nL: ADD AX, 2\nLOOP L'); expect('LOOP', t.st.AX === 6 && t.st.CX === 0, t.st);
t = run('MOV AH, 9\nAAD'); expect('AAD', (t.st.AX) === 90, t.st.AX);
t = run('MOV AL, 7Bh\nAAM'); expect('AAM 123', t.st.AX === 0x0c03, t.st.AX.toString(16));
t = run('JMP X\nDB 0FFh\nX: MOV AX, 1'); expect('JMP over data', t.st.AX === 1);
console.log(bad ? `${bad} problem(s)` : 'all spot checks OK');
