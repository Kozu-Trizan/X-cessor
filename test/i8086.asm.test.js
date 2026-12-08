import { test } from 'node:test';
import assert from 'node:assert/strict';
import { I8086 } from '../src/core/i8086/index.js';

const asm = (src, opts = {}) => I8086.assemble(src, opts);
const bytesOf = (r) => r.chunks.flatMap((c) => c.bytes);
const hexs = (a) => a.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');

function enc(src, opts) {
  const r = asm(src, opts);
  assert.deepEqual(r.errors, [], `errors for: ${src}`);
  return hexs(bytesOf(r));
}

// [source, expected bytes] — standard 8086 encodings (Intel manual). Where two encodings exist,
// the MASM choice is used: reg,reg with d=1 (MOV AX,BX = 8B C3), 83 /r ib for small immediates.
const CASES = [
  // MOV
  ['MOV AX, BX', '8B C3'], ['MOV BL, AH', '8A DC'], ['MOV SP, BP', '8B E5'],
  ['MOV AL, 5', 'B0 05'], ['MOV BH, 0FFh', 'B7 FF'], ['MOV AX, 1234h', 'B8 34 12'], ['MOV DI, -1', 'BF FF FF'],
  ['MOV AX, [1234h]', 'A1 34 12'], ['MOV AL, [0010h]', 'A0 10 00'], ['MOV [1234h], AX', 'A3 34 12'], ['MOV [1234h], AL', 'A2 34 12'],
  ['MOV BX, [1234h]', '8B 1E 34 12'], ['MOV [1234h], CX', '89 0E 34 12'],
  ['MOV BYTE PTR [BX], 5', 'C6 07 05'], ['MOV WORD PTR [BX], 5', 'C7 07 05 00'], ['MOV BYTE PTR [0010h], 05h', 'C6 06 10 00 05'],
  ['MOV ES, AX', '8E C0'], ['MOV DS, AX', '8E D8'], ['MOV SS, [BX]', '8E 17'], ['MOV AX, ES', '8C C0'], ['MOV [BX], DS', '8C 1F'],
  ['MOV AX, ES:[DI]', '26 8B 05'], ['MOV AL, CS:[1234h]', '2E A0 34 12'], ['MOV SS:[BX], AL', '36 88 07'], ['MOV DS:[BP], AX', '3E 89 46 00'],
  // addressing modes (mod 00 / 01 / 10, all r/m)
  ['MOV AX, [BX+SI]', '8B 00'], ['MOV AX, [BX+DI]', '8B 01'], ['MOV AX, [BP+SI]', '8B 02'], ['MOV AX, [BP+DI]', '8B 03'],
  ['MOV AX, [SI]', '8B 04'], ['MOV AX, [DI]', '8B 05'], ['MOV AX, [BP]', '8B 46 00'], ['MOV AX, [BX]', '8B 07'],
  ['MOV AX, [BX+SI+4]', '8B 40 04'], ['MOV AX, [BX+SI+04h]', '8B 40 04'], ['MOV AX, [BP-2]', '8B 46 FE'], ['MOV AX, [SI+7Fh]', '8B 44 7F'],
  ['MOV AX, [DI-128]', '8B 45 80'], ['MOV AX, [SI+80h]', '8B 84 80 00'], ['MOV AX, [BX+1234h]', '8B 87 34 12'],
  ['MOV AX, [BP+DI+100h]', '8B 83 00 01'], ['MOV CL, [BX][SI]', '8A 08'], ['MOV CL, [BX][SI+2]', '8A 48 02'],
  ['MOV DX, [BP][DI]+6', '8B 53 06'], ['MOV AX, [ES:BX]', '26 8B 07'], ['MOV AX, [BX+2+SI]', '8B 40 02'],
  // ALU
  ['ADD AL, 5', '04 05'], ['ADD AX, 1234h', '05 34 12'], ['ADD AX, 5', '83 C0 05'], ['ADD BX, 5', '83 C3 05'],
  ['ADD BX, 1234h', '81 C3 34 12'], ['ADD BX, -1', '83 C3 FF'], ['ADD BX, 0FFFFh', '83 C3 FF'], ['ADD BX, 80h', '81 C3 80 00'],
  ['ADD BL, 5', '80 C3 05'], ['SUB WORD PTR [BX], 1', '83 2F 01'], ['CMP BYTE PTR [SI], 0', '80 3C 00'],
  ['ADD AX, BX', '03 C3'], ['ADD [BX], AX', '01 07'], ['ADD AL, [BX]', '02 07'], ['XOR AX, AX', '33 C0'],
  ['AND AL, 0Fh', '24 0F'], ['OR AL, 30h', '0C 30'], ['CMP AX, 1000h', '3D 00 10'], ['ADC DX, 0', '83 D2 00'],
  ['SBB AX, CX', '1B C1'], ['OR [SI+2], DL', '08 54 02'], ['XOR WORD PTR [DI], 1234h', '81 35 34 12'], ["CMP CL, 'A'", '80 F9 41'],
  // INC/DEC/group 3
  ['INC AX', '40'], ['DEC CX', '49'], ['INC DI', '47'], ['INC AL', 'FE C0'], ['DEC BYTE PTR [BX]', 'FE 0F'], ['INC WORD PTR [SI]', 'FF 04'],
  ['NEG AX', 'F7 D8'], ['NOT AL', 'F6 D0'], ['MUL BL', 'F6 E3'], ['IMUL CX', 'F7 E9'], ['DIV BX', 'F7 F3'], ['IDIV BYTE PTR [SI]', 'F6 3C'],
  // shifts
  ['SHL AX, 1', 'D1 E0'], ['SAL AX, 1', 'D1 E0'], ['SHR AL, CL', 'D2 E8'], ['SAR DX, 1', 'D1 FA'], ['ROL BL, 1', 'D0 C3'],
  ['ROR AX, CL', 'D3 C8'], ['RCL AL, 1', 'D0 D0'], ['RCR WORD PTR [BX], 1', 'D1 1F'],
  // TEST / XCHG
  ['TEST AL, 1', 'A8 01'], ['TEST AX, 8000h', 'A9 00 80'], ['TEST BL, 1', 'F6 C3 01'], ['TEST WORD PTR [BX], 1', 'F7 07 01 00'],
  ['TEST AL, BL', '84 D8'], ['TEST [BX], AX', '85 07'], ['TEST AX, [BX]', '85 07'],
  ['XCHG AX, BX', '93'], ['XCHG BX, AX', '93'], ['XCHG AL, BL', '86 D8'], ['XCHG AL, [SI]', '86 04'], ['XCHG [SI], CX', '87 0C'],
  // stack
  ['PUSH AX', '50'], ['PUSH DI', '57'], ['POP BX', '5B'], ['PUSH ES', '06'], ['PUSH CS', '0E'], ['PUSH SS', '16'], ['PUSH DS', '1E'],
  ['POP ES', '07'], ['POP SS', '17'], ['POP DS', '1F'], ['PUSH WORD PTR [BX]', 'FF 37'], ['PUSH [BX]', 'FF 37'], ['POP WORD PTR [BX]', '8F 07'],
  ['PUSHF', '9C'], ['POPF', '9D'],
  // I/O, misc transfer
  ['IN AL, 60h', 'E4 60'], ['IN AX, 60h', 'E5 60'], ['IN AL, DX', 'EC'], ['IN AX, DX', 'ED'],
  ['OUT 43h, AL', 'E6 43'], ['OUT 43h, AX', 'E7 43'], ['OUT DX, AL', 'EE'], ['OUT DX, AX', 'EF'],
  ['LEA SI, [BX+2]', '8D 77 02'], ['LDS SI, [BX]', 'C5 37'], ['LES DI, [BP+4]', 'C4 7E 04'],
  ['XLAT', 'D7'], ['XLATB', 'D7'], ['LAHF', '9F'], ['SAHF', '9E'],
  // arithmetic adjust & conversions
  ['AAA', '37'], ['AAS', '3F'], ['DAA', '27'], ['DAS', '2F'], ['AAM', 'D4 0A'], ['AAD', 'D5 0A'], ['CBW', '98'], ['CWD', '99'],
  // strings & prefixes
  ['MOVSB', 'A4'], ['MOVSW', 'A5'], ['CMPSB', 'A6'], ['CMPSW', 'A7'], ['STOSB', 'AA'], ['STOSW', 'AB'],
  ['LODSB', 'AC'], ['LODSW', 'AD'], ['SCASB', 'AE'], ['SCASW', 'AF'],
  ['REP MOVSB', 'F3 A4'], ['REPE CMPSB', 'F3 A6'], ['REPZ CMPSW', 'F3 A7'], ['REPNE SCASB', 'F2 AE'], ['REPNZ SCASW', 'F2 AF'],
  ['REP STOSW', 'F3 AB'], ['LOCK INC WORD PTR [BX]', 'F0 FF 07'],
  ['MOVS BYTE PTR ES:[DI], [SI]', 'A4'], ['MOVS WORD PTR [DI], CS:[SI]', '2E A5'], ['LODS BYTE PTR [SI]', 'AC'],
  ['STOS WORD PTR ES:[DI]', 'AB'], ['CMPS BYTE PTR [SI], ES:[DI]', 'A6'], ['SCAS BYTE PTR ES:[DI]', 'AE'], ['ES: MOVSB', '26 A4'],
  ['REP ES: MOVSB', 'F3 26 A4'],
  // control transfer (non-relative)
  ['CALL BX', 'FF D3'], ['CALL WORD PTR [BX]', 'FF 17'], ['CALL DWORD PTR [BX]', 'FF 1F'], ['CALL FAR PTR [BX]', 'FF 1F'],
  ['JMP BX', 'FF E3'], ['JMP WORD PTR [BX]', 'FF 27'], ['JMP DWORD PTR [BX]', 'FF 2F'],
  ['CALL 1234h:5678h', '9A 78 56 34 12'], ['JMP 0F000h:0FFF0h', 'EA F0 FF 00 F0'],
  ['RET', 'C3'], ['RET 4', 'C2 04 00'], ['RETF', 'CB'], ['RETF 2', 'CA 02 00'],
  ['INT 21h', 'CD 21'], ['INT 3', 'CC'], ['INTO', 'CE'], ['IRET', 'CF'],
  // processor control
  ['CLC', 'F8'], ['STC', 'F9'], ['CMC', 'F5'], ['CLD', 'FC'], ['STD', 'FD'], ['CLI', 'FA'], ['STI', 'FB'],
  ['HLT', 'F4'], ['WAIT', '9B'], ['NOP', '90'], ['LOCK', 'F0'],
];

