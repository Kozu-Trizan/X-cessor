// File I/O and window integration. Uses the Electron bridge when present,
// otherwise falls back to standard browser APIs so the app also runs in any browser.

const native = typeof window !== 'undefined' ? window.microlab : undefined;

export const platform = {
  isDesktop: !!native,

  async openFile(filters) {
    if (native) return native.openFile(filters);
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = filters.flatMap((f) => f.extensions.map((e) => `.${e}`)).join(',');
      input.onchange = async () => {
        const file = input.files[0];
        if (!file) return resolve(null);
        resolve({ path: null, name: file.name, content: await file.text() });
      };
      input.addEventListener('cancel', () => resolve(null));
      input.click();
    });
  },

  // Returns { path, name } or null if cancelled.
  async saveFile({ path, defaultName, content, filters, saveAs }) {
    if (native) return native.saveFile({ path: saveAs ? null : path, defaultName, content, filters });
    if (window.showSaveFilePicker) {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: defaultName,
          types: filters.map((f) => ({ description: f.name, accept: { 'application/octet-stream': f.extensions.map((e) => `.${e}`) } })),
        });
        const w = await handle.createWritable();
        await w.write(content);
        await w.close();
        return { path: null, name: handle.name };
      } catch (e) {
        if (e.name === 'AbortError') return null;
      }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([content], { type: 'text/plain' }));
    a.download = defaultName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    return { path: null, name: defaultName };
  },

  setTitle(title) {
    document.title = title;
  },

  setDirty(dirty) {
    native?.setDirty(dirty);
  },

  // handler = { request(): void — ask the user, then call confirmClose(); isDirty(): boolean }
  onCloseRequest(handler) {
    if (native) native.onCloseRequest(() => handler.request());
    else window.addEventListener('beforeunload', (e) => { if (handler.isDirty()) { e.preventDefault(); e.returnValue = ''; } });
  },

  onOpenFile(fn) { native?.onOpenFile(fn); },

  confirmClose() { native?.forceClose(); },
  quit() { if (native) native.quit(); else window.close(); },
  print() { if (native) native.print(); else window.print(); },
  edit(cmd) { native?.edit(cmd); },
  version: native?.version || 'web',
};
