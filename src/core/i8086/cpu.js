// Intel 8086 CPU emulator (1 MB memory, 64K ports).
//
// Notes / approximations:
//  * FLAGS power-on value is F002h (bits 12-15 and bit 1 read as 1 on a real 8086;
//    bits 3 and 5 always 0). POPF/SAHF/IRET keep that invariant.
//  * Cycle counts follow the Intel 8086 user manual tables incl. EA clocks; variable timings
//    (MUL/DIV) use the lower bound of the documented range, the +4 penalty for word accesses
//    at odd addresses is not modelled, REP string ops cost 9 once + the per-repetition cost.
//  * One step() executes one REP iteration (IP stays on the prefix until CX = 0, as the real
//    CPU does between repetitions), so long block moves stay responsive.
//  * Undefined opcodes (0Fh, 60h-6Fh, C0h, C1h, C8h, C9h, D6h, D8h-DFh, F1h and invalid ModRM
//    extensions) stop with an 'error' status instead of executing 8086 aliases.
//  * INT n with an empty vector (0000:0000) is emulated at a high level (DOS/BIOS services).
//  * load() emulates a minimal DOS environment: INT 20h at CS:0000 and a 0 return address on the
//    stack, so a final RET terminates the program like a .COM file.
import { decode } from './disasm.js';

const CF = 0x1, PF = 0x4, AF = 0x10, ZF = 0x40, SF = 0x80, TF = 0x100, IF = 0x200, DF = 0x400, OF = 0x800;
const AX = 0, CX = 1, DX = 2, BX = 3, SP = 4, BP = 5, SI = 6, DI = 7;
const ES = 0, CS = 1, SS = 2, DS = 3;

const PARITY = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let b = i, c = 0;
  while (b) { c += b & 1; b >>= 1; }
  PARITY[i] = c & 1 ? 0 : PF;
}

const FLAG_INFO = [
  ['OF', 'O', OF, 'Overflow'], ['DF', 'D', DF, 'Direction'], ['IF', 'I', IF, 'Interrupt enable'],
  ['TF', 'T', TF, 'Trap (single step)'], ['SF', 'S', SF, 'Sign'], ['ZF', 'Z', ZF, 'Zero'],
  ['AF', 'A', AF, 'Auxiliary carry'], ['PF', 'P', PF, 'Parity'], ['CF', 'C', CF, 'Carry'],
];
const normFlags = (v) => (v & 0x0fd5) | 0xf002;
const hex = (v, d) => v.toString(16).toUpperCase().padStart(d, '0');

class Fault {
  constructor(status, message) { this.status = status; this.message = message; }
}

export class Cpu8086 {
  constructor() {
    this.memory = new Uint8Array(1 << 20);
    this.outPorts = new Uint8Array(65536);
    this.inPorts = new Uint8Array(65536);
    this.onOut = null;
    this.onConsole = null;
    this.r = new Uint16Array(8);
    this.s = new Uint16Array(4);
    this.reset();
  }

  reset() {
    this.r.fill(0);
    this.s.fill(0);
    this.ip = 0;
    this.fl = 0xf002;
    this.halted = false;
    this.stats = { cycles: 0, instructions: 0 };
    this.outPorts.fill(0);
    this.inPorts.fill(0);
    this.input = [];
    this.consoleText = '';
    this.repActive = false;
    this.lastPushed = -1;
  }

  load(result) {
    const mem = this.memory;
    let low = Infinity;
    for (const c of result.chunks || []) {
      for (let i = 0; i < c.bytes.length; i++) mem[(c.addr + i) & 0xfffff] = c.bytes[i] & 0xff;
      low = Math.min(low, c.addr);
    }
    const seg = (result.segment ?? 0x0700) & 0xffff;
    const s = this.s;
    s[CS] = s[DS] = s[ES] = s[SS] = seg;
    this.ip = (result.entryIP ?? ((result.entry ?? 0) - seg * 16)) & 0xffff;
    this.r[SP] = 0xfffe;
    const base = seg * 16;
    if (low >= base + 2) { mem[base] = 0xcd; mem[(base + 1) & 0xfffff] = 0x20; } // INT 20h at CS:0000
    mem[(base + 0xfffe) & 0xfffff] = 0;
    mem[(base + 0xffff) & 0xfffff] = 0;
    this.halted = false;
    this.repActive = false;
  }

  // ------------------------------------------------------------------ public helpers
  get pc() { return ((this.s[CS] << 4) + this.ip) & 0xfffff; }

  getState() {
    const r = this.r, s = this.s;
    return {
      AX: r[AX], BX: r[BX], CX: r[CX], DX: r[DX], SI: r[SI], DI: r[DI], BP: r[BP], SP: r[SP],
      CS: s[CS], DS: s[DS], ES: s[ES], SS: s[SS], IP: this.ip, FLAGS: this.fl,
    };
  }

  setRegister(name, value) {
    const n = String(name).toUpperCase();
    const v = Number(value) | 0;
    const R16 = { AX, CX, DX, BX, SP, BP, SI, DI };
    const R8 = { AL: 0, CL: 1, DL: 2, BL: 3, AH: 4, CH: 5, DH: 6, BH: 7 };
    const SR = { ES, CS, SS, DS };
    if (n in R16) this.r[R16[n]] = v & 0xffff;
    else if (n in R8) this.setR8(R8[n], v & 0xff);
    else if (n in SR) this.s[SR[n]] = v & 0xffff;
    else if (n === 'IP') this.ip = v & 0xffff;
    else if (n === 'FLAGS') this.fl = normFlags(v);
    else return false;
    return true;
  }

  flags() {
    return FLAG_INFO.map(([name, label, bit, title]) => ({ name, label, value: this.fl & bit ? 1 : 0, title }));
  }