test('encodes a representative instruction set byte-exactly', () => {
  for (const [src, want] of CASES) assert.equal(enc(src), want, src);
});

test('case-insensitive, extra spaces, tabs and comments', () => {
  assert.equal(enc('  mov\tax ,  [ bx + si + 4 ]   ; comment'), '8B 40 04');
  assert.equal(enc('Label1:  add   Al,5;x'), '04 05');
  assert.equal(enc("mov al, ';'  ; a semicolon inside quotes"), 'B0 3B');
});

test('number formats and expressions', () => {
  assert.equal(enc('MOV AL, 0FFh'), 'B0 FF');
  assert.equal(enc('MOV AL, 11110000b'), 'B0 F0');
  assert.equal(enc('MOV AL, 17o\nMOV AL, 17q'), 'B0 0F B0 0F');
  assert.equal(enc('MOV AX, 0x1234'), 'B8 34 12');
  assert.equal(enc("MOV AL, 'A'"), 'B0 41');
  assert.equal(enc('MOV AX, (2+3)*4 MOD 7'), 'B8 06 00');
  assert.equal(enc('MOV AX, -(3*4)/2 + 100'), 'B8 5E 00');
  assert.equal(enc('MOV AL, HIGH 1234h\nMOV BL, LOW 1234h'), 'B0 12 B3 34');
  assert.equal(enc('MOV AX, 1 SHL 4 OR 1'), 'B8 11 00');
  assert.equal(enc('MOV AX, 0FFh AND 0Fh'), 'B8 0F 00');
  const bad = asm('MOV AL, 12AB');
  assert.equal(bad.errors.length, 1);
  assert.match(bad.errors[0].message, /Invalid number/);
});

