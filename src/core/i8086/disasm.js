// Intel 8086 disassembler. Output uses the same Intel syntax the assembler accepts, so a
// disassembly can be re-assembled: e.g. "MOV AX, [BX+SI+04h]", "MOV BYTE PTR [0010h], 05h",
// "JNZ 0110h" (jump targets are absolute offsets within the code segment).
// Numbers: uppercase hex with an 'h' suffix and a leading 0 when needed (0FFh, 1234h).

const R8 = ['AL', 'CL', 'DL', 'BL', 'AH', 'CH', 'DH', 'BH'];
const R16 = ['AX', 'CX', 'DX', 'BX', 'SP', 'BP', 'SI', 'DI'];
const SR = ['ES', 'CS', 'SS', 'DS'];
const RMS = ['BX+SI', 'BX+DI', 'BP+SI', 'BP+DI', 'SI', 'DI', 'BP', 'BX'];
const ALU = ['ADD', 'OR', 'ADC', 'SBB', 'AND', 'SUB', 'XOR', 'CMP'];
const SHF = ['ROL', 'ROR', 'RCL', 'RCR', 'SHL', 'SHR', null, 'SAR'];
const JCC = ['JO', 'JNO', 'JB', 'JAE', 'JZ', 'JNZ', 'JBE', 'JA', 'JS', 'JNS', 'JP', 'JNP', 'JL', 'JGE', 'JLE', 'JG'];
const SIMPLE = {
  0x27: 'DAA', 0x2f: 'DAS', 0x37: 'AAA', 0x3f: 'AAS', 0x90: 'NOP', 0x98: 'CBW', 0x99: 'CWD',
  0x9b: 'WAIT', 0x9c: 'PUSHF', 0x9d: 'POPF', 0x9e: 'SAHF', 0x9f: 'LAHF', 0xc3: 'RET', 0xcb: 'RETF',
  0xcc: 'INT 3', 0xce: 'INTO', 0xcf: 'IRET', 0xd7: 'XLATB', 0xf4: 'HLT', 0xf5: 'CMC', 0xf8: 'CLC',
  0xf9: 'STC', 0xfa: 'CLI', 0xfb: 'STI', 0xfc: 'CLD', 0xfd: 'STD',
  0xa4: 'MOVSB', 0xa5: 'MOVSW', 0xa6: 'CMPSB', 0xa7: 'CMPSW', 0xaa: 'STOSB', 0xab: 'STOSW',
  0xac: 'LODSB', 0xad: 'LODSW', 0xae: 'SCASB', 0xaf: 'SCASW',
};

export function hexNum(v, digits) {
  const s = (v >>> 0).toString(16).toUpperCase().padStart(digits, '0');
  return (/^[A-F]/.test(s) ? '0' : '') + s + 'h';
}
const h8 = (v) => hexNum(v & 0xff, 2);
const h16 = (v) => hexNum(v & 0xffff, 4);

class Bad extends Error {}