  setFlag(name, bit) {
    const n = String(name).toUpperCase();
    const f = FLAG_INFO.find((x) => x[0] === n || x[1] === n);
    if (!f) return false;
    this.fl = bit ? this.fl | f[2] : this.fl & ~f[2];
    return true;
  }

  stackTop() { return ((this.s[SS] << 4) + this.r[SP]) & 0xfffff; }

  nextAfterCall() {
    const read = (a) => this.memory[a & 0xfffff];
    let d;
    try { d = decode(read, this.pc, this.s[CS]); } catch { return null; }
    const op = d.op;
    const isCall = op === 0xe8 || op === 0x9a || (op === 0xff && (d.modrmReg === 2 || d.modrmReg === 3));
    const isInt = op === 0xcd || op === 0xcc || op === 0xce;
    const isLoop = op >= 0xe0 && op <= 0xe2;
    const isRepStr = d.rep !== null && ((op >= 0xa4 && op <= 0xa7) || (op >= 0xaa && op <= 0xaf));
    if (!(isCall || isInt || isLoop || isRepStr)) return null;
    return ((this.s[CS] << 4) + ((this.ip + d.len) & 0xffff)) & 0xfffff;
  }

  pushInput(code) {
    if (typeof code === 'string') { for (const ch of code) this.pushInput(ch.charCodeAt(0)); return; }
    let c = Number(code) & 0xff;
    if (c === 10) { if (this.lastPushed === 13) { this.lastPushed = 10; return; } c = 13; }
    this.lastPushed = Number(code) & 0xff;
    this.input.push(c);
  }

  print(text) {
    if (!text) return;
    this.consoleText += text;
    if (this.consoleText.length > 65536) this.consoleText = this.consoleText.slice(-32768);
    if (this.onConsole) this.onConsole(text);
  }

  // ------------------------------------------------------------------ memory & registers
  rd8(seg, off) { return this.memory[((seg << 4) + (off & 0xffff)) & 0xfffff]; }
  rd16(seg, off) { return this.rd8(seg, off) | (this.rd8(seg, off + 1) << 8); }
  wr8(seg, off, v) { this.memory[((seg << 4) + (off & 0xffff)) & 0xfffff] = v; }
  wr16(seg, off, v) { this.wr8(seg, off, v & 0xff); this.wr8(seg, off + 1, (v >> 8) & 0xff); }
  fetch8() { const v = this.rd8(this.s[CS], this.ip); this.ip = (this.ip + 1) & 0xffff; return v; }
  fetch16() { const lo = this.fetch8(); return lo | (this.fetch8() << 8); }
  getR8(i) { return i < 4 ? this.r[i] & 0xff : this.r[i - 4] >> 8; }
  setR8(i, v) {
    if (i < 4) this.r[i] = (this.r[i] & 0xff00) | (v & 0xff);
    else this.r[i - 4] = (this.r[i - 4] & 0x00ff) | ((v & 0xff) << 8);
  }
  push(v) { this.r[SP] = (this.r[SP] - 2) & 0xffff; this.wr16(this.s[SS], this.r[SP], v); }
  pop() { const v = this.rd16(this.s[SS], this.r[SP]); this.r[SP] = (this.r[SP] + 2) & 0xffff; return v; }

  // ModRM / effective address
  modrm() {
    const b = this.fetch8();
    this.mReg = (b >> 3) & 7;
    const mod = b >> 6, rm = b & 7;
    this.mRM = rm;
    if (mod === 3) { this.isReg = true; this.eaCyc = 0; return; }
    this.isReg = false;
    const r = this.r;
    let off, seg = DS, cyc;
    switch (rm) {
      case 0: off = r[BX] + r[SI]; cyc = 7; break;
      case 1: off = r[BX] + r[DI]; cyc = 8; break;
      case 2: off = r[BP] + r[SI]; seg = SS; cyc = 8; break;
      case 3: off = r[BP] + r[DI]; seg = SS; cyc = 7; break;
      case 4: off = r[SI]; cyc = 5; break;
      case 5: off = r[DI]; cyc = 5; break;
      case 6:
        if (mod === 0) { off = this.fetch16(); cyc = 6; } else { off = r[BP]; seg = SS; cyc = 5; }
        break;
      default: off = r[BX]; cyc = 5;
    }
    if (mod === 1) { off += (this.fetch8() << 24) >> 24; cyc += 4; }
    else if (mod === 2) { off += this.fetch16(); cyc += 4; }
    if (this.segOv >= 0) { seg = this.segOv; cyc += 2; }
    this.eaSeg = this.s[seg];
    this.eaOff = off & 0xffff;
    this.eaCyc = cyc;
  }
  rm8() { return this.isReg ? this.getR8(this.mRM) : this.rd8(this.eaSeg, this.eaOff); }
  rm16() { return this.isReg ? this.r[this.mRM] : this.rd16(this.eaSeg, this.eaOff); }
  setRm8(v) { if (this.isReg) this.setR8(this.mRM, v); else this.wr8(this.eaSeg, this.eaOff, v & 0xff); }
  setRm16(v) { if (this.isReg) this.r[this.mRM] = v; else this.wr16(this.eaSeg, this.eaOff, v & 0xffff); }
  rm(w) { return w ? this.rm16() : this.rm8(); }
  setRm(w, v) { if (w) this.setRm16(v); else this.setRm8(v); }
  reg(w, i) { return w ? this.r[i] : this.getR8(i); }
  setReg(w, i, v) { if (w) this.r[i] = v & 0xffff; else this.setR8(i, v); }
  dataSeg() { return this.s[this.segOv >= 0 ? this.segOv : DS]; }

