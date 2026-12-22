'use strict';
// Связь со сторожем (tether-worker.js): общая память, где записано, какой персонаж к какому окну привязан.
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const SLOTS = 2;
const SIZE = 8; // версия, окно, персонаж, правый край?, нижний край?, сдвиг x, сдвиг y, запас

class Tether {
  constructor() {
    this.memory = new SharedArrayBuffer((1 + SLOTS * SIZE) * 4);
    this.s = new Int32Array(this.memory);
    this.version = 0;
  }

  start() {
    const file = path.join(__dirname, 'tether-worker.js').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
    this.worker = new Worker(file, { workerData: { memory: this.memory, slots: SLOTS, size: SIZE } });
    this.worker.on('error', (e) => { console.error('сторож:', e); this.worker = null; }); // дальше справится обычная слежка
  }

  /** Держать левый верхний угол окошка pet на расстоянии dx, dy от края окна hwnd. */
  tie(slot, { hwnd, pet, right, low, dx, dy }) {
    const o = 1 + slot * SIZE;
    Atomics.store(this.s, o, 0);
    this.s.set([hwnd, pet, right ? 1 : 0, low ? 1 : 0, dx, dy], o + 1);
    Atomics.store(this.s, o, ++this.version);
  }

  untie(slot) { Atomics.store(this.s, 1 + slot * SIZE, 0); }

  /** Окно поехало: проснуться прямо сейчас. */
  wake() { Atomics.add(this.s, 0, 1); Atomics.notify(this.s, 0); }

  async stop() {
    if (!this.worker) return;
    Atomics.store(this.s, 0, -1);
    Atomics.notify(this.s, 0);
    await this.worker.terminate();
    this.worker = null;
  }
}

module.exports = { Tether };