// Decode one instruction at physical address `addr`. `seg` is the code segment used to turn
// relative jump targets into offsets. Returns { len, text, op, rep, modrmReg }.
export function decode(read, addr, seg = 0) {
  let p = addr;
  const b = () => read(p++ & 0xfffff) & 0xff;
  const w = () => { const lo = b(); return lo | (b() << 8); };
  const ipBase = (addr - seg * 16) & 0xffff;
  const pre = [];
  let segOv = null, segUsed = false, rep = null;
  let op = b();
  for (let n = 0; n < 8; n++) {
    if (op === 0x26 || op === 0x2e || op === 0x36 || op === 0x3e) { segOv = SR[(op >> 3) & 3]; pre.push({ seg: segOv }); }
    else if (op === 0xf0) pre.push('LOCK');
    else if (op === 0xf2 || op === 0xf3) { rep = op; pre.push({ rep: op }); }
    else break;
    op = b();
  }
  const curOff = () => (ipBase + (p - addr)) & 0xffff;
  // A segment override is shown inside the memory operand only when it is the last prefix
  // byte (so re-assembly reproduces the same prefix order); otherwise it is printed as a token.
  const last = pre[pre.length - 1];
  const inlineSeg = last && last.seg ? last.seg : null;
  let modrmReg = null;
  const rmOperand = (mode, size) => {
    // mode: byte read already; returns text
    const mod = mode >> 6, rm = mode & 7;
    if (mod === 3) return size === 1 ? R8[rm] : R16[rm];
    let inner;
    if (mod === 0 && rm === 6) inner = h16(w());
    else {
      inner = RMS[rm];
      if (mod === 1) {
        const d = b();
        if (!(rm === 6 && d === 0)) inner += d & 0x80 ? '-' + h8(0x100 - d) : '+' + h8(d);
      } else if (mod === 2) inner += '+' + h16(w());
    }
    segUsed = inlineSeg !== null;
    return (inlineSeg ? inlineSeg + ':' : '') + `[${inner}]`;
  };
  const PTR = { 1: 'BYTE PTR ', 2: 'WORD PTR ', 4: 'DWORD PTR ' };
  const rmSized = (mode, size) => ((mode >> 6) === 3 ? '' : PTR[size]) + rmOperand(mode, size);
  const rel8 = () => { const d = b(); const t = (curOff() + ((d << 24) >> 24)) & 0xffff; return t; };
  const rel16 = () => { const d = w(); return (curOff() + d) & 0xffff; };

  let text;
  if (op in SIMPLE) text = SIMPLE[op];
  else if (op < 0x40 && (op & 7) < 6) {
    const name = ALU[op >> 3];
    switch (op & 7) {
      case 0: case 1: { const m = b(); const s = (op & 1) + 1; const dst = rmOperand(m, s); text = `${name} ${dst}, ${(s === 1 ? R8 : R16)[(m >> 3) & 7]}`; break; }
      case 2: case 3: { const m = b(); const s = (op & 1) + 1; text = `${name} ${(s === 1 ? R8 : R16)[(m >> 3) & 7]}, ${rmOperand(m, s)}`; break; }
      case 4: text = `${name} AL, ${h8(b())}`; break;
      default: text = `${name} AX, ${h16(w())}`;
    }
  } else if (op < 0x20 && (op & 7) >= 6) {
    const sr = SR[(op >> 3) & 3];
    if (op === 0x0f) throw new Bad();
    text = `${op & 1 ? 'POP' : 'PUSH'} ${sr}`;
  } else if (op >= 0x40 && op < 0x60) {
    text = `${['INC', 'DEC', 'PUSH', 'POP'][(op - 0x40) >> 3]} ${R16[op & 7]}`;
  } else if (op >= 0x70 && op < 0x80) {
    text = `${JCC[op & 15]} ${h16(rel8())}`;
  } else if (op >= 0x80 && op <= 0x83) {
    const m = b();
    const s = op & 1 ? 2 : 1;
    const dst = rmSized(m, s);
    let imm;
    if (op === 0x81) imm = h16(w());
    else if (op === 0x83) imm = h16((b() << 24) >> 24);
    else imm = h8(b());
    text = `${ALU[(m >> 3) & 7]} ${dst}, ${imm}`;
  } else if (op >= 0x84 && op <= 0x87) {
    const m = b();
    const s = (op & 1) + 1;
    text = `${op < 0x86 ? 'TEST' : 'XCHG'} ${rmOperand(m, s)}, ${(s === 1 ? R8 : R16)[(m >> 3) & 7]}`;
  } else if (op >= 0x88 && op <= 0x8b) {
    const m = b();
    const s = (op & 1) + 1;
    const r = (s === 1 ? R8 : R16)[(m >> 3) & 7];
    const x = rmOperand(m, s);
    text = op & 2 ? `MOV ${r}, ${x}` : `MOV ${x}, ${r}`;
  } else if (op === 0x8c || op === 0x8e) {
    const m = b();
    const sr = (m >> 3) & 7;
    if (sr > 3 || (op === 0x8e && sr === 1)) throw new Bad();
    const x = rmOperand(m, 2);
    text = op === 0x8c ? `MOV ${x}, ${SR[sr]}` : `MOV ${SR[sr]}, ${x}`;
  } else if (op === 0x8d || op === 0xc4 || op === 0xc5) {
    const m = b();
    if ((m >> 6) === 3) throw new Bad();
    text = `${{ 0x8d: 'LEA', 0xc4: 'LES', 0xc5: 'LDS' }[op]} ${R16[(m >> 3) & 7]}, ${rmOperand(m, 2)}`;
  } else if (op === 0x8f) {
    const m = b();
    if ((m >> 3) & 7) throw new Bad();
    text = `POP ${rmSized(m, 2)}`;
  } else if (op > 0x90 && op <= 0x97) {
    text = `XCHG AX, ${R16[op & 7]}`;
  } else if (op === 0x9a || op === 0xea) {
    const off = w(), sg = w();
    text = `${op === 0x9a ? 'CALL' : 'JMP'} ${h16(sg)}:${h16(off)}`;
  } else if (op >= 0xa0 && op <= 0xa3) {
    const a = w();
    const mem = (inlineSeg ? inlineSeg + ':' : '') + `[${h16(a)}]`;
    segUsed = inlineSeg !== null;
    const acc = op & 1 ? 'AX' : 'AL';
    text = op & 2 ? `MOV ${mem}, ${acc}` : `MOV ${acc}, ${mem}`;
  } else if (op === 0xa8) text = `TEST AL, ${h8(b())}`;
  else if (op === 0xa9) text = `TEST AX, ${h16(w())}`;
  else if (op >= 0xb0 && op <= 0xb7) text = `MOV ${R8[op & 7]}, ${h8(b())}`;
  else if (op >= 0xb8 && op <= 0xbf) text = `MOV ${R16[op & 7]}, ${h16(w())}`;
  else if (op === 0xc2) text = `RET ${h16(w())}`;
  else if (op === 0xca) text = `RETF ${h16(w())}`;
  else if (op === 0xc6 || op === 0xc7) {
    const m = b();
    if ((m >> 3) & 7) throw new Bad();
    const s = (op & 1) + 1;
    const dst = rmSized(m, s);
    text = `MOV ${dst}, ${s === 1 ? h8(b()) : h16(w())}`;
  } else if (op === 0xcd) text = `INT ${h8(b())}`;
  else if (op >= 0xd0 && op <= 0xd3) {
    const m = b();
    const name = SHF[(m >> 3) & 7];
    if (!name) throw new Bad();
    text = `${name} ${rmSized(m, (op & 1) + 1)}, ${op & 2 ? 'CL' : '1'}`;
  } else if (op === 0xd4 || op === 0xd5) {
    const n = b();
    text = (op === 0xd4 ? 'AAM' : 'AAD') + (n === 10 ? '' : ` ${h8(n)}`);
  } else if (op >= 0xe0 && op <= 0xe3) {
    text = `${['LOOPNZ', 'LOOPZ', 'LOOP', 'JCXZ'][op - 0xe0]} ${h16(rel8())}`;
  } else if (op === 0xe4 || op === 0xe5) text = `IN ${op & 1 ? 'AX' : 'AL'}, ${h8(b())}`;
  else if (op === 0xe6 || op === 0xe7) text = `OUT ${h8(b())}, ${op & 1 ? 'AX' : 'AL'}`;
  else if (op === 0xec || op === 0xed) text = `IN ${op & 1 ? 'AX' : 'AL'}, DX`;
  else if (op === 0xee || op === 0xef) text = `OUT DX, ${op & 1 ? 'AX' : 'AL'}`;
  else if (op === 0xe8) text = `CALL ${h16(rel16())}`;
  else if (op === 0xe9) {
    const t = rel16();
    const d = (t - ((curOff() - 1) & 0xffff)) << 16 >> 16; // distance if it were a 2-byte short jump
    text = d >= -128 && d <= 127 ? `JMP NEAR PTR ${h16(t)}` : `JMP ${h16(t)}`;
  } else if (op === 0xeb) text = `JMP ${h16(rel8())}`;
  else if (op === 0xf6 || op === 0xf7) {
    const m = b();
    const s = (op & 1) + 1;
    const ext = (m >> 3) & 7;
    const dst = rmSized(m, s);
    if (ext < 2) text = `TEST ${dst}, ${s === 1 ? h8(b()) : h16(w())}`;
    else text = `${['', '', 'NOT', 'NEG', 'MUL', 'IMUL', 'DIV', 'IDIV'][ext]} ${dst}`;
  } else if (op === 0xfe) {
    const m = b();
    const ext = (m >> 3) & 7;
    if (ext > 1) throw new Bad();
    text = `${ext ? 'DEC' : 'INC'} ${rmSized(m, 1)}`;
  } else if (op === 0xff) {
    const m = b();
    const ext = (m >> 3) & 7;
    const isReg = (m >> 6) === 3;
    if (ext === 7 || (isReg && (ext === 3 || ext === 5))) throw new Bad();
    modrmReg = ext;
    const name = ['INC', 'DEC', 'CALL', 'CALL', 'JMP', 'JMP', 'PUSH'][ext];
    text = `${name} ${rmSized(m, ext === 3 || ext === 5 ? 4 : 2)}`;
  } else throw new Bad();

  // Prefix text (segment overrides that were not consumed by a memory operand are printed
  // as "ES:" tokens, which the assembler accepts as instruction prefixes).
  const isCmpScas = op === 0xa6 || op === 0xa7 || op === 0xae || op === 0xaf;
  const pfx = [];
  pre.forEach((x, i) => {
    if (x === 'LOCK') pfx.push('LOCK');
    else if (x.rep) pfx.push(x.rep === 0xf2 ? 'REPNE' : isCmpScas ? 'REPE' : 'REP');
    else if (!(segUsed && i === pre.length - 1)) pfx.push(x.seg + ':');
  });
  return { len: p - addr, text: (pfx.length ? pfx.join(' ') + ' ' : '') + text, op, rep, modrmReg };
}

export function disassemble(read, addr, count, seg = 0) {
  const out = [];
  let a = addr & 0xfffff;
  for (let i = 0; i < count; i++) {
    let r;
    try { r = decode(read, a, seg); } catch {
      const v = read(a) & 0xff;
      r = { len: 1, text: `DB ${h8(v)}` };
    }
    const bytes = [];
    for (let k = 0; k < r.len; k++) bytes.push(read((a + k) & 0xfffff) & 0xff);
    out.push({ addr: a, len: r.len, bytes, text: r.text });
    a = (a + r.len) & 0xfffff;
  }
  return out;
}
