// Intel 8086 assembler — MASM / emu8086 flavoured, forgiving, student friendly.
//
// Memory model: everything is assembled into ONE segment (COM style) that is loaded at
// `segment` (default 0700h). The code section starts at offset `origin` (default 0100h);
// the data section (.DATA / DATA SEGMENT) is placed after the code section (word aligned).
// @DATA, @CODE and segment names evaluate to the load segment.
//
// Encoding conventions (byte exact 8086 encodings, MASM style choices):
//  * reg,reg forms of MOV/ADD/.../CMP use the "reg <- r/m" direction (d=1), e.g. MOV AX,BX = 8B C3.
//  * TEST/XCHG reg,reg put the first operand in r/m: TEST AL,BL = 84 D8, XCHG AL,BL = 86 D8.
//  * 16-bit immediates that fit in -128..127 (and are known when first seen) use the 83 /r ib
//    form, also for AX (ADD AX,1 = 83 C0 01); otherwise AX uses the short accumulator form.
//  * Shifts/rotates by an immediate count > 1 are emitted as that many repeated "by 1" forms
//    (with a warning) because the 8086 has no shift-by-immediate encoding (max 16).
//  * Explicit segment overrides are always emitted, even when redundant.
//  * Jumps start short and grow to near when needed; Jcc out of range becomes
//    "Jnot-cc $+5 / JMP NEAR target" (5 bytes, with a warning). LOOP/JCXZ out of range is an error.
//  * Forward references in immediates / displacements use the long form (never shrink).

export const REG8 = { AL: 0, CL: 1, DL: 2, BL: 3, AH: 4, CH: 5, DH: 6, BH: 7 };
export const REG16 = { AX: 0, CX: 1, DX: 2, BX: 3, SP: 4, BP: 5, SI: 6, DI: 7 };
export const SREG = { ES: 0, CS: 1, SS: 2, DS: 3 };
const SEG_PREFIX = { ES: 0x26, CS: 0x2e, SS: 0x36, DS: 0x3e };

const ALU = { ADD: 0, OR: 1, ADC: 2, SBB: 3, AND: 4, SUB: 5, XOR: 6, CMP: 7 };
const GRP3 = { NOT: 2, NEG: 3, MUL: 4, IMUL: 5, DIV: 6, IDIV: 7 };
const SHIFT = { ROL: 0, ROR: 1, RCL: 2, RCR: 3, SHL: 4, SAL: 4, SHR: 5, SAR: 7 };
export const JCC = {
  JO: 0x70, JNO: 0x71, JB: 0x72, JC: 0x72, JNAE: 0x72, JAE: 0x73, JNB: 0x73, JNC: 0x73,
  JE: 0x74, JZ: 0x74, JNE: 0x75, JNZ: 0x75, JBE: 0x76, JNA: 0x76, JA: 0x77, JNBE: 0x77,
  JS: 0x78, JNS: 0x79, JP: 0x7a, JPE: 0x7a, JNP: 0x7b, JPO: 0x7b, JL: 0x7c, JNGE: 0x7c,
  JGE: 0x7d, JNL: 0x7d, JLE: 0x7e, JNG: 0x7e, JG: 0x7f, JNLE: 0x7f,
};
const LOOPS = { LOOPNE: 0xe0, LOOPNZ: 0xe0, LOOPE: 0xe1, LOOPZ: 0xe1, LOOP: 0xe2, JCXZ: 0xe3 };
const SIMPLE = {
  AAA: 0x37, AAS: 0x3f, DAA: 0x27, DAS: 0x2f, CBW: 0x98, CWD: 0x99, CLC: 0xf8, STC: 0xf9,
  CMC: 0xf5, CLD: 0xfc, STD: 0xfd, CLI: 0xfa, STI: 0xfb, HLT: 0xf4, NOP: 0x90, WAIT: 0x9b,
  FWAIT: 0x9b, LAHF: 0x9f, SAHF: 0x9e, PUSHF: 0x9c, POPF: 0x9d, INTO: 0xce, IRET: 0xcf,
  XLATB: 0xd7, MOVSB: 0xa4, MOVSW: 0xa5, CMPSB: 0xa6, CMPSW: 0xa7, STOSB: 0xaa, STOSW: 0xab,
  LODSB: 0xac, LODSW: 0xad, SCASB: 0xae, SCASW: 0xaf,
};
const PREFIX = { REP: 0xf3, REPE: 0xf3, REPZ: 0xf3, REPNE: 0xf2, REPNZ: 0xf2, LOCK: 0xf0 };
const STRING_OPS = { MOVS: 0xa4, CMPS: 0xa6, STOS: 0xaa, LODS: 0xac, SCAS: 0xae };
const OTHER = [
  'MOV', 'PUSH', 'POP', 'XCHG', 'IN', 'OUT', 'XLAT', 'LEA', 'LDS', 'LES', 'INC', 'DEC',
  'TEST', 'JMP', 'CALL', 'RET', 'RETN', 'RETF', 'INT', 'AAM', 'AAD',
];
export const MNEMONICS = new Set([
  ...Object.keys(ALU), ...Object.keys(GRP3), ...Object.keys(SHIFT), ...Object.keys(JCC),
  ...Object.keys(LOOPS), ...Object.keys(SIMPLE), ...Object.keys(PREFIX), ...Object.keys(STRING_OPS),
  ...OTHER,
]);
const RESERVED = new Set([
  ...Object.keys(REG8), ...Object.keys(REG16), ...Object.keys(SREG), 'BYTE', 'WORD', 'DWORD',
  'PTR', 'OFFSET', 'SEG', 'SHORT', 'NEAR', 'FAR', 'DUP', 'MOD', 'SHL', 'SHR', 'AND', 'OR', 'XOR',
  'NOT', 'HIGH', 'LOW', 'LENGTH', 'SIZE', 'TYPE', 'DB', 'DW', 'DD', 'EQU', 'ORG', 'END',
]);

class AsmError extends Error {}
const fail = (msg) => { throw new AsmError(msg); };

// ---------------------------------------------------------------- lexical helpers

function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === "'" || c === '"') q = c;
    else if (c === ';') return line.slice(0, i);
  }
  return line;
}

// Split on a separator at nesting depth 0 (outside quotes, (), []).
function splitTop(s, sep = ',') {
  const out = [];
  let depth = 0, q = null, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === "'" || c === '"') q = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === sep && depth === 0) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out.map((x) => x.trim());
}

export function parseNumber(text) {
  const s = text.toUpperCase().replace(/_/g, '');
  let m;
  if ((m = /^0X([0-9A-F]+)$/.exec(s))) return parseInt(m[1], 16);
  if ((m = /^([0-9][0-9A-F]*)H$/.exec(s))) return parseInt(m[1], 16);
  if ((m = /^([01]+)[BY]$/.exec(s))) return parseInt(m[1], 2);
  if ((m = /^0B([01]+)$/.exec(s))) return parseInt(m[1], 2);
  if ((m = /^([0-7]+)[OQ]$/.exec(s))) return parseInt(m[1], 8);
  if ((m = /^([0-9]+)[DT]?$/.exec(s))) return parseInt(m[1], 10);
  fail(`Invalid number '${text}' (hex numbers need an 'h' suffix and must start with a digit, e.g. 0FFh)`);
}

