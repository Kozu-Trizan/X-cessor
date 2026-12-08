import { h, svg } from '../dom.js';
import { ICONS } from '../icons.js';

// Instruction palette + quick reference. Click to see details, double-click or "Insert" to add to the code.
export class ReferencePanel {
  constructor(app) {
    this.app = app;
    this.el = h('aside', { class: 'ref' });
    this.selected = null;
    this.query = '';
  }

  build() {
    const search = h('input', { class: 'input', placeholder: 'Search instructions', spellcheck: 'false', value: this.query });
    search.addEventListener('input', () => { this.query = search.value; this.renderList(); });
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const first = this.filtered()[0];
        if (first) { this.select(first); if (e.ctrlKey || e.metaKey) this.insert(first); }
      }
      if (e.key === 'Escape') { search.value = ''; this.query = ''; this.renderList(); }
    });
    this.searchEl = search;
    this.list = h('div', { class: 'ref-list' });
    this.detail = h('div', { class: 'ref-detail' });
    this.el.replaceChildren(
      h('div', { class: 'ref-head' },
        h('div', { class: 'row' }, h('span', { class: 'card-title grow' }, `${this.app.archId} instructions`),
          h('button', { class: 'iconbtn sm', 'data-tip': 'Hide reference', onclick: () => this.app.toggleReference(false) }, svg(ICONS.x))),
        h('div', { class: 'ref-search' }, svg(ICONS.search), search)),
      this.list, this.detail);
    this.selected = null;
    this.renderList();
    this.renderDetail();
  }

  filtered() {
    const q = this.query.trim().toUpperCase();
    const all = this.app.arch.instructionSet;
    if (!q) return all;
    return all.filter((d) => d.mnemonic.toUpperCase().includes(q) || d.desc.toUpperCase().includes(q) || d.syntax.toUpperCase().includes(q));
  }

  renderList() {
    const groups = new Map();
    for (const d of this.filtered()) {
      if (!groups.has(d.group)) groups.set(d.group, []);
      groups.get(d.group).push(d);
    }
    const frag = [];
    for (const [g, items] of groups) {
      frag.push(h('div', { class: 'ref-group' }, h('h4', null, g),
        h('div', { class: 'ref-chips' }, ...items.map((d) => {
          const b = h('button', { class: `ref-chip${this.selected === d ? ' sel' : ''}`, title: d.syntax }, d.mnemonic);
          b.addEventListener('click', () => this.select(d));
          b.addEventListener('dblclick', () => this.insert(d));
          d._chip = b;
          return b;
        }))));
    }
    if (!frag.length) frag.push(h('div', { class: 'empty' }, 'No matching instructions'));
    this.list.replaceChildren(...frag);
  }

  select(d) {
    if (this.selected?._chip) this.selected._chip.classList.remove('sel');
    this.selected = d;
    d._chip?.classList.add('sel');
    this.renderDetail();
  }

  insert(d) {
    if (this.app.runner.state === 'running') return;
    this.app.editor.insertSnippet(d.template);
  }

  renderDetail() {
    const d = this.selected;
    if (!d) {
      this.detail.replaceChildren(h('div', { class: 'hint' }, 'Select an instruction to see what it does. Double-click to insert it at the cursor.'));
      return;
    }
    this.detail.replaceChildren(
      h('div', { class: 'syn' }, d.syntax),
      h('div', { class: 'desc' }, d.desc),
      h('dl', null,
        h('dt', null, 'Flags'), h('dd', null, d.flags || 'none'),
        d.bytes !== undefined ? [h('dt', null, 'Bytes'), h('dd', null, d.bytes)] : null,
        h('dt', null, this.app.archId === '8085' ? 'T-states' : 'Clocks'), h('dd', null, d.cycles || '—'),
        h('dt', null, 'Example'), h('dd', null, d.template)),
      h('button', { class: 'btn primary', style: { justifySelf: 'start' }, onclick: () => this.insert(d) }, svg(ICONS.plus), 'Insert'));
  }

  focusSearch() { this.searchEl?.focus(); this.searchEl?.select(); }
}
