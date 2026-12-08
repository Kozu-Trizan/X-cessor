import { LOOKUP, SHAPE, REG8, REGPAIR, REGPAIR_PSW } from './isa.js';
import { evaluate, splitOperands, stripComment, ExprError } from './expr.js';

const DIRECTIVES = new Set(['ORG', 'DB', 'DW', 'DS', 'END', 'EQU', 'SET', 'DEFB', 'DEFW', 'DEFS', '.ORG', '.DB', '.DW', '.DS', 'BYTE', 'WORD', 'CPU', '.8085', 'TITLE', 'NAME']);
const RESERVED = new Set([...REG8, 'SP', 'PSW', ...SHAPE.keys(), ...DIRECTIVES]);

// Which operand kinds each mnemonic accepts, for good error messages.
const ARG_KIND = {
  MOV: ['r', 'r'], MVI: ['r', 'imm8'], LXI: ['rp', 'imm16'], LDAX: ['bd'], STAX: ['bd'],
  INR: ['r'], DCR: ['r'], INX: ['rp'], DCX: ['rp'], DAD: ['rp'], PUSH: ['rpp'], POP: ['rpp'],
  ADD: ['r'], ADC: ['r'], SUB: ['r'], SBB: ['r'], ANA: ['r'], XRA: ['r'], ORA: ['r'], CMP: ['r'],
  RST: ['rst'],
};

function isSymbolName(s) {
  return /^[A-Z_?@.][A-Z0-9_?@.]*$/i.test(s);
}

/**
 * Parse one source line into { labels[], mnemonic, operandText }.
 */
function parseLine(raw) {
  let text = stripComment(raw).trim();
  const labels = [];
  // Leading "LABEL:" (possibly several)
  for (;;) {
    const m = /^([A-Za-z_?@.][A-Za-z0-9_?@.]*)\s*:(?!=)\s*/.exec(text);
    if (!m) break;
    labels.push(m[1].toUpperCase());
    text = text.slice(m[0].length);
  }
  if (!text) return { labels, mnemonic: null, operandText: '' };
  // "NAME EQU expr" / "NAME SET expr" / "NAME = expr"
  let m = /^([A-Za-z_?@.][A-Za-z0-9_?@.]*)\s+(EQU|SET)\s+(.*)$/i.exec(text) || /^([A-Za-z_?@.][A-Za-z0-9_?@.]*)\s*(=)\s*(.*)$/.exec(text);
  if (m) return { labels, equName: m[1].toUpperCase(), mnemonic: 'EQU', operandText: m[3].trim() };
  // "NAME DB ..." style data labels without colon
  m = /^([A-Za-z_?@.][A-Za-z0-9_?@.]*)\s+(DB|DW|DS|DEFB|DEFW|DEFS)\b\s*(.*)$/i.exec(text);
  if (m && !SHAPE.has(m[1].toUpperCase())) {
    labels.push(m[1].toUpperCase());
    return { labels, mnemonic: m[2].toUpperCase(), operandText: m[3].trim() };
  }
  m = /^(\S+)\s*(.*)$/.exec(text);
  return { labels, mnemonic: m[1].toUpperCase(), operandText: m[2].trim() };
}

function normalizeDirective(mn) {
  switch (mn) {
    case '.ORG': return 'ORG';
    case '.DB': case 'DEFB': case 'BYTE': return 'DB';
    case '.DW': case 'DEFW': case 'WORD': return 'DW';
    case '.DS': case 'DEFS': return 'DS';
    default: return mn;
  }
}

/**
 * Split operands, accepting both "MOV A, B" and the legacy kit style "MOV A B" / "MVI C 0Ah".
 */
function operandsFor(mn, text) {
  if (!text) return [];
  let ops = splitOperands(text);
  const shape = SHAPE.get(mn);
  const want = shape ? shape.regs + (shape.imm ? 1 : 0) : 1;
  if (ops.length === 1 && want === 2) {
    const m = /^(\S+)\s+(.+)$/.exec(ops[0]);
    if (m) ops = [m[1], m[2].trim()];
  }
  return ops;
}