test('DB/DW/DD with strings, ?, DUP (nested)', () => {
  assert.equal(enc(`DB 'AB', 0, 2 DUP(1, 2), "C"`), '41 42 00 01 02 01 02 43');
  assert.equal(enc('DW 1234h, \'AB\''), '34 12 42 41');
  assert.equal(enc('DD 12345678h'), '78 56 34 12');
  assert.equal(enc('DB 3 DUP(?)'), '00 00 00');
  assert.equal(enc('DB 2 DUP(3 DUP(7))'), '07 07 07 07 07 07');
  assert.equal(enc("DB 'it''s'"), '69 74 27 73');
  assert.equal(enc('DW ?, -1'), '00 00 FF FF');
  assert.equal(enc('DB "Hello$"'), '48 65 6C 6C 6F 24');
  // DD with a label = far pointer (offset, segment)
  assert.equal(enc('ORG 100h\nL: NOP\nDD L', { segment: 0x1234 }), '90 00 01 34 12');
});

test('EQU, =, $, OFFSET, LENGTH/SIZE/TYPE', () => {
  const src = `ORG 100h
msg   DB 'abc'
len   EQU $ - msg
N = 2
N = N + 1
arr   DW 10 DUP(0)
      MOV CX, len
      MOV DX, OFFSET msg
      MOV AX, N
      MOV BX, LENGTH arr
      MOV SI, SIZE arr
      MOV DI, TYPE arr`;
  assert.equal(enc(src),
    '61 62 63 ' + '00 '.repeat(20) + 'B9 03 00 BA 00 01 B8 03 00 BB 0A 00 BE 14 00 BF 02 00');
  const r = asm(src);
  assert.deepEqual(r.symbols.find((s) => s.name === 'len'), { name: 'len', value: 3, kind: 'equ' });
  assert.equal(r.symbols.find((s) => s.name === 'msg').kind, 'var');
});

