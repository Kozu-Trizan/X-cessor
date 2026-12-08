import { h, hex, parseHex } from '../dom.js';

// gfedcba patterns for hex digits
const HEX_SEG = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f, 0x77, 0x7c, 0x39, 0x5e, 0x79, 0x71];

const hseg = (x1, x2, y) => `${x1},${y} ${x1 + 2},${y - 2} ${x2 - 2},${y - 2} ${x2},${y} ${x2 - 2},${y + 2} ${x1 + 2},${y + 2}`;
const vseg = (x, y1, y2) => `${x},${y1} ${x + 2},${y1 + 2} ${x + 2},${y2 - 2} ${x},${y2} ${x - 2},${y2 - 2} ${x - 2},${y1 + 2}`;
const SEGS = [hseg(6, 22, 3), vseg(24, 4, 23), vseg(24, 25, 44), hseg(6, 22, 45), vseg(4, 25, 44), vseg(4, 4, 23), hseg(6, 22, 24)];

function segDigit() {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 32 48');
  s.setAttribute('class', 'seg');
  const parts = [];
  for (const pts of SEGS) {
    const p = document.createElementNS(NS, 'polygon');
    p.setAttribute('points', pts);
    p.setAttribute('class', 's');
    s.append(p);
    parts.push(p);
  }
  const dp = document.createElementNS(NS, 'circle');
  dp.setAttribute('cx', '29.5'); dp.setAttribute('cy', '45'); dp.setAttribute('r', '2.2'); dp.setAttribute('class', 's');
  s.append(dp);
  parts.push(dp);
  s._parts = parts;
  s._last = -1;
  return s;
}

function setDigit(svgEl, pattern) {
  if (svgEl._last === pattern) return;
  svgEl._last = pattern;
  svgEl._parts.forEach((p, i) => p.classList.toggle('on', !!(pattern & (1 << i))));
}

export class IOPanel {
  constructor(app) {
    this.app = app;
    this.el = h('div', { class: 'tab-body' });
  }

  get io() { return this.app.project.io; }

  build() {
    const app = this.app;
    const io = this.io;
    const portDigits = app.archId === '8085' ? 2 : 4;
    const maxPort = app.archId === '8085' ? 0xff : 0xffff;

    const portInput = (list, idx) => {
      const inp = h('input', { value: hex(list[idx], portDigits), maxlength: String(portDigits), spellcheck: 'false', title: 'Port number (click to change)' });
      inp.addEventListener('change', () => {
        const v = parseHex(inp.value);
        if (Number.isNaN(v) || v > maxPort) { inp.value = hex(list[idx], portDigits); return; }
        list[idx] = v;
        inp.value = hex(v, portDigits);
        app.markDirty();
        this.update();
      });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
      return inp;
    };

    // --- output ports
    const modeSel = h('div', { class: 'segmented sm' },
      ...[['hex', 'Hex'], ['segments', '7-segment']].map(([v, t]) => {
        const b = h('button', { class: io.mode === v ? 'on' : '' }, t);
        b.addEventListener('click', () => { io.mode = v; app.markDirty(); this.build(); });
        return b;
      }));
    const activeLow = h('input', { type: 'checkbox' });
    activeLow.checked = !!io.activeLow;
    activeLow.addEventListener('change', () => { io.activeLow = activeLow.checked; app.markDirty(); this.update(); });
    this.outCards = io.outPorts.map((port, i) => {
      const digits = io.mode === 'hex' ? [segDigit(), segDigit()] : [segDigit()];
      const leds = Array.from({ length: 8 }, () => h('span', { class: 'led' }));
      const pv = h('span', { class: 'pv' });
      const card = h('div', { class: 'port' },
        h('div', { class: 'port-top' }, h('span', null, 'PORT ', portInput(io.outPorts, i)), pv),
        h('div', { class: 'seg-box' }, ...digits),
        h('div', { class: 'leds', title: 'Bits 7 … 0' }, ...leds));
      return { card, digits, leds, pv, idx: i };
    });

    // --- input ports
    this.inCards = io.inPorts.map((port, i) => {
      const sws = Array.from({ length: 8 }, (_, k) => {
        const bit = 7 - k;
        const b = h('button', { class: 'sw', title: `Bit ${bit}` });
        b.addEventListener('click', () => {
          const p = io.inPorts[i];
          app.machine.inPorts[p] ^= 1 << bit;
          io.inValues[i] = app.machine.inPorts[p];
          app.markDirty();
          this.update();
        });
        return b;
      });
      const pv = h('input', { class: 'mono', spellcheck: 'false', maxlength: '2', style: { width: '30px', border: 0, background: 'none', textAlign: 'right', fontSize: '11.5px', outline: 'none', textTransform: 'uppercase' }, title: 'Value (hex) — click to type' });
      pv.addEventListener('change', () => {
        const v = parseHex(pv.value);
        if (!Number.isNaN(v) && v <= 0xff) {
          app.machine.inPorts[io.inPorts[i]] = v;
          io.inValues[i] = v;
          app.markDirty();
        }
        this.update();
      });
      pv.addEventListener('keydown', (e) => { if (e.key === 'Enter') pv.blur(); });
      const card = h('div', { class: 'port' },
        h('div', { class: 'port-top' }, h('span', null, 'PORT ', portInput(io.inPorts, i)), pv),
        h('div', { class: 'switches' }, ...sws),
        h('div', { class: 'bitnums' }, ...[7, 6, 5, 4, 3, 2, 1, 0].map((n) => h('span', null, n))));
      return { card, sws, pv, idx: i };
    });

    const sections = [
      h('div', { class: 'io-head' }, h('span', { class: 'sublabel' }, 'Output ports'), h('span', { class: 'grow' }),
        h('label', { class: 'check', title: 'Segments light up when their bit is 0 (common-anode display)' }, activeLow, 'Active low'), modeSel),
      h('div', { class: 'ports' }, ...this.outCards.map((c) => c.card)),
      h('div', { class: 'io-head' }, h('span', { class: 'sublabel' }, 'Input ports'), h('span', { class: 'grow' }),
        h('span', { class: 'faint', style: { fontSize: '12px' } }, `Read by ${app.archId === '8085' ? 'IN port' : 'IN AL, port'}`)),
      h('div', { class: 'ports wide' }, ...this.inCards.map((c) => c.card)),
    ];

    if (app.archId === '8085') {
      const intBtn = (name, label, title) => h('button', { class: 'btn', title, onclick: () => this.raise(name) }, label);
      this.ieEl = h('span', { class: 'pill' });
      this.maskEl = h('span', { class: 'pill' });
      this.sodEl = h('span', { class: 'pill' }, h('span', { class: 'led' }), 'SOD');
      const sid = h('input', { type: 'checkbox' });
      sid.addEventListener('change', () => app.machine.setSID(sid.checked ? 1 : 0));
      this.sidEl = sid;
      sections.push(
        h('div', { class: 'io-head' }, h('span', { class: 'sublabel' }, 'Interrupts & serial'), h('span', { class: 'grow' })),
        h('div', { class: 'int-row' },
          intBtn('TRAP', 'TRAP', 'Non-maskable interrupt → 0024H'),
          intBtn('RST7.5', 'RST 7.5', 'Edge-triggered → 003CH'),
          intBtn('RST6.5', 'RST 6.5', '→ 0034H'),
          intBtn('RST5.5', 'RST 5.5', '→ 002CH'),
          intBtn('INTR', 'INTR', 'General interrupt; the bus supplies RST 7 → 0038H')),
        h('div', { class: 'int-row' }, this.ieEl, this.maskEl, this.sodEl,
          h('label', { class: 'check', title: 'Serial input line read by RIM (bit 7)' }, h('span', { class: 'toggle' }, sid, h('span')), 'SID')),
      );
    }
    this.el.replaceChildren(h('div', { class: 'scroll' }, h('div', { class: 'io' }, ...sections)));
    this.update();
  }