const ID_START = /[A-Za-z_@?]/;
const ID_CHAR = /[A-Za-z0-9_@?$]/;

function tokenize(s) {
  const toks = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1, str = '';
      for (;;) {
        if (j >= s.length) fail('Unterminated string literal');
        if (s[j] === c) {
          if (s[j + 1] === c) { str += c; j += 2; continue; }
          break;
        }
        str += s[j++];
      }
      toks.push({ t: 'str', v: str });
      i = j + 1;
      continue;
    }
    if (c >= '0' && c <= '9') {
      let j = i;
      while (j < s.length && /[0-9A-Za-z_]/.test(s[j])) j++;
      toks.push({ t: 'num', v: parseNumber(s.slice(i, j)) });
      i = j;
      continue;
    }
    if (ID_START.test(c) && !(c === '?' && !(i + 1 < s.length && ID_CHAR.test(s[i + 1])))) {
      let j = i + 1;
      while (j < s.length && ID_CHAR.test(s[j])) j++;
      const raw = s.slice(i, j);
      toks.push({ t: 'id', v: raw.toUpperCase(), raw });
      i = j;
      continue;
    }
    if ('+-*/()[],:$?.'.includes(c)) { toks.push({ t: 'op', v: c }); i++; continue; }
    fail(`Unexpected character '${c}'`);
  }
  return toks;
}

// ---------------------------------------------------------------- expressions

const V = (v, extra) => ({
  v, regs: [], mem: false, type: 0, fwd: false, undef: false, rel: false, kind: null, count: 0, ...extra,
});
const ADDR_REGS = new Set(['BX', 'BP', 'SI', 'DI']);

function plain(a, what) {
  if (a.regs.length) fail(`Registers cannot be used with '${what}'`);
  return a;
}

class Expr {
  constructor(toks, ctx) { this.t = toks; this.p = 0; this.ctx = ctx; this.depth = 0; this.segOv = null; }
  peek(o = 0) { return this.t[this.p + o]; }
  eof() { return this.p >= this.t.length; }
  isOp(v) { const k = this.peek(); return !!k && k.t === 'op' && k.v === v; }
  isId(v) { const k = this.peek(); return !!k && k.t === 'id' && k.v === v; }
  next() { return this.t[this.p++]; }
  expect(v) {
    if (!this.isOp(v)) fail(`Expected '${v}'${this.eof() ? ' at end of expression' : ` but found '${this.tokText(this.peek())}'`}`);
    this.p++;
  }
  tokText(k) { return k.t === 'id' ? k.raw : k.t === 'str' ? `'${k.v}'` : String(k.v); }

  binNum(a, b, f) {
    plain(a, 'arithmetic'); plain(b, 'arithmetic');
    return V(f(a.v, b.v), { fwd: a.fwd || b.fwd, undef: a.undef || b.undef });
  }
  parse() { return this.parseOr(); }
  parseOr() {
    let a = this.parseAnd();
    while (this.isId('OR') || this.isId('XOR')) {
      const op = this.next().v;
      const b = this.parseAnd();
      a = this.binNum(a, b, op === 'OR' ? (x, y) => x | y : (x, y) => x ^ y);
    }
    return a;
  }
  parseAnd() {
    let a = this.parseNot();
    while (this.isId('AND')) { this.next(); a = this.binNum(a, this.parseNot(), (x, y) => x & y); }
    return a;
  }
  parseNot() {
    if (this.isId('NOT')) {
      this.next();
      const a = plain(this.parseNot(), 'NOT');
      return V(~a.v & 0xffff, { fwd: a.fwd, undef: a.undef });
    }
    return this.parseAdd();
  }
  parseAdd() {
    let a = this.parseMul();
    while (this.isOp('+') || this.isOp('-')) {
      const op = this.next().v;
      const b = this.parseMul();
      a = op === '+' ? this.add(a, b) : this.sub(a, b);
    }
    return a;
  }
  add(a, b) {
    return V(a.v + b.v, {
      regs: [...a.regs, ...b.regs], mem: a.mem || b.mem, type: a.type || b.type,
      fwd: a.fwd || b.fwd, undef: a.undef || b.undef, rel: a.rel || b.rel,
      kind: a.kind || b.kind, count: a.count || b.count,
    });
  }
  sub(a, b) {
    if (b.regs.length) fail('A register cannot be subtracted');
    const both = a.rel && b.rel;
    return V(a.v - b.v, {
      regs: a.regs, mem: both ? a.regs.length > 0 : a.mem, type: both ? 0 : a.type,
      fwd: a.fwd || b.fwd, undef: a.undef || b.undef, rel: a.rel && !b.rel,
      kind: both ? null : a.kind, count: a.count,
    });
  }
  parseMul() {
    let a = this.parseUnary();
    for (;;) {
      let f = null;
      if (this.isOp('*')) f = (x, y) => x * y;
      else if (this.isOp('/')) f = (x, y) => { if (y === 0) fail('Division by zero in expression'); return Math.trunc(x / y); };
      else if (this.isId('MOD')) f = (x, y) => { if (y === 0) fail('Division by zero in expression'); return x % y; };
      else if (this.isId('SHL')) f = (x, y) => x << y;
      else if (this.isId('SHR')) f = (x, y) => x >>> y;
      if (!f) return a;
      this.next();
      a = this.binNum(a, this.parseUnary(), f);
    }
  }
  parseUnary() {
    if (this.isOp('-')) {
      this.next();
      const a = plain(this.parseUnary(), 'unary minus');
      return V(-a.v, { fwd: a.fwd, undef: a.undef });
    }
    if (this.isOp('+')) { this.next(); return this.parseUnary(); }
    const k = this.peek();
    if (k && k.t === 'id') {
      switch (k.v) {
        case 'OFFSET': {
          this.next();
          const a = plain(this.parseUnary(), 'OFFSET');
          return V(a.v, { fwd: a.fwd, undef: a.undef, rel: true });
        }
        case 'SEG': {
          this.next();
          const a = this.parseUnary();
          return V(this.ctx.segment, { fwd: a.fwd, undef: a.undef });
        }
        case 'HIGH': case 'LOW': {
          this.next();
          const a = plain(this.parseUnary(), k.v);
          return V(k.v === 'HIGH' ? (a.v >> 8) & 0xff : a.v & 0xff, { fwd: a.fwd, undef: a.undef });
        }
        case 'LENGTH': case 'SIZE': case 'TYPE': case 'LENGTHOF': case 'SIZEOF': {
          this.next();
          const a = this.parseUnary();
          let v;
          if (k.v === 'TYPE') v = a.type || (a.kind === 'label' ? 0xfffe : 0);
          else if (k.v === 'LENGTH' || k.v === 'LENGTHOF') v = a.count || 1;
          else v = (a.count || 1) * (a.type || 1);
          return V(v, { fwd: a.fwd, undef: a.undef });
        }
        default:
      }
    }
    return this.parsePostfix();
  }
  parsePostfix() {
    let a = this.parsePrimary();
    while (this.isOp('[')) a = this.add(a, this.parseBracket());
    return a;
  }
  parseBracket() {
    this.expect('[');
    this.depth++;
    const e = this.parseOr();
    this.expect(']');
    this.depth--;
    return { ...e, mem: true };
  }
  parsePrimary() {
    const k = this.peek();
    if (!k) fail('Missing operand / expression');
    if (k.t === 'num') { this.next(); return V(k.v); }
    if (k.t === 'str') {
      this.next();
      if (k.v.length === 0) fail('Empty character literal');
      if (k.v.length > 2) fail(`String '${k.v}' is too long to be used as a number`);
      let v = 0;
      for (const ch of k.v) v = (v << 8) | (ch.charCodeAt(0) & 0xff);
      return V(v);
    }
    if (k.t === 'op') {
      if (k.v === '(') { this.next(); const e = this.parseOr(); this.expect(')'); return e; }
      if (k.v === '[') return this.parseBracket();
      if (k.v === '$') { this.next(); return V(this.ctx.lc, { rel: true }); }
      if (k.v === '?') fail("'?' is only allowed in DB/DW/DD");
      fail(`Unexpected '${k.v}'`);
    }
    // identifier
    this.next();
    const name = k.v;
    if (name in SREG && this.isOp(':')) {
      if (this.segOv) fail('Only one segment override allowed');
      this.next();
      this.segOv = name;
      return this.parsePrimary();
    }
    if (name in REG16 || name in REG8 || name in SREG) {
      if (!ADDR_REGS.has(name)) fail(`Register ${name} cannot be used in an address (only BX, BP, SI, DI)`);
      if (this.depth === 0) fail(`Register ${name} must be inside brackets, e.g. [${name}]`);
      return V(0, { regs: [name], mem: true });
    }
    if (RESERVED.has(name) && !['MOD', 'SHL', 'SHR'].includes(name)) fail(`Unexpected '${k.raw}'`);
    return this.ctx.lookup(name, k.raw);
  }
}

