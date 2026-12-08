import { h, hex, parseHex, formatHz, prettyKeys } from './dom.js';
import { modal, confirmDialog } from './widgets.js';

// ---------------------------------------------------------------- clock
export function clockDialog(app) {
  const clk = { ...app.clock() };
  const units = [['Hz', 1], ['kHz', 1e3], ['MHz', 1e6]];
  const pickUnit = (hz) => (hz >= 1e6 ? 1e6 : hz >= 1e3 ? 1e3 : 1);
  let unit = pickUnit(clk.hz);
  const num = h('input', { class: 'input mono', type: 'number', min: '0', step: 'any', value: String(+(clk.hz / unit).toFixed(6)), style: { width: '130px' } });
  const unitSel = h('select', { class: 'input' }, ...units.map(([n, v]) => h('option', { value: String(v) }, n)));
  unitSel.value = String(unit);
  const rt = h('input', { type: 'checkbox' });
  rt.checked = clk.realtime;
  const err = h('div', { class: 'hint', style: { color: 'var(--err)' } });
  const presets = app.archId === '8085'
    ? [['10 Hz', 10], ['1 kHz', 1e3], ['1 MHz', 1e6], ['3.072 MHz', 3.072e6], ['5 MHz', 5e6]]
    : [['10 Hz', 10], ['1 kHz', 1e3], ['1 MHz', 1e6], ['5 MHz', 5e6], ['8 MHz', 8e6], ['10 MHz', 10e6]];
  const presetBox = h('div', { class: 'presets' });
  const renderPresets = () => {
    const cur = parseFloat(num.value) * +unitSel.value;
    presetBox.replaceChildren(...presets.map(([label, hz]) => h('button', {
      class: Math.abs(cur - hz) < 1e-6 ? 'on' : '',
      onclick: () => { unit = pickUnit(hz); unitSel.value = String(unit); num.value = String(+(hz / unit).toFixed(6)); renderPresets(); },
    }, label)));
  };
  num.addEventListener('input', renderPresets);
  unitSel.addEventListener('change', renderPresets);
  renderPresets();
  return modal({
    title: 'Clock frequency',
    body: [
      h('label', { class: 'row', style: { justifyContent: 'space-between', cursor: 'pointer' } },
        h('div', null, h('div', { style: { color: 'var(--text)', fontWeight: 500 } }, 'Real-time execution'),
          h('div', { class: 'hint' }, 'Run at the selected clock speed so delays behave like real hardware. Off = as fast as possible.')),
        h('span', { class: 'toggle' }, rt, h('span'))),
      h('div', { class: 'form-row' }, h('label', null, 'Clock frequency'), h('div', { class: 'row' }, num, unitSel)),
      presetBox,
      h('div', { class: 'hint' }, 'Execution time = T-states ÷ frequency. It is shown in the Registers panel.'),
      err,
    ],
    initialFocus: 'input[type=number]',
    buttons: [
      { label: 'Cancel', value: null },
      {
        label: 'Apply', primary: true, action: () => {
          const hz = parseFloat(num.value) * +unitSel.value;
          if (!(hz > 0) || hz > 1e9) { err.textContent = 'Enter a frequency between 1 Hz and 1 GHz.'; return false; }
          app.setClock({ hz, realtime: rt.checked });
          return true;
        },
      },
    ],
  });
}

