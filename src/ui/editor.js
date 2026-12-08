import { h } from './dom.js';
import { highlightLine } from './syntax.js';

const PAD_TOP = 10;
const TAB = 8;

/**
 * Lightweight code editor: a transparent <textarea> over a highlighted <pre>,
 * with a gutter for line numbers, breakpoints, the execution arrow and errors.
 */
export class Editor {
  constructor({ arch, onChange, onCursor, onGutterClick, placeholder }) {
    this.arch = arch;
    this.onChange = onChange;
    this.onCursor = onCursor;
    this.onGutterClick = onGutterClick;
    this.errors = new Map(); // line -> message
    this.warnings = new Map();
    this.breakpoints = new Set();
    this.execLine = null;
    this.curLine = 1;
    this.readOnly = false;
    this.lh = 20;

    this.gutterInner = h('div', { class: 'ed-gutter-inner' });
    this.gutter = h('div', { class: 'ed-gutter', title: 'Click to toggle a breakpoint' }, this.gutterInner);
    this.pre = h('pre', { class: 'ed-hl', 'aria-hidden': 'true' });
    this.bands = h('div');
    this.layer = h('div', { class: 'ed-layer' }, this.bands, this.pre);
    this.input = h('textarea', {
      class: 'ed-input', spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off',
      wrap: 'off', 'aria-label': 'Assembly source',
    });
    this.placeholder = h('div', { class: 'ed-placeholder' }, placeholder || '');
    this.main = h('div', { class: 'ed-main' }, this.layer, this.input);
    this.el = h('div', { class: 'editor' }, this.gutter, this.main, this.placeholder);

    this.input.addEventListener('input', () => {
      this.render();
      this.onChange?.(this.input.value);
    });
    this.input.addEventListener('scroll', () => this.syncScroll());
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    for (const ev of ['keyup', 'click', 'select', 'focus']) this.input.addEventListener(ev, () => this.cursorChanged());
    document.addEventListener('selectionchange', () => { if (document.activeElement === this.input) this.cursorChanged(); });
    this.gutter.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const rect = this.gutter.getBoundingClientRect();
      const line = Math.floor((e.clientY - rect.top + this.input.scrollTop - PAD_TOP) / this.lh) + 1;
      if (line >= 1 && line <= this.lineCount()) this.onGutterClick?.(line);
    });
    this.gutter.addEventListener('wheel', (e) => { this.input.scrollTop += e.deltaY; }, { passive: true });
    this.render();
  }

  get value() { return this.input.value; }
  set value(v) {
    this.input.value = v;
    this.input.scrollTop = 0;
    this.input.setSelectionRange(0, 0);
    this.render();
  }

  setArch(arch) { this.arch = arch; this.render(); }
  setPlaceholder(t) { this.placeholder.textContent = t; }

  setMetrics(fontSize) {
    this.lh = Math.round(fontSize * 1.54);
    this.el.style.setProperty('--code-size', `${fontSize}px`);
    this.el.style.setProperty('--code-lh', `${this.lh}px`);
    this.render();
  }

  lineCount() {
    let n = 1;
    const v = this.input.value;
    for (let i = 0; i < v.length; i++) if (v.charCodeAt(i) === 10) n++;
    return n;
  }

  setDiagnostics(errors, warnings = []) {
    this.errors = new Map(errors.map((e) => [e.line, e.message]));
    this.warnings = new Map(warnings.map((e) => [e.line, e.message]));
    this.render();
  }

  setBreakpoints(set) { this.breakpoints = new Set(set); this.renderGutter(); }

  setExecLine(line, reveal = true) {
    if (line === this.execLine) return;
    this.execLine = line;
    this.renderBands();
    this.renderGutter();
    if (line && reveal) this.revealLine(line);
  }

  render() {
    const lines = this.input.value.split('\n');
    let html = '';
    for (let i = 0; i < lines.length; i++) {
      html += highlightLine(lines[i], this.arch, this.errors.has(i + 1));
      html += '\n';
    }
    this.pre.innerHTML = html;
    this.placeholder.style.display = this.input.value ? 'none' : '';
    this.renderGutter(lines.length);
    this.renderBands();
    this.syncScroll();
  }

  renderGutter(count = this.lineCount()) {
    const frag = document.createDocumentFragment();
    for (let i = 1; i <= count; i++) {
      let cls = 'gl';
      if (this.breakpoints.has(i)) cls += ' bp';
      if (this.execLine === i) cls += ' exec';
      if (this.errors.has(i)) cls += ' err';
      const d = document.createElement('div');
      d.className = cls;
      d.textContent = i;
      const msg = this.errors.get(i) || this.warnings.get(i);
      if (msg) d.title = msg;
      frag.append(d);
    }
    this.gutterInner.replaceChildren(frag);
  }

  renderBands() {
    const frag = document.createDocumentFragment();
    const band = (line, cls) => {
      const b = document.createElement('div');
      b.className = `ed-band ${cls}`;
      b.style.top = `${PAD_TOP + (line - 1) * this.lh}px`;
      frag.append(b);
    };
    if (!this.execLine && document.activeElement === this.input) band(this.curLine, 'cur');
    for (const l of this.errors.keys()) band(l, 'err');
    if (this.execLine) band(this.execLine, 'exec');
    this.bands.replaceChildren(frag);
  }

  syncScroll() {
    const { scrollTop, scrollLeft } = this.input;
    this.layer.style.transform = `translate(${-scrollLeft}px, ${-scrollTop}px)`;
    this.gutterInner.style.transform = `translateY(${-scrollTop}px)`;
  }

  cursorChanged() {
    const pos = this.input.selectionStart;
    const before = this.input.value.slice(0, pos);
    const line = before.split('\n').length;
    const col = pos - before.lastIndexOf('\n');
    if (line !== this.curLine) { this.curLine = line; this.renderBands(); }
    this.onCursor?.(line, col);
  }

  revealLine(line) {
    const top = PAD_TOP + (line - 1) * this.lh;
    const view = this.input.clientHeight;
    const st = this.input.scrollTop;
    if (top < st + this.lh || top > st + view - this.lh * 2) {
      this.input.scrollTop = Math.max(0, top - view / 3);
    }
  }

  gotoLine(line, col = 1) {
    const lines = this.input.value.split('\n');
    let pos = 0;
    for (let i = 0; i < Math.min(line - 1, lines.length); i++) pos += lines[i].length + 1;
    pos += Math.min(col - 1, (lines[line - 1] || '').length);
    this.input.focus();
    this.input.setSelectionRange(pos, pos);
    this.revealLine(line);
    this.cursorChanged();
  }

  focus() { this.input.focus(); }

  // Replace [start,end) with text through the browser's editing pipeline so undo/redo works.
  replaceRange(start, end, text, selStart, selEnd) {
    const ta = this.input;
    ta.focus();
    ta.setSelectionRange(start, end);
    if (!document.execCommand('insertText', false, text)) {
      ta.setRangeText(text, start, end, 'end');
      ta.dispatchEvent(new Event('input'));
    }
    if (selStart !== undefined) ta.setSelectionRange(selStart, selEnd ?? selStart);
  }

  lineBounds(pos) {
    const v = this.input.value;
    const s = v.lastIndexOf('\n', pos - 1) + 1;
    let e = v.indexOf('\n', pos);
    if (e < 0) e = v.length;
    return [s, e];
  }

  selectedLines() {
    const ta = this.input;
    const [s] = this.lineBounds(ta.selectionStart);
    let endPos = ta.selectionEnd;
    if (endPos > ta.selectionStart && ta.value[endPos - 1] === '\n') endPos--;
    const [, e] = this.lineBounds(endPos);
    return [s, e];
  }

  // Insert an instruction from the reference palette.
  insertSnippet(text) {
    if (this.readOnly) return;
    const ta = this.input;
    const v = ta.value;
    const [s, e] = this.lineBounds(ta.selectionStart);
    const line = v.slice(s, e);
    const indent = this.indentFor(line);
    const opStart = text.indexOf(' ');
    let start, insert;
    if (!line.trim()) {
      insert = ' '.repeat(Math.max(indent, TAB)) + text;
      start = s;
      this.replaceRange(s, e, insert);
    } else {
      insert = '\n' + ' '.repeat(indent) + text;
      start = e + 1;
      this.replaceRange(e, e, insert);
    }
    const lineText = insert.replace(/^\n/, '');
    const textAt = start + lineText.length - text.length;
    if (opStart > 0) ta.setSelectionRange(textAt + opStart + 1, textAt + text.length);
    else ta.setSelectionRange(textAt + text.length, textAt + text.length);
    this.cursorChanged();
  }

  // Column where instructions start on a line: after "LABEL:" or leading spaces.
  indentFor(line) {
    const m = /^(\s*[A-Za-z_?@.][\w?@.]*:\s*)\S/.exec(line);
    if (m) return m[1].replace(/\t/g, ' '.repeat(TAB)).length;
    const ws = /^\s*/.exec(line)[0].replace(/\t/g, ' '.repeat(TAB));
    return ws.length;
  }

  onKey(e) {
    const ta = this.input;
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const multi = ta.value.slice(ta.selectionStart, ta.selectionEnd).includes('\n');
      if (e.shiftKey || multi) {
        const [s, eEnd] = this.selectedLines();
        const block = ta.value.slice(s, eEnd);
        const out = block.split('\n').map((l) => (e.shiftKey ? l.replace(new RegExp(`^ {1,${TAB}}|^\\t`), '') : ' '.repeat(TAB) + l)).join('\n');
        this.replaceRange(s, eEnd, out, s, s + out.length);
      } else {
        const [s] = this.lineBounds(ta.selectionStart);
        const col = ta.selectionStart - s;
        const n = TAB - (col % TAB);
        this.replaceRange(ta.selectionStart, ta.selectionEnd, ' '.repeat(n));
      }
      return;
    }
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      const [s] = this.lineBounds(ta.selectionStart);
      const before = ta.value.slice(s, ta.selectionStart);
      if (!before.trim()) return; // plain newline keeps it simple on blank lines
      e.preventDefault();
      this.replaceRange(ta.selectionStart, ta.selectionEnd, '\n' + ' '.repeat(this.indentFor(before)));
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === '/') {
      e.preventDefault();
      this.toggleComment();
    }
  }

  toggleComment() {
    const ta = this.input;
    const [s, e] = this.selectedLines();
    const lines = ta.value.slice(s, e).split('\n');
    const allCommented = lines.filter((l) => l.trim()).every((l) => /^\s*;/.test(l));
    const out = lines.map((l) => {
      if (!l.trim()) return l;
      if (allCommented) return l.replace(/^(\s*); ?/, '$1');
      const ws = /^\s*/.exec(l)[0];
      return `${ws}; ${l.slice(ws.length)}`;
    }).join('\n');
    this.replaceRange(s, e, out, s, s + out.length);
  }
}
