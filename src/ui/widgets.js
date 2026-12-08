import { h, svg, prettyKeys } from './dom.js';
import { ICONS } from './icons.js';

// ---------------------------------------------------------------- menus
// Item: { label, shortcut, action, disabled, checked, submenu: Item[] | () => Item[] } | '-' | { header }
let openMenus = [];

export function closeMenus() {
  for (const m of openMenus) m.el.remove();
  openMenus.forEach((m) => m.onClose?.());
  openMenus = [];
}

export function showMenu(items, x, y, { onClose, level = 0, minWidth } = {}) {
  // close deeper levels
  while (openMenus.length > level) {
    const m = openMenus.pop();
    m.el.remove();
    m.onClose?.();
  }
  const list = typeof items === 'function' ? items() : items;
  const el = h('div', { class: 'menu', role: 'menu' });
  if (minWidth) el.style.minWidth = `${minWidth}px`;
  const buttons = [];
  for (const it of list) {
    if (!it) continue;
    if (it === '-') { el.append(h('div', { class: 'msep' })); continue; }
    if (it.header) { el.append(h('div', { class: 'mhead' }, it.header)); continue; }
    const b = h('button', { class: 'mi', role: 'menuitem', disabled: it.disabled },
      h('span', { class: 'ck' }, it.checked ? svg(ICONS.check) : null),
      h('span', { class: 'lab' }, it.label),
      it.shortcut ? h('span', { class: 'sc' }, prettyKeys(it.shortcut)) : null,
      it.submenu ? h('span', { class: 'sub' }, svg(ICONS.chevronRight)) : null);
    if (it.submenu) {
      const open = () => {
        const r = b.getBoundingClientRect();
        buttons.forEach((x) => x.classList.remove('hover'));
        b.classList.add('hover');
        showMenu(it.submenu, r.right + 2, r.top - 5, { level: level + 1 });
      };
      b.addEventListener('mouseenter', open);
      b.addEventListener('click', open);
    } else {
      b.addEventListener('mouseenter', () => {
        buttons.forEach((x) => x.classList.remove('hover'));
        while (openMenus.length > level + 1) openMenus.pop().el.remove();
      });
      b.addEventListener('click', () => {
        closeMenus();
        it.action?.();
      });
    }
    buttons.push(b);
    el.append(b);
  }
  document.body.append(el);
  const r = el.getBoundingClientRect();
  el.style.left = `${Math.max(6, Math.min(x, innerWidth - r.width - 6))}px`;
  el.style.top = `${Math.max(6, Math.min(y, innerHeight - r.height - 6))}px`;
  openMenus.push({ el, onClose });
  return el;
}

export function menusOpen() { return openMenus.length > 0; }

document.addEventListener('mousedown', (e) => {
  if (!openMenus.length) return;
  if (openMenus.some((m) => m.el.contains(e.target))) return;
  if (e.target.closest?.('[data-menu-trigger]')) return;
  closeMenus();
}, true);
window.addEventListener('blur', () => closeMenus());
window.addEventListener('resize', () => closeMenus());

// ---------------------------------------------------------------- dialogs
let dialogStack = [];

export function dialogOpen() { return dialogStack.length > 0; }

/**
 * Show a modal. body: Node | Node[]; buttons: [{ label, primary, danger, left, value, action }]
 * Resolves with the clicked button's value (or null on Escape / close).
 */
export function modal({ title, body, buttons = [{ label: 'Close', value: null, primary: true }], wide, onOpen, initialFocus }) {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const close = (v) => {
      overlay.remove();
      dialogStack = dialogStack.filter((d) => d !== overlay);
      document.removeEventListener('keydown', onKey, true);
      prevFocus?.focus?.();
      resolve(v);
    };
    const foot = h('div', { class: 'dlg-foot' });
    let primaryBtn = null;
    for (const b of buttons) {
      const btn = h('button', { class: `btn${b.primary ? ' primary' : ''}${b.danger ? ' danger' : ''}${b.left ? ' left ghost' : ''}` }, b.label);
      btn.addEventListener('click', async () => {
        if (b.action) {
          const r = await b.action();
          if (r === false) return; // keep open
          close(r === undefined ? b.value : r);
        } else close(b.value);
      });
      if (b.primary) primaryBtn = btn;
      foot.append(btn);
    }
    const dlg = h('div', { class: `dialog${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'dlg-head' }, h('h3', null, title),
        h('button', { class: 'iconbtn sm', 'aria-label': 'Close', onclick: () => close(null) }, svg(ICONS.x))),
      h('div', { class: 'dlg-body' }, body),
      buttons.length ? foot : null);
    const overlay = h('div', { class: 'overlay' }, dlg);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(null); });
    const onKey = (e) => {
      if (dialogStack[dialogStack.length - 1] !== overlay) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); }
      if (e.key === 'Enter' && primaryBtn && !(e.target instanceof HTMLTextAreaElement) && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault(); e.stopPropagation(); primaryBtn.click();
      }
    };
    document.addEventListener('keydown', onKey, true);
    document.body.append(overlay);
    dialogStack.push(overlay);
    closeMenus();
    onOpen?.(dlg, close);
    setTimeout(() => (initialFocus ? dlg.querySelector(initialFocus) : primaryBtn)?.focus(), 0);
  });
}

export function confirmDialog({ title, message, confirm = 'OK', cancel = 'Cancel', danger }) {
  return modal({
    title,
    body: h('p', null, message),
    buttons: [{ label: cancel, value: false }, { label: confirm, value: true, primary: !danger, danger }],
  });
}

// ---------------------------------------------------------------- toasts
let toastBox;
export function toast(message, kind = 'ok', ms = 2600) {
  if (!toastBox) { toastBox = h('div', { class: 'toasts' }); document.body.append(toastBox); }
  const t = h('div', { class: 'toast' }, h('span', { class: `sdot ${kind}` }), h('span', null, message));
  toastBox.append(t);
  setTimeout(() => { t.style.transition = 'opacity .2s'; t.style.opacity = '0'; setTimeout(() => t.remove(), 220); }, ms);
}

// ---------------------------------------------------------------- tooltips
// Elements with data-tip="text" and optional data-keys="Mod+B".
let tipEl = null, tipTimer = 0;
function hideTip() { clearTimeout(tipTimer); tipEl?.remove(); tipEl = null; }
document.addEventListener('mouseover', (e) => {
  const t = e.target.closest?.('[data-tip]');
  if (!t) { hideTip(); return; }
  if (tipEl && tipEl._for === t) return;
  hideTip();
  tipTimer = setTimeout(() => {
    if (!t.isConnected) return;
    tipEl = h('div', { class: 'tip' }, t.dataset.tip, t.dataset.keys ? h('kbd', null, prettyKeys(t.dataset.keys)) : null);
    tipEl._for = t;
    document.body.append(tipEl);
    const r = t.getBoundingClientRect();
    const tr = tipEl.getBoundingClientRect();
    let left = r.left + r.width / 2 - tr.width / 2;
    left = Math.max(6, Math.min(left, innerWidth - tr.width - 6));
    let top = r.bottom + 6;
    if (top + tr.height > innerHeight - 4) top = r.top - tr.height - 6;
    tipEl.style.left = `${left}px`;
    tipEl.style.top = `${top}px`;
  }, 450);
});
document.addEventListener('mousedown', hideTip, true);
document.addEventListener('keydown', hideTip, true);