  // ------------------------------------------------------------------ flags & ALU
  szp(v, w) {
    let f = PARITY[v & 0xff];
    if (!(v & (w ? 0xffff : 0xff))) f |= ZF;
    if (v & (w ? 0x8000 : 0x80)) f |= SF;
    return f;
  }
  add(a, b, c, w) {
    const mask = w ? 0xffff : 0xff, sign = w ? 0x8000 : 0x80;
    const r = a + b + c, res = r & mask;
    let f = (this.fl & ~(CF | PF | AF | ZF | SF | OF)) | this.szp(res, w);
    if (r > mask) f |= CF;
    if ((a ^ b ^ r) & 0x10) f |= AF;
    if ((r ^ a) & (r ^ b) & sign) f |= OF;
    this.fl = f;
    return res;
  }
  sub(a, b, c, w) {
    const mask = w ? 0xffff : 0xff, sign = w ? 0x8000 : 0x80;
    const r = a - b - c, res = r & mask;
    let f = (this.fl & ~(CF | PF | AF | ZF | SF | OF)) | this.szp(res, w);
    if (r < 0) f |= CF;
    if ((a ^ b ^ r) & 0x10) f |= AF;
    if ((a ^ b) & (a ^ r) & sign) f |= OF;
    this.fl = f;
    return res;
  }
  logic(res, w) {
    this.fl = (this.fl & ~(CF | PF | AF | ZF | SF | OF)) | this.szp(res, w);
    return res;
  }
  alu(op, a, b, w) {
    const c = this.fl & CF;
    switch (op) {
      case 0: return this.add(a, b, 0, w);
      case 1: return this.logic(a | b, w);
      case 2: return this.add(a, b, c, w);
      case 3: return this.sub(a, b, c, w);
      case 4: return this.logic(a & b, w);
      case 6: return this.logic(a ^ b, w);
      default: return this.sub(a, b, 0, w); // SUB, CMP
    }
  }
  inc(v, w, d) {
    const c = this.fl & CF;
    const r = d ? this.sub(v, 1, 0, w) : this.add(v, 1, 0, w);
    this.fl = (this.fl & ~CF) | c;
    return r;
  }
  cond(c) {
    const f = this.fl;
    let r;
    switch (c >> 1) {
      case 0: r = f & OF; break;
      case 1: r = f & CF; break;
      case 2: r = f & ZF; break;
      case 3: r = f & (CF | ZF); break;
      case 4: r = f & SF; break;
      case 5: r = f & PF; break;
      case 6: r = !(f & SF) !== !(f & OF); break;
      default: r = (f & ZF) || !(f & SF) !== !(f & OF);
    }
    return (c & 1) ? !r : !!r;
  }
  setF(bit, on) { this.fl = on ? this.fl | bit : this.fl & ~bit; }

  shift(ext, v, cnt, w) {
    if (cnt === 0) return v;
    const bits = w ? 16 : 8, mask = w ? 0xffff : 0xff, msb = w ? 0x8000 : 0x80;
    let f = this.fl, cf = f & CF ? 1 : 0, r = v;
    switch (ext) {
      case 0: for (let i = 0; i < cnt; i++) { cf = r & msb ? 1 : 0; r = ((r << 1) | cf) & mask; } break; // ROL
      case 1: for (let i = 0; i < cnt; i++) { cf = r & 1; r = (r >> 1) | (cf ? msb : 0); } break; // ROR
      case 2: for (let i = 0; i < cnt; i++) { const o = r & msb ? 1 : 0; r = ((r << 1) | cf) & mask; cf = o; } break; // RCL
      case 3: for (let i = 0; i < cnt; i++) { const o = r & 1; r = (r >> 1) | (cf ? msb : 0); cf = o; } break; // RCR
      case 4: case 6: // SHL/SAL
        if (cnt <= bits) { cf = (r >> (bits - cnt)) & 1; r = (r << cnt) & mask; } else { cf = 0; r = 0; }
        break;
      case 5: // SHR
        if (cnt <= bits) { cf = (r >> (cnt - 1)) & 1; r >>= cnt; } else { cf = 0; r = 0; }
        break;
      default: { // SAR
        const sv = w ? (r << 16) >> 16 : (r << 24) >> 24;
        const c = Math.min(cnt, bits);
        cf = (sv >> (c - 1)) & 1;
        r = (sv >> c) & mask;
      }
    }
    f = (f & ~CF) | (cf ? CF : 0);
    // OF: defined for count 1, computed with the same rule for larger counts
    let of;
    if (ext === 0 || ext === 2 || ext === 4 || ext === 6) of = ((r & msb) ? 1 : 0) ^ cf;
    else if (ext === 1 || ext === 3) of = ((r ^ (r << 1)) & msb) ? 1 : 0;
    else if (ext === 5) of = v & msb ? 1 : 0;
    else of = 0;
    f = (f & ~OF) | (of ? OF : 0);
    if (ext >= 4) f = (f & ~(SF | ZF | PF | AF)) | this.szp(r, w);
    this.fl = f;
    return r;
  }

  // ------------------------------------------------------------------ interrupts
  vector(n) { return [this.rd16(0, n * 4), this.rd16(0, n * 4 + 2)]; }
  interrupt(n) {
    const [off, seg] = this.vector(n);
    this.push(this.fl);
    this.fl &= ~(IF | TF);
    this.push(this.s[CS]);
    this.push(this.ip);
    this.s[CS] = seg;
    this.ip = off;
  }
  // Software interrupt: real vector if installed, else high-level emulation.
  softInt(n) {
    const [off, seg] = this.vector(n);
    if (off || seg) { this.interrupt(n); return null; }
    return this.hle(n);
  }

