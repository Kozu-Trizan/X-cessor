import { OPCODES, hex, hexLit } from './isa.js';

const BRANCH = /^(JMP|CALL|J(NZ|Z|NC|C|PO|PE|P|M)|C(NZ|Z|NC|C|PO|PE|P|M))$/;

export function disassemble8085(read, addr, count) {
  const out = [];
  let a = addr & 0xffff;
  for (let i = 0; i < count; i++) {
    const op = read(a);
    const e = OPCODES[op];
    if (!e) {
      out.push({ addr: a, len: 1, bytes: [op], text: `DB ${hexLit(op, 2)}` });
      a = (a + 1) & 0xffff;
      continue;
    }
    const bytes = [op];
    for (let k = 1; k < e.len; k++) bytes.push(read((a + k) & 0xffff));
    const parts = [...e.ops];
    let target;
    if (e.imm === 1) parts.push(hexLit(bytes[1], 2));
    if (e.imm === 2) {
      const v = bytes[1] | (bytes[2] << 8);
      parts.push(hexLit(v, 4));
      if (BRANCH.test(e.mn)) target = v;
    }
    const text = parts.length ? `${e.mn} ${parts.join(', ')}` : e.mn;
    const item = { addr: a, len: e.len, bytes, text };
    if (target !== undefined) item.target = target;
    out.push(item);
    a = (a + e.len) & 0xffff;
  }
  return out;
}

export { hex };
