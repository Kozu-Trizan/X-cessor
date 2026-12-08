import { I8085 } from '../core/i8085/index.js';
import { I8086 } from '../core/i8086/index.js';
import { h, svg, hex, parseHex, formatHz, debounce, isMac } from './dom.js';
import { ICONS } from './icons.js';
import { Editor } from './editor.js';
import { Runner } from './runner.js';
import { platform } from './platform.js';
import { showMenu, closeMenus, menusOpen, modal, confirmDialog, toast, dialogOpen } from './widgets.js';
import { RegistersPanel } from './panels/registers.js';
import { ListingPanel } from './panels/listing.js';
import { DataPanel } from './panels/data.js';
import { MemoryPanel } from './panels/memory.js';
import { IOPanel } from './panels/io.js';
import { ConsolePanel } from './panels/console.js';
import { ReferencePanel } from './panels/reference.js';
import {
  FILE_FILTERS, newProject, projectFromSample, serializeProject, parseFile, guessArchFromSource, baseName,
  listingText, intelHex, loadSettings, saveSettings, loadWorkspace, saveWorkspace,
} from './project.js';
import { clockDialog, converterDialog, mnemonicBuilderDialog, shortcutsDialog, aboutDialog } from './tools.js';
import { formatSource } from './format.js';

const ARCHES = { '8085': I8085, '8086': I8086 };
const VERSION = platform.version === 'web' ? '1.0.0' : platform.version;

export class App {
  constructor(root) {
    this.root = root;
    this.settings = loadSettings();
    this.workspaces = {};
    for (const id of Object.keys(ARCHES)) this.workspaces[id] = loadWorkspace(ARCHES[id]) || this.firstRunProject(ARCHES[id]);
    this.machines = {};
    this.asmByArch = {};
    this.archId = ARCHES[this.settings.lastArch] ? this.settings.lastArch : '8085';
    this.statusMsg = { text: 'Ready', kind: '' };
    this.cursor = { line: 1, col: 1 };

    this.runner = new Runner({
      onUpdate: () => this.refresh(),
      onStop: (r, reason) => this.onRunnerStop(reason),
      getSettings: () => ({ hz: this.clockHz(), realtime: this.clock().realtime }),
    });

    this.autosave = debounce(() => this.persist(), 400);
    this.applyTheme();
    this.buildShell();
    this.bindKeys();
    this.switchArch(this.archId, { initial: true });

    platform.onCloseRequest({
      request: async () => { if (await this.confirmDiscardAll()) platform.confirmClose(); },
      isDirty: () => Object.values(this.workspaces).some((w) => w.dirty),
    });
    window.addEventListener('beforeunload', () => this.persist());
    platform.onOpenFile((f) => this.openFileObject(f));
  }

  firstRunProject(arch) {
    const s = arch.samples[0];
    return s ? projectFromSample(arch, s) : newProject(arch);
  }

  // ------------------------------------------------------------------ accessors
  get arch() { return ARCHES[this.archId]; }
  get project() { return this.workspaces[this.archId]; }
  get machine() { return this.machines[this.archId]; }
  get asm() { return this.asmByArch[this.archId]?.result || null; }
  clock() { return this.settings.clock[this.archId]; }
  clockHz() { return this.clock().hz; }
  clockLabel() { return `${formatHz(this.clockHz())}${this.clock().realtime ? '' : ' (max speed)'}`; }

  originPhys() {
    const p = this.project;
    return this.archId === '8086' ? ((p.segment << 4) + p.origin) & 0xfffff : p.origin & 0xffff;
  }

  fmtAddr(a) {
    if (this.archId === '8085') return hex(a & 0xffff, 4);
    const seg = this.project.segment;
    let off = a - seg * 16;
    if (off >= 0 && off <= 0xffff) return `${hex(seg, 4)}:${hex(off, 4)}`;
    const s2 = (a >> 4) & 0xf000;
    off = a - s2 * 16;
    return `${hex(s2, 4)}:${hex(off, 4)}`;
  }

  parseAddr(text) {
    const t = String(text).trim();
    if (this.archId === '8085') {
      const v = parseHex(t);
      return v <= 0xffff ? v : NaN;
    }
    const m = /^([^:]+):(.+)$/.exec(t);
    if (m) {
      const s = parseHex(m[1]), o = parseHex(m[2]);
      if (Number.isNaN(s) || Number.isNaN(o) || s > 0xffff || o > 0xffff) return NaN;
      return ((s << 4) + o) & 0xfffff;
    }
    const v = parseHex(t);
    if (Number.isNaN(v)) return NaN;
    const digits = t.replace(/^0x|h$/i, '').length;
    if (digits >= 5) return v <= 0xfffff ? v : NaN;
    return ((this.project.segment << 4) + v) & 0xfffff;
  }