  hle(n) {
    const r = this.r;
    const ah = r[AX] >> 8, al = r[AX] & 0xff;
    const out = (c) => this.print(String.fromCharCode(c & 0xff));
    const need = () => { if (!this.input.length) throw new Fault('input', 'Waiting for keyboard input'); };
    if (n === 0x20) { this.halted = true; return { status: 'halted', message: 'Program terminated (INT 20h)' }; }
    if (n === 3) return { status: 'breakpoint', message: 'Breakpoint (INT 3)' };
    if (n === 0x21) {
      switch (ah) {
        case 0x00: this.halted = true; return { status: 'halted', message: 'Program terminated' };
        case 0x01: { need(); const c = this.input.shift(); this.setR8(0, c); out(c); break; }
        case 0x02: out(r[DX] & 0xff); this.setR8(0, r[DX] & 0xff); break;
        case 0x06: {
          const dl = r[DX] & 0xff;
          if (dl === 0xff) {
            if (!this.input.length) { this.setF(ZF, true); this.setR8(0, 0); } else { this.setF(ZF, false); this.setR8(0, this.input.shift()); }
          } else { out(dl); this.setR8(0, dl); }
          break;
        }
        case 0x07: case 0x08: need(); this.setR8(0, this.input.shift()); break;
        case 0x09: {
          const ds = this.s[DS];
          let off = r[DX], s = '';
          for (let i = 0; i < 65536; i++) {
            const c = this.rd8(ds, off);
            if (c === 0x24) break;
            s += String.fromCharCode(c);
            off = (off + 1) & 0xffff;
          }
          this.print(s);
          this.setR8(0, 0x24);
          break;
        }
        case 0x0a: {
          const idx = this.input.indexOf(13);
          if (idx < 0) throw new Fault('input', 'Waiting for a line of keyboard input (Enter)');
          const keys = this.input.splice(0, idx + 1);
          keys.pop();
          const ds = this.s[DS], buf = r[DX];
          const max = this.rd8(ds, buf);
          if (max === 0) break;
          const chars = [];
          for (const c of keys) {
            if (c === 8 || c === 127) { if (chars.length) { chars.pop(); this.print('\b \b'); } } else if (chars.length < max - 1) { chars.push(c); out(c); }
          }
          this.wr8(ds, buf + 1, chars.length);
          chars.forEach((c, i) => this.wr8(ds, buf + 2 + i, c));
          this.wr8(ds, buf + 2 + chars.length, 13);
          this.print('\r');
          break;
        }
        case 0x0b: this.setR8(0, this.input.length ? 0xff : 0); break;
        case 0x25: { const v = al * 4; this.wr16(0, v, r[DX]); this.wr16(0, v + 2, this.s[DS]); break; }
        case 0x2a: {
          const d = new Date();
          r[CX] = d.getFullYear();
          r[DX] = ((d.getMonth() + 1) << 8) | d.getDate();
          this.setR8(0, d.getDay());
          break;
        }
        case 0x2c: {
          const d = new Date();
          r[CX] = (d.getHours() << 8) | d.getMinutes();
          r[DX] = (d.getSeconds() << 8) | Math.floor(d.getMilliseconds() / 10);
          break;
        }
        case 0x30: r[AX] = 0x0005; break;
        case 0x35: { const [off, seg] = this.vector(al); r[BX] = off; this.s[ES] = seg; break; }
        case 0x4c: this.halted = true; return { status: 'halted', message: `Program exited with code ${al}` };
        default:
      }
      return null;
    }
    if (n === 0x10) {
      switch (ah) {
        case 0x00: this.print('\f'); break;
        case 0x09: case 0x0a: for (let i = 0; i < r[CX]; i++) out(al); break;
        case 0x0e: out(al); break;
        case 0x0f: r[AX] = 0x5003; r[BX] &= 0x00ff; break;
        default:
      }
      return null;
    }
    if (n === 0x16) {
      if (ah === 0x00 || ah === 0x10) { need(); r[AX] = this.input.shift(); }
      else if (ah === 0x01 || ah === 0x11) {
        if (this.input.length) { this.setF(ZF, false); r[AX] = this.input[0]; } else this.setF(ZF, true);
      } else if (ah === 0x02) this.setR8(0, 0);
      return null;
    }
    return null; // unhandled service with an empty vector: no-op (as if the handler just did IRET)
  }

  divideError(startIP) {
    const [off, seg] = this.vector(0);
    if (!off && !seg) { this.ip = startIP; throw new Fault('error', 'Divide error'); }
    this.interrupt(0); // the 8086 pushes the address of the following instruction
  }

