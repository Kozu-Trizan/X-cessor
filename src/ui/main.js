import { App } from './app.js';

function start() {
  try {
    window.app = new App(document.getElementById('app'));
  } catch (e) {
    console.error(e);
    document.getElementById('app').textContent = `Microlab failed to start: ${e.message}`;
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
