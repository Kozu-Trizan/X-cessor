import { test } from 'node:test';
import assert from 'node:assert/strict';
import { I8086 } from '../src/core/i8086/index.js';

const bytesOf = (r) => r.chunks.flatMap((c) => c.bytes);
const BASE = 0x7000; // segment 0700h

function memReader(bytes, at = BASE + 0x100) {
  return (a) => (a >= at && a < at + bytes.length ? bytes[a - at] : 0);
}
function dis(bytes, count = 1) {
  return I8086.disassemble(memReader(bytes), BASE + 0x100, count, 0x0700);
}

test('module metadata and formatAddress', () => {
  assert.equal(I8086.id, '8086');
  assert.equal(I8086.title, 'Intel 8086');
  assert.equal(I8086.addressSpace, 1 << 20);
  assert.equal(I8086.portSpace, 65536);
  assert.equal(I8086.defaultOrigin, 0x0100);
  assert.equal(I8086.defaultSegment, 0x0700);
  I8086.assemble('NOP');
  assert.equal(I8086.formatAddress(0x7100), '0700:0100');
  assert.equal(I8086.formatAddress(0x00412), '0041:0002');
});

test('disassembly text format', () => {
  const t = (bytes) => dis(bytes)[0].text;
  assert.equal(t([0x8b, 0x40, 0x04]), 'MOV AX, [BX+SI+04h]');
  assert.equal(t([0xc6, 0x06, 0x10, 0x00, 0x05]), 'MOV BYTE PTR [0010h], 05h');
  assert.equal(t([0x75, 0x0e]), 'JNZ 0110h');
  assert.equal(t([0x8b, 0x46, 0xfe]), 'MOV AX, [BP-02h]');
  assert.equal(t([0x8b, 0x46, 0x00]), 'MOV AX, [BP]');
  assert.equal(t([0x26, 0x8b, 0x05]), 'MOV AX, ES:[DI]');
  assert.equal(t([0x2e, 0xa0, 0x34, 0x12]), 'MOV AL, CS:[1234h]');
  assert.equal(t([0x81, 0xc3, 0xff, 0x00]), 'ADD BX, 00FFh');
  assert.equal(t([0x83, 0xc3, 0xff]), 'ADD BX, 0FFFFh');
  assert.equal(t([0xb0, 0xff]), 'MOV AL, 0FFh');
  assert.equal(t([0xcd, 0x21]), 'INT 21h');
  assert.equal(t([0xcc]), 'INT 3');
  assert.equal(t([0xf3, 0xa4]), 'REP MOVSB');
  assert.equal(t([0xf3, 0xa6]), 'REPE CMPSB');
  assert.equal(t([0xf2, 0xae]), 'REPNE SCASB');
  assert.equal(t([0x2e, 0xa4]), 'CS: MOVSB');
  assert.equal(t([0xf0, 0xff, 0x07]), 'LOCK INC WORD PTR [BX]');
  assert.equal(t([0xea, 0x00, 0x01, 0x00, 0x07]), 'JMP 0700h:0100h');
  assert.equal(t([0xff, 0x1f]), 'CALL DWORD PTR [BX]');
  assert.equal(t([0xff, 0xd3]), 'CALL BX');
  assert.equal(t([0xd1, 0xe0]), 'SHL AX, 1');
  assert.equal(t([0xd2, 0xe8]), 'SHR AL, CL');
  assert.equal(t([0xd4, 0x0a]), 'AAM');
  assert.equal(t([0xe8, 0xfd, 0xff]), 'CALL 0100h');
  assert.equal(t([0xe9, 0x00, 0x00]), 'JMP NEAR PTR 0103h');
  assert.equal(t([0xe9, 0x00, 0x10]), 'JMP 1103h');
  assert.equal(t([0xeb, 0xfe]), 'JMP 0100h');
  assert.equal(t([0xe2, 0xfe]), 'LOOP 0100h');
  assert.equal(t([0x8c, 0x1f]), 'MOV [BX], DS');
  assert.equal(t([0xe6, 0x00]), 'OUT 00h, AL');
});

test('unknown opcodes become DB with len 1', () => {
  for (const op of [0x0f, 0x60, 0x6f, 0xc0, 0xc1, 0xc8, 0xc9, 0xd6, 0xd8, 0xdf, 0xf1]) {
    const [d] = dis([op, 0, 0]);
    assert.equal(d.len, 1);
    assert.equal(d.text, `DB ${op >= 0xa0 ? '0' : ''}${op.toString(16).toUpperCase().padStart(2, '0')}h`);
    assert.deepEqual(d.bytes, [op]);
  }
  assert.equal(dis([0xfe, 0x38])[0].text, 'DB 0FEh');
  assert.equal(dis([0x8f, 0x08])[0].text, 'DB 8Fh');
});

