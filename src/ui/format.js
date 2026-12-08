import { SYNTAX } from './syntax.js';

// Align labels, mnemonics, operands and trailing comments into tidy columns.
const LABEL_COL = 8;
const COMMENT_COL = 32;

function splitComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === "'" || c === '"') q = c;
    else if (c === ';') return [line.slice(0, i), line.slice(i)];
  }
  return [line, ''];
}

function normOperands(s) {
  let out = '', q = null, space = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { out += c; if (c === q) q = null; continue; }
    if (c === ' ' || c === '\t') { space = out.length > 0; continue; }
    if (c === ',') { out += ', '; space = false; continue; }
    if (space && !out.endsWith(' ')) out += ' ';
    space = false;
    if (c === "'" || c === '"') q = c;
    out += c;
  }
  return out.trim();
}

export function formatSource(src, arch) {
  const syn = SYNTAX[arch];
  return src.split('\n').map((raw) => {
    const [code0, comment] = splitComment(raw.replace(/\t/g, '        '));
    const code = code0.trim();
    if (!code) return comment ? (raw.match(/^\s*/)[0].length ? ' '.repeat(LABEL_COL) : '') + comment.trim() : '';
    let label = '';
    let rest = code;
    const m = /^([A-Za-z_?@.][\w?@.]*:)\s*(.*)$/.exec(code);
    if (m) { label = m[1]; rest = m[2]; }
    else {
      // "NAME DB ..." / "NAME EQU ..." / "NAME PROC"
      const n = /^([A-Za-z_?@.][\w?@.]*)\s+(\S+)(.*)$/.exec(code);
      if (n && !syn.mnemonics.has(n[1].toUpperCase()) && !syn.directives.has(n[1].toUpperCase()) && syn.directives.has(n[2].toUpperCase())) {
        label = n[1];
        rest = `${n[2]}${n[3]}`;
      }
    }
    let body = '';
    if (rest) {
      const t = /^(\S+)\s*(.*)$/.exec(rest);
      body = t[2] ? `${t[1].padEnd(6)}${normOperands(t[2])}` : t[1];
    }
    let line = label ? (label.length >= LABEL_COL ? `${label} ` : label.padEnd(LABEL_COL)) + body : ' '.repeat(LABEL_COL) + body;
    line = line.replace(/\s+$/, '');
    if (comment) line = line.length < COMMENT_COL ? line.padEnd(COMMENT_COL) + comment.trim() : `${line}  ${comment.trim()}`;
    return line;
  }).join('\n');
}
