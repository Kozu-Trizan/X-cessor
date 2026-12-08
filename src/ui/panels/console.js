import { h } from '../dom.js';

// Text console for 8086 programs (INT 21h / INT 10h output, keyboard input).
export class ConsolePanel {
  constructor(app) {
    this.app = app;
    this.el = h('div', { class: 'tab-body' });
    this.text = '';
    this.dirty = false;
  }

  build() {
    this.waitbar = h('div', { class: 'waitbar' }, 'The program is waiting for keyboard input — click here and type.');
    this.out = h('div', { class: 'console', tabindex: '0' });
    this.out.addEventListener('keydown', (e) => this.onKey(e));
    this.out.addEventListener('paste', (e) => {
      e.preventDefault();
      const t = e.clipboardData.getData('text').replace(/\r?\n/g, '\r');
      for (const ch of t) this.app.machine.pushInput(ch.charCodeAt(0) & 0xff);
      this.app.runner.inputProvided();
    });
    this.waitbar.addEventListener('click', () => this.out.focus());
    const clear = h('button', { class: 'btn ghost', onclick: () => { this.clear(); this.out.focus(); } }, 'Clear');
    this.el.replaceChildren(
      h('div', { class: 'panel-tools' },
        h('span', { class: 'faint', style: { fontSize: '12px' } }, 'Output of INT 21h / INT 10h. Click and type to send keys.'),
        h('span', { class: 'grow' }), clear),
      this.waitbar, this.out);
    this.render();
  }

  write(s) {
    for (const ch of s) {
      if (ch === '\f') this.text = '';
      else if (ch === '\b') this.text = this.text.slice(0, -1);
      else if (ch === '\r') { /* carriage return: ignored, LF moves to the next line */ }
      else if (ch === '\x07') { /* bell */ }
      else this.text += ch;
    }
    if (this.text.length > 200000) this.text = this.text.slice(-150000);
    this.dirty = true;
  }

  clear() { this.text = ''; this.dirty = true; this.render(); }

  onKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    let code = null;
    if (e.key === 'Enter') code = 13;
    else if (e.key === 'Backspace') code = 8;
    else if (e.key === 'Escape') code = 27;
    else if (e.key === 'Tab') code = 9;
    else if (e.key.length === 1) code = e.key.charCodeAt(0) & 0xff;
    if (code === null) return;
    e.preventDefault();
    e.stopPropagation();
    this.app.machine.pushInput(code);
    this.app.runner.inputProvided();
    this.app.refresh();
  }

  focus() { this.out?.focus(); }

  render() {
    if (!this.out) return;
    const waiting = this.app.runner.state === 'input';
    this.waitbar.classList.toggle('show', waiting);
    this.out.classList.toggle('waiting', waiting);
    if (!this.dirty && this.out.childNodes.length) return;
    this.dirty = false;
    const atBottom = this.out.scrollTop + this.out.clientHeight >= this.out.scrollHeight - 8;
    this.out.replaceChildren(this.text, h('span', { class: 'caret' }));
    if (atBottom) this.out.scrollTop = this.out.scrollHeight;
  }

  update() { this.render(); }
}