test('typed variables: memory operands, VAR[SI], VAR+2, size inference', () => {
  const src = `ORG 100h
JMP start
b1  DB 5
w1  DW 1234h
start:
MOV AL, b1
MOV AX, w1
MOV b1, 7
MOV w1, 7
MOV AL, b1[SI]
MOV AL, [b1+BX]
MOV AX, w1+2
MOV AX, OFFSET w1
LEA DX, w1
INC b1
ADD w1, 300h
MOV BL, BYTE PTR w1
CALL WORD PTR w1
MOV AX, CS:w1`;
  // b1 at 102, w1 at 103
  assert.equal(enc(src), [
    'EB 03', '05', '34 12', 'A0 02 01', 'A1 03 01', 'C6 06 02 01 07', 'C7 06 03 01 07 00', '8A 84 02 01', '8A 87 02 01',
    'A1 05 01', 'B8 03 01', '8D 16 03 01', 'FE 06 02 01', '81 06 03 01 00 03', '8A 1E 03 01', 'FF 16 03 01', '2E A1 03 01',
  ].join(' '));
});

test('code labels and EQU constants are immediates', () => {
  assert.equal(enc('ORG 100h\nL: MOV AX, L\nK EQU 7\nMOV BX, K'), 'B8 00 01 BB 07 00');
});

test('size errors: ambiguous and mismatched', () => {
  let r = asm('MOV [BX], 5');
  assert.equal(r.errors[0].line, 1);
  assert.match(r.errors[0].message, /ambiguous, use BYTE PTR \/ WORD PTR/);
  r = asm('ORG 100h\nv DB 1\nMOV AX, v');
  assert.equal(r.errors[0].line, 3);
  assert.match(r.errors[0].message, /size mismatch/);
  r = asm('MOV AX, BL');
  assert.match(r.errors[0].message, /size mismatch/);
});

test('error messages with line numbers', () => {
  const r = asm(`MOV AX, 1
FOO AX, 2
MOV AL, 300
JMP nowhere
x: NOP
x: NOP
MOV [BX], [SI]
PUSH 5
MOV CS, AX
ADD AX
SHL AX, 20
MOV AX, [BX+DX]`);
  const byLine = Object.fromEntries(r.errors.map((e) => [e.line, e.message]));
  assert.match(byLine[2], /Unknown instruction 'FOO'/);
  assert.match(byLine[3], /out of range/);
  assert.match(byLine[4], /Undefined symbol 'NOWHERE'/);
  assert.match(byLine[6], /Duplicate symbol 'x'/);
  assert.match(byLine[7], /both operands cannot be memory/);
  assert.match(byLine[8], /PUSH immediate/);
  assert.match(byLine[9], /CS/);
  assert.match(byLine[10], /expects 2 operands/);
  assert.match(byLine[11], /count must be 1 or CL/);
  assert.match(byLine[12], /cannot be used in an address/);
  assert.equal(r.errors.length, 10);
});

test('label without colon gets a helpful hint', () => {
  const r = asm('start MOV AX, 1');
  assert.match(r.errors[0].message, /missing ':'/);
});

test('assemble never throws on garbage', () => {
  for (const src of [null, undefined, '', 'MOV AX, [', "DB 'abc", 'MOV AX,', ',,,', 'END', '[[[', 'MOV AX, ((1)', 'DB 5 DUP(', '\u0000\u0001']) {
    const r = asm(src);
    assert.ok(Array.isArray(r.errors));
  }
});

