import { h, hex } from '../dom.js';

// "Hex code grid": assembled machine code next to the source.
export class ListingPanel {
  constructor(app) {
    this.app = app;
    this.el = h('div', { class: 'tab-body' });
    this.rowsByAddr = new Map();
    this.curRow = null;
    this.result = null;
  }

  build() {
    const res = this.app.asm;
    this.result = res;
    this.rowsByAddr = new Map();
    this.rowsByLine = new Map();
    this.curRow = null;
    if (!res || !res.listing.some((l) => l.bytes.length)) {
      this.el.replaceChildren(h('div', { class: 'empty' },
        res && res.errors.length ? h('div', null, h('b', null, 'Fix the errors to see machine code.')) :
          h('div', null, h('b', null, 'No machine code yet.'), h('br'), 'Press ', h('kbd', null, 'Ctrl+B'), ' to assemble or ', h('kbd', null, 'F5'), ' to run.')));
      return;
    }
    const tbody = h('tbody');
    const fmt = (a) => this.app.fmtAddr(a);
    for (const l of res.listing) {
      if (!l.bytes.length && l.addr === null) continue;
      const src = l.source.replace(/;.*$/, '').trim();
      if (!l.bytes.length && !/:\s*$/.test(src) && !/^\S+:/.test(src)) continue;
      const bytesTxt = l.bytes.slice(0, 6).map((b) => hex(b, 2)).join(' ') + (l.bytes.length > 6 ? ' …' : '');
      const bpCell = h('td', { class: 'bpc' });
      const tr = h('tr', { class: 'trow', style: { cursor: 'pointer' } },
        bpCell,
        h('td', { class: 'addr' }, l.addr !== null ? fmt(l.addr) : ''),
        h('td', { class: 'bytes', title: l.bytes.map((b) => hex(b, 2)).join(' ') }, bytesTxt),
        h('td', { class: 'src', title: src }, src));
      tr.addEventListener('click', (e) => {
        if (e.target.closest('.bpc')) this.app.toggleBreakpoint(l.line);
        else this.app.editor.gotoLine(l.line);
      });
      tr._line = l.line;
      tr._bp = bpCell;
      if (l.bytes.length) this.rowsByAddr.set(l.addr, tr);
      this.rowsByLine.set(l.line, tr);
      tbody.append(tr);
    }
    this.scroller = h('div', { class: 'scroll' },
      h('table', { class: 'grid' },
        h('thead', null, h('tr', null, h('th', { class: 'bpc' }), h('th', null, 'Address'), h('th', null, 'Code'), h('th', null, 'Instruction'))),
        tbody));
    const size = res.size;
    this.el.replaceChildren(
      h('div', { class: 'panel-tools' },
        h('span', { class: 'muted', style: { fontSize: '12px' } }, `${size} byte${size === 1 ? '' : 's'} · entry ${fmt(res.entry)}`),
        h('span', { class: 'grow' }),
        h('span', { class: 'faint', style: { fontSize: '12px' } }, 'Click a row to jump to its line')),
      this.scroller);
    this.updateBreakpoints();
    this.update();
  }

  updateBreakpoints() {
    if (!this.rowsByLine) return;
    const bps = this.app.project.breakpoints;
    for (const [line, tr] of this.rowsByLine) {
      tr._bp.replaceChildren(bps.includes(line) ? h('span', { class: 'bpdot' }) : '');
    }
  }

  update() {
    if (this.result !== this.app.asm) { this.build(); return; }
    const m = this.app.machine;
    const active = this.app.runner.state !== 'idle';
    const row = active ? this.rowsByAddr.get(m.pc) || null : null;
    if (row === this.curRow) return;
    this.curRow?.classList.remove('cur');
    this.curRow = row;
    if (row) {
      row.classList.add('cur');
      const sc = this.scroller;
      const top = row.offsetTop, bottom = top + row.offsetHeight;
      if (top < sc.scrollTop + 34 || bottom > sc.scrollTop + sc.clientHeight) sc.scrollTop = top - sc.clientHeight / 3;
    }
  }
}
