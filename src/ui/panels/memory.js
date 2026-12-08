import { h, hex, parseHex } from '../dom.js';

const ROW_H = 22;

// Virtualised hex dump of the whole address space with inline editing.
export class MemoryPanel {
  constructor(app) {
    this.app = app;
    this.el = h('div', { class: 'tab-body' });
    this.baseline = null;
    this.editing = null;
    this.follow = 'pc';
  }

  build() {
    const app = this.app;
    const size = app.arch.addressSpace;
    this.rows = size / 16;
    this.addrDigits = size > 0x10000 ? 5 : 4;
    this.goto = h('input', { class: 'input mono', placeholder: app.archId === '8085' ? 'Go to 2050' : 'Go to 0700:0200', spellcheck: 'false', style: { width: '150px' } });
    this.goto.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const a = app.parseAddr(this.goto.value);
      if (Number.isNaN(a)) { this.goto.classList.add('bad'); return; }
      this.goto.classList.remove('bad');
      this.follow = null;
      this.followSel.value = '';
      this.scrollTo(a, true);
    });
    const followOpts = app.archId === '8085'
      ? [['pc', 'Follow PC'], ['sp', 'Follow SP'], ['hl', 'Follow HL'], ['', 'Free scroll']]
      : [['pc', 'Follow CS:IP'], ['sp', 'Follow SS:SP'], ['si', 'Follow DS:SI'], ['di', 'Follow ES:DI'], ['', 'Free scroll']];
    this.followSel = h('select', { class: 'input' }, ...followOpts.map(([v, t]) => h('option', { value: v }, t)));
    this.followSel.value = this.follow || '';
    this.followSel.addEventListener('change', () => { this.follow = this.followSel.value || null; this.lastFollowAddr = null; this.update(true); });
    this.view = h('div', { class: 'mem-view', tabindex: '-1' });
    this.spacer = h('div', { class: 'mem-spacer', style: { height: `${this.rows * ROW_H + 8}px` } });
    this.view.append(this.spacer);
    this.view.addEventListener('scroll', () => this.renderRows());
    this.view.addEventListener('wheel', () => { if (this.follow) { this.follow = null; this.followSel.value = ''; } }, { passive: true });
    this.view.addEventListener('click', (e) => {
      const b = e.target.closest('.b');
      if (b) this.editByte(+b.dataset.a, b);
    });
    const legend = h('div', { class: 'legend' },
      h('span', null, h('i', { style: { background: 'var(--accent)' } }), 'PC'),
      h('span', null, h('i', { style: { boxShadow: 'inset 0 0 0 1px var(--syn-reg)' } }), 'SP'),
      app.archId === '8085' ? h('span', null, h('i', { style: { boxShadow: 'inset 0 -2px 0 var(--syn-label)' } }), 'HL') : null,
      h('span', null, h('i', { style: { background: 'var(--flash)' } }), 'Changed'));
    this.el.replaceChildren(h('div', { class: 'panel-tools' }, this.goto, this.followSel, legend), this.view);
    this.lastFollowAddr = null;
    this.rendered = new Map();
    requestAnimationFrame(() => this.update(true));
  }

  setBaseline() {
    const m = this.app.machine.memory;
    if (!this.baseline || this.baseline.length !== m.length) this.baseline = new Uint8Array(m.length);
    this.baseline.set(m);
  }

  followAddr() {
    const m = this.app.machine;
    if (!this.follow || !m) return null;
    const s = m.getState();
    switch (this.follow) {
      case 'pc': return m.pc;
      case 'sp': return m.stackTop();
      case 'hl': return s.HL;
      case 'si': return ((s.DS << 4) + s.SI) & 0xfffff;
      case 'di': return ((s.ES << 4) + s.DI) & 0xfffff;
    }
    return null;
  }

  scrollTo(addr, center) {
    const row = Math.floor(addr / 16);
    const top = row * ROW_H;
    const v = this.view;
    if (center || top < v.scrollTop || top > v.scrollTop + v.clientHeight - ROW_H * 2) {
      v.scrollTop = Math.max(0, top - v.clientHeight / 3);
    }
    this.renderRows();
  }

  update(force) {
    if (!this.view || !this.el.isConnected) return;
    const fa = this.followAddr();
    if (fa !== null && (force || fa !== this.lastFollowAddr)) {
      this.lastFollowAddr = fa;
      this.scrollTo(fa, force);
    } else this.renderRows();
  }

  renderRows() {
    const m = this.app.machine;
    if (!m || !this.view) return;
    const mem = m.memory;
    const v = this.view;
    const first = Math.max(0, Math.floor(v.scrollTop / ROW_H) - 2);
    const last = Math.min(this.rows - 1, Math.ceil((v.scrollTop + v.clientHeight) / ROW_H) + 2);
    const pc = m.pc, sp = m.stackTop();
    const hl = this.app.archId === '8085' ? m.getState().HL : -1;
    const base = this.baseline;
    const keep = new Map();
    for (let r = first; r <= last; r++) {
      let row = this.rendered.get(r);
      if (!row) {
        row = h('div', { class: 'mem-row', style: { top: `${r * ROW_H + 4}px` } });
        row.innerHTML = this.rowSkeleton(r);
        this.spacer.append(row);
      }
      keep.set(r, row);
      this.fillRow(row, r, mem, pc, sp, hl, base);
    }
    for (const [r, row] of this.rendered) if (!keep.has(r)) row.remove();
    this.rendered = keep;
  }

  rowSkeleton(r) {
    let s = `<span class="ma">${hex(r * 16, this.addrDigits)}</span><span class="mb">`;
    for (let i = 0; i < 16; i++) s += `<span class="b${i === 8 ? ' gap' : ''}" data-a="${r * 16 + i}"></span>`;
    return s + '</span><span class="asc"></span>';
  }

  fillRow(row, r, mem, pc, sp, hl, base) {
    const cells = row.children[1].children;
    let asc = '';
    for (let i = 0; i < 16; i++) {
      const a = r * 16 + i;
      const v = mem[a];
      const c = cells[i];
      if (this.editing === a) continue;
      const t = hex(v, 2);
      if (c.textContent !== t) c.textContent = t;
      let cls = 'b';
      if (i === 8) cls += ' gap';
      if (v === 0) cls += ' z';
      if (a === pc) cls += ' pc';
      if (a === sp || a === sp + 1) cls += ' sp';
      if (a === hl) cls += ' hl';
      if (base && base[a] !== v) cls += ' chg';
      if (c.className !== cls) c.className = cls;
      asc += v >= 32 && v < 127 ? String.fromCharCode(v) : '·';
    }
    const ascEl = row.children[2];
    if (ascEl.textContent !== asc) ascEl.textContent = asc;
  }

  editByte(addr, cell) {
    if (this.app.runner.state === 'running' || this.editing !== null) return;
    this.editing = addr;
    const mem = this.app.machine.memory;
    const input = h('input', { class: 'bedit', value: hex(mem[addr], 2), maxlength: '2', spellcheck: 'false' });
    cell.replaceChildren(input);
    input.focus();
    input.select();
    const done = (commit, move) => {
      if (this.editing !== addr) return;
      this.editing = null;
      if (commit) {
        const v = parseHex(input.value);
        if (!Number.isNaN(v) && v <= 0xff) mem[addr] = v;
      }
      cell.textContent = hex(mem[addr], 2);
      this.app.refresh();
      if (move) {
        const next = this.spacer.querySelector(`.b[data-a="${addr + move}"]`);
        if (next) this.editByte(addr + move, next);
      }
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); done(true, e.shiftKey ? -1 : 1); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
    });
    input.addEventListener('input', () => { if (input.value.length === 2 && !Number.isNaN(parseHex(input.value))) done(true, 1); });
    input.addEventListener('blur', () => done(true));
  }
}