  raise(name) {
    const app = this.app;
    app.machine.interrupt(name);
    if (app.runner.state === 'idle' || app.runner.state === 'halted') {
      app.toast(`${name} requested — it is serviced when the program runs with interrupts enabled`, 'warn');
    }
    app.refresh();
  }

  // Keep machine input ports in sync with the saved switch values.
  applyInputs() {
    const io = this.io;
    io.inPorts.forEach((p, i) => { this.app.machine.inPorts[p] = io.inValues[i] ?? 0; });
  }

  update() {
    const m = this.app.machine;
    if (!m || !this.outCards) return;
    const io = this.io;
    for (const c of this.outCards) {
      const port = io.outPorts[c.idx];
      const v = m.outPorts[port];
      c.pv.textContent = hex(v, 2);
      if (io.mode === 'hex') {
        setDigit(c.digits[0], HEX_SEG[v >> 4]);
        setDigit(c.digits[1], HEX_SEG[v & 15]);
      } else {
        setDigit(c.digits[0], io.activeLow ? (~v) & 0xff : v);
      }
      c.leds.forEach((led, k) => led.classList.toggle('on', !!(v & (1 << (7 - k)))));
    }
    for (const c of this.inCards) {
      const v = m.inPorts[io.inPorts[c.idx]];
      if (document.activeElement !== c.pv) c.pv.value = hex(v, 2);
      c.sws.forEach((s, k) => s.classList.toggle('on', !!(v & (1 << (7 - k)))));
    }
    if (this.ieEl) {
      this.ieEl.textContent = `IE ${m.IE ? 'on' : 'off'}`;
      this.ieEl.classList.toggle('on', !!m.IE);
      const mk = m.masks;
      this.maskEl.textContent = `Masked: ${[mk & 4 ? '7.5' : null, mk & 2 ? '6.5' : null, mk & 1 ? '5.5' : null].filter(Boolean).join(' ') || 'none'}`;
      this.sodEl.firstChild.classList.toggle('on', !!m.SOD);
      this.sidEl.checked = !!m.SID;
    }
  }
}