test('lengths include prefixes, displacements and immediates', () => {
  const cases = [
    [[0x26, 0xc7, 0x87, 0x34, 0x12, 0x78, 0x56], 7],
    [[0xf3, 0x2e, 0xa5], 3],
    [[0x83, 0x46, 0x02, 0x05], 4],
    [[0x81, 0x06, 0x00, 0x01, 0x34, 0x12], 6],
    [[0xf6, 0x47, 0x02, 0x80], 4],
    [[0xf7, 0x5f, 0x02], 3],
    [[0x9a, 1, 2, 3, 4], 5],
    [[0xc2, 2, 0], 3],
    [[0xa1, 0, 1], 3],
  ];
  for (const [b, len] of cases) assert.equal(dis(b)[0].len, len, b.join(','));
  const list = dis([0x90, 0xb8, 1, 2, 0xcd, 0x21], 3);
  assert.deepEqual(list.map((d) => d.addr), [0x7100, 0x7101, 0x7104]);
  assert.deepEqual(list[1].bytes, [0xb8, 1, 2]);
});

const CORPUS = `start:
MOV AX, BX
MOV BL, AH
MOV AL, 5
MOV AX, 1234h
MOV AX, [1234h]
MOV [1234h], AL
MOV BX, [1234h]
MOV BYTE PTR [BX], 5
MOV WORD PTR [BX+SI+1234h], 5
MOV ES, AX
MOV AX, ES
MOV [BP+DI-4], DS
MOV AX, ES:[DI]
MOV AL, CS:[1234h]
MOV AX, [BX+SI]
MOV AX, [BX+DI]
MOV AX, [BP+SI]
MOV AX, [BP+DI]
MOV AX, [SI]
MOV AX, [DI]
MOV AX, [BP]
MOV AX, [BX]
MOV CX, [BP-2]
MOV DX, [SI+7Fh]
MOV SI, [DI+80h]
MOV DI, [BX+1234h]
ADD AL, 5
ADD AX, 1234h
ADD AX, 5
ADD BX, -1
ADD BX, 1234h
ADD BL, 5
ADC DX, 0
SBB AX, CX
SUB WORD PTR [BX], 1
CMP BYTE PTR [SI], 0
AND AL, 0Fh
OR [SI+2], DL
XOR AX, AX
CMP AX, [BX+2]
INC AX
DEC CX
INC AL
DEC BYTE PTR [BX]
INC WORD PTR [SI]
NEG AX
NOT AL
MUL BL
IMUL CX
DIV WORD PTR [BX]
IDIV BYTE PTR [SI]
SHL AX, 1
SHR AL, CL
SAR DX, 1
ROL BL, 1
ROR AX, CL
RCL AL, 1
RCR WORD PTR [BX], 1
TEST AL, 1
TEST AX, 8000h
TEST BL, 1
TEST AL, BL
TEST [BX], AX
TEST WORD PTR [BX], 1
XCHG AX, BX
XCHG AL, BL
XCHG AL, [SI]
PUSH AX
POP BX
PUSH ES
PUSH CS
PUSH SS
PUSH DS
POP ES
POP SS
POP DS
PUSH WORD PTR [BX]
POP WORD PTR [BX+2]
PUSHF
POPF
IN AL, 60h
IN AX, DX
OUT 43h, AL
OUT DX, AX
LEA SI, [BX+2]
LDS SI, [BX]
LES DI, [BP+4]
XLATB
LAHF
SAHF
AAA
AAS
DAA
DAS
AAM
AAD
CBW
CWD
MOVSB
MOVSW
CMPSB
CMPSW
STOSB
STOSW
LODSB
LODSW
SCASB
SCASW
REP MOVSB
REPE CMPSB
REPNE SCASB
REP STOSW
ES: MOVSB
REP CS: LODSB
LOCK INC WORD PTR [BX]
LOCK INC BYTE PTR ES:[BX]
CALL BX
CALL WORD PTR [BX]
CALL DWORD PTR [BX]
JMP BX
JMP WORD PTR [BX+2]
JMP DWORD PTR [BX]
CALL 1234h:5678h
JMP 0F000h:0FFF0h
CALL start
CALL fwd
JMP start
JMP fwd
JZ start
JNZ fwd
JC far1
JMP far1
l1: LOOP l1
JCXZ fwd
fwd:
RET
RET 4
RETF
RETF 2
INT 21h
INT 3
INTO
IRET
CLC
STC
CMC
CLD
STD
CLI
STI
HLT
WAIT
NOP
LOOPE fwd
LOOPNE fwd
JA fwd
JBE fwd
JG fwd
JLE fwd
JL fwd
JGE fwd
JO fwd
JNO fwd
JS fwd
JNS fwd
JP fwd
JNP fwd
JAE fwd
JB fwd
JE start
JNE start
`;