test('jump sizing: short backward/forward, near, SHORT and NEAR PTR', () => {
  assert.equal(enc('ORG 100h\nstart: NOP\nJMP start'), '90 EB FD');
  assert.equal(enc('ORG 100h\nJMP fwd\nNOP\nfwd: NOP'), 'EB 01 90 90');
  assert.equal(enc('JMP L\nDB 127 DUP(0)\nL: NOP').slice(0, 5), 'EB 7F');
  assert.equal(enc('JMP L\nDB 128 DUP(0)\nL: NOP').slice(0, 8), 'E9 80 00');
  assert.equal(enc('JMP L\nDB 200 DUP(0)\nL: NOP').slice(0, 8), 'E9 C8 00');
  assert.equal(enc('L: DB 126 DUP(0)\nJMP L').slice(-5), 'EB 80');
  assert.equal(enc('L: DB 127 DUP(0)\nJMP L').slice(-8), 'E9 7E FF');
  assert.equal(enc('JMP NEAR PTR L\nL: NOP'), 'E9 00 00 90');
  assert.equal(enc('JMP SHORT L\nL: NOP'), 'EB 00 90');
  const r = asm('JMP SHORT L\nDB 200 DUP(0)\nL: NOP');
  assert.match(r.errors[0].message, /out of range/);
  assert.equal(enc('ORG 100h\nCALL sub1\nsub1: RET'), 'E8 00 00 C3');
  assert.equal(enc('ORG 100h\nJMP FAR PTR L\nL: NOP', { segment: 0x0800 }), 'EA 05 01 00 08 90');
  assert.equal(enc('ORG 100h\nCALL FAR PTR L\nL: RETF'), '9A 05 01 00 07 CB');
});

test('conditional jumps: all aliases, short, auto-expanded with warning', () => {
  const ccs = { JO: 0x70, JNO: 0x71, JB: 0x72, JC: 0x72, JNAE: 0x72, JAE: 0x73, JNB: 0x73, JNC: 0x73, JE: 0x74, JZ: 0x74,
    JNE: 0x75, JNZ: 0x75, JBE: 0x76, JNA: 0x76, JA: 0x77, JNBE: 0x77, JS: 0x78, JNS: 0x79, JP: 0x7a, JPE: 0x7a,
    JNP: 0x7b, JPO: 0x7b, JL: 0x7c, JNGE: 0x7c, JGE: 0x7d, JNL: 0x7d, JLE: 0x7e, JNG: 0x7e, JG: 0x7f, JNLE: 0x7f };
  for (const [m, op] of Object.entries(ccs)) {
    assert.equal(enc(`${m} L\nL: NOP`), `${op.toString(16).toUpperCase()} 00 90`, m);
  }
  let r = asm('JZ L\nDB 200 DUP(0)\nL: NOP');
  assert.deepEqual(r.errors, []);
  assert.equal(hexs(bytesOf(r).slice(0, 5)), '75 03 E9 C8 00');
  assert.equal(r.warnings.length, 1);
  assert.equal(r.warnings[0].line, 1);
  r = asm('L: DB 200 DUP(0)\nJNZ L');
  assert.equal(hexs(bytesOf(r).slice(-5)), '74 03 E9 33 FF');
  // expansion pushes later code: cascading growth converges
  r = asm('JZ A\nJZ B\nDB 124 DUP(0)\nA: NOP\nDB 3 DUP(0)\nB: NOP');
  assert.deepEqual(r.errors, []);
});

test('LOOP/JCXZ: short only, out of range is an error', () => {
  assert.equal(enc('L: LOOP L'), 'E2 FE');
  assert.equal(enc('L: NOP\nLOOPZ L\nLOOPE L\nLOOPNZ L\nLOOPNE L\nJCXZ L'), '90 E1 FD E1 FB E0 F9 E0 F7 E3 F5');
  const r = asm('L: DB 200 DUP(0)\nLOOP L');
  assert.equal(r.errors.length, 1);
  assert.equal(r.errors[0].line, 2);
  assert.match(r.errors[0].message, /LOOP target out of range/);
});

test('forward references use the long form; backward refs use the short form', () => {
  assert.equal(enc('ADD BX, K\nK EQU 5'), '81 C3 05 00');
  assert.equal(enc('K EQU 5\nADD BX, K'), '83 C3 05');
  assert.equal(enc('MOV AX, [BX+K]\nK EQU 5'), '8B 87 05 00');
  assert.equal(enc('K EQU 5\nMOV AX, [BX+K]'), '8B 47 05');
  assert.equal(enc('MOV AX, K\nK EQU 5'), 'B8 05 00');
});