// ---------------------------------------------------------------- operands

const SIZE_KW = { BYTE: 1, WORD: 2, DWORD: 4, FAR: 4, NEAR: 2, SHORT: 2 };

function parseOperand(text, ctx) {
  if (!text) fail('Missing operand');
  const toks = tokenize(text);
  let p = 0, size = 0, kw = null, seg = null;
  for (;;) {
    const k = toks[p];
    if (!k || k.t !== 'id') break;
    if (k.v in SIZE_KW) {
      const hasPtr = toks[p + 1] && toks[p + 1].t === 'id' && toks[p + 1].v === 'PTR';
      kw = k.v;
      size = SIZE_KW[k.v];
      p += hasPtr ? 2 : 1;
      continue;
    }
    if (k.v === 'PTR') fail("'PTR' must follow BYTE, WORD, DWORD, NEAR or FAR");
    if (k.v in SREG && toks[p + 1] && toks[p + 1].t === 'op' && toks[p + 1].v === ':') {
      if (seg) fail('Only one segment override allowed');
      seg = k.v;
      p += 2;
      continue;
    }
    break;
  }
  const rest = toks.slice(p);
  if (!rest.length) fail(`Incomplete operand '${text}'`);
  if (rest.length === 1 && rest[0].t === 'id') {
    const n = rest[0].v;
    if (n in REG8 || n in REG16 || n in SREG) {
      if (seg) fail(`Segment override cannot be applied to register ${n}`);
      if (n in REG8) return { k: 'reg', name: n, r: REG8[n], size: 1, kw };
      if (n in REG16) return { k: 'reg', name: n, r: REG16[n], size: 2, kw };
      return { k: 'sreg', name: n, r: SREG[n], size: 2, kw };
    }
  }
  const ex = new Expr(rest, ctx);
  const val = ex.parse();
  if (ex.segOv) { if (seg) fail('Only one segment override allowed'); seg = ex.segOv; }
  if (ex.isOp(':')) {
    ex.next();
    const off = ex.parse();
    if (!ex.eof()) fail(`Unexpected '${ex.tokText(ex.peek())}'`);
    plain(val, 'far address'); plain(off, 'far address');
    return { k: 'far', seg: val.v, off: off.v, fwd: val.fwd || off.fwd, undef: val.undef || off.undef };
  }
  if (!ex.eof()) fail(`Unexpected '${ex.tokText(ex.peek())}' in operand '${text}'`);
  if (val.regs.length || val.mem || seg) {
    let base = null, index = null;
    for (const r of val.regs) {
      if (r === 'BX' || r === 'BP') { if (base) fail(`Invalid address: two base registers (${base}, ${r})`); base = r; }
      else { if (index) fail(`Invalid address: two index registers (${index}, ${r})`); index = r; }
    }
    return {
      k: 'mem', base, index, disp: val.v, fwd: val.fwd, undef: val.undef, seg, kw,
      size: kw ? size : val.type,
    };
  }
  return { k: 'imm', v: val.v, fwd: val.fwd, undef: val.undef, rel: val.rel, kw, kind: val.kind };
}

// ---------------------------------------------------------------- encoding helpers

const RM = { 'BX+SI': 0, 'BX+DI': 1, 'BP+SI': 2, 'BP+DI': 3, SI: 4, DI: 5, BP: 6, BX: 7 };

function fitsS8(v) {
  if (v < -32768 || v > 65535) return false;
  const w = v & 0xffff;
  return w <= 0x7f || w >= 0xff80;
}
function chk8(v, what = 'byte') {
  if (v < -128 || v > 255) fail(`Value ${v} out of range for a ${what} (-128..255)`);
  return v & 0xff;
}
function chk16(v) {
  if (v < -32768 || v > 65535) fail(`Value ${v} out of range for a word (-32768..65535)`);
  return v & 0xffff;
}
const le16 = (v) => [v & 0xff, (v >> 8) & 0xff];

function bump(st, key, lvl, ctx) {
  const cur = st[key] || 0;
  if (lvl > cur) { st[key] = lvl; ctx.changed = true; return lvl; }
  return cur;
}

// Returns { pfx: [segment override], mr: [modrm, disp...] }
function modrm(st, ctx, op, reg) {
  if (op.k === 'reg' || op.k === 'sreg') return { pfx: [], mr: [0xc0 | (reg << 3) | op.r] };
  if (op.k !== 'mem') fail('Expected a register or memory operand');
  const pfx = op.seg ? [SEG_PREFIX[op.seg]] : [];
  const d = op.disp;
  if (d < -32768 || d > 65535) fail(`Displacement ${d} out of range`);
  if (!op.base && !op.index) return { pfx, mr: [(reg << 3) | 6, ...le16(d & 0xffff)] };
  const key = op.base && op.index ? `${op.base}+${op.index}` : op.base || op.index;
  const rm = RM[key];
  const d16 = d & 0xffff;
  let lvl;
  if (op.fwd) lvl = 2;
  else if (d16 === 0) lvl = 0;
  else if (d16 <= 0x7f || d16 >= 0xff80) lvl = 1;
  else lvl = 2;
  if (rm === 6 && lvl === 0) lvl = 1; // [BP] needs an explicit disp8 of 0
  lvl = bump(st, 'dl', lvl, ctx);
  if (lvl === 0) return { pfx, mr: [(reg << 3) | rm] };
  if (lvl === 1) return { pfx, mr: [0x40 | (reg << 3) | rm, d16 & 0xff] };
  return { pfx, mr: [0x80 | (reg << 3) | rm, ...le16(d16)] };
}

function emitRM(st, ctx, opcode, op, reg, tail = []) {
  const e = modrm(st, ctx, op, reg);
  return [...e.pfx, ...[].concat(opcode), ...e.mr, ...tail];
}