  // ------------------------------------------------------------------ shell
  buildShell() {
    const tb = (icon, label, tip, keys, onclick, cls = '') => {
      const b = h('button', { class: `tbtn ${cls}`, 'data-tip': tip, 'data-keys': keys, 'aria-label': tip, onclick }, svg(ICONS[icon]), label ? h('span', { class: 'lbl' }, label) : null);
      return b;
    };
    this.btn = {
      assemble: tb('build', 'Assemble', 'Assemble', 'Mod+B', () => this.cmdAssemble()),
      run: tb('play', 'Run', 'Run', 'F5', () => this.cmdRun(), 'primary'),
      pause: tb('pause', null, 'Pause', 'F6', () => this.cmdPause()),
      step: tb('stepInto', null, 'Step into', 'F8', () => this.cmdStep()),
      over: tb('stepOver', null, 'Step over', 'F10', () => this.cmdStepOver()),
      stop: tb('stop', null, 'Stop', 'Shift+F5', () => this.cmdStop(), 'danger'),
    };
    this.archSwitch = h('div', { class: 'segmented', role: 'tablist', 'aria-label': 'Processor' });
    for (const id of Object.keys(ARCHES)) {
      const b = h('button', { 'data-arch': id, onclick: () => this.switchArch(id) }, id);
      this.archSwitch.append(b);
    }
    this.clockChip = h('button', { class: 'chip', 'data-tip': 'Clock frequency', 'data-keys': 'Mod+K', onclick: () => clockDialog(this) });
    this.refBtn = h('button', { class: 'iconbtn', 'data-tip': 'Instruction reference', 'data-keys': 'Mod+I', onclick: () => this.toggleReference() }, svg(ICONS.book));
    this.themeBtn = h('button', { class: 'iconbtn', 'data-tip': 'Toggle theme', onclick: () => this.cycleTheme() });

    const menubar = h('nav', { class: 'menubar' });
    for (const [name, items] of Object.entries(this.menus())) {
      const b = h('button', { 'data-menu-trigger': '' }, name);
      const open = () => {
        if (b.classList.contains('open')) { closeMenus(); return; }
        menubar.querySelectorAll('button').forEach((x) => x.classList.remove('open'));
        b.classList.add('open');
        const r = b.getBoundingClientRect();
        showMenu(items, r.left, r.bottom + 4, { onClose: () => b.classList.remove('open') });
      };
      b.addEventListener('mousedown', (e) => { e.preventDefault(); open(); });
      b.addEventListener('mouseenter', () => { if (menusOpen() && !b.classList.contains('open')) open(); });
      menubar.append(b);
    }

    const topbar = h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('img', { src: 'icon.svg', alt: '' }), 'Microlab'),
      menubar,
      h('div', { class: 'spacer' }),
      this.archSwitch,
      h('div', { class: 'spacer' }),
      h('div', { class: 'toolbar' }, this.btn.assemble, this.btn.run, this.btn.pause, this.btn.step, this.btn.over, this.btn.stop),
      this.clockChip, this.refBtn, this.themeBtn);

    // editor card
    this.editor = new Editor({
      arch: this.archId,
      onChange: (v) => this.onSourceChanged(v),
      onCursor: (line, col) => { this.cursor = { line, col }; this.renderStatus(); },
      onGutterClick: (line) => this.toggleBreakpoint(line),
    });
    this.editor.setMetrics(this.settings.fontSize);
    this.fileNameEl = h('div', { class: 'filename' });
    this.originBox = h('div', { class: 'field-inline' });
    this.problemsEl = h('div', { class: 'problems' });
    const editorCard = h('section', { class: 'card editor-card' },
      h('div', { class: 'card-head' }, this.fileNameEl, h('span', { class: 'grow' }), this.originBox),
      this.editor.el, this.problemsEl);

    // right column
    this.regs = new RegistersPanel(this);
    this.panels = {
      listing: new ListingPanel(this),
      data: new DataPanel(this),
      memory: new MemoryPanel(this),
      io: new IOPanel(this),
      console: new ConsolePanel(this),
    };
    this.notesEl = h('textarea', { class: 'notes', placeholder: 'Describe the program: what it does, where its input is, where it stores results…', spellcheck: 'true' });
    this.notesEl.addEventListener('input', () => { this.project.notes = this.notesEl.value; this.markDirty(); });
    this.panels.notes = { el: h('div', { class: 'tab-body' }, this.notesEl), build() {}, update() {} };
    this.tabsEl = h('div', { class: 'tabs', role: 'tablist' });
    this.tabBody = h('div', { class: 'tab-body' });
    const tabsCard = h('section', { class: 'card tabs-card' }, this.tabsEl, this.tabBody);

    this.reference = new ReferencePanel(this);
    const splitter = h('div', { class: 'splitter', title: 'Drag to resize' });
    this.mainEl = h('main', { class: 'main' },
      h('div', { class: 'col left' }, editorCard),
      splitter,
      h('div', { class: 'col right' }, this.regs.el, tabsCard),
      this.reference.el);
    this.mainEl.style.setProperty('--right-w', `${this.settings.rightWidth}px`);
    this.initSplitter(splitter);

    this.statusEl = h('footer', { class: 'statusbar' });
    this.root.replaceChildren(topbar, this.mainEl, this.statusEl);
  }

  initSplitter(sp) {
    sp.addEventListener('mousedown', (e) => {
      e.preventDefault();
      sp.classList.add('drag');
      const startX = e.clientX, startW = this.settings.rightWidth;
      const move = (ev) => {
        const w = Math.max(380, Math.min(window.innerWidth - 520, startW - (ev.clientX - startX)));
        this.settings.rightWidth = w;
        this.mainEl.style.setProperty('--right-w', `${w}px`);
      };
      const up = () => {
        sp.classList.remove('drag');
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        this.autosave();
        this.panels.memory.update();
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
  }

  tabList() {
    const t = [['listing', 'Hex code'], ['data', 'Data'], ['memory', 'Memory'], ['io', 'I/O ports']];
    if (this.archId === '8086') t.push(['console', 'Console']);
    t.push(['notes', 'Notes']);
    return t;
  }

  renderTabs() {
    const cur = this.currentTab();
    this.tabsEl.replaceChildren(...this.tabList().map(([id, label]) => {
      const b = h('button', { class: `tab${id === cur ? ' on' : ''}`, role: 'tab', onclick: () => this.showTab(id) }, label);
      if (id === 'console' && this.consoleUnread && cur !== 'console') b.append(h('span', { class: 'badge' }));
      if (id === 'notes' && this.project.notes.trim() && cur !== 'notes') b.append(h('span', { class: 'badge', style: { background: 'var(--text-3)' } }));
      return b;
    }));
  }

  currentTab() {
    const t = this.settings.tab[this.archId];
    return this.tabList().some(([id]) => id === t) ? t : 'listing';
  }

  showTab(id) {
    this.settings.tab[this.archId] = id;
    if (id === 'console') this.consoleUnread = false;
    const p = this.panels[id];
    p.build();
    this.tabBody.replaceChildren(p.el);
    this.renderTabs();
    if (id === 'memory') p.update(true);
    if (id === 'console') setTimeout(() => p.focus(), 0);
    this.autosave();
  }

  // ------------------------------------------------------------------ menus
  menus() {
    const sampleItems = (id) => () => ARCHES[id].samples.map((s) => ({ label: s.title, action: () => this.loadSample(id, s) }));
    return {
      File: () => [
        { label: 'New', shortcut: 'Mod+N', action: () => this.cmdNew() },
        { label: 'Open…', shortcut: 'Mod+O', action: () => this.cmdOpen() },
        '-',
        { label: 'Save', shortcut: 'Mod+S', action: () => this.cmdSave() },
        { label: 'Save as…', shortcut: 'Mod+Shift+S', action: () => this.cmdSave(true) },
        {
          label: 'Export', submenu: [
            { label: 'Assembly source (.asm)', action: () => this.cmdExport('asm') },
            { label: 'Listing (.lst)', action: () => this.cmdExport('lst') },
            { label: 'Intel HEX (.hex)', action: () => this.cmdExport('hex') },
          ],
        },
        '-',
        { label: 'Print listing…', shortcut: 'Mod+P', action: () => this.cmdPrint() },
        platform.isDesktop ? '-' : null,
        platform.isDesktop ? { label: 'Exit', shortcut: 'Mod+Q', action: () => this.cmdQuit() } : null,
      ],
      Edit: () => [
        { label: 'Undo', shortcut: 'Mod+Z', action: () => this.editCmd('undo') },
        { label: 'Redo', shortcut: isMac ? 'Mod+Shift+Z' : 'Mod+Y', action: () => this.editCmd('redo') },
        '-',
        { label: 'Cut', shortcut: 'Mod+X', action: () => this.editCmd('cut') },
        { label: 'Copy', shortcut: 'Mod+C', action: () => this.editCmd('copy') },
        { label: 'Paste', shortcut: 'Mod+V', action: () => this.editCmd('paste') },
        { label: 'Select all', shortcut: 'Mod+A', action: () => this.editCmd('selectAll') },
        '-',
        { label: 'Toggle comment', shortcut: 'Mod+/', action: () => { this.editor.focus(); this.editor.toggleComment(); } },
        { label: 'Format code', shortcut: 'Mod+Shift+F', action: () => this.cmdFormat() },
      ],
      Run: () => {
        const st = this.runner.state;
        return [
          { label: 'Assemble', shortcut: 'Mod+B', action: () => this.cmdAssemble() },
          '-',
          { label: st === 'paused' || st === 'input' ? 'Continue' : 'Run', shortcut: 'F5', action: () => this.cmdRun(), disabled: st === 'running' },
          { label: 'Step into', shortcut: 'F8', action: () => this.cmdStep(), disabled: st === 'running' },
          { label: 'Step over', shortcut: 'F10', action: () => this.cmdStepOver(), disabled: st === 'running' },
          { label: 'Pause', shortcut: 'F6', action: () => this.cmdPause(), disabled: st !== 'running' },
          { label: 'Stop', shortcut: 'Shift+F5', action: () => this.cmdStop(), disabled: !this.runner.active },
          '-',
          { label: 'Toggle breakpoint', shortcut: 'F9', action: () => this.toggleBreakpoint(this.cursor.line) },
          { label: 'Clear all breakpoints', action: () => this.clearBreakpoints(), disabled: !this.project.breakpoints.length },
          '-',
          { label: 'Reset CPU and memory', action: () => this.cmdReset() },
        ];
      },
      Tools: () => [
        { label: 'Clock frequency…', shortcut: 'Mod+K', action: () => clockDialog(this) },
        { label: 'Real-time execution', checked: this.clock().realtime, action: () => this.setClock({ ...this.clock(), realtime: !this.clock().realtime }) },
        '-',
        { label: 'Mnemonic builder (hex → assembly)…', action: () => mnemonicBuilderDialog(this) },
        { label: 'Number converter…', action: () => converterDialog() },
        '-',
        { label: 'Clear memory', action: () => this.cmdClearMemory() },
      ],
      View: () => [
        { label: 'Instruction reference', shortcut: 'Mod+I', checked: this.settings.showReference, action: () => this.toggleReference() },
        { label: 'Output ports', action: () => this.showTab('io') },
        { label: 'Memory', action: () => this.showTab('memory') },
        this.archId === '8086' ? { label: 'Console', action: () => this.showTab('console') } : null,
        '-',
        {
          label: 'Theme', submenu: () => [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => ({
            label: l, checked: this.settings.theme === v, action: () => { this.settings.theme = v; this.applyTheme(); this.autosave(); },
          })),
        },
        { label: 'Larger code font', shortcut: 'Mod+=', action: () => this.zoom(1) },
        { label: 'Smaller code font', shortcut: 'Mod+-', action: () => this.zoom(-1) },
        { label: 'Reset code font', shortcut: 'Mod+0', action: () => this.zoom(0) },
      ],
      Help: () => [
        { header: 'Samples' },
        { label: '8085 programs', submenu: sampleItems('8085') },
        { label: '8086 programs', submenu: sampleItems('8086') },
        '-',
        { label: 'Keyboard shortcuts', shortcut: 'F1', action: () => shortcutsDialog(this) },
        { label: 'About Microlab', action: () => aboutDialog(this, VERSION) },
      ],
    };
  }

  editCmd(cmd) {
    if (platform.isDesktop) { platform.edit(cmd); return; }
    const ta = this.editor.input;
    const target = document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement ? document.activeElement : ta;
    target.focus();
    if (cmd === 'selectAll') { target.select(); return; }
    if (cmd === 'paste') {
      navigator.clipboard?.readText?.().then((t) => document.execCommand('insertText', false, t)).catch(() => toast('Use Ctrl+V to paste', 'warn'));
      return;
    }
    document.execCommand(cmd);
  }

  // ------------------------------------------------------------------ keyboard
  bindKeys() {
    const map = {
      'Mod+N': () => this.cmdNew(), 'Mod+O': () => this.cmdOpen(), 'Mod+S': () => this.cmdSave(), 'Mod+Shift+S': () => this.cmdSave(true),
      'Mod+P': () => this.cmdPrint(), 'Mod+Q': () => this.cmdQuit(), 'Mod+B': () => this.cmdAssemble(), F7: () => this.cmdAssemble(),
      F5: () => this.cmdRun(), F6: () => this.cmdPause(), F8: () => this.cmdStep(), F11: () => this.cmdStep(), F10: () => this.cmdStepOver(),
      'Shift+F5': () => this.cmdStop(), F9: () => this.toggleBreakpoint(this.cursor.line), 'Mod+K': () => clockDialog(this),
      'Mod+I': () => this.toggleReference(), 'Mod+=': () => this.zoom(1), 'Mod++': () => this.zoom(1), 'Mod+Shift+=': () => this.zoom(1), 'Mod+Shift++': () => this.zoom(1),
      'Mod+-': () => this.zoom(-1), 'Mod+0': () => this.zoom(0), 'Mod+Shift+F': () => this.cmdFormat(), F1: () => shortcutsDialog(this),
      'Mod+.': () => this.cmdPause(),
    };
    document.addEventListener('keydown', (e) => {
      if (dialogOpen()) return;
      if (e.key === 'Escape' && menusOpen()) { closeMenus(); return; }
      let key = e.key;
      if (key.length === 1) key = key.toUpperCase();
      const combo = `${e.ctrlKey || e.metaKey ? 'Mod+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey && (key.length > 1 || e.ctrlKey || e.metaKey) ? 'Shift+' : ''}${key}`;
      const fn = map[combo];
      if (!fn) return;
      // plain-letter combos never reach here; Mod combos work everywhere except native text undo etc.
      e.preventDefault();
      e.stopPropagation();
      closeMenus();
      fn();
    });
  }

  // ------------------------------------------------------------------ arch / project
  switchArch(id, { initial } = {}) {
    if (!initial && id === this.archId) return;
    if (!initial) {
      this.runner.stop();
      this.flushEditor();
    }
    this.archId = id;
    this.settings.lastArch = id;
    if (!this.machines[id]) {
      this.machines[id] = this.arch.createMachine();
      this.wireMachine(this.machines[id]);
    }
    this.runner.attach(this.machine);
    this.runner.state = 'idle';
    this.archSwitch.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.arch === id));
    this.editor.setArch(id);
    this.editor.setPlaceholder(id === '8085'
      ? '; Write 8085 assembly here, e.g.\n        MVI A, 05H\n        ADI 03H\n        HLT\n\n; or open Help → Samples'
      : '; Write 8086 assembly here, e.g.\n        MOV AX, 5\n        ADD AX, 3\n        HLT\n\n; or open Help → Samples');
    this.loadProjectIntoUI();
    this.regs.baseline = null;
    this.panels.memory.baseline = null;
    this.addrToLine = null;
    this.lineToAddr = null;
    const prev = this.asmByArch[id];
    if (prev && prev.source === this.project.source) this.mapLines(prev.result);
    this.regs.build();
    this.reference.build();
    this.toggleReference(this.settings.showReference, true);
    this.panels.io.applyInputs();
    this.showTab(this.currentTab());
    this.setStatus(initial ? 'Ready' : `Switched to the ${this.arch.title}`);
    this.refresh();
    this.autosave();
  }

  wireMachine(m) {
    m.onConsole = (text) => {
      this.panels.console.write(text);
      if (this.currentTab() !== 'console') { this.consoleUnread = true; this.tabsBadgeDirty = true; }
    };
  }

  loadProjectIntoUI() {
    const p = this.project;
    this.editor.value = p.source;
    this.editor.setBreakpoints(p.breakpoints);
    this.notesEl.value = p.notes;
    this.renderOrigin();
    const a = this.asmByArch[this.archId];
    this.editor.setDiagnostics(a && a.source === p.source ? a.result.errors : [], a && a.source === p.source ? a.result.warnings : []);
    this.renderProblems();
    this.renderFileName();
    this.editor.setExecLine(null);
  }

  flushEditor() {
    this.project.source = this.editor.value;
  }

  renderOrigin() {
    const p = this.project;
    const mk = (val, digits, onSet, tip) => {
      const inp = h('input', { value: hex(val, digits), maxlength: String(digits + 1), spellcheck: 'false', 'data-tip': tip });
      inp.addEventListener('change', () => {
        const v = parseHex(inp.value);
        if (Number.isNaN(v) || v > 0xffff) { inp.classList.add('bad'); return; }
        inp.classList.remove('bad');
        inp.value = hex(v, digits);
        onSet(v);
        this.markDirty();
        this.invalidateAssembly();
      });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { inp.dispatchEvent(new Event('change')); this.editor.focus(); } });
      return inp;
    };
    if (this.archId === '8085') {
      this.originBox.replaceChildren('Start', mk(p.origin, 4, (v) => { p.origin = v; }, 'Address where the program is loaded and starts'));
    } else {
      const seg = mk(p.segment, 4, (v) => { p.segment = v; }, 'Load segment (CS = DS = ES = SS)');
      const off = mk(p.origin, 4, (v) => { p.origin = v; }, 'Start offset (IP)');
      seg.style.width = off.style.width = '62px';
      this.originBox.replaceChildren('Load', seg, h('span', null, ':'), off);
    }
  }

  renderFileName() {
    const p = this.project;
    this.fileNameEl.replaceChildren(h('span', { class: 'name', title: p.path || p.name }, p.name));
    if (p.dirty) this.fileNameEl.append(h('span', { class: 'dirty', title: 'Unsaved changes' }));
    platform.setTitle(`${p.name}${p.dirty ? ' •' : ''} — Microlab ${this.archId}`);
    platform.setDirty(Object.values(this.workspaces).some((w) => w.dirty));
  }

  markDirty() {
    if (!this.project.dirty) {
      this.project.dirty = true;
      this.renderFileName();
    }
    this.autosave();
  }

  onSourceChanged(v) {
    this.project.source = v;
    this.markDirty();
    if (this.asmByArch[this.archId] && this.asmByArch[this.archId].source !== v) {
      // keep showing diagnostics until the next assemble, but the run state is now stale
      this.renderStatus();
    }
    this.liveCheck();
  }

  // Re-assemble quietly while typing so errors show up without pressing anything.
  liveCheck = debounce(() => {
    if (this.runner.active) return;
    const src = this.editor.value;
    if (!src.trim()) { this.editor.setDiagnostics([]); this.lastCheck = null; this.renderProblems(); return; }
    const r = this.arch.assemble(src, { origin: this.project.origin, segment: this.project.segment });
    this.lastCheck = { source: src, result: r };
    this.editor.setDiagnostics(r.errors, r.warnings);
    this.renderProblems(r);
  }, 450);

  invalidateAssembly() {
    this.renderStatus();
  }

  isStale() {
    const a = this.asmByArch[this.archId];
    const p = this.project;
    return !a || a.source !== this.editor.value || a.origin !== p.origin || a.segment !== p.segment;
  }

  persist() {
    this.flushEditor();
    for (const w of Object.values(this.workspaces)) saveWorkspace(w);
    saveSettings(this.settings);
  }

  // ------------------------------------------------------------------ assemble / run
  assemble() {
    const p = this.project;
    const src = this.editor.value;
    p.source = src;
    const result = this.arch.assemble(src, { origin: p.origin, segment: p.segment });
    this.asmByArch[this.archId] = { source: src, origin: p.origin, segment: p.segment, result };
    this.lastCheck = null;
    this.editor.setDiagnostics(result.errors, result.warnings);
    this.renderProblems();
    this.mapLines(result);
    if (this.currentTab() === 'listing') this.panels.listing.build();
    return result;
  }

  mapLines(result) {
    this.addrToLine = new Map();
    this.lineToAddr = new Map();
    for (const l of result.listing) {
      if (l.addr === null) continue;
      if (l.bytes.length) {
        if (!this.addrToLine.has(l.addr)) this.addrToLine.set(l.addr, l.line);
      }
      if (!this.lineToAddr.has(l.line)) this.lineToAddr.set(l.line, l.addr);
    }
    this.updateBreakpointAddrs();
  }

  updateBreakpointAddrs() {
    const set = new Set();
    if (this.lineToAddr) for (const line of this.project.breakpoints) {
      const a = this.lineToAddr.get(line);
      if (a !== undefined) set.add(a);
    }
    this.runner.bpAddrs = set;
  }

  // Assemble, reset the CPU, clear memory, load data + program. Returns true on success.
  prepare() {
    const r = this.assemble();
    if (r.errors.length) {
      this.runner.setState('idle', '');
      this.setStatus(`${r.errors.length} error${r.errors.length > 1 ? 's' : ''} — fix ${r.errors.length > 1 ? 'them' : 'it'} to run`, 'err');
      this.editor.gotoLine(r.errors[0].line);
      this.refresh();
      return false;
    }
    if (!r.size) {
      this.setStatus('Nothing to run — the program is empty', 'warn');
      return false;
    }
    const m = this.machine;
    this.runner.cancel();
    this.runner.lastPC = undefined;
    m.memory.fill(0);
    m.reset();
    for (const d of this.project.data) m.memory[d.addr] = d.value;
    m.load(r);
    this.panels.io.applyInputs();
    this.panels.console.clear();
    this.consoleUnread = false;
    this.regs.snapshot();
    this.panels.memory.setBaseline();
    this.runner.setState('ready', `Loaded ${r.size} bytes at ${this.fmtAddr(r.chunks[0]?.addr ?? r.entry)}`);
    this.setStatus('');
    return true;
  }

  beginExecution() {
    this.regs.snapshot();
    this.panels.memory.setBaseline();
  }

  cmdAssemble() {
    if (this.runner.state === 'running') this.runner.stop();
    const r = this.prepare();
    if (r) {
      const res = this.asm;
      this.runner.setState('ready', `Assembled ${res.size} bytes · entry ${this.fmtAddr(res.entry)}${res.warnings.length ? ` · ${res.warnings.length} warning(s)` : ''} — F5 runs, F8 steps`);
      if (this.currentTab() !== 'listing' && this.currentTab() !== 'memory' && this.currentTab() !== 'data') this.showTab('listing');
    }
    this.refresh();
  }

  cmdRun() {
    const st = this.runner.state;
    if (st === 'running') return;
    if ((st === 'paused' || st === 'ready' || st === 'input') && !this.isStale()) {
      if (st === 'input') { this.showTab('console'); return; }
      this.beginExecution();
      this.runner.start();
      return;
    }
    if (!this.prepare()) return;
    this.beginExecution();
    this.runner.start();
  }

  cmdStep() {
    const st = this.runner.state;
    if (st === 'running') return;
    if ((st === 'paused' || st === 'ready') && !this.isStale()) {
      this.beginExecution();
      this.runner.stepOnce();
      return;
    }
    if (st === 'input') { this.showTab('console'); return; }
    if (this.prepare()) {
      this.runner.setState('ready', 'Ready — press F8 to execute the highlighted instruction');
      this.refresh();
    }
  }

  cmdStepOver() {
    const st = this.runner.state;
    if (st === 'running') return;
    if ((st === 'paused' || st === 'ready') && !this.isStale()) {
      this.beginExecution();
      this.runner.stepOver();
      return;
    }
    this.cmdStep();
  }

  cmdPause() { if (this.runner.state === 'running') this.runner.pause(); }

  cmdStop() {
    if (!this.runner.active && this.runner.state !== 'halted' && this.runner.state !== 'error') return;
    this.runner.stop();
    this.editor.setExecLine(null);
    this.refresh();
  }

  cmdReset() {
    this.runner.stop();
    this.machine.memory.fill(0);
    this.machine.reset();
    for (const d of this.project.data) this.machine.memory[d.addr] = d.value;
    this.panels.io.applyInputs();
    this.panels.console.clear();
    this.regs.snapshot();
    this.panels.memory.setBaseline();
    this.setStatus('CPU reset, memory cleared and data reloaded', 'ok');
    this.refresh();
  }

  cmdClearMemory() {
    if (this.runner.state === 'running') return;
    this.machine.memory.fill(0);
    this.panels.memory.setBaseline();
    this.setStatus('Memory cleared', 'ok');
    this.refresh();
  }

  onRunnerStop(reason) {
    if (reason === 'input') {
      if (this.currentTab() !== 'console') this.showTab('console');
      else this.panels.console.focus();
    }
    if (reason === 'halted' || reason === 'error') {
      this.renderTabs();
    }
  }

  onRegisterEdited() {
    this.refresh();
  }

  // ------------------------------------------------------------------ breakpoints
  toggleBreakpoint(line) {
    const bps = this.project.breakpoints;
    const i = bps.indexOf(line);
    if (i >= 0) bps.splice(i, 1); else bps.push(line);
    bps.sort((a, b) => a - b);
    this.editor.setBreakpoints(bps);
    this.panels.listing.updateBreakpoints();
    this.updateBreakpointAddrs();
    this.autosave();
  }

  clearBreakpoints() {
    this.project.breakpoints.splice(0);
    this.editor.setBreakpoints([]);
    this.panels.listing.updateBreakpoints();
    this.updateBreakpointAddrs();
    this.autosave();
  }

  // ------------------------------------------------------------------ refresh
  refresh() {
    const st = this.runner.state;
    const m = this.machine;
    // execution line
    let line = null;
    if (st !== 'idle' && this.addrToLine && !this.isStale()) {
      const at = st === 'halted' && this.runner.lastPC !== undefined ? this.runner.lastPC : m.pc;
      line = this.addrToLine.get(at) ?? null;
    }
    this.editor.setExecLine(line, st !== 'running' || this.clock().realtime);
    this.editor.readOnly = st === 'running';
    this.regs.update();
    const tab = this.currentTab();
    this.panels[tab].update?.();
    if (this.tabsBadgeDirty) { this.tabsBadgeDirty = false; this.renderTabs(); }
    this.renderToolbar();
    this.renderStatus();
  }

  renderToolbar() {
    const st = this.runner.state;
    const running = st === 'running';
    const resumable = (st === 'paused' || st === 'input') && !this.isStale();
    this.btn.run.querySelector('.lbl').textContent = resumable ? 'Continue' : 'Run';
    this.btn.run.dataset.tip = resumable ? 'Continue' : 'Run';
    this.btn.run.disabled = running;
    this.btn.pause.disabled = !running;
    this.btn.step.disabled = running;
    this.btn.over.disabled = running;
    this.btn.stop.disabled = !(this.runner.active || st === 'halted' || st === 'error');
    const c = this.clock();
    const key = [c.hz, c.realtime, document.documentElement.dataset.theme].join('|');
    if (key === this.toolbarKey) { this.refBtn.classList.toggle('on', this.settings.showReference); return; }
    this.toolbarKey = key;
    this.clockChip.replaceChildren(svg(ICONS.clock), formatHz(c.hz), h('span', { class: `dot${c.realtime ? '' : ' off'}`, title: c.realtime ? 'Real-time' : 'Max speed' }));
    this.themeBtn.replaceChildren(svg(document.documentElement.dataset.theme === 'dark' ? ICONS.moon : ICONS.sun));
    this.refBtn.classList.toggle('on', this.settings.showReference);
  }

  setStatus(text, kind = '') {
    this.statusMsg = { text, kind };
    this.renderStatus();
  }

  renderStatus() {
    const st = this.runner.state;
    const m = this.machine;
    let text = this.statusMsg.text, kind = this.statusMsg.kind;
    if (st === 'running') { text = this.runner.waitingInterrupt ? this.runner.message : 'Running…'; kind = 'run'; }
    else if (st === 'paused') { text = `${this.runner.message || 'Paused'} at ${this.fmtAddr(m.pc)}`; kind = 'warn'; }
    else if (st === 'ready') { text = this.runner.message || 'Ready'; kind = 'ok'; }
    else if (st === 'input') { text = 'Waiting for keyboard input in the Console'; kind = 'warn'; }
    else if (st === 'halted') { text = this.runner.message || 'Halted'; kind = 'ok'; }
    else if (st === 'error') { text = this.runner.message || 'Error'; kind = 'err'; }
    if (this.runner.active && this.isStale() && st !== 'running') { text = 'Code changed — Run will re-assemble and restart'; kind = 'warn'; }
    const diag = this.lastCheck?.result || this.asm;
    const errs = diag && (this.lastCheck ? this.lastCheck.source === this.editor.value : !this.isStale()) ? diag.errors.length : 0;
    const key = [text, kind, errs, this.cursor.line, this.cursor.col, this.archId, this.clockLabel()].join('|');
    if (key === this.statusKey) return;
    this.statusKey = key;
    const items = [
      h('span', { class: 'st' }, h('span', { class: `sdot ${kind}` }), h('span', { class: 'msg' }, text || 'Ready')),
      h('span', { class: 'grow' }),
    ];
    if (errs) items.push(h('button', { class: 'errs', onclick: () => this.editor.gotoLine(diag.errors[0].line) }, `${errs} error${errs > 1 ? 's' : ''}`), h('span', { class: 'sep' }));
    items.push(
      h('span', null, `Ln ${this.cursor.line}, Col ${this.cursor.col}`), h('span', { class: 'sep' }),
      h('span', null, this.arch.title), h('span', { class: 'sep' }),
      h('button', { onclick: () => clockDialog(this), title: 'Clock frequency' }, this.clockLabel()),
    );
    this.statusEl.replaceChildren(...items);
  }

  renderProblems(r = this.lastCheck?.result || this.asm) {
    const list = r ? [...r.errors.map((e) => ({ ...e, sev: 'err' })), ...r.warnings.map((e) => ({ ...e, sev: 'warn' }))].sort((a, b) => a.line - b.line) : [];
    if (!list.length) { this.problemsEl.replaceChildren(); this.problemsEl.style.display = 'none'; return; }
    this.problemsEl.style.display = '';
    this.problemsEl.replaceChildren(...list.slice(0, 200).map((e) =>
      h('div', { class: `problem ${e.sev}`, onclick: () => this.editor.gotoLine(e.line) },
        h('span', { class: 'ln' }, `Line ${e.line}`), h('span', null, e.message))));
    this.renderStatus();
  }

  // ------------------------------------------------------------------ settings
  setClock(c) {
    this.settings.clock[this.archId] = { hz: c.hz, realtime: c.realtime };
    this.autosave();
    this.refresh();
    toast(`Clock: ${formatHz(c.hz)}${c.realtime ? ', real time' : ', maximum speed'}`);
  }

  toggleReference(force, silent) {
    const show = force ?? !this.settings.showReference;
    this.settings.showReference = show;
    this.mainEl.classList.toggle('with-ref', show);
    this.reference.el.style.display = show ? '' : 'none';
    this.refBtn?.classList.toggle('on', show);
    if (show && !silent) setTimeout(() => this.reference.focusSearch(), 0);
    this.autosave();
  }

  applyTheme() {
    const pref = this.settings.theme;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const set = () => {
      const t = pref === 'system' ? (mq.matches ? 'dark' : 'light') : pref;
      document.documentElement.dataset.theme = t;
      if (this.themeBtn) this.renderToolbar();
    };
    set();
    if (!this.themeListener) {
      this.themeListener = () => { if (this.settings.theme === 'system') this.applyTheme(); };
      mq.addEventListener('change', this.themeListener);
    }
  }

  cycleTheme() {
    const cur = document.documentElement.dataset.theme;
    this.settings.theme = cur === 'dark' ? 'light' : 'dark';
    this.applyTheme();
    this.autosave();
  }

  zoom(d) {
    const s = d === 0 ? 13 : Math.max(10, Math.min(22, this.settings.fontSize + d));
    this.settings.fontSize = s;
    this.editor.setMetrics(s);
    this.autosave();
  }

  toast(msg, kind) { toast(msg, kind); }

  // ------------------------------------------------------------------ files
  async confirmDiscard(p = this.project) {
    if (!p.dirty) return true;
    const v = await modal({
      title: 'Save changes?',
      body: h('p', null, `“${p.name}” (${p.arch}) has unsaved changes.`),
      buttons: [
        { label: "Don't save", value: 'discard', left: true },
        { label: 'Cancel', value: null },
        { label: 'Save', value: 'save', primary: true },
      ],
    });
    if (v === 'discard') return true;
    if (v === 'save') {
      if (p !== this.project) await this.switchArch(p.arch);
      return this.cmdSave();
    }
    return false;
  }

  async confirmDiscardAll() {
    this.flushEditor();
    for (const id of Object.keys(this.workspaces)) {
      if (!(await this.confirmDiscard(this.workspaces[id]))) return false;
    }
    this.persist();
    return true;
  }

  async cmdNew() {
    if (!(await this.confirmDiscard())) return;
    this.runner.stop();
    this.workspaces[this.archId] = newProject(this.arch);
    this.asmByArch[this.archId] = null;
    this.lastCheck = null;
    this.loadProjectIntoUI();
    this.panels.io.applyInputs();
    this.showTab('listing');
    this.cmdResetQuiet();
    this.editor.focus();
    this.setStatus('New program');
    this.autosave();
  }

  cmdResetQuiet() {
    this.machine.memory.fill(0);
    this.machine.reset();
    this.panels.io.applyInputs();
    this.regs.snapshot();
    this.refresh();
  }

  async cmdOpen() {
    const f = await platform.openFile(FILE_FILTERS);
    if (f) await this.openFileObject(f);
  }

  async openFileObject(f) {
    let parsed;
    try { parsed = parseFile(f.content, f.name); } catch (e) { toast(`Cannot open ${f.name}: ${e.message}`, 'err', 4000); return; }
    let project;
    if (parsed.project) {
      project = parsed.project;
    } else {
      const guess = guessArchFromSource(parsed.source) || this.archId;
      project = newProject(ARCHES[guess]);
      project.source = parsed.source;
      project.name = baseName(f.name);
    }
    project.path = f.path;
    project.name = baseName(f.name);
    if (!(await this.confirmDiscard(this.workspaces[project.arch]))) return;
    this.runner.stop();
    this.workspaces[project.arch] = project;
    this.asmByArch[project.arch] = null;
    this.lastCheck = null;
    if (project.arch !== this.archId) this.switchArch(project.arch);
    else { this.loadProjectIntoUI(); this.panels.io.applyInputs(); this.showTab(this.currentTab()); }
    this.cmdResetQuiet();
    this.liveCheck();
    this.setStatus(`Opened ${f.name}`, 'ok');
    this.autosave();
  }

  async cmdSave(saveAs = false) {
    this.flushEditor();
    const p = this.project;
    const isAsm = p.path && /\.(asm|s|a85|a86|txt)$/i.test(p.path);
    const content = isAsm && !saveAs ? p.source : serializeProject(p);
    const res = await platform.saveFile({
      path: saveAs ? null : p.path,
      defaultName: `${p.name.replace(/[\\/:*?"<>|]/g, '-')}.mlab`,
      content,
      filters: FILE_FILTERS.slice(0, 1),
      saveAs: saveAs || !p.path,
    });
    if (!res) return false;
    if (res.error) { toast(`Save failed: ${res.error}`, 'err', 5000); return false; }
    p.path = res.path;
    p.name = baseName(res.name);
    p.dirty = false;
    this.renderFileName();
    this.setStatus(`Saved ${res.name}`, 'ok');
    this.autosave();
    return true;
  }

  async cmdExport(kind) {
    this.flushEditor();
    const p = this.project;
    let content, ext, name;
    if (kind === 'asm') { content = p.source; ext = 'asm'; name = 'Assembly source'; }
    else {
      const r = this.assemble();
      if (r.errors.length) { toast('Fix the errors before exporting', 'err'); return; }
      if (kind === 'lst') { content = listingText(p, r, (a) => this.fmtAddr(a), this.arch.title); ext = 'lst'; name = 'Listing'; }
      else { content = intelHex(r); ext = 'hex'; name = 'Intel HEX'; }
    }
    const res = await platform.saveFile({ path: null, defaultName: `${p.name.replace(/[\\/:*?"<>|]/g, '-')}.${ext}`, content, filters: [{ name, extensions: [ext] }], saveAs: true });
    if (res && !res.error) toast(`Exported ${res.name}`);
    else if (res?.error) toast(`Export failed: ${res.error}`, 'err', 5000);
  }

  cmdPrint() {
    this.flushEditor();
    const p = this.project;
    const r = this.assemble();
    const root = document.getElementById('print-root');
    const byLine = new Map(r.listing.map((l) => [l.line, l]));
    const rows = p.source.split('\n').map((src, i) => {
      const l = byLine.get(i + 1);
      return h('tr', null,
        h('td', null, l && l.addr !== null ? this.fmtAddr(l.addr) : ''),
        h('td', null, l ? l.bytes.slice(0, 8).map((b) => hex(b, 2)).join(' ') + (l.bytes.length > 8 ? '…' : '') : ''),
        h('td', null, String(i + 1)),
        h('td', null, src));
    });
    root.replaceChildren(
      h('h1', null, p.name),
      h('div', { class: 'meta' }, `${this.arch.title} · start ${this.fmtAddr(this.originPhys())} · ${r.size} bytes · ${new Date().toLocaleString()}`),
      p.notes.trim() ? h('p', { class: 'notes-p' }, p.notes) : null,
      h('table', null, h('thead', null, h('tr', null, h('th', null, 'Address'), h('th', null, 'Code'), h('th', null, 'Line'), h('th', null, 'Source'))), h('tbody', null, ...rows)),
      p.data.length ? [h('h2', null, 'Input data'), h('table', null, h('tbody', null, ...p.data.map((d) => h('tr', null, h('td', null, this.fmtAddr(d.addr)), h('td', null, hex(d.value, 2))))))] : null,
      r.errors.length ? h('p', null, `Note: ${r.errors.length} assembly error(s).`) : null,
    );
    setTimeout(() => platform.print(), 50);
  }

  async cmdQuit() {
    if (await this.confirmDiscardAll()) platform.quit();
  }

  async loadSample(archId, s) {
    const target = this.workspaces[archId];
    if (!(await this.confirmDiscard(target))) return;
    this.runner.stop();
    this.workspaces[archId] = projectFromSample(ARCHES[archId], s);
    this.asmByArch[archId] = null;
    this.lastCheck = null;
    if (archId !== this.archId) this.switchArch(archId);
    else { this.loadProjectIntoUI(); this.showTab(this.currentTab()); }
    this.panels.io.applyInputs();
    this.cmdResetQuiet();
    for (const d of this.project.data) this.machine.memory[d.addr] = d.value;
    this.setStatus(`Loaded sample “${s.title}” — press F5 to run`, 'ok');
    if (s.io) this.showTab('io');
    else if (s.data?.length) this.showTab('data');
    this.liveCheck();
    this.autosave();
  }

  cmdFormat() {
    if (this.runner.state === 'running') return;
    const src = this.editor.value;
    const out = formatSource(src, this.archId);
    if (out === src) { toast('Code is already formatted'); return; }
    this.editor.replaceRange(0, src.length, out, 0, 0);
    toast('Code formatted');
  }

  // used by the mnemonic builder
  replaceSource(src, startPhys) {
    const ta = this.editor;
    ta.replaceRange(0, ta.value.length, src, 0, 0);
    const p = this.project;
    if (this.archId === '8085') p.origin = startPhys & 0xffff;
    else {
      const off = startPhys - p.segment * 16;
      if (off >= 0 && off <= 0xffff) p.origin = off;
    }
    this.renderOrigin();
    this.markDirty();
    toast('Assembly generated — press F5 to run');
  }
}
