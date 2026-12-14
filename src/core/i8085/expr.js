// Small expression evaluator used by the 8085 assembler.
// Supports: decimal, 0FFh / 0x1F / $1F hex, 101b binary, 17o / 17q octal, 'A' chars,
// symbols, $ (current address), unary - + ~ NOT HIGH LOW, binary * / MOD % + - SHL SHR << >>
// AND & OR | XOR ^, parentheses.

export class ExprError extends Error {}

export function parseNumber(tok) {
  const t = tok.toUpperCase();
  let m;
  if ((m = /^0X([0-9A-F]+)$/.exec(t))) return parseInt(m[1], 16);
  if ((m = /^\$([0-9A-F]+)$/.exec(t))) return parseInt(m[1], 16);
  if ((m = /^([0-9][0-9A-F]*)H$/.exec(t))) return parseInt(m[1], 16);
  if ((m = /^([01]+)B$/.exec(t))) return parseInt(m[1], 2);
  if ((m = /^0B([01]+)$/.exec(t))) return parseInt(m[1], 2);
  if ((m = /^([0-7]+)[OQ]$/.exec(t))) return parseInt(m[1], 8);
  if ((m = /^([0-9]+)D?$/.exec(t))) return parseInt(m[1], 10);
  return null;
}

const WORD_OPS = new Set(['MOD', 'SHL', 'SHR', 'AND', 'OR', 'XOR', 'NOT', 'HIGH', 'LOW']);

function tokenize(src) {
  const toks = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === ' ' || c === '\t') { i++; continue; }
    if (c === "'" || c === '"') {
      const end = src.indexOf(c, i + 1);
      if (end < 0) throw new ExprError('Unterminated character literal');
      const s = src.slice(i + 1, end);
      if (s.length === 0 || s.length > 2) throw new ExprError(`Character literal ${c}${s}${c} must be 1 or 2 characters`);
      let v = 0;
      for (const ch of s) v = (v << 8) | (ch.charCodeAt(0) & 0xff);
      toks.push({ k: 'num', v });
      i = end + 1;
      continue;
    }
    if (c === '<' && src[i + 1] === '<') { toks.push({ k: 'op', v: 'SHL' }); i += 2; continue; }
    if (c === '>' && src[i + 1] === '>') { toks.push({ k: 'op', v: 'SHR' }); i += 2; continue; }
    if ('+-*/%()&|^~'.includes(c)) {
      const map = { '%': 'MOD', '&': 'AND', '|': 'OR', '^': 'XOR', '~': 'NOT' };
      toks.push({ k: c === '(' || c === ')' ? c : 'op', v: map[c] || c });
      i++;
      continue;
    }
    const m = /^[$A-Za-z0-9_.?@]+/.exec(src.slice(i));
    if (!m) throw new ExprError(`Unexpected character '${c}'`);
    const w = m[0];
    i += w.length;
    if (w === '$') { toks.push({ k: 'pc' }); continue; }
    const n = parseNumber(w);
    if (n !== null) { toks.push({ k: 'num', v: n }); continue; }
    if (/^[0-9]/.test(w)) throw new ExprError(`Invalid number '${w}'`);
    const up = w.toUpperCase();
    if (WORD_OPS.has(up)) { toks.push({ k: 'op', v: up }); continue; }
    toks.push({ k: 'sym', v: up });
  }
  return toks;
}

const BIN = [
  ['OR', 'XOR'],
  ['AND'],
  ['SHL', 'SHR'],
  ['+', '-'],
  ['*', '/', 'MOD'],
];

/**
 * Evaluate an expression.
 * @param {string} src
 * @param {(name:string)=>number|undefined} lookup  returns undefined when unknown
 * @param {number} pc value of $
 * @returns {{ value:number, unresolved:string[] }}
 */
export function evaluate(src, lookup, pc) {
  const toks = tokenize(src);
  if (!toks.length) throw new ExprError('Missing value');
  let p = 0;
  const unresolved = [];
  const peek = () => toks[p];

  function primary() {
    const t = toks[p++];
    if (!t) throw new ExprError('Unexpected end of expression');
    if (t.k === 'num') return t.v;
    if (t.k === 'pc') return pc;
    if (t.k === 'sym') {
      const v = lookup(t.v);
      if (v === undefined) {
        // Forgiving hex: "C000H" / "FFH" without the leading 0, when no such label exists.
        if (/^[A-F][0-9A-F]+H$/.test(t.v)) return parseInt(t.v.slice(0, -1), 16);
        unresolved.push(t.v);
        return 0;
      }
      return v;
    }
    if (t.k === '(') {
      const v = binary(0);
      if (!toks[p] || toks[p].k !== ')') throw new ExprError("Missing ')'");
      p++;
      return v;
    }
    if (t.k === 'op') {
      const v = primary();
      switch (t.v) {
        case '-': return -v;
        case '+': return v;
        case 'NOT': return ~v;
        case 'HIGH': return (v >> 8) & 0xff;
        case 'LOW': return v & 0xff;
      }
    }
    throw new ExprError(`Unexpected '${t.v ?? t.k}'`);
  }

  function binary(level) {
    if (level >= BIN.length) return primary();
    let left = binary(level + 1);
    while (peek() && peek().k === 'op' && BIN[level].includes(peek().v)) {
      const op = toks[p++].v;
      const right = binary(level + 1);
      switch (op) {
        case '+': left = left + right; break;
        case '-': left = left - right; break;
        case '*': left = Math.imul(left, right); break;
        case '/': if (right === 0) throw new ExprError('Division by zero'); left = Math.trunc(left / right); break;
        case 'MOD': if (right === 0) throw new ExprError('Division by zero'); left = left % right; break;
        case 'SHL': left = left << right; break;
        case 'SHR': left = left >>> right; break;
        case 'AND': left = left & right; break;
        case 'OR': left = left | right; break;
        case 'XOR': left = left ^ right; break;
      }
    }
    return left;
  }

  const value = binary(0);
  if (p < toks.length) throw new ExprError(`Unexpected '${toks[p].v ?? toks[p].k}' in expression`);
  return { value, unresolved };
}

// Split a string on commas that are not inside quotes or parentheses.
export function splitOperands(s) {
  const out = [];
  let depth = 0, quote = null, cur = '';
  for (const ch of s) {
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim() || out.length) out.push(cur.trim());
  return out;
}

// Strip a ';' comment that is not inside quotes.
export function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === ';') return line.slice(0, i);
  }
  return line;
}