const isRM = (o) => o.k === 'reg' || o.k === 'mem';
const isAcc = (o) => o.k === 'reg' && o.r === 0;
const sizeName = (s) => (s === 1 ? '8-bit' : s === 2 ? '16-bit' : '32-bit');
const opDesc = (o) => (o.k === 'reg' || o.k === 'sreg' ? o.name : 'memory operand');

function opSize(o) { return o.k === 'reg' || o.k === 'sreg' || o.k === 'mem' ? o.size || 0 : 0; }

function resolveSize(a, b) {
  const sa = opSize(a), sb = b ? opSize(b) : 0;
  if (sa && sb && sa !== sb) {
    fail(`Operand size mismatch: ${opDesc(a)} is ${sizeName(sa)} but ${opDesc(b)} is ${sizeName(sb)}`
      + (a.k === 'mem' || b.k === 'mem' ? ' (use BYTE PTR / WORD PTR)' : ''));
  }
  const s = sa || sb;
  if (!s) fail('Operand size ambiguous, use BYTE PTR / WORD PTR');
  if (s === 4) fail('32-bit (DWORD) operand not allowed here');
  return s;
}

function immVal(o) {
  if (o.k !== 'imm') fail('Expected an immediate value');
  return o.v;
}

function relTarget(o, mn) {
  if (o.k !== 'imm') fail(`${mn} needs a label or address as target`);
  return o.v;
}

// ---------------------------------------------------------------- instruction encoder