// ---------------------------------------------------------------- number converter
export function converterDialog() {
  const input = h('input', { class: 'input mono', value: '7F', spellcheck: 'false', style: { flex: 1 } });
  let base = 16;
  const baseSel = h('div', { class: 'segmented sm' });
  const bases = [[16, 'Hex'], [10, 'Dec'], [2, 'Bin'], [8, 'Oct']];
  const renderBases = () => baseSel.replaceChildren(...bases.map(([b, t]) => h('button', { class: base === b ? 'on' : '', onclick: () => { base = b; renderBases(); calc(); } }, t)));
  const out = h('dl', { class: 'conv-out' });
  const calc = () => {
    const raw = input.value.trim().replace(/_/g, '');
    let v;
    if (base === 16) v = parseHex(raw);
    else if (base === 10) v = /^-?\d+$/.test(raw) ? parseInt(raw, 10) : NaN;
    else if (base === 2) v = /^[01]+$/.test(raw.replace(/\s/g, '')) ? parseInt(raw.replace(/\s/g, ''), 2) : NaN;
    else v = /^[0-7]+$/.test(raw) ? parseInt(raw, 8) : NaN;
    if (Number.isNaN(v) || raw === '') { out.replaceChildren(h('dt', null, ''), h('dd', { style: { color: 'var(--err)' } }, 'Not a valid number')); return; }
    if (v < 0) v = v >= -0x8000 ? (v < -0x80 ? v & 0xffff : v & 0xff) : v >>> 0;
    const bits = v > 0xffff ? 32 : v > 0xff ? 16 : 8;
    const bin = v.toString(2).padStart(bits, '0').replace(/(\d{4})(?=\d)/g, '$1 ');
    const signed = bits === 8 ? (v << 24) >> 24 : bits === 16 ? (v << 16) >> 16 : v | 0;
    const ascii = v >= 32 && v < 127 ? `'${String.fromCharCode(v)}'` : '—';
    const bcd = v.toString(16).match(/^[0-9]+$/) ? `${v.toString(16)} (valid packed BCD)` : 'not BCD';
    const row = (k, val) => [h('dt', null, k), h('dd', null, val)];
    out.replaceChildren(
      ...row('Hex', `${hex(v, bits / 4)}H`),
      ...row('Decimal', String(v)),
      ...row(`Signed ${bits}-bit`, String(signed)),
      ...row('Binary', bin),
      ...row('Octal', `${v.toString(8)}Q`),
      ...row('ASCII', ascii),
      ...row('BCD', bcd),
    );
  };
  input.addEventListener('input', calc);
  renderBases();
  calc();
  return modal({
    title: 'Number converter',
    body: [h('div', { class: 'row' }, input, baseSel), out],
    initialFocus: 'input',
  });
}

// ---------------------------------------------------------------- mnemonic builder (hex -> assembly)
export function mnemonicBuilderDialog(app) {
  const arch = app.arch;
  const p = app.project;
  let mode = p.data.length ? 'data' : 'paste';
  const startIn = h('input', { class: 'input mono', value: app.fmtAddr(app.originPhys()), spellcheck: 'false', style: { width: '130px' } });
  const lenIn = h('input', { class: 'input mono', value: '40', spellcheck: 'false', style: { width: '70px' }, title: 'Length in bytes (hex)' });
  const pasteIn = h('textarea', { class: 'input mono', rows: '3', placeholder: '21 70 60 0E 0A 7E D3 03 23 0D C2 05 30 76', spellcheck: 'false' });
  const labels = h('input', { type: 'checkbox' });
  labels.checked = true;
  const preview = h('pre', { class: 'code-preview' });
  const info = h('div', { class: 'hint' });
  const modeSel = h('div', { class: 'segmented sm' });
  const modeRow = h('div');
  let generated = null;

  const renderModes = () => {
    modeSel.replaceChildren(...[['data', 'User data grid'], ['memory', 'Memory'], ['paste', 'Paste bytes']].map(([m, t]) =>
      h('button', { class: mode === m ? 'on' : '', onclick: () => { mode = m; renderModes(); build(); } }, t)));
    modeRow.replaceChildren(
      mode === 'data' ? h('div', { class: 'hint' }, 'Treats the bytes in the User data grid as machine code (contiguous from the first address), like the classic kit.') :
        mode === 'memory' ? h('div', { class: 'row' }, h('span', { class: 'hint' }, 'Start'), startIn, h('span', { class: 'hint' }, 'Length (hex)'), lenIn) :
          h('div', { class: 'form-row' }, h('div', { class: 'row' }, h('span', { class: 'hint' }, 'Load address'), startIn), pasteIn),
    );
  };

  const build = () => {
    let image = new Map();
    let start;
    if (mode === 'data') {
      const d = [...p.data].sort((a, b) => a.addr - b.addr);
      if (!d.length) { generated = null; preview.textContent = 'The User data grid is empty.'; info.textContent = ''; return; }
      start = d[0].addr;
      for (const e of d) image.set(e.addr, e.value);
    } else if (mode === 'memory') {
      start = app.parseAddr(startIn.value);
      const len = parseHex(lenIn.value);
      if (Number.isNaN(start) || Number.isNaN(len) || len <= 0 || len > 0x4000) { generated = null; preview.textContent = 'Enter a valid start address and length.'; return; }
      for (let i = 0; i < len; i++) image.set(start + i, app.machine.memory[(start + i) & (arch.addressSpace - 1)]);
    } else {
      start = app.parseAddr(startIn.value);
      const toks = pasteIn.value.split(/[\s,]+/).filter(Boolean);
      const vals = toks.map(parseHex);
      if (Number.isNaN(start) || vals.some((v) => Number.isNaN(v) || v > 255)) { generated = null; preview.textContent = 'Enter hex bytes, e.g. 3E 05 76'; return; }
      vals.forEach((v, i) => image.set(start + i, v));
    }
    // contiguous run from start
    let end = start;
    while (image.has(end)) end++;
    const read = (a) => image.get(a) ?? 0;
    const items = [];
    let a = start;
    while (a < end) {
      const [it] = arch.disassemble(read, a, 1, app.project.segment);
      if (!it || it.len <= 0) break;
      items.push(it);
      a += it.len;
    }
    // labels for branch targets inside the block
    const targets = new Map();
    if (labels.checked) {
      for (const it of items) {
        const t = it.target ?? targetFromText(it.text, app);
        if (t !== null && t !== undefined && items.some((x) => x.addr === t) && !targets.has(t)) targets.set(t, `L${targets.size + 1}`);
      }
    }
    const lines = [`; Generated by the mnemonic builder from ${items.length} instructions at ${app.fmtAddr(start)}`];
    for (const it of items) {
      let text = it.text;
      const t = it.target ?? targetFromText(it.text, app);
      if (t !== null && t !== undefined && targets.has(t)) text = text.replace(/[0-9A-F]+H?$/i, targets.get(t));
      const label = targets.has(it.addr) ? `${targets.get(it.addr)}:` : '';
      lines.push(`${label.padEnd(8)}${text}`);
    }
    if (end < image.size + start && mode === 'data') lines.push('', `; Note: data after ${app.fmtAddr(end)} is not contiguous and was skipped`);
    generated = { source: lines.join('\n') + '\n', start };
    preview.textContent = generated.source;
    info.textContent = `${end - start} bytes → ${items.length} instructions`;
  };

  for (const el of [startIn, lenIn, pasteIn]) el.addEventListener('input', build);
  labels.addEventListener('change', build);
  renderModes();
  build();

  return modal({
    title: 'Mnemonic builder — machine code to assembly',
    wide: true,
    body: [modeSel, modeRow, preview, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, info,
      h('label', { class: 'check' }, labels, 'Create labels for jump targets'))],
    buttons: [
      { label: 'Cancel', value: null },
      {
        label: 'Replace code', primary: true, action: async () => {
          if (!generated) return false;
          if (app.editor.value.trim()) {
            const ok = await confirmDialog({ title: 'Replace code?', message: 'The generated assembly will replace the code in the editor. You can undo with Ctrl+Z.', confirm: 'Replace' });
            if (!ok) return false;
          }
          app.replaceSource(generated.source, generated.start);
          return true;
        },
      },
    ],
  });
}