test('.DATA/.CODE layout: data after code (word aligned), @DATA = load segment', () => {
  const src = `.MODEL SMALL
.STACK 100h
.DATA
x   DB 5
y   DW 0ABCDh
.CODE
start: MOV AX, @DATA
       MOV DS, AX
       MOV AL, x
       HLT
END start`;
  const r = asm(src);
  assert.deepEqual(r.errors, []);
  // code: 0100..0108 (9 bytes) -> data at 010Ah
  assert.equal(hexs(bytesOf(r)), 'B8 00 07 8E D8 A0 0A 01 F4 05 CD AB');
  assert.equal(r.chunks.length, 2);
  assert.equal(r.chunks[1].addr, 0x7000 + 0x10a);
  assert.equal(r.entryIP, 0x100);
  assert.equal(r.entry, 0x7100);
  assert.equal(r.segment, 0x0700);
  const x = r.symbols.find((s) => s.name === 'x');
  assert.deepEqual(x, { name: 'x', value: 0x10a, kind: 'var', addr: 0x710a });
  // listing: physical addresses, null for directives
  const l = r.listing.find((e) => e.line === 9);
  assert.deepEqual(l, { line: 9, addr: 0x7105, bytes: [0xa0, 0x0a, 0x01], source: '       MOV AL, x' });
  assert.equal(r.listing.find((e) => e.line === 1).addr, null);
});

test('full segment syntax: SEGMENT/ENDS/ASSUME, segment names', () => {
  const src = `DATA SEGMENT
msg DB 'Hi$'
DATA ENDS
CODE SEGMENT
ASSUME CS:CODE, DS:DATA
start: MOV AX, DATA
MOV DS, AX
MOV AH, 9
MOV DX, OFFSET msg
INT 21h
CODE ENDS
END start`;
  const r = asm(src, { segment: 0x1000 });
  assert.deepEqual(r.errors, []);
  assert.equal(hexs(bytesOf(r)), 'B8 00 10 8E D8 B4 09 BA 0C 01 CD 21 48 69 24');
});

test('entry point: END label, else first instruction; custom origin/segment', () => {
  let r = asm('ORG 100h\nv DB 1, 2\nstart: NOP');
  assert.equal(r.entryIP, 0x102);
  r = asm('NOP\nmain: HLT\nEND main', { origin: 0x200, segment: 0x2000 });
  assert.equal(r.entryIP, 0x201);
  assert.equal(r.entry, 0x20201);
  assert.equal(r.segment, 0x2000);
  assert.equal(r.size, 2);
  r = asm('END nowhere');
  assert.match(r.errors[0].message, /undefined entry label/);
});

test('PROC/ENDP, LABEL, EVEN/ALIGN, ignored directives', () => {
  const r = asm(`TITLE test
PAGE 60, 132
.8086
.MODEL TINY
ORG 100h
main PROC NEAR
  NOP
  EVEN
tbl LABEL WORD
  DB 1, 2
  MOV AX, tbl
main ENDP
.FOOBAR`);
  assert.deepEqual(r.errors, []);
  assert.equal(hexs(bytesOf(r)), '90 90 01 02 A1 02 01');
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0].message, /FOOBAR/);
});

test('shift by immediate > 1 is emitted as repeated shifts with a warning', () => {
  const r = asm('SHL AX, 3');
  assert.equal(hexs(bytesOf(r)), 'D1 E0 D1 E0 D1 E0');
  assert.equal(r.warnings.length, 1);
});

test('.EXIT emits MOV AH,4Ch / INT 21h', () => {
  assert.equal(enc('.CODE\n.EXIT'), 'B4 4C CD 21');
  assert.equal(enc('.CODE\n.EXIT 3'), 'B8 03 4C CD 21');
});

test('listing contains every statement line, addr null for EQU', () => {
  const r = asm('; comment only\nK EQU 1\n\nstart:\n  MOV AL, K\n');
  assert.deepEqual(r.listing.map((l) => [l.line, l.addr]), [[2, null], [4, 0x7100], [5, 0x7100]]);
});

test('reserved words cannot be labels', () => {
  const r = asm('AX: NOP');
  assert.equal(r.errors.length, 1);
});