function encodeInstr(st, mn, ops, ctx, pre) {
  const n = ops.length;
  const need = (k) => {
    if (n !== k) fail(`${mn} expects ${k === 0 ? 'no operands' : k === 1 ? '1 operand' : `${k} operands`}, got ${n}`);
  };
  const [a, b] = ops;

  if (mn in SIMPLE) {
    if (mn === 'XLATB' && n === 1 && a.k === 'mem') return [...(a.seg ? [SEG_PREFIX[a.seg]] : []), 0xd7];
    need(0);
    return [SIMPLE[mn]];
  }

  if (mn in ALU) {
    need(2);
    const ext = ALU[mn];
    if (b.k === 'imm') {
      if (!isRM(a)) fail(`${mn}: invalid destination ${opDesc(a)}`);
      const s = resolveSize(a);
      if (s === 1) {
        if (isAcc(a)) return [ext * 8 + 4, chk8(b.v)];
        return emitRM(st, ctx, 0x80, a, ext, [chk8(b.v)]);
      }
      const v = chk16(b.v);
      const lvl = bump(st, 'il', !b.fwd && fitsS8(b.v) ? 1 : 2, ctx);
      if (lvl === 1) return emitRM(st, ctx, 0x83, a, ext, [v & 0xff]);
      if (isAcc(a)) return [ext * 8 + 5, ...le16(v)];
      return emitRM(st, ctx, 0x81, a, ext, le16(v));
    }
    if (a.k === 'reg' && isRM(b)) {
      const s = resolveSize(a, b);
      return emitRM(st, ctx, ext * 8 + 2 + (s === 2 ? 1 : 0), b, a.r);
    }
    if (a.k === 'mem' && b.k === 'reg') {
      const s = resolveSize(a, b);
      return emitRM(st, ctx, ext * 8 + (s === 2 ? 1 : 0), a, b.r);
    }
    if (a.k === 'mem' && b.k === 'mem') fail(`${mn}: both operands cannot be memory`);
    fail(`${mn}: invalid operand combination`);
  }

  if (mn in GRP3) {
    need(1);
    if (!isRM(a)) fail(`${mn}: operand must be a register or memory`);
    const s = resolveSize(a);
    return emitRM(st, ctx, s === 2 ? 0xf7 : 0xf6, a, GRP3[mn]);
  }

  if (mn in SHIFT) {
    need(2);
    if (!isRM(a)) fail(`${mn}: operand must be a register or memory`);
    const s = resolveSize(a);
    const w = s === 2 ? 1 : 0;
    if (b.k === 'reg' && b.name === 'CL') return emitRM(st, ctx, 0xd2 + w, a, SHIFT[mn]);
    if (b.k !== 'imm') fail(`${mn}: count must be 1 or CL`);
    const cnt = b.v;
    if (cnt === 1) return emitRM(st, ctx, 0xd0 + w, a, SHIFT[mn]);
    if (cnt < 1 || cnt > 16) fail(`${mn}: count must be 1 or CL (8086 has no shift by immediate)`);
    ctx.warn(`8086 has no shift by immediate: emitted ${cnt} × '${mn} ..., 1' (use CL for large counts)`);
    const one = emitRM(st, ctx, 0xd0 + w, a, SHIFT[mn]);
    const out = [];
    for (let i = 0; i < cnt; i++) out.push(...one);
    return out;
  }

  if (mn in JCC) {
    need(1);
    const target = relTarget(a, mn);
    const op = JCC[mn];
    let lvl = st.jl || 0;
    if (a.kw === 'NEAR') lvl = 1;
    if (a.kw === 'SHORT') lvl = 0;
    const r8 = target - (ctx.lc + pre + 2);
    if (lvl === 0 && !a.undef && (r8 < -128 || r8 > 127)) {
      if (a.kw === 'SHORT') fail(`${mn} SHORT target out of range (${r8} bytes)`);
      lvl = 1;
    }
    lvl = bump(st, 'jl', lvl, ctx);
    if (lvl === 0) return [op, a.undef ? 0 : r8 & 0xff];
    if (a.kw !== 'NEAR') ctx.warn(`${mn} target out of short range: expanded to inverted jump + JMP NEAR (5 bytes)`);
    const r16 = target - (ctx.lc + pre + 5);
    return [op ^ 1, 3, 0xe9, ...le16(r16 & 0xffff)];
  }

  if (mn in LOOPS) {
    need(1);
    const target = relTarget(a, mn);
    const r8 = target - (ctx.lc + pre + 2);
    if (!a.undef && (r8 < -128 || r8 > 127)) fail(`${mn} target out of range (${r8} bytes; must be -128..127)`);
    return [LOOPS[mn], a.undef ? 0 : r8 & 0xff];
  }

  if (mn in STRING_OPS) {
    const base = STRING_OPS[mn];
    if (n === 0) fail(`${mn} needs operands to know the size; use ${mn}B or ${mn}W`);
    if (n > 2) fail(`${mn}: too many operands`);
    let s = 0, src = null;
    for (const o of ops) {
      if (o.k !== 'mem') fail(`${mn}: operands must be memory ([SI] / ES:[DI])`);
      if (o.size) s = s || o.size;
    }
    if (!s) fail('Operand size ambiguous, use BYTE PTR / WORD PTR');
    if (mn === 'MOVS') src = ops[1];
    else if (mn === 'CMPS' || mn === 'LODS') src = ops[0];
    if (mn === 'MOVS' || mn === 'CMPS') need(2); else need(1);
    const pfx = src && src.seg && src.seg !== 'DS' ? [SEG_PREFIX[src.seg]] : [];
    return [...pfx, base + (s === 2 ? 1 : 0)];
  }

  switch (mn) {
    case 'MOV': {
      need(2);
      if (a.k === 'sreg' || b.k === 'sreg') {
        if (a.k === 'sreg' && b.k === 'sreg') fail('MOV between two segment registers is not allowed');
        if (a.k === 'sreg') {
          if (a.name === 'CS') fail('Cannot MOV into CS (use a far JMP)');
          if (b.k === 'imm') fail(`Cannot MOV an immediate into ${a.name}; load a register first (MOV AX, value / MOV ${a.name}, AX)`);
          if (b.k === 'reg' && b.size !== 2) fail(`MOV ${a.name}: source must be a 16-bit register`);
          if (b.k === 'mem' && b.size && b.size !== 2) fail(`MOV ${a.name}: memory operand must be a word`);
          return emitRM(st, ctx, 0x8e, b, a.r);
        }
        if (a.k === 'reg' && a.size !== 2) fail(`MOV: destination must be a 16-bit register`);
        if (a.k === 'mem' && a.size && a.size !== 2) fail('MOV: memory operand must be a word');
        if (a.k === 'imm') fail('MOV: invalid destination');
        return emitRM(st, ctx, 0x8c, a, b.r);
      }
      if (b.k === 'imm') {
        const s = resolveSize(a);
        if (a.k === 'reg') return s === 1 ? [0xb0 + a.r, chk8(b.v)] : [0xb8 + a.r, ...le16(chk16(b.v))];
        if (a.k === 'mem') return emitRM(st, ctx, s === 1 ? 0xc6 : 0xc7, a, 0, s === 1 ? [chk8(b.v)] : le16(chk16(b.v)));
        fail('MOV: invalid destination');
      }
      if (a.k === 'reg' && b.k === 'reg') {
        const s = resolveSize(a, b);
        return [s === 2 ? 0x8b : 0x8a, 0xc0 | (a.r << 3) | b.r];
      }
      if (a.k === 'reg' && b.k === 'mem') {
        const s = resolveSize(a, b);
        if (a.r === 0 && !b.base && !b.index) return [...(b.seg ? [SEG_PREFIX[b.seg]] : []), s === 2 ? 0xa1 : 0xa0, ...le16(b.disp & 0xffff)];
        return emitRM(st, ctx, s === 2 ? 0x8b : 0x8a, b, a.r);
      }
      if (a.k === 'mem' && b.k === 'reg') {
        const s = resolveSize(a, b);
        if (b.r === 0 && !a.base && !a.index) return [...(a.seg ? [SEG_PREFIX[a.seg]] : []), s === 2 ? 0xa3 : 0xa2, ...le16(a.disp & 0xffff)];
        return emitRM(st, ctx, s === 2 ? 0x89 : 0x88, a, b.r);
      }
      if (a.k === 'mem' && b.k === 'mem') fail('MOV: both operands cannot be memory (move through a register)');
      fail('MOV: invalid operand combination');
    }
    case 'PUSH': case 'POP': {
      need(1);
      const push = mn === 'PUSH';
      if (a.k === 'imm') fail(push ? 'PUSH immediate is not available on the 8086 (load a register first)' : 'POP needs a register or memory operand');
      if (a.k === 'sreg') {
        if (!push && a.name === 'CS') fail('POP CS is not allowed');
        return [(push ? 0x06 : 0x07) + a.r * 8];
      }
      if (a.k === 'reg') {
        if (a.size !== 2) fail(`${mn} needs a 16-bit register`);
        return [(push ? 0x50 : 0x58) + a.r];
      }
      if (a.k === 'mem') {
        if (a.size && a.size !== 2) fail(`${mn} needs a word operand`);
        return push ? emitRM(st, ctx, 0xff, a, 6) : emitRM(st, ctx, 0x8f, a, 0);
      }
      fail(`${mn}: invalid operand`);
    }
    case 'XCHG': {
      need(2);
      if (!isRM(a) || !isRM(b)) fail('XCHG needs register/memory operands');
      const s = resolveSize(a, b);
      if (s === 2 && a.k === 'reg' && b.k === 'reg' && (a.r === 0 || b.r === 0)) return [0x90 + (a.r === 0 ? b.r : a.r)];
      if (a.k === 'reg' && b.k === 'reg') return [s === 2 ? 0x87 : 0x86, 0xc0 | (b.r << 3) | a.r];
      if (a.k === 'mem' && b.k === 'mem') fail('XCHG: both operands cannot be memory');
      const [m, r] = a.k === 'mem' ? [a, b] : [b, a];
      return emitRM(st, ctx, s === 2 ? 0x87 : 0x86, m, r.r);
    }
    case 'IN': {
      need(2);
      if (!isAcc(a)) fail('IN destination must be AL or AX');
      const w = a.size === 2 ? 1 : 0;
      if (b.k === 'reg' && b.name === 'DX') return [0xec + w];
      if (b.k === 'imm') {
        if (b.v < 0 || b.v > 255) fail('IN port number must be 0..255 (use DX for larger ports)');
        return [0xe4 + w, b.v];
      }
      fail('IN source must be a port number (0..255) or DX');
    }
    case 'OUT': {
      need(2);
      if (!isAcc(b)) fail('OUT source must be AL or AX');
      const w = b.size === 2 ? 1 : 0;
      if (a.k === 'reg' && a.name === 'DX') return [0xee + w];
      if (a.k === 'imm') {
        if (a.v < 0 || a.v > 255) fail('OUT port number must be 0..255 (use DX for larger ports)');
        return [0xe6 + w, a.v];
      }
      fail('OUT destination must be a port number (0..255) or DX');
    }
    case 'XLAT': {
      if (n > 1) fail('XLAT takes at most one operand');
      if (n === 1 && a.k === 'mem' && a.seg) return [SEG_PREFIX[a.seg], 0xd7];
      return [0xd7];
    }
    case 'LEA': case 'LDS': case 'LES': {
      need(2);
      if (a.k !== 'reg' || a.size !== 2) fail(`${mn} destination must be a 16-bit register`);
      if (b.k !== 'mem') fail(`${mn} source must be a memory operand`);
      return emitRM(st, ctx, { LEA: 0x8d, LDS: 0xc5, LES: 0xc4 }[mn], b, a.r);
    }
    case 'INC': case 'DEC': {
      need(1);
      const ext = mn === 'INC' ? 0 : 1;
      if (!isRM(a)) fail(`${mn}: operand must be a register or memory`);
      const s = resolveSize(a);
      if (a.k === 'reg' && s === 2) return [(ext ? 0x48 : 0x40) + a.r];
      return emitRM(st, ctx, s === 2 ? 0xff : 0xfe, a, ext);
    }
    case 'TEST': {
      need(2);
      if (b.k === 'imm' || a.k === 'imm') {
        const [d, i] = b.k === 'imm' ? [a, b] : [b, a];
        if (!isRM(d)) fail('TEST: invalid operand');
        const s = resolveSize(d);
        if (isAcc(d)) return s === 1 ? [0xa8, chk8(i.v)] : [0xa9, ...le16(chk16(i.v))];
        return emitRM(st, ctx, s === 1 ? 0xf6 : 0xf7, d, 0, s === 1 ? [chk8(i.v)] : le16(chk16(i.v)));
      }
      if (!isRM(a) || !isRM(b)) fail('TEST: invalid operands');
      const s = resolveSize(a, b);
      if (a.k === 'reg' && b.k === 'reg') return [s === 2 ? 0x85 : 0x84, 0xc0 | (b.r << 3) | a.r];
      if (a.k === 'mem' && b.k === 'mem') fail('TEST: both operands cannot be memory');
      const [m, r] = a.k === 'mem' ? [a, b] : [b, a];
      return emitRM(st, ctx, s === 2 ? 0x85 : 0x84, m, r.r);
    }
    case 'JMP': case 'CALL': {
      need(1);
      const call = mn === 'CALL';
      if (a.k === 'far') return [call ? 0x9a : 0xea, ...le16(chk16(a.off)), ...le16(chk16(a.seg))];
      if (a.k === 'reg') {
        if (a.size !== 2) fail(`${mn} through a register needs a 16-bit register`);
        return [0xff, 0xc0 | ((call ? 2 : 4) << 3) | a.r];
      }
      if (a.k === 'mem') {
        const far = a.size === 4;
        if (a.size === 1) fail(`${mn}: memory operand must be WORD PTR (near) or DWORD PTR (far)`);
        return emitRM(st, ctx, 0xff, a, call ? (far ? 3 : 2) : (far ? 5 : 4));
      }
      if (a.k !== 'imm') fail(`${mn}: invalid target`);
      if (a.kw === 'FAR') return [call ? 0x9a : 0xea, ...le16(a.v & 0xffff), ...le16(ctx.segment)];
      if (call) {
        if (a.kw === 'SHORT') fail('CALL cannot be SHORT');
        return [0xe8, ...le16((a.v - (ctx.lc + pre + 3)) & 0xffff)];
      }
      let lvl = st.jl || 0;
      if (a.kw === 'NEAR') lvl = 1;
      const r8 = a.v - (ctx.lc + pre + 2);
      if (lvl === 0 && !a.undef && (r8 < -128 || r8 > 127)) {
        if (a.kw === 'SHORT') fail(`JMP SHORT target out of range (${r8} bytes)`);
        lvl = 1;
      }
      if (a.kw !== 'SHORT') lvl = bump(st, 'jl', lvl, ctx);
      if (lvl === 0) return [0xeb, a.undef ? 0 : r8 & 0xff];
      return [0xe9, ...le16((a.v - (ctx.lc + pre + 3)) & 0xffff)];
    }
    case 'RET': case 'RETN': case 'RETF': {
      const far = mn === 'RETF';
      if (n === 0) return [far ? 0xcb : 0xc3];
      need(1);
      return [far ? 0xca : 0xc2, ...le16(chk16(immVal(a)))];
    }
    case 'INT': {
      need(1);
      const v = immVal(a);
      if (v < 0 || v > 255) fail('Interrupt number must be 0..255');
      return v === 3 ? [0xcc] : [0xcd, v];
    }
    case 'AAM': case 'AAD': {
      const op = mn === 'AAM' ? 0xd4 : 0xd5;
      if (n === 0) return [op, 0x0a];
      need(1);
      return [op, chk8(immVal(a))];
    }
    default:
  }
  fail(`Unknown instruction '${mn}'`);
}