  // ------------------------------------------------------------------ execution
  step() {
    if (this.halted) return { status: 'halted', cycles: 0 };
    const startIP = this.ip;
    const flagsBefore = this.fl;
    this.segOv = -1;
    let rep = 0, cyc = 0, op;
    let repContinue = false;
    let result = null;
    try {
      for (let n = 0; ; n++) {
        op = this.fetch8();
        if (n >= 15) break;
        if (op === 0x26 || op === 0x2e || op === 0x36 || op === 0x3e) { this.segOv = (op >> 3) & 3; continue; }
        if (op === 0xf2 || op === 0xf3) { rep = op; continue; }
        if (op === 0xf0) { cyc += 2; continue; }
        break;
      }
      const illegal = () => {
        this.ip = startIP;
        throw new Fault('error', `Illegal opcode ${hex(op, 2)}h at ${hex(this.s[CS], 4)}:${hex(startIP, 4)}`);
      };
      const r = this.r, s = this.s;
      if (op < 0x40 && (op & 7) < 6) {
        const aop = op >> 3, w = op & 1;
        switch (op & 7) {
          case 0: case 1: {
            this.modrm();
            const res = this.alu(aop, this.rm(w), this.reg(w, this.mReg), w);
            if (aop !== 7) this.setRm(w, res);
            cyc += this.isReg ? 3 : (aop === 7 ? 9 : 16) + this.eaCyc;
            break;
          }
          case 2: case 3: {
            this.modrm();
            const res = this.alu(aop, this.reg(w, this.mReg), this.rm(w), w);
            if (aop !== 7) this.setReg(w, this.mReg, res);
            cyc += this.isReg ? 3 : 9 + this.eaCyc;
            break;
          }
          case 4: { const res = this.alu(aop, r[AX] & 0xff, this.fetch8(), 0); if (aop !== 7) this.setR8(0, res); cyc += 4; break; }
          default: { const res = this.alu(aop, r[AX], this.fetch16(), 1); if (aop !== 7) r[AX] = res; cyc += 4; }
        }
      } else if (op >= 0x40 && op < 0x60) {
        const i = op & 7;
        switch (op >> 3) {
          case 8: r[i] = this.inc(r[i], 1, 0); cyc += 2; break;
          case 9: r[i] = this.inc(r[i], 1, 1); cyc += 2; break;
          case 10: { const v = i === SP ? (r[SP] - 2) & 0xffff : r[i]; this.push(v); cyc += 11; break; }
          default: r[i] = this.pop(); cyc += 8;
        }
      } else if (op >= 0x70 && op < 0x80) {
        const d = (this.fetch8() << 24) >> 24;
        if (this.cond(op & 15)) { this.ip = (this.ip + d) & 0xffff; cyc += 16; } else cyc += 4;
      } else if (op >= 0x91 && op <= 0x97) {
        const t = r[AX]; r[AX] = r[op & 7]; r[op & 7] = t; cyc += 3;
      } else if (op >= 0xb0 && op <= 0xb7) { this.setR8(op & 7, this.fetch8()); cyc += 4; }
      else if (op >= 0xb8 && op <= 0xbf) { r[op & 7] = this.fetch16(); cyc += 4; }
      else {
        switch (op) {
          case 0x06: case 0x0e: case 0x16: case 0x1e: this.push(s[op >> 3]); cyc += 10; break;
          case 0x07: case 0x17: case 0x1f: s[op >> 3] = this.pop(); cyc += 8; break;
          case 0x27: { // DAA
            const old = r[AX] & 0xff, oldCF = this.fl & CF;
            let al = old, cf = 0;
            if ((al & 0x0f) > 9 || (this.fl & AF)) { al += 6; cf = oldCF || al > 0xff ? 1 : 0; this.setF(AF, true); } else this.setF(AF, false);
            if (old > 0x99 || oldCF) { al += 0x60; cf = 1; } else cf = 0;
            al &= 0xff;
            this.setR8(0, al);
            this.fl = (this.fl & ~(CF | SF | ZF | PF)) | (cf ? CF : 0) | this.szp(al, 0);
            cyc += 4;
            break;
          }
          case 0x2f: { // DAS
            const old = r[AX] & 0xff, oldCF = this.fl & CF;
            let al = old, cf = 0;
            if ((al & 0x0f) > 9 || (this.fl & AF)) { cf = oldCF || al < 6 ? 1 : 0; al -= 6; this.setF(AF, true); } else this.setF(AF, false);
            if (old > 0x99 || oldCF) { al -= 0x60; cf = 1; }
            al &= 0xff;
            this.setR8(0, al);
            this.fl = (this.fl & ~(CF | SF | ZF | PF)) | (cf ? CF : 0) | this.szp(al, 0);
            cyc += 4;
            break;
          }
          case 0x37: case 0x3f: { // AAA / AAS
            let al = r[AX] & 0xff, ah = r[AX] >> 8;
            if ((al & 0x0f) > 9 || (this.fl & AF)) {
              if (op === 0x37) { al = (al + 6) & 0xff; ah = (ah + 1) & 0xff; } else { al = (al - 6) & 0xff; ah = (ah - 1) & 0xff; }
              this.fl |= AF | CF;
            } else this.fl &= ~(AF | CF);
            al &= 0x0f;
            r[AX] = (ah << 8) | al;
            cyc += 4;
            break;
          }
          case 0x80: case 0x81: case 0x82: case 0x83: {
            const w = op & 1;
            this.modrm();
            const a = this.rm(w);
            const b = op === 0x81 ? this.fetch16() : op === 0x83 ? ((this.fetch8() << 24) >> 24) & 0xffff : this.fetch8();
            const res = this.alu(this.mReg, a, b, w);
            if (this.mReg !== 7) this.setRm(w, res);
            cyc += this.isReg ? 4 : (this.mReg === 7 ? 10 : 17) + this.eaCyc;
            break;
          }
          case 0x84: case 0x85: {
            const w = op & 1;
            this.modrm();
            this.logic(this.rm(w) & this.reg(w, this.mReg), w);
            cyc += this.isReg ? 3 : 9 + this.eaCyc;
            break;
          }
          case 0x86: case 0x87: {
            const w = op & 1;
            this.modrm();
            const a = this.rm(w), b = this.reg(w, this.mReg);
            this.setRm(w, b);
            this.setReg(w, this.mReg, a);
            cyc += this.isReg ? 4 : 17 + this.eaCyc;
            break;
          }
          case 0x88: case 0x89: { const w = op & 1; this.modrm(); this.setRm(w, this.reg(w, this.mReg)); cyc += this.isReg ? 2 : 9 + this.eaCyc; break; }
          case 0x8a: case 0x8b: { const w = op & 1; this.modrm(); this.setReg(w, this.mReg, this.rm(w)); cyc += this.isReg ? 2 : 8 + this.eaCyc; break; }
          case 0x8c: {
            this.modrm();
            if (this.mReg > 3) illegal();
            this.setRm16(s[this.mReg]);
            cyc += this.isReg ? 2 : 9 + this.eaCyc;
            break;
          }
          case 0x8d: { this.modrm(); if (this.isReg) illegal(); r[this.mReg] = this.eaOff; cyc += 2 + this.eaCyc; break; }
          case 0x8e: {
            this.modrm();
            if (this.mReg > 3 || this.mReg === CS) illegal();
            s[this.mReg] = this.rm16();
            cyc += this.isReg ? 2 : 8 + this.eaCyc;
            break;
          }
          case 0x8f: { this.modrm(); if (this.mReg) illegal(); const v = this.pop(); this.setRm16(v); cyc += this.isReg ? 8 : 17 + this.eaCyc; break; }
          case 0x90: cyc += 3; break;
          case 0x98: r[AX] = (r[AX] & 0x80 ? 0xff00 : 0) | (r[AX] & 0xff); cyc += 2; break;
          case 0x99: r[DX] = r[AX] & 0x8000 ? 0xffff : 0; cyc += 5; break;
          case 0x9a: { const off = this.fetch16(), seg = this.fetch16(); this.push(s[CS]); this.push(this.ip); s[CS] = seg; this.ip = off; cyc += 28; break; }
          case 0x9b: cyc += 3; break;
          case 0x9c: this.push(this.fl); cyc += 10; break;
          case 0x9d: this.fl = normFlags(this.pop()); cyc += 8; break;
          case 0x9e: this.fl = normFlags((this.fl & 0xff00) | ((r[AX] >> 8) & 0xd5)); cyc += 4; break;
          case 0x9f: this.setR8(4, this.fl & 0xff); cyc += 4; break;
          case 0xa0: this.setR8(0, this.rd8(this.dataSeg(), this.fetch16())); cyc += 10; break;
          case 0xa1: r[AX] = this.rd16(this.dataSeg(), this.fetch16()); cyc += 10; break;
          case 0xa2: this.wr8(this.dataSeg(), this.fetch16(), r[AX] & 0xff); cyc += 10; break;
          case 0xa3: this.wr16(this.dataSeg(), this.fetch16(), r[AX]); cyc += 10; break;
          case 0xa4: case 0xa5: case 0xa6: case 0xa7: case 0xaa: case 0xab: case 0xac: case 0xad: case 0xae: case 0xaf: {
            const per = { 0xa4: 17, 0xa6: 22, 0xaa: 10, 0xac: 13, 0xae: 15 }[op & 0xfe];
            const single = { 0xa4: 18, 0xa6: 22, 0xaa: 11, 0xac: 12, 0xae: 15 }[op & 0xfe];
            if (!rep) { this.stringOp(op); cyc += single; break; }
            const base = this.repActive ? 0 : 9;
            cyc += base;
            if (r[CX] === 0) break;
            this.stringOp(op);
            r[CX] = (r[CX] - 1) & 0xffff;
            cyc += per;
            let cont = r[CX] !== 0;
            if ((op & 0xfe) === 0xa6 || (op & 0xfe) === 0xae) {
              if (rep === 0xf3 && !(this.fl & ZF)) cont = false;
              if (rep === 0xf2 && (this.fl & ZF)) cont = false;
            }
            if (cont) { this.ip = startIP; repContinue = true; }
            break;
          }
          case 0xa8: this.logic((r[AX] & 0xff) & this.fetch8(), 0); cyc += 4; break;
          case 0xa9: this.logic(r[AX] & this.fetch16(), 1); cyc += 4; break;
          case 0xc2: { const n = this.fetch16(); this.ip = this.pop(); r[SP] = (r[SP] + n) & 0xffff; cyc += 12; break; }
          case 0xc3: this.ip = this.pop(); cyc += 8; break;
          case 0xc4: case 0xc5: {
            this.modrm();
            if (this.isReg) illegal();
            r[this.mReg] = this.rd16(this.eaSeg, this.eaOff);
            s[op === 0xc4 ? ES : DS] = this.rd16(this.eaSeg, this.eaOff + 2);
            cyc += 16 + this.eaCyc;
            break;
          }
          case 0xc6: case 0xc7: {
            const w = op & 1;
            this.modrm();
            if (this.mReg) illegal();
            this.setRm(w, w ? this.fetch16() : this.fetch8());
            cyc += this.isReg ? 4 : 10 + this.eaCyc;
            break;
          }
          case 0xca: { const n = this.fetch16(); this.ip = this.pop(); s[CS] = this.pop(); r[SP] = (r[SP] + n) & 0xffff; cyc += 17; break; }
          case 0xcb: this.ip = this.pop(); s[CS] = this.pop(); cyc += 18; break;
          case 0xcc: cyc += 52; result = this.softInt(3); break;
          case 0xcd: { const n = this.fetch8(); cyc += 51; result = this.softInt(n); break; }
          case 0xce: if (this.fl & OF) { cyc += 53; result = this.softInt(4); } else cyc += 4; break;
          case 0xcf: this.ip = this.pop(); s[CS] = this.pop(); this.fl = normFlags(this.pop()); cyc += 24; break;
          case 0xd0: case 0xd1: case 0xd2: case 0xd3: {
            const w = op & 1;
            this.modrm();
            if (this.mReg === 6) illegal();
            const cnt = op & 2 ? r[CX] & 0xff : 1;
            this.setRm(w, this.shift(this.mReg, this.rm(w), cnt, w));
            if (op & 2) cyc += (this.isReg ? 8 : 20 + this.eaCyc) + 4 * cnt;
            else cyc += this.isReg ? 2 : 15 + this.eaCyc;
            break;
          }
          case 0xd4: { // AAM
            const base = this.fetch8();
            if (base === 0) { this.divideError(startIP); cyc += 83; break; }
            const al = r[AX] & 0xff;
            const q = Math.floor(al / base), m = al % base;
            r[AX] = (q << 8) | m;
            this.fl = (this.fl & ~(SF | ZF | PF)) | this.szp(m, 0);
            cyc += 83;
            break;
          }
          case 0xd5: { // AAD
            const base = this.fetch8();
            const al = ((r[AX] >> 8) * base + (r[AX] & 0xff)) & 0xff;
            r[AX] = al;
            this.fl = (this.fl & ~(SF | ZF | PF)) | this.szp(al, 0);
            cyc += 60;
            break;
          }
          case 0xd7: this.setR8(0, this.rd8(this.dataSeg(), r[BX] + (r[AX] & 0xff))); cyc += 11; break;
          case 0xe0: case 0xe1: case 0xe2: {
            const d = (this.fetch8() << 24) >> 24;
            r[CX] = (r[CX] - 1) & 0xffff;
            const z = !!(this.fl & ZF);
            const take = r[CX] !== 0 && (op === 0xe2 || (op === 0xe1 ? z : !z));
            if (take) this.ip = (this.ip + d) & 0xffff;
            cyc += op === 0xe2 ? (take ? 17 : 5) : op === 0xe1 ? (take ? 18 : 6) : (take ? 19 : 5);
            break;
          }
          case 0xe3: { const d = (this.fetch8() << 24) >> 24; if (r[CX] === 0) { this.ip = (this.ip + d) & 0xffff; cyc += 18; } else cyc += 6; break; }
          case 0xe4: this.setR8(0, this.inPorts[this.fetch8()]); cyc += 10; break;
          case 0xe5: { const p = this.fetch8(); r[AX] = this.inPorts[p] | (this.inPorts[(p + 1) & 0xffff] << 8); cyc += 10; break; }
          case 0xec: this.setR8(0, this.inPorts[r[DX]]); cyc += 8; break;
          case 0xed: { const p = r[DX]; r[AX] = this.inPorts[p] | (this.inPorts[(p + 1) & 0xffff] << 8); cyc += 8; break; }
          case 0xe6: this.out(this.fetch8(), r[AX] & 0xff, 8); cyc += 10; break;
          case 0xe7: this.out(this.fetch8(), r[AX], 16); cyc += 10; break;
          case 0xee: this.out(r[DX], r[AX] & 0xff, 8); cyc += 8; break;
          case 0xef: this.out(r[DX], r[AX], 16); cyc += 8; break;
          case 0xe8: { const d = this.fetch16(); this.push(this.ip); this.ip = (this.ip + d) & 0xffff; cyc += 19; break; }
          case 0xe9: { const d = this.fetch16(); this.ip = (this.ip + d) & 0xffff; cyc += 15; break; }
          case 0xea: { const off = this.fetch16(); s[CS] = this.fetch16(); this.ip = off; cyc += 15; break; }
          case 0xeb: { const d = (this.fetch8() << 24) >> 24; this.ip = (this.ip + d) & 0xffff; cyc += 15; break; }
          case 0xf4: this.halted = true; cyc += 2; result = { status: 'halted', message: 'HLT executed' }; break;
          case 0xf5: this.fl ^= CF; cyc += 2; break;
          case 0xf8: this.fl &= ~CF; cyc += 2; break;
          case 0xf9: this.fl |= CF; cyc += 2; break;
          case 0xfa: this.fl &= ~IF; cyc += 2; break;
          case 0xfb: this.fl |= IF; cyc += 2; break;
          case 0xfc: this.fl &= ~DF; cyc += 2; break;
          case 0xfd: this.fl |= DF; cyc += 2; break;
          case 0xf6: case 0xf7: cyc += this.group3(op & 1, startIP); break;
          case 0xfe: {
            this.modrm();
            if (this.mReg > 1) illegal();
            this.setRm8(this.inc(this.rm8(), 0, this.mReg));
            cyc += this.isReg ? 3 : 15 + this.eaCyc;
            break;
          }
          case 0xff: {
            this.modrm();
            const e = this.mReg;
            switch (e) {
              case 0: case 1: this.setRm16(this.inc(this.rm16(), 1, e)); cyc += this.isReg ? 3 : 15 + this.eaCyc; break;
              case 2: { const t = this.rm16(); this.push(this.ip); this.ip = t; cyc += this.isReg ? 16 : 21 + this.eaCyc; break; }
              case 3: {
                if (this.isReg) illegal();
                const off = this.rd16(this.eaSeg, this.eaOff), seg = this.rd16(this.eaSeg, this.eaOff + 2);
                this.push(s[CS]); this.push(this.ip); s[CS] = seg; this.ip = off;
                cyc += 37 + this.eaCyc;
                break;
              }
              case 4: this.ip = this.rm16(); cyc += this.isReg ? 11 : 18 + this.eaCyc; break;
              case 5: {
                if (this.isReg) illegal();
                const off = this.rd16(this.eaSeg, this.eaOff);
                s[CS] = this.rd16(this.eaSeg, this.eaOff + 2);
                this.ip = off;
                cyc += 24 + this.eaCyc;
                break;
              }
              case 6: {
                const v = this.isReg && this.mRM === SP ? (r[SP] - 2) & 0xffff : this.rm16();
                this.push(v);
                cyc += this.isReg ? 11 : 16 + this.eaCyc;
                break;
              }
              default: illegal();
            }
            break;
          }
          default: illegal();
        }
      }
    } catch (e) {
      if (!(e instanceof Fault)) throw e;
      if (e.status === 'input' || e.status === 'error') {
        this.ip = startIP;
        this.fl = flagsBefore;
        this.repActive = false;
        return { status: e.status, cycles: 0, message: e.message };
      }
      throw e;
    }
    this.repActive = repContinue;
    // Trap flag: single-step interrupt after the instruction (only if a handler is installed)
    if ((flagsBefore & TF) && !result) {
      const [o, sg] = this.vector(1);
      if (o || sg) { this.interrupt(1); cyc += 50; }
    }
    this.stats.cycles += cyc;
    this.stats.instructions += 1;
    if (result) {
      if (result.status === 'breakpoint') return { status: 'breakpoint', cycles: cyc, message: result.message };
      return { status: result.status, cycles: cyc, message: result.message };
    }
    return { status: 'ok', cycles: cyc };
  }

