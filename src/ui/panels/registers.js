import { h, hex, parseHex, formatTime, formatCount } from '../dom.js';

const LAYOUT = {
  '8085': {
    rows: [
      { cols: 4, regs: [['A', 8], ['B', 8], ['C', 8], ['D', 8]] },
      { cols: 4, regs: [['E', 8], ['H', 8], ['L', 8], ['M', 8, 'Memory at [HL]']] },
      { cols: 2, regs: [['SP', 16, 'Stack pointer'], ['PC', 16, 'Program counter']] },
    ],
  },
  '8086': {
    rows: [
      { cols: 4, regs: [['AX', 16, 'Accumulator', true], ['BX', 16, 'Base', true], ['CX', 16, 'Count', true], ['DX', 16, 'Data', true]] },
      { cols: 4, regs: [['SI', 16, 'Source index'], ['DI', 16, 'Destination index'], ['BP', 16, 'Base pointer'], ['SP', 16, 'Stack pointer']] },
      { cols: 5, regs: [['CS', 16, 'Code segment'], ['DS', 16, 'Data segment'], ['ES', 16, 'Extra segment'], ['SS', 16, 'Stack segment'], ['IP', 16, 'Instruction pointer']] },
    ],
  },
};

export class RegistersPanel {
  constructor(app) {
    this.app = app;
    this.el = h('div', { class: 'card regs-card' });
    this.baseline = null;
    this.editing = null;
  }

  build() {
    const arch = this.app.archId;
    this.cells = new Map();
    const regs = h('div', { class: 'regs' });
    for (const row of LAYOUT[arch].rows) {
      const grid = h('div', { class: `reg-grid${row.cols === 5 ? ' c5' : row.cols === 2 ? ' c2' : ''}` });
      for (const [name, bits, title, split] of row.regs) {
        const val = h('span', { class: 'rv' });
        const cell = h('div', { class: 'reg editable', title: title ? `${title} — click to edit` : 'Click to edit' },
          h('span', { class: 'rn' }, name), val);
        cell.addEventListener('click', () => this.edit(name, bits, cell, val));
        this.cells.set(name, { cell, val, bits, split });
        grid.append(cell);
      }
      regs.append(grid);
    }
    this.flagsEl = h('div', { class: 'flags' });
    this.statsEl = h('div', { class: 'stats' });
    this.stackEl = h('div', { class: 'stats mono', style: { fontSize: '11.5px' } });
    regs.append(h('div', { class: 'row', style: { justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' } }, this.flagsEl), this.statsEl);
    this.el.replaceChildren(
      h('div', { class: 'card-head' }, h('span', { class: 'card-title' }, 'Registers'), h('span', { class: 'grow' }), this.stackEl),
      regs,
    );
    this.flagButtons = null;
    this.update();
  }

  snapshot() {
    const m = this.app.machine;
    this.baseline = { ...m.getState(), F: m.flags().map((f) => f.value).join('') };
  }

  update() {
    const m = this.app.machine;
    if (!m || !this.cells) return;
    const st = m.getState();
    const running = this.app.runner.state === 'running';
    for (const [name, c] of this.cells) {
      if (this.editing === name) continue;
      const v = st[name] ?? 0;
      if (c.split) {
        c.val.replaceChildren(hex(v >> 8, 2), h('span', { class: 'lo' }, hex(v & 0xff, 2)));
        c.cell.title = `${name}: ${v} · H ${hex(v >> 8, 2)} · L ${hex(v & 0xff, 2)}`;
      } else {
        c.val.textContent = hex(v, c.bits / 4);
      }
      const changed = !running && this.baseline && this.baseline[name] !== undefined && this.baseline[name] !== v;
      c.cell.classList.toggle('changed', !!changed);
    }
    // flags
    const flags = m.flags();
    if (!this.flagButtons || this.flagButtons.length !== flags.length) {
      this.flagButtons = flags.map((f) => {
        const b = h('button', { class: 'flag', title: `${f.title} — click to toggle` }, f.label);
        b.addEventListener('click', () => {
          if (this.app.runner.state === 'running') return;
          const cur = m.flags().find((x) => x.name === f.name);
          m.setFlag(f.name, cur.value ? 0 : 1);
          this.app.refresh();
        });
        return b;
      });
      this.flagsEl.replaceChildren(...this.flagButtons);
    }
    flags.forEach((f, i) => this.flagButtons[i].classList.toggle('on', !!f.value));

    // stats
    const s = m.stats;
    const hz = this.app.clockHz();
    const parts = this.app.archId === '8085'
      ? [['T-states', s.cycles], ['M-cycles', s.mcycles], ['Instr', s.instructions]]
      : [['Clocks', s.cycles], ['Instr', s.instructions]];
    this.statsEl.replaceChildren(
      ...parts.map(([k, v]) => h('span', null, k, h('b', null, v < 1e7 ? v.toLocaleString('en-US') : formatCount(v)))),
      h('span', { title: `at ${this.app.clockLabel()}` }, 'Time', h('b', null, formatTime(s.cycles / hz))),
    );

    // stack preview
    const top = m.stackTop();
    const words = [];
    for (let i = 0; i < 3; i++) {
      const a = top + i * 2;
      if (this.app.archId === '8085' && a + 1 > 0xffff) break;
      const lo = m.memory[a & (m.memory.length - 1)], hi = m.memory[(a + 1) & (m.memory.length - 1)];
      words.push(hex((hi << 8) | lo, 4));
    }
    this.stackEl.replaceChildren(h('span', { title: 'Top of stack (16-bit words at SP)' }, 'Stack', h('b', null, words.length ? words.join(' ') : 'empty')));
  }

  edit(name, bits, cell, val) {
    if (this.app.runner.state === 'running' || this.editing) return;
    this.editing = name;
    const m = this.app.machine;
    const cur = m.getState()[name] ?? 0;
    const input = h('input', { value: hex(cur, bits / 4), maxlength: String(bits / 4 + 1), spellcheck: 'false' });
    val.replaceChildren(input);
    input.focus();
    input.select();
    const done = (commit) => {
      if (this.editing !== name) return;
      this.editing = null;
      if (commit) {
        const v = parseHex(input.value);
        if (!Number.isNaN(v) && v < 2 ** bits) {
          m.setRegister(name, v);
          this.app.onRegisterEdited(name);
        }
      }
      this.app.refresh();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); done(true); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }
    });
    input.addEventListener('blur', () => done(true));
  }
}