// ---------------------------------------------------------------- line parser

const NAME_RE = /^([A-Za-z_@?][\w@?$]*)/;
const NAMED_DIR = new Set(['EQU', 'DB', 'DW', 'DD', 'PROC', 'ENDP', 'SEGMENT', 'ENDS', 'LABEL', 'GROUP', 'STRUC', 'MACRO']);

function parseLine(raw, line) {
  const st = { line, source: raw, labels: [], kind: 'empty', prefixes: [], dl: 0, il: 0, jl: 0 };
  let s = stripComment(raw).trim();
  if (!s) return st;
  // leading "label:" (but not a segment prefix like "ES:")
  for (;;) {
    const m = /^([A-Za-z_@?][\w@?$]*)\s*:(?!:)\s*/.exec(s);
    if (!m || m[1].toUpperCase() in SREG) break;
    st.labels.push(m[1]);
    s = s.slice(m[0].length);
  }
  st.kind = 'label';
  if (!s) return st;
  if (s[0] === '#') { st.kind = 'ignore'; return st; } // emu8086 "#make_COM#" style lines

  // "name = expr"
  let m = /^([A-Za-z_@?][\w@?$]*)\s*=(?!=)\s*(.*)$/.exec(s);
  if (m) { Object.assign(st, { kind: 'equ', name: m[1], text: m[2], redefinable: true }); return st; }
  // "name DIRECTIVE ..."
  m = /^([A-Za-z_@?][\w@?$]*)\s+([A-Za-z]+)\b\s*(.*)$/.exec(s);
  if (m && NAMED_DIR.has(m[2].toUpperCase()) && !MNEMONICS.has(m[1].toUpperCase())) {
    const d = m[2].toUpperCase();
    const name = m[1], text = m[3];
    switch (d) {
      case 'EQU': Object.assign(st, { kind: 'equ', name, text }); return st;
      case 'DB': case 'DW': case 'DD':
        Object.assign(st, { kind: 'data', name, size: { DB: 1, DW: 2, DD: 4 }[d], text });
        return st;
      case 'PROC': st.labels.push(name); st.kind = 'label'; return st;
      case 'ENDP': case 'GROUP': st.kind = 'ignore'; return st;
      case 'SEGMENT': Object.assign(st, { kind: 'segment', name }); return st;
      case 'ENDS': st.kind = 'ends'; return st;
      case 'LABEL': {
        const t = text.trim().toUpperCase();
        const type = { BYTE: 1, WORD: 2, DWORD: 4 }[t];
        if (type) Object.assign(st, { kind: 'labeldir', name, type });
        else if (t === 'NEAR' || t === 'FAR' || t === '') { st.labels.push(name); st.kind = 'label'; }
        else st.error = `LABEL type must be BYTE, WORD, DWORD, NEAR or FAR`;
        return st;
      }
      default: st.error = `${d} is not supported`; return st;
    }
  }
  // prefixes (REP, LOCK, ES: ...)
  for (;;) {
    m = /^(ES|CS|SS|DS)\s*:\s*/i.exec(s);
    if (m) { st.prefixes.push(m[1].toUpperCase()); s = s.slice(m[0].length); continue; }
    m = /^(REPNE|REPNZ|REPE|REPZ|REP|LOCK)(?![\w@?$])\s*/i.exec(s);
    if (m) { st.prefixes.push(m[1].toUpperCase()); s = s.slice(m[0].length); continue; }
    break;
  }
  if (!s) { st.kind = 'instr'; st.mn = null; return st; }
  m = /^(\.[\w@?$]+|[A-Za-z_@?][\w@?$]*)\s*(.*)$/.exec(s);
  if (!m) { st.error = `Cannot parse '${s}'`; return st; }
  const word = m[1].toUpperCase();
  const rest = m[2].trim();
  if (st.prefixes.length && !MNEMONICS.has(word)) { st.error = `Unknown instruction '${m[1]}'`; return st; }
  if (word.startsWith('.')) { Object.assign(st, { kind: 'dot', dir: word, text: rest }); return st; }
  switch (word) {
    case 'DB': case 'DW': case 'DD':
      Object.assign(st, { kind: 'data', name: null, size: { DB: 1, DW: 2, DD: 4 }[word], text: rest });
      return st;
    case 'ORG': Object.assign(st, { kind: 'org', text: rest }); return st;
    case 'END': Object.assign(st, { kind: 'end', text: rest }); return st;
    case 'EVEN': Object.assign(st, { kind: 'align', text: '2' }); return st;
    case 'ALIGN': Object.assign(st, { kind: 'align', text: rest || '2' }); return st;
    case 'ENDS': st.kind = 'ends'; return st;
    case 'ENDP': case 'ASSUME': case 'TITLE': case 'SUBTTL': case 'PAGE': case 'NAME':
    case 'PUBLIC': case 'EXTRN': case 'EXTERN': case 'GLOBAL':
      st.kind = 'ignore'; return st;
    case 'EQU': st.error = 'EQU needs a name: NAME EQU value'; return st;
    case 'INCLUDE': st.kind = 'warn'; st.text = 'INCLUDE is not supported (ignored)'; return st;
    default:
  }
  if (!MNEMONICS.has(word)) {
    const m2 = /^([A-Za-z]+)/.exec(rest);
    const hint = m2 && MNEMONICS.has(m2[1].toUpperCase()) ? ` (missing ':' after label '${m[1]}'?)` : '';
    st.error = `Unknown instruction '${m[1]}'${hint}`;
    return st;
  }
  if (word in PREFIX) { st.prefixes.push(word); Object.assign(st, { kind: 'instr', mn: null }); if (rest) st.error = `Unknown instruction after ${word}`; return st; }
  Object.assign(st, { kind: 'instr', mn: word, ops: rest ? splitTop(rest) : [] });
  if (st.ops.some((o) => o === '')) st.error = 'Empty operand (check the commas)';
  return st;
}