  out(port, value, width) {
    port &= 0xffff;
    if (width === 16) {
      this.outPorts[port] = value & 0xff;
      this.outPorts[(port + 1) & 0xffff] = (value >> 8) & 0xff;
    } else this.outPorts[port] = value & 0xff;
    if (this.onOut) this.onOut(port, width === 16 ? value & 0xffff : value & 0xff, width);
  }

  stringOp(op) {
    const r = this.r, s = this.s;
    const w = op & 1, size = w ? 2 : 1;
    const d = this.fl & DF ? -size : size;
    const src = this.dataSeg();
    switch (op & 0xfe) {
      case 0xa4: {
        const v = w ? this.rd16(src, r[SI]) : this.rd8(src, r[SI]);
        if (w) this.wr16(s[ES], r[DI], v); else this.wr8(s[ES], r[DI], v);
        r[SI] += d; r[DI] += d;
        break;
      }
      case 0xa6: {
        const a = w ? this.rd16(src, r[SI]) : this.rd8(src, r[SI]);
        const b = w ? this.rd16(s[ES], r[DI]) : this.rd8(s[ES], r[DI]);
        this.sub(a, b, 0, w);
        r[SI] += d; r[DI] += d;
        break;
      }
      case 0xaa:
        if (w) this.wr16(s[ES], r[DI], r[AX]); else this.wr8(s[ES], r[DI], r[AX] & 0xff);
        r[DI] += d;
        break;
      case 0xac:
        if (w) r[AX] = this.rd16(src, r[SI]); else this.setR8(0, this.rd8(src, r[SI]));
        r[SI] += d;
        break;
      default: {
        const b = w ? this.rd16(s[ES], r[DI]) : this.rd8(s[ES], r[DI]);
        this.sub(w ? r[AX] : r[AX] & 0xff, b, 0, w);
        r[DI] += d;
      }
    }
  }