function targetFromText(text, app) {
  const m = /^(J\w+|CALL|LOOP\w*|C(NZ|Z|NC|C|PO|PE|P|M))\s+([0-9A-F]+)H?$/i.exec(text.trim());
  if (!m) return null;
  const v = parseInt(m[3], 16);
  if (app.archId === '8086') return (app.project.segment << 4) + v;
  return v;
}

// ---------------------------------------------------------------- shortcuts & about
export function shortcutsDialog(app) {
  const rows = [
    ['Assemble', 'Mod+B'], ['Run / continue', 'F5'], ['Step into', 'F8'], ['Step over', 'F10'], ['Pause', 'F6'], ['Stop', 'Shift+F5'],
    ['Toggle breakpoint', 'F9'], ['Toggle comment', 'Mod+/'], ['Format code', 'Mod+Shift+F'], ['New', 'Mod+N'], ['Open', 'Mod+O'],
    ['Save', 'Mod+S'], ['Save as', 'Mod+Shift+S'], ['Print listing', 'Mod+P'], ['Instruction reference', 'Mod+I'], ['Clock frequency', 'Mod+K'],
    ['Zoom in / out', 'Mod+= / Mod+-'],
  ];
  return modal({
    title: 'Keyboard shortcuts',
    body: h('div', { class: 'shortcuts' }, ...rows.flatMap(([a, k]) => [h('span', null, a), h('span', { class: 'k' }, ...k.split(' / ').flatMap((x, i) => [i ? ' ' : null, h('kbd', null, prettyKeys(x))]))])),
  });
}

export function aboutDialog(app, version) {
  return modal({
    title: 'About',
    body: h('div', { class: 'about' },
      h('img', { src: 'icon.svg', alt: '' }),
      h('h2', null, 'Microlab'),
      h('div', null, `Version ${version}`),
      h('p', { class: 'hint', style: { maxWidth: '340px' } },
        'An 8085 and 8086 microprocessor simulator: two-pass assemblers, cycle-counted CPUs, a debugger with breakpoints, memory and I/O views, 7-segment displays and a console.'),
      h('p', { class: 'hint' }, `Clock: ${formatHz(app.clockHz())}${app.clock().realtime ? ' (real time)' : ''}`)),
  });
}