test('round trip: assemble -> disassemble -> assemble gives identical bytes', () => {
  // a far-away label forces near jumps / expanded Jcc
  const src = CORPUS + Array.from({ length: 70 }, () => 'NOP\nNOP').join('\n') + '\nfar1: NOP\n';
  const r = I8086.assemble(src);
  assert.deepEqual(r.errors, []);
  const bytes = bytesOf(r);
  const read = memReader(bytes);
  const lines = [];
  let a = BASE + 0x100;
  while (a < BASE + 0x100 + bytes.length) {
    const [d] = I8086.disassemble(read, a, 1, 0x0700);
    assert.ok(!d.text.startsWith('DB'), `undecodable at ${a.toString(16)}`);
    lines.push(d.text);
    a += d.len;
  }
  const r2 = I8086.assemble(lines.join('\n'));
  assert.deepEqual(r2.errors, [], lines.join('\n'));
  assert.deepEqual(bytesOf(r2), bytes);
});

const TAILS = [0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc];
const MODRMS = [0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x46, 0x47, 0x5e, 0x86, 0x87, 0x9e, 0xc0, 0xc3, 0xd1, 0xe5, 0xf8, 0x18, 0x28, 0x38, 0x3e, 0x0e, 0x16, 0x24, 0x2d, 0x36];

test('exhaustive sweep: every decodable instruction re-assembles (same text, canonical fixed point)', () => {
  let checked = 0;
  for (const pre of [[], [0x26], [0xf3], [0x2e, 0xf2], [0xf0]]) {
    for (let op = 0; op < 256; op++) {
      for (const m of MODRMS) {
        const bytes = [...pre, op, m, ...TAILS];
        const [d] = dis(bytes);
        if (d.text.startsWith('DB') || d.text === 'XCHG AX, AX') continue; // 87 C0 re-assembles as NOP (90)
        const r = I8086.assemble(d.text);
        assert.deepEqual(r.errors, [], `${bytes.slice(0, d.len).map((b) => b.toString(16)).join(' ')} -> ${d.text}`);
        const again = bytesOf(r);
        const [d2] = dis(again);
        assert.equal(d2.len, again.length, d.text);
        // canonical form is a fixed point: re-assembling the re-disassembly gives the same bytes
        assert.deepEqual(bytesOf(I8086.assemble(d2.text)), again, `${d.text} -> ${d2.text}`);
        if (d.len === again.length) assert.equal(d2.text.replace(/XCHG (\w+), AX/, 'XCHG AX, $1'), d.text.replace(/XCHG (\w+), AX/, 'XCHG AX, $1'));
        checked++;
      }
    }
  }
  assert.ok(checked > 20000);
});

test('disassembler length agrees with the CPU for every non-branch opcode', () => {
  const branch = new Set([0x26, 0x2e, 0x36, 0x3e, 0xf0, 0xf2, 0xf3, 0x9a, 0xc2, 0xc3, 0xca, 0xcb, 0xcc, 0xcd, 0xce, 0xcf, 0xe8, 0xe9, 0xea, 0xeb, 0xe0, 0xe1, 0xe2, 0xe3]);
  for (let i = 0x70; i < 0x80; i++) branch.add(i);
  let checked = 0;
  for (const pre of [[], [0x26], [0xf3]]) {
    for (let op = 0; op < 256; op++) {
      if (branch.has(op)) continue;
      for (const m of MODRMS) {
        if (op === 0xff && ((m >> 3) & 7) >= 2 && ((m >> 3) & 7) <= 5) continue;
        const bytes = [...pre, op, m, ...TAILS];
        const [d] = dis(bytes);
        if (d.text.startsWith('DB')) continue;
        const cpu = I8086.createMachine();
        cpu.load({ chunks: [{ addr: BASE + 0x100, bytes }], segment: 0x0700, entryIP: 0x100 });
        cpu.setRegister('AX', 0x0003); cpu.setRegister('BX', 0x0002); cpu.setRegister('CX', 1);
        cpu.setRegister('DX', 0); cpu.setRegister('SI', 0x10); cpu.setRegister('DI', 0x20);
        const res = cpu.step();
        if (res.status === 'error' || res.status === 'input') continue;
        // REP with CX=1 completes in one step; IP must land right after the instruction
        assert.equal(cpu.getState().IP - 0x100, d.len, `${d.text} (${bytes.slice(0, d.len).map((b) => b.toString(16)).join(' ')})`);
        checked++;
      }
    }
  }
  assert.ok(checked > 5000);
});
