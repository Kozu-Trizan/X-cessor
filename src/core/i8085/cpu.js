import { OPCODES, hex } from './isa.js';

// Flag bit positions in the F register
const FS = 0x80, FZ = 0x40, FAC = 0x10, FP = 0x04, FCY = 0x01;

const PARITY = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let b = i, p = 1;
  while (b) { p ^= b & 1; b >>= 1; }
  PARITY[i] = p; // 1 = even parity
}

const INT_VECTORS = { TRAP: 0x24, 'RST7.5': 0x3c, 'RST6.5': 0x34, 'RST5.5': 0x2c };

export class Machine8085 {
  constructor() {
    this.memory = new Uint8Array(0x10000);
    this.outPorts = new Uint8Array(256);
    this.inPorts = new Uint8Array(256);
    this.onOut = null;
    this.onConsole = null;
    this.intrOpcode = 0xff; // RST 7 placed on the bus for INTR
    this.reset();
  }

  reset() {
    this.A = 0; this.F = 0; this.B = 0; this.C = 0; this.D = 0; this.E = 0; this.H = 0; this.L = 0;
    this.SP = 0xffff; this.PC = 0;
    this.halted = false;
    this.IE = 0; this.eiPending = false;
    this.masks = 0x07; // M7.5 M6.5 M5.5 masked after reset
    this.pending = { TRAP: false, 'RST7.5': false, 'RST6.5': false, 'RST5.5': false, INTR: false };
    this.SID = 0; this.SOD = 0;
    this.stats = { cycles: 0, mcycles: 0, instructions: 0 };
    this.outPorts.fill(0);
    this.lastStatus = null;
  }

  load(result) {
    for (const c of result.chunks) this.memory.set(c.bytes, c.addr);
    this.PC = result.entry & 0xffff;
    this.halted = false;
  }

  get pc() { return this.PC; }

  // ----- register helpers -----
  get HL() { return (this.H << 8) | this.L; }
  set HL(v) { this.H = (v >> 8) & 0xff; this.L = v & 0xff; }
  get BC() { return (this.B << 8) | this.C; }
  set BC(v) { this.B = (v >> 8) & 0xff; this.C = v & 0xff; }
  get DE() { return (this.D << 8) | this.E; }
  set DE(v) { this.D = (v >> 8) & 0xff; this.E = v & 0xff; }

  getState() {
    return {
      A: this.A, B: this.B, C: this.C, D: this.D, E: this.E, H: this.H, L: this.L,
      M: this.memory[this.HL], SP: this.SP, PC: this.PC, F: this.F,
      BC: this.BC, DE: this.DE, HL: this.HL,
    };
  }

  setRegister(name, value) {
    const n = name.toUpperCase();
    if (['A', 'B', 'C', 'D', 'E', 'H', 'L', 'F'].includes(n)) this[n] = value & 0xff;
    else if (n === 'M') this.memory[this.HL] = value & 0xff;
    else if (n === 'SP' || n === 'PC') this[n] = value & 0xffff;
    else if (n === 'BC' || n === 'DE' || n === 'HL') this[n] = value & 0xffff;
    else if (n === 'PSW') { this.A = (value >> 8) & 0xff; this.F = value & 0xff; }
    else throw new Error(`Unknown register ${name}`);
  }

  flags() {
    const f = this.F;
    return [
      { name: 'S', label: 'S', value: f & FS ? 1 : 0, title: 'Sign' },
      { name: 'Z', label: 'Z', value: f & FZ ? 1 : 0, title: 'Zero' },
      { name: 'AC', label: 'AC', value: f & FAC ? 1 : 0, title: 'Auxiliary carry' },
      { name: 'P', label: 'P', value: f & FP ? 1 : 0, title: 'Parity (even)' },
      { name: 'CY', label: 'CY', value: f & FCY ? 1 : 0, title: 'Carry' },
    ];
  }

  setFlag(name, bit) {
    const m = { S: FS, Z: FZ, AC: FAC, P: FP, CY: FCY }[name];
    if (!m) return;
    this.F = bit ? this.F | m : this.F & ~m;
  }

  stackTop() { return this.SP; }

  nextAfterCall() {
    const op = this.memory[this.PC];
    const e = OPCODES[op];
    if (!e) return null;
    if (e.mn === 'CALL' || (e.mn.length === 3 && e.mn[0] === 'C' && e.imm === 2) || e.mn === 'RST') {
      return (this.PC + e.len) & 0xffff;
    }
    return null;
  }

