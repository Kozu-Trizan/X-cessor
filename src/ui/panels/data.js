import { h, hex, parseHex, svg } from '../dom.js';
import { ICONS } from '../icons.js';
import { modal } from '../widgets.js';

// "User data grid": bytes preloaded into memory before the program runs.
export class DataPanel {
  constructor(app) {
    this.app = app;
    this.el = h('div', { class: 'tab-body' });
    this.nowCells = [];
  }

  get data() { return this.app.project.data; }

  build() {
    const app = this.app;
    const tools = h('div', { class: 'panel-tools' },
      h('button', { class: 'btn', onclick: () => this.addRow() }, svg(ICONS.plus), 'Add'),
      h('button', { class: 'btn', onclick: () => this.fillDialog() }, 'Enter bytes…'),
      this.data.length ? h('button', { class: 'btn ghost', onclick: () => this.clearAll() }, 'Clear') : null,
      h('span', { class: 'grow' }),
      h('span', { class: 'faint', style: { fontSize: '12px' } }, 'Loaded when the program starts'));
    if (!this.data.length) {
      this.nowCells = [];
      this.el.replaceChildren(tools, h('div', { class: 'empty' },
        h('b', null, 'No input data.'), h('br'),
        'Add the bytes your program reads, e.g. a table at ', h('span', { class: 'mono' }, app.archId === '8085' ? '2050' : '0700:0200'), '.', h('br'),
        'The ', h('i', null, 'Now'), ' column shows live memory, so results are easy to check.'));
      return;
    }
    const tbody = h('tbody');
    this.nowCells = [];
    this.data.forEach((d, i) => {
      const addrIn = h('input', { value: app.fmtAddr(d.addr), spellcheck: 'false', style: { width: app.archId === '8086' ? '92px' : '64px' } });
      const valIn = h('input', { value: hex(d.value, 2), maxlength: '3', spellcheck: 'false', style: { width: '40px' } });
      const now = h('td', { class: 'now' });
      this.nowCells.push({ td: now, d });
      addrIn.addEventListener('change', () => {
        const a = app.parseAddr(addrIn.value);
        if (Number.isNaN(a)) { addrIn.classList.add('bad'); return; }
        addrIn.classList.remove('bad');
        d.addr = a;
        this.commit(true);
      });
      valIn.addEventListener('change', () => {
        const v = parseHex(valIn.value);
        if (Number.isNaN(v) || v > 0xff) { valIn.classList.add('bad'); return; }
        valIn.classList.remove('bad');
        d.value = v;
        valIn.value = hex(v, 2);
        this.commit(false, d);
      });
      for (const inp of [addrIn, valIn]) {
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            inp.dispatchEvent(new Event('change'));
            if (inp === valIn) {
              const next = tbody.children[i + 1]?.querySelectorAll('input')[1];
              if (next) next.focus(); else this.addRow();
            } else valIn.focus();
          }
        });
        inp.addEventListener('focus', () => inp.select());
      }
      tbody.append(h('tr', { class: 'trow' },
        h('td', null, addrIn), h('td', null, valIn), now,
        h('td', { class: 'act' }, h('button', { class: 'iconbtn sm', title: 'Remove', onclick: () => { this.data.splice(i, 1); this.commit(true); } }, svg(ICONS.trash)))));
    });
    this.el.replaceChildren(tools, h('div', { class: 'scroll' },
      h('table', { class: 'grid' }, h('thead', null, h('tr', null, h('th', null, 'Address'), h('th', null, 'Value'), h('th', null, 'Now'), h('th'))), tbody)));
    this.update();
  }

  commit(rebuild, entry) {
    const app = this.app;
    // sort + dedupe (last edit wins)
    const map = new Map();
    for (const d of this.data) map.set(d.addr, d);
    const sorted = [...map.values()].sort((a, b) => a.addr - b.addr);
    this.data.splice(0, this.data.length, ...sorted);
    // reflect immediately in memory unless running
    if (app.runner.state !== 'running') {
      for (const d of entry ? [entry] : this.data) app.machine.memory[d.addr] = d.value;
    }
    app.markDirty();
    if (rebuild) this.build(); else this.update();
    app.refresh();
  }

  addRow() {
    const app = this.app;
    const last = this.data[this.data.length - 1];
    const addr = last ? last.addr + 1 : app.archId === '8085' ? 0x2050 : (app.project.segment << 4) + 0x200;
    this.data.push({ addr: addr & (app.arch.addressSpace - 1), value: 0 });
    this.commit(true);
    const inputs = this.el.querySelectorAll('tbody tr:last-child input');
    inputs[1]?.focus();
    inputs[1]?.closest('.scroll')?.scrollTo({ top: 1e9 });
  }

  async clearAll() {
    this.data.splice(0);
    this.commit(true);
  }

  fillDialog() {
    const app = this.app;
    const last = this.data[this.data.length - 1];
    const start = last ? last.addr + 1 : app.archId === '8085' ? 0x2050 : (app.project.segment << 4) + 0x200;
    const addrIn = h('input', { class: 'input mono', value: app.fmtAddr(start), spellcheck: 'false' });
    const bytesIn = h('textarea', { class: 'input mono', rows: '4', placeholder: '3F 06 5B 4F 66 6D', spellcheck: 'false' });
    const err = h('div', { class: 'hint', style: { color: 'var(--err)' } });
    return modal({
      title: 'Enter bytes',
      body: [
        h('div', { class: 'form-row' }, h('label', null, 'Start address'), addrIn),
        h('div', { class: 'form-row' }, h('label', null, 'Bytes (hex, separated by spaces or commas)'), bytesIn),
        err,
      ],
      initialFocus: 'textarea',
      buttons: [
        { label: 'Cancel', value: null },
        {
          label: 'Add bytes', primary: true, action: () => {
            const a = app.parseAddr(addrIn.value);
            if (Number.isNaN(a)) { err.textContent = 'Invalid start address'; return false; }
            const toks = bytesIn.value.split(/[\s,]+/).filter(Boolean);
            const vals = toks.map(parseHex);
            const bad = toks.find((t, i) => Number.isNaN(vals[i]) || vals[i] > 0xff);
            if (bad !== undefined) { err.textContent = `'${bad}' is not a byte (00–FF)`; return false; }
            vals.forEach((v, i) => this.data.push({ addr: (a + i) & (app.arch.addressSpace - 1), value: v }));
            this.commit(true);
            return true;
          },
        },
      ],
    });
  }

  update() {
    const mem = this.app.machine?.memory;
    if (!mem) return;
    for (const { td, d } of this.nowCells) {
      const v = mem[d.addr];
      const t = hex(v, 2);
      if (td.textContent !== t) td.textContent = t;
      td.classList.toggle('diff', v !== d.value);
    }
  }
}