// ---------------------------------------------------------------- data directives

function dataItems(text, size, ctx) {
  const out = [];
  if (!text.trim()) fail('Missing value after D' + ({ 1: 'B', 2: 'W', 4: 'D' }[size]));
  let count = 0;
  const one = (item) => {
    const t = item.trim();
    if (!t) fail('Empty value in data list (check the commas)');
    if (t === '?') { for (let i = 0; i < size; i++) out.push(0); count++; return; }
    if (t[0] === "'" || t[0] === '"') {
      const str = tokenize(t);
      if (str.length === 1 && str[0].t === 'str') {
        const s = str[0].v;
        if (size === 1) { for (const ch of s) { out.push(ch.charCodeAt(0) & 0xff); count++; } return; }
        if (s.length <= 2) {
          let v = 0;
          for (const ch of s) v = (v << 8) | (ch.charCodeAt(0) & 0xff);
          for (let i = 0; i < size; i++) out.push((v >> (8 * i)) & 0xff);
          count++;
          return;
        }
        fail(`String too long for D${size === 2 ? 'W' : 'D'} (use DB for strings)`);
      }
    }
    const dm = /^([\s\S]*?)\bDUP\s*\(([\s\S]*)\)$/i.exec(t);
    if (dm) {
      const ex = new Expr(tokenize(dm[1]), ctx);
      const cnt = plain(ex.parse(), 'DUP').v;
      if (!ex.eof()) fail('Bad DUP count');
      if (cnt < 0 || cnt > 0x10000) fail(`DUP count ${cnt} out of range`);
      const parts = splitTop(dm[2]);
      for (let k = 0; k < cnt; k++) for (const p of parts) one(p);
      return;
    }
    const ex = new Expr(tokenize(t), ctx);
    const v = ex.parse();
    if (!ex.eof()) fail(`Unexpected '${ex.tokText(ex.peek())}' in data value`);
    plain(v, 'data');
    if (size === 1) out.push(chk8(v.v));
    else if (size === 2) out.push(...le16(chk16(v.v)));
    else if (v.rel) out.push(...le16(v.v & 0xffff), ...le16(ctx.segment));
    else { const x = v.v >>> 0; out.push(x & 0xff, (x >> 8) & 0xff, (x >> 16) & 0xff, (x >>> 24) & 0xff); }
    count++;
  };
  for (const item of splitTop(text)) one(item);
  return { bytes: out, count };
}

// ---------------------------------------------------------------- passes