  group3(w, startIP) {
    const r = this.r;
    this.modrm();
    const e = this.mReg, ea = this.eaCyc, reg = this.isReg;
    switch (e) {
      case 0: case 1: { // TEST
        const v = this.rm(w);
        this.logic(v & (w ? this.fetch16() : this.fetch8()), w);
        return reg ? 5 : 11 + ea;
      }
      case 2: this.setRm(w, ~this.rm(w) & (w ? 0xffff : 0xff)); return reg ? 3 : 16 + ea;
      case 3: {
        const v = this.rm(w);
        const res = this.sub(0, v, 0, w);
        this.setRm(w, res);
        return reg ? 3 : 16 + ea;
      }
      case 4: { // MUL
        const v = this.rm(w);
        let hi;
        if (w) {
          const p = r[AX] * v;
          r[AX] = p & 0xffff;
          r[DX] = hi = Math.floor(p / 65536) & 0xffff;
        } else {
          r[AX] = (r[AX] & 0xff) * v;
          hi = r[AX] >> 8;
        }
        this.setF(CF | OF, hi !== 0);
        return w ? (reg ? 118 : 124 + ea) : (reg ? 70 : 76 + ea);
      }
      case 5: { // IMUL
        const v = this.rm(w);
        let ext;
        if (w) {
          const p = ((r[AX] << 16) >> 16) * ((v << 16) >> 16);
          r[AX] = p & 0xffff;
          r[DX] = (p >> 16) & 0xffff;
          ext = p >= -32768 && p <= 32767;
        } else {
          const p = ((r[AX] << 24) >> 24) * ((v << 24) >> 24);
          r[AX] = p & 0xffff;
          ext = p >= -128 && p <= 127;
        }
        this.setF(CF | OF, !ext);
        return w ? (reg ? 128 : 134 + ea) : (reg ? 80 : 86 + ea);
      }
      case 6: { // DIV
        const v = this.rm(w);
        if (w) {
          const n = r[DX] * 65536 + r[AX];
          if (v === 0 || Math.floor(n / v) > 0xffff) { this.divideError(startIP); return 144; }
          r[AX] = Math.floor(n / v);
          r[DX] = n % v;
          return reg ? 144 : 150 + ea;
        }
        const n = r[AX];
        if (v === 0 || Math.floor(n / v) > 0xff) { this.divideError(startIP); return 80; }
        r[AX] = ((n % v) << 8) | Math.floor(n / v);
        return reg ? 80 : 86 + ea;
      }
      default: { // IDIV
        const v = this.rm(w);
        if (w) {
          const n = (r[DX] << 16) | r[AX];
          const dv = (v << 16) >> 16;
          if (dv === 0) { this.divideError(startIP); return 165; }
          const q = Math.trunc(n / dv);
          if (q > 32767 || q < -32767) { this.divideError(startIP); return 165; }
          r[AX] = q & 0xffff;
          r[DX] = (n % dv) & 0xffff;
          return reg ? 165 : 171 + ea;
        }
        const n = (r[AX] << 16) >> 16;
        const dv = (v << 24) >> 24;
        if (dv === 0) { this.divideError(startIP); return 101; }
        const q = Math.trunc(n / dv);
        if (q > 127 || q < -127) { this.divideError(startIP); return 101; }
        r[AX] = (((n % dv) & 0xff) << 8) | (q & 0xff);
        return reg ? 101 : 107 + ea;
      }
    }
  }
}

