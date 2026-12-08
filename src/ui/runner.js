// Drives a Machine: run/pause/step/step-over with real-time clock pacing and breakpoints.
//
// States: 'idle'    nothing loaded / stopped
//         'ready'   program loaded, not started (PC at entry)
//         'running' executing
//         'paused'  paused by user, breakpoint or step
//         'input'   waiting for console input
//         'halted'  program finished
//         'error'   CPU error (illegal opcode, divide error...)

export class Runner {
  constructor({ onUpdate, onStop, getSettings }) {
    this.onUpdate = onUpdate; // (runner) => void, called after every batch
    this.onStop = onStop; // (runner, reason) => void
    this.getSettings = getSettings; // () => { hz, realtime }
    this.machine = null;
    this.state = 'idle';
    this.message = '';
    this.bpAddrs = new Set();
    this.stepOverTarget = null;
    this.raf = 0;
    this.carry = 0;
    this.last = 0;
    this.resumeAfterInput = false;
    this.waitingInterrupt = false;
  }

  attach(machine) {
    this.cancel();
    this.machine = machine;
    this.state = 'idle';
    this.message = '';
  }

  setState(state, message = '') {
    this.state = state;
    this.message = message;
  }

  get busy() { return this.state === 'running'; }
  get active() { return ['ready', 'running', 'paused', 'input'].includes(this.state); }

  cancel() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.stepOverTarget = null;
  }

  // Execute exactly one instruction (or service one interrupt).
  stepOnce() {
    if (!this.machine || this.state === 'running') return;
    this.lastPC = this.machine.pc;
    const r = this.machine.step();
    this.handle(r, true);
    this.onUpdate?.(this);
  }

  stepOver() {
    if (!this.machine || this.state === 'running') return;
    const target = this.machine.nextAfterCall();
    if (target === null) { this.stepOnce(); return; }
    this.stepOverTarget = target;
    this.start(true);
  }

  // Start / continue running.
  start(fromStepOver = false) {
    if (!this.machine) return;
    if (!fromStepOver) this.stepOverTarget = null;
    if (this.raf) cancelAnimationFrame(this.raf);
    this.setState('running', fromStepOver ? 'Stepping over…' : 'Running…');
    this.waitingInterrupt = false;
    this.carry = 0;
    this.last = performance.now();
    this.firstAfterResume = true;
    this.raf = requestAnimationFrame((t) => this.frame(t));
    this.onUpdate?.(this);
  }

  pause(message = 'Paused') {
    if (this.state !== 'running' && this.state !== 'input') return;
    this.cancel();
    this.setState('paused', message);
    this.onUpdate?.(this);
  }

  stop() {
    this.cancel();
    this.setState('idle', 'Stopped');
    this.onUpdate?.(this);
  }

  frame(now) {
    this.raf = 0;
    if (this.state !== 'running') return;
    const m = this.machine;
    const { hz, realtime } = this.getSettings();
    let budget = Infinity;
    if (realtime) {
      const dt = Math.max(0, Math.min(now - this.last, 100));
      this.carry += (dt * hz) / 1000;
      budget = this.carry;
    }
    this.last = now;
    const deadline = performance.now() + 12;
    let n = 0;
    let stopped = false;
    while (budget > 0) {
      if (!this.firstAfterResume && this.bpAddrs.has(m.pc)) {
        this.cancel();
        this.setState('paused', 'Breakpoint hit');
        stopped = true;
        break;
      }
      this.firstAfterResume = false;
      this.lastPC = m.pc;
      const r = m.step();
      n++;
      if (realtime) { budget -= r.cycles; this.carry -= r.cycles; }
      if (r.status !== 'ok') {
        if (r.status === 'halted' && m.IE && typeof m.interrupt === 'function') {
          // 8085 HLT with interrupts enabled: idle until an interrupt arrives
          this.waitingInterrupt = true;
          this.message = 'HLT — waiting for an interrupt';
          if (realtime) this.carry = 0;
          break;
        }
        this.handle(r, false);
        stopped = this.state !== 'running';
        break;
      }
      this.waitingInterrupt = false;
      if (this.stepOverTarget !== null && m.pc === this.stepOverTarget) {
        this.stepOverTarget = null;
        this.cancel();
        this.setState('paused', 'Paused');
        stopped = true;
        break;
      }
      if ((n & 1023) === 0 && performance.now() > deadline) break;
    }
    if (realtime && this.carry < -hz) this.carry = 0; // never owe more than a second
    this.onUpdate?.(this);
    if (!stopped && this.state === 'running') this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  handle(r, single) {
    switch (r.status) {
      case 'ok':
        if (single) this.setState('paused', 'Paused');
        break;
      case 'halted':
        this.cancel();
        this.setState('halted', r.message || 'Program halted');
        this.onStop?.(this, 'halted');
        break;
      case 'error':
        this.cancel();
        this.setState('error', r.message || 'CPU error');
        this.onStop?.(this, 'error');
        break;
      case 'breakpoint':
        this.cancel();
        this.setState('paused', r.message || 'INT 3 breakpoint');
        break;
      case 'input':
        this.cancel();
        this.resumeAfterInput = !single;
        this.setState('input', 'Waiting for keyboard input');
        this.onStop?.(this, 'input');
        break;
    }
  }

  // Called by the UI after console input was queued.
  inputProvided() {
    if (this.state !== 'input') return;
    if (this.resumeAfterInput) this.start();
    else { this.setState('paused', 'Paused'); this.onUpdate?.(this); }
  }
}