  // Interrupt request from the UI: 'TRAP' | 'RST7.5' | 'RST6.5' | 'RST5.5' | 'INTR'
  interrupt(name) {
    if (name in this.pending) this.pending[name] = true;
  }

  // RIM/SIM serial lines
  setSID(bit) { this.SID = bit ? 1 : 0; }

  pushInput() {}

  // ----- memory -----
  rd(a) { return this.memory[a & 0xffff]; }
  wr(a, v) { this.memory[a & 0xffff] = v & 0xff; }
  rd16(a) { return this.rd(a) | (this.rd(a + 1) << 8); }
  push16(v) {
    this.SP = (this.SP - 1) & 0xffff; this.wr(this.SP, v >> 8);
    this.SP = (this.SP - 1) & 0xffff; this.wr(this.SP, v & 0xff);
  }
  pop16() {
    const lo = this.rd(this.SP); this.SP = (this.SP + 1) & 0xffff;
    const hi = this.rd(this.SP); this.SP = (this.SP + 1) & 0xffff;
    return (hi << 8) | lo;
  }

  getReg(r) {
    switch (r) {
      case 0: return this.B; case 1: return this.C; case 2: return this.D; case 3: return this.E;
      case 4: return this.H; case 5: return this.L; case 6: return this.memory[this.HL]; default: return this.A;
    }
  }
  setReg(r, v) {
    v &= 0xff;
    switch (r) {
      case 0: this.B = v; break; case 1: this.C = v; break; case 2: this.D = v; break; case 3: this.E = v; break;
      case 4: this.H = v; break; case 5: this.L = v; break; case 6: this.memory[this.HL] = v; break; default: this.A = v;
    }
  }
  getRP(p) { return p === 0 ? this.BC : p === 1 ? this.DE : p === 2 ? this.HL : this.SP; }
  setRP(p, v) {
    v &= 0xffff;
    if (p === 0) this.BC = v; else if (p === 1) this.DE = v; else if (p === 2) this.HL = v; else this.SP = v;
  }

  // ----- flags -----
  szp(v) {
    v &= 0xff;
    return (v & 0x80 ? FS : 0) | (v === 0 ? FZ : 0) | (PARITY[v] ? FP : 0);
  }
  cond(c) {
    const f = this.F;
    switch (c) {
      case 0: return !(f & FZ); case 1: return !!(f & FZ);
      case 2: return !(f & FCY); case 3: return !!(f & FCY);
      case 4: return !(f & FP); case 5: return !!(f & FP);
      case 6: return !(f & FS); default: return !!(f & FS);
    }
  }

  alu(op, v) {
    const a = this.A;
    const cy = this.F & FCY ? 1 : 0;
    let r, f;
    switch (op) {
      case 0: case 1: { // ADD / ADC
        const c = op === 1 ? cy : 0;
        r = a + v + c;
        f = this.szp(r) | (r > 0xff ? FCY : 0) | (((a & 0xf) + (v & 0xf) + c) > 0xf ? FAC : 0);
        this.A = r & 0xff; break;
      }
      case 2: case 3: case 7: { // SUB / SBB / CMP — 8085 subtracts by adding the two's complement
        const b = op === 3 ? cy : 0;
        r = a - v - b;
        const ac = ((a & 0xf) + ((~v) & 0xf) + (b ? 0 : 1)) > 0xf;
        f = this.szp(r) | (r < 0 ? FCY : 0) | (ac ? FAC : 0);
        if (op !== 7) this.A = r & 0xff;
        break;
      }
      case 4: r = a & v; f = this.szp(r) | FAC; this.A = r; break; // ANA: AC set on 8085
      case 5: r = a ^ v; f = this.szp(r); this.A = r; break;
      case 6: r = a | v; f = this.szp(r); this.A = r; break;
    }
    this.F = (this.F & 0x2a) | f; // keep undefined bits 5,3,1 as-is
  }

  // ----- execution -----
  serviceInterrupt() {
    const p = this.pending;
    let name = null;
    if (p.TRAP) name = 'TRAP';
    else if (this.IE) {
      if (p['RST7.5'] && !(this.masks & 4)) name = 'RST7.5';
      else if (p['RST6.5'] && !(this.masks & 2)) name = 'RST6.5';
      else if (p['RST5.5'] && !(this.masks & 1)) name = 'RST5.5';
      else if (p.INTR) name = 'INTR';
    }
    if (!name) return 0;
    p[name] = false;
    this.IE = 0;
    this.halted = false;
    this.push16(this.PC);
    this.PC = name === 'INTR' ? (this.intrOpcode & 0x38) : INT_VECTORS[name];
    return 12;
  }