export function assemble8085(source, { origin = 0x8000 } = {}) {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const errors = [];
  const warnings = [];
  const symbols = new Map(); // NAME -> { value, kind, line, expr? }
  const parsed = lines.map((raw, i) => {
    try {
      return { ...parseLine(raw), raw, line: i + 1 };
    } catch (e) {
      return { labels: [], mnemonic: null, operandText: '', raw, line: i + 1, error: e.message };
    }
  });

  const err = (line, message) => errors.push({ line, message });

  // EQU values may reference later symbols: resolve lazily.
  const resolving = new Set();
  function lookup(name) {
    const s = symbols.get(name);
    if (!s) return undefined;
    if (s.value !== undefined) return s.value;
    if (s.expr !== undefined) {
      if (resolving.has(name)) return undefined;
      resolving.add(name);
      try {
        const r = evaluate(s.expr, lookup, s.pc);
        if (!r.unresolved.length) s.value = r.value;
      } catch { /* reported in pass 2 */ }
      resolving.delete(name);
      return s.value;
    }
    return undefined;
  }

  function define(name, info, line) {
    if (RESERVED.has(name)) { err(line, `'${name}' is a reserved word and cannot be used as a label`); return; }
    if (!isSymbolName(name)) { err(line, `Invalid label name '${name}'`); return; }
    if (symbols.has(name)) { err(line, `Duplicate label '${name}' (first defined on line ${symbols.get(name).line})`); return; }
    symbols.set(name, { ...info, line });
  }

  // ---------- Pass 1: addresses ----------
  let pc = origin & 0xffff;
  let firstCode = null;
  let endEntry = null;
  for (const st of parsed) {
    st.addr = pc;
    if (st.error) continue;
    const mn = st.mnemonic ? normalizeDirective(st.mnemonic) : null;
    st.mn = mn;
    if (mn === 'EQU' && st.equName) {
      for (const l of st.labels) define(l, { value: pc, kind: 'label' }, st.line);
      define(st.equName, { expr: st.operandText, pc, kind: 'equ' }, st.line);
      continue;
    }
    if (mn === 'EQU') {
      // "LABEL: EQU expr"
      if (st.labels.length !== 1) { err(st.line, 'EQU needs a name, e.g. COUNT EQU 10'); continue; }
      define(st.labels[0], { expr: st.operandText, pc, kind: 'equ' }, st.line);
      st.labels = [];
      continue;
    }
    if (mn === 'ORG') {
      for (const l of st.labels) define(l, { value: pc, kind: 'label' }, st.line);
      try {
        const r = evaluate(st.operandText, lookup, pc);
        if (r.unresolved.length) err(st.line, `ORG value uses undefined symbol '${r.unresolved[0]}'`);
        else { pc = r.value & 0xffff; st.addr = pc; }
      } catch (e) { err(st.line, `ORG: ${e.message}`); }
      continue;
    }
    for (const l of st.labels) define(l, { value: pc, kind: mn === 'DB' || mn === 'DW' || mn === 'DS' ? 'var' : 'label' }, st.line);
    if (!mn) continue;
    if (mn === 'END') {
      if (st.operandText) endEntry = st;
      st.size = 0;
      break;
    }
    let size = 0;
    if (mn === 'DB') {
      for (const op of splitOperands(st.operandText)) {
        if (/^(['"]).*\1$/s.test(op) && op.length > 3) size += op.length - 2;
        else size += 1;
      }
    } else if (mn === 'DW') {
      size = splitOperands(st.operandText).length * 2;
    } else if (mn === 'DS') {
      try {
        const r = evaluate(st.operandText, lookup, pc);
        if (r.unresolved.length) err(st.line, `DS size uses undefined symbol '${r.unresolved[0]}'`);
        else if (r.value < 0) err(st.line, 'DS size cannot be negative');
        else size = r.value;
      } catch (e) { err(st.line, `DS: ${e.message}`); }
    } else if (SHAPE.has(mn)) {
      size = 1 + SHAPE.get(mn).imm;
      if (firstCode === null) firstCode = pc;
    } else if (['CPU', '.8085', 'TITLE', 'NAME'].includes(mn)) {
      size = 0;
    } else {
      size = 0;
    }
    st.size = size;
    pc = (pc + size) & 0xffff;
  }

  // ---------- Pass 2: encode ----------
  const listing = [];
  const image = new Map(); // addr -> byte
  let ended = false;

  function value(st, text, what) {
    try {
      const r = evaluate(text, lookup, st.addr);
      if (r.unresolved.length) {
        err(st.line, `Undefined symbol '${r.unresolved[0]}'`);
        return 0;
      }
      return r.value;
    } catch (e) {
      err(st.line, `${what}: ${e instanceof ExprError ? e.message : String(e.message)}`);
      return 0;
    }
  }

  function byteVal(st, text) {
    const v = value(st, text, 'Invalid value');
    if (v < -128 || v > 255) err(st.line, `Value ${text} (${v}) does not fit in 8 bits`);
    return v & 0xff;
  }
  function wordVal(st, text) {
    const v = value(st, text, 'Invalid value');
    if (v < -32768 || v > 65535) err(st.line, `Value ${text} (${v}) does not fit in 16 bits`);
    return v & 0xffff;
  }

  for (const st of parsed) {
    if (ended) break;
    const entry = { line: st.line, addr: null, bytes: [], source: st.raw };
    if (st.error) { err(st.line, st.error); continue; }
    const mn = st.mn;
    if (!mn && !st.labels.length) continue;
    if (!mn) { entry.addr = st.addr; listing.push(entry); continue; }
    if (mn === 'EQU') { listing.push(entry); if (st.equName || st.labels.length === 0) value(st, st.operandText, 'EQU'); continue; }
    if (mn === 'ORG') { entry.addr = st.addr; listing.push(entry); continue; }
    if (mn === 'END') { listing.push(entry); ended = true; continue; }
    if (['CPU', '.8085', 'TITLE', 'NAME'].includes(mn)) { listing.push(entry); continue; }
    entry.addr = st.addr;
    const bytes = entry.bytes;

    if (mn === 'DB') {
      for (const op of splitOperands(st.operandText)) {
        if (!op) { err(st.line, 'Empty value in DB'); bytes.push(0); continue; }
        if (/^(['"]).*\1$/s.test(op) && op.length > 3) {
          for (const ch of op.slice(1, -1)) bytes.push(ch.charCodeAt(0) & 0xff);
        } else bytes.push(byteVal(st, op));
      }
    } else if (mn === 'DW') {
      for (const op of splitOperands(st.operandText)) {
        const v = wordVal(st, op);
        bytes.push(v & 0xff, v >> 8);
      }
    } else if (mn === 'DS') {
      // reserved space: no bytes emitted
    } else if (SHAPE.has(mn)) {
      encodeInstruction(st, mn, bytes);
    } else {
      const guess = suggest(mn);
      err(st.line, `Unknown instruction '${st.mnemonic}'${guess ? ` — did you mean ${guess}?` : ''}`);
    }
    bytes.forEach((b, i) => image.set((st.addr + i) & 0xffff, b));
    listing.push(entry);
  }

  function encodeInstruction(st, mn, bytes) {
    const shape = SHAPE.get(mn);
    const ops = operandsFor(mn, st.operandText);
    const want = shape.regs + (shape.imm ? 1 : 0);
    if (ops.length !== want) {
      const kinds = ARG_KIND[mn];
      const hint = want === 0 ? `${mn} takes no operands` : `${mn} needs ${want} operand${want > 1 ? 's' : ''}`;
      err(st.line, `${hint}${kinds || shape.imm ? ` (e.g. ${example(mn)})` : ''}`);
      bytes.push(...new Array(1 + shape.imm).fill(0));
      return;
    }
    const regOps = ops.slice(0, shape.regs).map((o) => o.toUpperCase());
    let key = regOps.length ? `${mn} ${regOps.join(',')}` : mn;
    if (mn === 'RST') {
      const n = value(st, ops[0], 'RST');
      if (n < 0 || n > 7) err(st.line, 'RST number must be 0–7');
      key = `RST ${n & 7}`;
    }
    const e = LOOKUP.get(key);
    if (!e) {
      err(st.line, badOperandMessage(mn, regOps));
      bytes.push(...new Array(1 + shape.imm).fill(0));
      return;
    }
    bytes.push(e.op);
    if (e.imm === 1) {
      const v = mn === 'IN' || mn === 'OUT' ? portVal(st, ops[shape.regs]) : byteVal(st, ops[shape.regs]);
      bytes.push(v);
    } else if (e.imm === 2) {
      const v = wordVal(st, ops[shape.regs]);
      bytes.push(v & 0xff, v >> 8);
    }
  }

  function portVal(st, text) {
    const v = value(st, text, 'Invalid port');
    if (v < 0 || v > 255) err(st.line, `Port ${text} must be 00H–FFH`);
    return v & 0xff;
  }

  // ---------- results ----------
  const addrs = [...image.keys()].sort((a, b) => a - b);
  const chunks = [];
  for (const a of addrs) {
    const last = chunks[chunks.length - 1];
    if (last && last.addr + last.bytes.length === a) last.bytes.push(image.get(a));
    else chunks.push({ addr: a, bytes: [image.get(a)] });
  }
  let entry = firstCode ?? (origin & 0xffff);
  if (endEntry) {
    const r = (() => { try { return evaluate(endEntry.operandText, lookup, endEntry.addr); } catch (e) { err(endEntry.line, `END: ${e.message}`); return null; } })();
    if (r && r.unresolved.length) err(endEntry.line, `Undefined symbol '${r.unresolved[0]}'`);
    else if (r) entry = r.value & 0xffff;
  }
  const symList = [...symbols.entries()].map(([name, s]) => ({ name, value: (lookup(name) ?? 0) & 0xffff, kind: s.kind }));
  if (!addrs.length && !errors.length) warnings.push({ line: 1, message: 'Program is empty' });
  errors.sort((a, b) => a.line - b.line);
  return { errors, warnings, chunks, listing, symbols: symList, entry, size: image.size };
}

function badOperandMessage(mn, regOps) {
  const kinds = ARG_KIND[mn];
  const bad = regOps.find((r, i) => {
    const k = kinds ? kinds[i] : null;
    if (k === 'r') return !REG8.includes(r);
    if (k === 'rp') return !REGPAIR.includes(r);
    if (k === 'rpp') return !REGPAIR_PSW.includes(r);
    if (k === 'bd') return r !== 'B' && r !== 'D';
    return false;
  });
  if (mn === 'MOV' && regOps[0] === 'M' && regOps[1] === 'M') return 'MOV M, M is not a valid instruction (that opcode is HLT)';
  const k = kinds && bad !== undefined ? kinds[regOps.indexOf(bad)] : null;
  const what = { r: 'a register (A B C D E H L or M)', rp: 'a register pair (B, D, H or SP)', rpp: 'a register pair (B, D, H or PSW)', bd: 'register pair B or D' }[k];
  if (what) return `${mn}: '${bad}' is not valid here — expected ${what}`;
  return `Invalid operands for ${mn}: ${regOps.join(', ')} (e.g. ${example(mn)})`;
}

const EXAMPLES = {
  MOV: 'MOV A, B', MVI: 'MVI A, 32H', LXI: 'LXI H, 2050H', LDA: 'LDA 2050H', STA: 'STA 2050H',
  LHLD: 'LHLD 2050H', SHLD: 'SHLD 2050H', LDAX: 'LDAX B', STAX: 'STAX D', IN: 'IN 01H', OUT: 'OUT 01H',
  PUSH: 'PUSH B', POP: 'POP PSW', RST: 'RST 5', INR: 'INR A', DCR: 'DCR B', INX: 'INX H', DCX: 'DCX D', DAD: 'DAD B',
};
function example(mn) {
  if (EXAMPLES[mn]) return EXAMPLES[mn];
  const s = SHAPE.get(mn);
  if (!s) return mn;
  if (s.regs === 1) return `${mn} B`;
  if (s.imm === 1) return `${mn} 05H`;
  if (s.imm === 2) return `${mn} 2050H`;
  return mn;
}

function suggest(word) {
  let best = null, bestD = 3;
  for (const k of SHAPE.keys()) {
    const d = lev(word, k);
    if (d < bestD) { bestD = d; best = k; }
  }
  return best;
}
function lev(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}
