// Intel 8085 opcode table.
// Each entry: { mn, ops: string[], imm: 0|1|2, len, t: [notTaken/normal, taken?], m: [...] }
// T-states and machine cycles follow the Intel 8085AH datasheet. For conditional
// branches index 0 = condition false, index 1 = condition true.

export const REG8 = ['B', 'C', 'D', 'E', 'H', 'L', 'M', 'A'];
export const REGPAIR = ['B', 'D', 'H', 'SP'];
export const REGPAIR_PSW = ['B', 'D', 'H', 'PSW'];
export const COND = ['NZ', 'Z', 'NC', 'C', 'PO', 'PE', 'P', 'M'];
const ALU = ['ADD', 'ADC', 'SUB', 'SBB', 'ANA', 'XRA', 'ORA', 'CMP'];
const ALUI = ['ADI', 'ACI', 'SUI', 'SBI', 'ANI', 'XRI', 'ORI', 'CPI'];

export const OPCODES = new Array(256).fill(null);

function def(op, mn, ops, imm, t, m) {
  OPCODES[op] = { op, mn, ops, imm, len: 1 + imm, t: [].concat(t), m: [].concat(m) };
}

def(0x00, 'NOP', [], 0, 4, 1);
for (let p = 0; p < 4; p++) {
  def(0x01 | (p << 4), 'LXI', [REGPAIR[p]], 2, 10, 3);
  def(0x03 | (p << 4), 'INX', [REGPAIR[p]], 0, 6, 1);
  def(0x09 | (p << 4), 'DAD', [REGPAIR[p]], 0, 10, 3);
  def(0x0b | (p << 4), 'DCX', [REGPAIR[p]], 0, 6, 1);
  def(0xc1 | (p << 4), 'POP', [REGPAIR_PSW[p]], 0, 10, 3);
  def(0xc5 | (p << 4), 'PUSH', [REGPAIR_PSW[p]], 0, 12, 3);
}
def(0x02, 'STAX', ['B'], 0, 7, 2);
def(0x12, 'STAX', ['D'], 0, 7, 2);
def(0x0a, 'LDAX', ['B'], 0, 7, 2);
def(0x1a, 'LDAX', ['D'], 0, 7, 2);
for (let r = 0; r < 8; r++) {
  const mem = r === 6;
  def(0x04 | (r << 3), 'INR', [REG8[r]], 0, mem ? 10 : 4, mem ? 3 : 1);
  def(0x05 | (r << 3), 'DCR', [REG8[r]], 0, mem ? 10 : 4, mem ? 3 : 1);
  def(0x06 | (r << 3), 'MVI', [REG8[r]], 1, mem ? 10 : 7, mem ? 3 : 2);
  for (let s = 0; s < 8; s++) {
    const op = 0x40 | (r << 3) | s;
    if (op === 0x76) continue;
    const m = r === 6 || s === 6;
    def(op, 'MOV', [REG8[r], REG8[s]], 0, m ? 7 : 4, m ? 2 : 1);
  }
  for (let a = 0; a < 8; a++) {
    def(0x80 | (a << 3) | r, ALU[a], [REG8[r]], 0, mem ? 7 : 4, mem ? 2 : 1);
  }
}
def(0x07, 'RLC', [], 0, 4, 1);
def(0x0f, 'RRC', [], 0, 4, 1);
def(0x17, 'RAL', [], 0, 4, 1);
def(0x1f, 'RAR', [], 0, 4, 1);
def(0x20, 'RIM', [], 0, 4, 1);
def(0x30, 'SIM', [], 0, 4, 1);
def(0x22, 'SHLD', [], 2, 16, 5);
def(0x2a, 'LHLD', [], 2, 16, 5);
def(0x27, 'DAA', [], 0, 4, 1);
def(0x2f, 'CMA', [], 0, 4, 1);
def(0x32, 'STA', [], 2, 13, 4);
def(0x3a, 'LDA', [], 2, 13, 4);
def(0x37, 'STC', [], 0, 4, 1);
def(0x3f, 'CMC', [], 0, 4, 1);
// HLT: opcode fetch + halt state. Counted as 2 machine cycles (as most 8085 kits/texts do).
def(0x76, 'HLT', [], 0, 5, 2);
for (let c = 0; c < 8; c++) {
  def(0xc0 | (c << 3), 'R' + COND[c], [], 0, [6, 12], [1, 3]);
  def(0xc2 | (c << 3), 'J' + COND[c], [], 2, [7, 10], [2, 3]);
  def(0xc4 | (c << 3), 'C' + COND[c], [], 2, [9, 18], [2, 5]);
  def(0xc6 | (c << 3), ALUI[c], [], 1, 7, 2);
  def(0xc7 | (c << 3), 'RST', [String(c)], 0, 12, 3);
}
def(0xc3, 'JMP', [], 2, 10, 3);
def(0xc9, 'RET', [], 0, 10, 3);
def(0xcd, 'CALL', [], 2, 18, 5);
def(0xd3, 'OUT', [], 1, 10, 3);
def(0xdb, 'IN', [], 1, 10, 3);
def(0xe3, 'XTHL', [], 0, 16, 5);
def(0xe9, 'PCHL', [], 0, 6, 1);
def(0xeb, 'XCHG', [], 0, 4, 1);
def(0xf3, 'DI', [], 0, 4, 1);
def(0xfb, 'EI', [], 0, 4, 1);
def(0xf9, 'SPHL', [], 0, 6, 1);

// Assembler lookup: "MNEMONIC" or "MNEMONIC OP1,OP2" -> opcode entry
export const LOOKUP = new Map();
for (const e of OPCODES) {
  if (!e) continue;
  LOOKUP.set(e.ops.length ? `${e.mn} ${e.ops.join(',')}` : e.mn, e);
}

// How many register-ish operands each mnemonic takes (immediate counted separately)
export const SHAPE = new Map();
for (const e of OPCODES) {
  if (!e) continue;
  const prev = SHAPE.get(e.mn);
  if (!prev) SHAPE.set(e.mn, { regs: e.ops.length, imm: e.imm, kinds: new Set([e.ops.join(',')]) });
  else prev.kinds.add(e.ops.join(','));
}

export function hex(v, digits) {
  return (v >>> 0).toString(16).toUpperCase().padStart(digits, '0');
}

// Assembly-style hex literal: 0AH, 3FH, 6070H
export function hexLit(v, digits) {
  const s = hex(v, digits);
  return (/^[A-F]/.test(s) ? '0' : '') + s + 'H';
}