  step() {
    // interrupts are sampled at instruction boundaries
    if (!this.eiPending) {
      const ic = this.serviceInterrupt();
      if (ic) {
        this.stats.cycles += ic; this.stats.mcycles += 3;
        return { status: 'ok', cycles: ic, interrupt: true };
      }
    }
    this.eiPending = false;
    if (this.halted) return { status: 'halted', cycles: 0 };

    const pc = this.PC;
    const op = this.memory[pc];
    const e = OPCODES[op];
    if (!e) {
      return { status: 'error', cycles: 0, message: `Illegal or undocumented opcode ${hex(op, 2)}H at ${hex(pc, 4)}H` };
    }
    const lo = this.memory[(pc + 1) & 0xffff];
    const hi = this.memory[(pc + 2) & 0xffff];
    const imm16 = (hi << 8) | lo;
    this.PC = (pc + e.len) & 0xffff;
    let taken = false;
    let status = 'ok';
    let message;

    if (op >= 0x40 && op < 0x80 && op !== 0x76) {
      this.setReg((op >> 3) & 7, this.getReg(op & 7));
    } else if (op >= 0x80 && op < 0xc0) {
      this.alu((op >> 3) & 7, this.getReg(op & 7));
    } else {
      switch (op) {
        case 0x00: break;
        case 0x01: case 0x11: case 0x21: case 0x31: this.setRP(op >> 4, imm16); break;
        case 0x02: this.wr(this.BC, this.A); break;
        case 0x12: this.wr(this.DE, this.A); break;
        case 0x0a: this.A = this.rd(this.BC); break;
        case 0x1a: this.A = this.rd(this.DE); break;
        case 0x03: case 0x13: case 0x23: case 0x33: this.setRP(op >> 4, this.getRP(op >> 4) + 1); break;
        case 0x0b: case 0x1b: case 0x2b: case 0x3b: this.setRP(op >> 4, this.getRP(op >> 4) - 1); break;
        case 0x09: case 0x19: case 0x29: case 0x39: {
          const r = this.HL + this.getRP(op >> 4);
          this.HL = r;
          this.F = r > 0xffff ? this.F | FCY : this.F & ~FCY;
          break;
        }
        case 0x04: case 0x0c: case 0x14: case 0x1c: case 0x24: case 0x2c: case 0x34: case 0x3c: {
          const r = (op >> 3) & 7;
          const v = this.getReg(r);
          const n = (v + 1) & 0xff;
          this.setReg(r, n);
          this.F = (this.F & (FCY | 0x2a)) | this.szp(n) | ((v & 0xf) === 0xf ? FAC : 0);
          break;
        }
        case 0x05: case 0x0d: case 0x15: case 0x1d: case 0x25: case 0x2d: case 0x35: case 0x3d: {
          const r = (op >> 3) & 7;
          const v = this.getReg(r);
          const n = (v - 1) & 0xff;
          this.setReg(r, n);
          // AC as 8085 computes it: v + 0xF (two's complement of 1, low nibble) carries out of bit 3 unless low nibble is 0
          this.F = (this.F & (FCY | 0x2a)) | this.szp(n) | ((v & 0xf) !== 0 ? FAC : 0);
          break;
        }
        case 0x06: case 0x0e: case 0x16: case 0x1e: case 0x26: case 0x2e: case 0x36: case 0x3e:
          this.setReg((op >> 3) & 7, lo); break;
        case 0x07: { const c = this.A >> 7; this.A = ((this.A << 1) | c) & 0xff; this.F = (this.F & ~FCY) | c; break; }
        case 0x0f: { const c = this.A & 1; this.A = (this.A >> 1) | (c << 7); this.F = (this.F & ~FCY) | c; break; }
        case 0x17: { const c = this.A >> 7; this.A = ((this.A << 1) | (this.F & FCY)) & 0xff; this.F = (this.F & ~FCY) | c; break; }
        case 0x1f: { const c = this.A & 1; this.A = (this.A >> 1) | ((this.F & FCY) << 7); this.F = (this.F & ~FCY) | c; break; }
        case 0x20: { // RIM
          const p = this.pending;
          this.A = (this.SID << 7) | (p['RST7.5'] ? 0x40 : 0) | (p['RST6.5'] ? 0x20 : 0) | (p['RST5.5'] ? 0x10 : 0) | (this.IE << 3) | (this.masks & 7);
          break;
        }
        case 0x30: { // SIM
          const a = this.A;
          if (a & 0x08) this.masks = a & 7;
          if (a & 0x10) this.pending['RST7.5'] = false;
          if (a & 0x40) this.SOD = a >> 7;
          break;
        }
        case 0x22: this.wr(imm16, this.L); this.wr(imm16 + 1, this.H); break;
        case 0x2a: this.L = this.rd(imm16); this.H = this.rd(imm16 + 1); break;
        case 0x27: { // DAA
          let a = this.A, cy = this.F & FCY, add = 0;
          const acIn = this.F & FAC;
          if ((a & 0xf) > 9 || acIn) add |= 0x06;
          if ((a >> 4) > 9 || cy || ((a >> 4) >= 9 && (a & 0xf) > 9)) { add |= 0x60; cy = FCY; }
          const ac = ((a & 0xf) + (add & 0xf)) > 0xf ? FAC : 0;
          a = (a + add) & 0xff;
          this.A = a;
          this.F = (this.F & 0x2a) | this.szp(a) | ac | cy;
          break;
        }
        case 0x2f: this.A = (~this.A) & 0xff; break;
        case 0x32: this.wr(imm16, this.A); break;
        case 0x3a: this.A = this.rd(imm16); break;
        case 0x37: this.F |= FCY; break;
        case 0x3f: this.F ^= FCY; break;
        case 0x76: this.halted = true; status = 'halted'; message = 'HLT — processor halted'; break;
        case 0xc3: this.PC = imm16; break;
        case 0xc9: this.PC = this.pop16(); break;
        case 0xcd: this.push16(this.PC); this.PC = imm16; break;
        case 0xd3: this.outPorts[lo] = this.A; if (this.onOut) this.onOut(lo, this.A, 8); break;
        case 0xdb: this.A = this.inPorts[lo]; break;
        case 0xe3: {
          const l = this.rd(this.SP), h = this.rd(this.SP + 1);
          this.wr(this.SP, this.L); this.wr(this.SP + 1, this.H);
          this.L = l; this.H = h;
          break;
        }
        case 0xe9: this.PC = this.HL; break;
        case 0xeb: { const h = this.H, l = this.L; this.H = this.D; this.L = this.E; this.D = h; this.E = l; break; }
        case 0xf3: this.IE = 0; break;
        case 0xfb: this.IE = 1; this.eiPending = true; break;
        case 0xf9: this.SP = this.HL; break;
        case 0xc1: case 0xd1: case 0xe1: this.setRP(op >> 4 & 3, this.pop16()); break;
        case 0xf1: { const v = this.pop16(); this.A = v >> 8; this.F = v & 0xff; break; }
        case 0xc5: case 0xd5: case 0xe5: this.push16(this.getRP(op >> 4 & 3)); break;
        case 0xf5: this.push16((this.A << 8) | this.F); break;
        default: {
          const c = (op >> 3) & 7;
          switch (op & 7) {
            case 0: if (this.cond(c)) { taken = true; this.PC = this.pop16(); } break; // Rcc
            case 2: if (this.cond(c)) { taken = true; this.PC = imm16; } break; // Jcc
            case 4: if (this.cond(c)) { taken = true; this.push16(this.PC); this.PC = imm16; } break; // Ccc
            case 6: this.alu(c, lo); break; // ALU immediate
            case 7: { // RST n
              const vec = c * 8;
              if (this.memory[vec] === 0x00 && this.memory[vec + 1] === 0x00) {
                // Nothing loaded at the vector: behave like a trainer kit returning to its monitor.
                this.halted = true;
                status = 'halted';
                message = `RST ${c} — returned to monitor (no handler at ${hex(vec, 4)}H)`;
              } else {
                this.push16(this.PC);
                this.PC = vec;
              }
              break;
            }
          }
        }
      }
    }
    const idx = taken && e.t.length > 1 ? 1 : 0;
    const cycles = e.t[idx];
    this.stats.cycles += cycles;
    this.stats.mcycles += e.m[idx];
    this.stats.instructions++;
    return message ? { status, cycles, message } : { status, cycles };
  }
}