function runPass(stmts, prev, opts, pass, prevCodeEnd, segNames) {
  const cur = new Map();
  const errors = [], warnings = [];
  const ctx = {
    segment: opts.segment, lc: 0, changed: false, undefs: new Set(), line: 0,
    warn: (message) => warnings.push({ line: ctx.line, message }),
    lookup(name) {
      let s = cur.get(name), fwd;
      if (s) fwd = !!s.fwd;
      else { s = prev.get(name); fwd = true; }
      if (!s) {
        if (name === '@DATA' || name === '@CODE' || name === '@STACK' || name === 'DGROUP' || segNames.has(name)) return V(opts.segment);
        // Forgiving hex: "C000h" / "FFh" without the leading 0, when no such symbol exists.
        if (/^[A-F][0-9A-F]+H$/i.test(name)) return V(parseInt(name.slice(0, -1), 16));
        ctx.undefs.add(name);
        return V(0, { fwd: true, undef: true });
      }
      if (s.kind === 'var') return V(s.value, { mem: true, type: s.type, rel: true, kind: 'var', fwd, count: s.count });
      if (s.kind === 'label') return V(s.value, { rel: true, kind: 'label', fwd });
      return { ...s.val, fwd: fwd || s.val.fwd, kind: s.val.kind === 'var' ? 'var' : 'equ' };
    },
  };
  let section = 'code';
  const dataBase = (prevCodeEnd + 1) & ~1;
  const lc = { code: opts.origin, data: dataBase };
  let codeEnd = opts.origin;
  const out = [];
  let entryName = null, entryLine = 0, firstInstr = null;

  const define = (raw, value, kind, extra = {}) => {
    const name = raw.toUpperCase();
    if (RESERVED.has(name) || name in REG8 || MNEMONICS.has(name)) fail(`'${raw}' is a reserved word and cannot be used as a name`);
    const old = cur.get(name);
    if (old && !(old.redefinable && extra.redefinable)) fail(`Duplicate symbol '${raw}' (already defined on line ${old.line})`);
    cur.set(name, { name: raw, value, kind, line: ctx.line, fwd: pass === 1 && section === 'data' && kind !== 'equ', ...extra });
  };
  const evalText = (text) => {
    const ex = new Expr(tokenize(text), ctx);
    const v = ex.parse();
    if (!ex.eof()) fail(`Unexpected '${ex.tokText(ex.peek())}'`);
    return v;
  };

  for (const st of stmts) {
    if (st.kind === 'empty') continue;
    ctx.line = st.line;
    ctx.undefs = new Set();
    const sec = section;
    const here = lc[sec];
    ctx.lc = here;
    let bytes = [], hasAddr = true;
    for (const lb of st.labels) {
      try { define(lb, here, 'label'); } catch (e) {
        if (!(e instanceof AsmError)) throw e;
        errors.push({ line: st.line, message: e.message });
      }
    }
    try {
      if (st.error) fail(st.error);
      switch (st.kind) {
        case 'label': break;
        case 'equ': {
          hasAddr = false;
          const v = evalText(st.text);
          define(st.name, v.v, 'equ', { val: { ...v, fwd: v.fwd }, redefinable: !!st.redefinable });
          break;
        }
        case 'data': {
          const r = dataItems(st.text, st.size, ctx);
          bytes = r.bytes;
          if (st.name) define(st.name, here, 'var', { type: st.size, count: r.count });
          break;
        }
        case 'labeldir': define(st.name, here, 'var', { type: st.type, count: 1 }); break;
        case 'org': {
          const v = plain(evalText(st.text), 'ORG');
          if (v.v < 0 || v.v > 0xffff) fail('ORG address must be 0..0FFFFh');
          lc[sec] = v.v;
          ctx.lc = v.v;
          hasAddr = false;
          break;
        }
        case 'align': {
          const v = plain(evalText(st.text), 'ALIGN').v;
          if (v < 1 || (v & (v - 1))) fail('ALIGN needs a power of two');
          while ((here + bytes.length) % v) bytes.push(section === 'code' ? 0x90 : 0);
          break;
        }
        case 'end': {
          hasAddr = false;
          if (st.text) { entryName = st.text.trim(); entryLine = st.line; }
          break;
        }
        case 'segment': {
          hasAddr = false;
          section = /DATA|STACK|STK|BSS|CONST|VAR/i.test(st.name) ? 'data' : 'code';
          break;
        }
        case 'ends': hasAddr = false; section = 'code'; break;
        case 'ignore': hasAddr = false; break;
        case 'warn': hasAddr = false; ctx.warn(st.text); break;
        case 'dot': {
          hasAddr = false;
          const d = st.dir;
          if (d === '.CODE') section = 'code';
          else if (d === '.DATA' || d === '.DATA?' || d === '.CONST' || d === '.FARDATA') section = 'data';
          else if (d === '.EXIT') {
            hasAddr = true;
            if (st.text) bytes = [0xb8, chk8(plain(evalText(st.text), '.EXIT').v), 0x4c, 0xcd, 0x21];
            else bytes = [0xb4, 0x4c, 0xcd, 0x21];
            if (section === 'code' && firstInstr === null) firstInstr = here;
          } else if (['.MODEL', '.STACK', '.8086', '.8087', '.STARTUP', '.LIST', '.NOLIST', '.RADIX'].includes(d)) {
            if (d === '.RADIX') ctx.warn('.RADIX is not supported (numbers are decimal unless suffixed)');
          } else if (['.186', '.286', '.386', '.486', '.586', '.686'].includes(d)) {
            ctx.warn(`${d}: only 8086 instructions are supported`);
          } else ctx.warn(`Unknown directive ${d} ignored`);
          break;
        }
        case 'instr': {
          const pfx = [];
          for (const p of st.prefixes) pfx.push(p in SEG_PREFIX ? SEG_PREFIX[p] : PREFIX[p]);
          if (st.mn) {
            const ops = st.ops.map((o) => parseOperand(o, ctx));
            bytes = [...pfx, ...encodeInstr(st, st.mn, ops, ctx, pfx.length)];
          } else bytes = pfx;
          if (section === 'code' && firstInstr === null) firstInstr = here;
          break;
        }
        default: fail('Internal: unknown statement');
      }
      if (ctx.undefs.size) errors.push({ line: st.line, message: `Undefined symbol '${[...ctx.undefs][0]}'` });
    } catch (e) {
      if (!(e instanceof AsmError)) throw e;
      const msg = ctx.undefs.size && !e.message.startsWith('Duplicate') ? `Undefined symbol '${[...ctx.undefs][0]}'` : e.message;
      errors.push({ line: st.line, message: msg });
      bytes = [];
    }
    if (st.kind !== 'org') {
      const end = here + bytes.length;
      if (end > 0x10000) {
        errors.push({ line: st.line, message: 'Program exceeds the 64 KB segment' });
        bytes = bytes.slice(0, Math.max(0, 0x10000 - here));
      }
      lc[sec] = here + bytes.length;
      if (sec === 'code') codeEnd = Math.max(codeEnd, lc.code);
    }
    out.push({ st, addr: hasAddr ? here : null, bytes });
    if (st.kind === 'end') break;
  }
  return { cur, errors, warnings, out, changed: ctx.changed, codeEnd, entryName, entryLine, firstInstr };
}

function symsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const [k, s] of a) {
    const t = b.get(k);
    if (!t || t.value !== s.value) return false;
  }
  return true;
}

export function assemble(source, options = {}) {
  const opts = {
    origin: options.origin ?? 0x0100,
    segment: options.segment ?? 0x0700,
  };
  opts.origin &= 0xffff;
  opts.segment &= 0xffff;
  const base = opts.segment * 16;
  const result = {
    errors: [], warnings: [], chunks: [], listing: [], symbols: [],
    entry: (base + opts.origin) & 0xfffff, size: 0, segment: opts.segment, entryIP: opts.origin,
  };
  try {
    const lines = String(source ?? '').split(/\r?\n/);
    const stmts = lines.map((l, i) => {
      try { return parseLine(l, i + 1); } catch (e) {
        if (!(e instanceof AsmError)) throw e;
        return { line: i + 1, source: l, labels: [], kind: 'instr', prefixes: [], error: e.message };
      }
    });
    const segNames = new Set(stmts.filter((s) => s.kind === 'segment').map((s) => s.name.toUpperCase()));
    let prev = new Map(), prevCodeEnd = opts.origin, r = null;
    let converged = false;
    for (let pass = 1; pass <= 25; pass++) {
      r = runPass(stmts, prev, opts, pass, prevCodeEnd, segNames);
      if (pass > 1 && !r.changed && symsEqual(r.cur, prev) && r.codeEnd === prevCodeEnd) { converged = true; break; }
      prev = r.cur;
      prevCodeEnd = r.codeEnd;
    }
    result.errors.push(...r.errors);
    result.warnings.push(...r.warnings);
    if (!converged) result.errors.push({ line: 1, message: 'Assembly did not converge (jump sizes keep changing)' });

    const phys = (off) => (base + off) & 0xfffff;
    const pieces = [];
    for (const o of r.out) {
      result.listing.push({ line: o.st.line, addr: o.addr === null ? null : phys(o.addr), bytes: o.bytes, source: o.st.source });
      if (o.bytes.length) pieces.push({ off: o.addr, bytes: o.bytes });
      result.size += o.bytes.length;
    }
    pieces.sort((x, y) => x.off - y.off);
    for (const p of pieces) {
      const last = result.chunks[result.chunks.length - 1];
      const a = phys(p.off);
      if (last && last.addr + last.bytes.length === a) last.bytes.push(...p.bytes);
      else result.chunks.push({ addr: a, bytes: [...p.bytes] });
    }
    for (const s of r.cur.values()) {
      const sym = { name: s.name, value: s.kind === 'equ' ? s.val.v : s.value, kind: s.kind };
      if (s.kind !== 'equ') sym.addr = phys(s.value);
      result.symbols.push(sym);
    }
    let ip = r.firstInstr ?? opts.origin;
    if (r.entryName) {
      const s = r.cur.get(r.entryName.toUpperCase());
      if (!s) result.errors.push({ line: r.entryLine, message: `END: undefined entry label '${r.entryName}'` });
      else if (s.kind === 'equ') ip = s.val.v & 0xffff;
      else ip = s.value;
    }
    result.entryIP = ip;
    result.entry = phys(ip);
    result.errors.sort((x, y) => x.line - y.line);
  } catch (e) {
    result.errors.push({ line: 1, message: `Internal assembler error: ${e && e.message}` });
  }
  return result;
}
