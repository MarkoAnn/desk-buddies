'use strict';
// Связь с потоком, который двигает окошки персонажей (mover-worker.js). Общаемся через общую память, без очередей и задержек.
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const SLOTS = 2;
const { SEGMENTS } = require('./flight'); // самый длинный путь бывает у броска
const HEAD = 11; // персонаж, окно, правый край?, нижний край?, край x, край y, отступ x, отступ y, за курсором?, сколько отрезков, запас
const SIZE = HEAD + SEGMENTS * 7;

class Mover {
  constructor() {
    this.locks = new Int32Array(new SharedArrayBuffer((1 + SLOTS) * 4)); // [будильник, версия каждого персонажа]
    this.data = new Float64Array(new SharedArrayBuffer(SLOTS * SIZE * 8));
    this.version = 0;
    this.alive = false;
  }

  start() {
    this.stopped = false;
    const file = path.join(__dirname, 'mover-worker.js').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
    this.worker = new Worker(file, { workerData: { locks: this.locks.buffer, data: this.data.buffer, slots: SLOTS, size: SIZE, head: HEAD } });
    this.alive = true;
    const again = (why) => {
      this.alive = false;
      if (this.stopped) return;
      console.error('поток движения остановился, запускаю заново:', why);
      setTimeout(() => { if (!this.stopped) this.start(); }, 1000);
    };
    this.worker.once('error', again);
    this.worker.once('exit', () => { if (this.alive) again('вышел'); });
  }

  /**
   * Вести окошко pet по пути path. Если задано окно win, путь движется вместе с его краем.
   * grip: вместо пути держаться за курсор на этом расстоянии.
   */
  drive(slot, { pet, win = 0, right = false, low = false, ex = 0, ey = 0, ox, oy, route, grip = null }) {
    const lock = 1 + slot;
    Atomics.store(this.locks, lock, 0);
    const o = slot * SIZE;
    const n = Math.min(route.length, SEGMENTS);
    this.data.set([pet, win, right ? 1 : 0, low ? 1 : 0, grip ? grip.x : ex, grip ? grip.y : ey, ox, oy, grip ? 1 : 0, n], o);
    for (let i = 0; i < n; i++) {
      const s = route[i];
      this.data.set([s.t, s.x, s.y, s.vx, s.vy, s.ax, s.ay], o + HEAD + i * 7);
    }
    this.version = (this.version % 1e9) + 1;
    Atomics.store(this.locks, lock, this.version);
    this.wake(1);
  }

  free(slot) { Atomics.store(this.locks, 1 + slot, 0); }

  /** 1: появилась работа. 2: привязанное окно поехало, смотреть на него непрерывно. */
  wake(why = 2) {
    Atomics.or(this.locks, 0, why);
    Atomics.notify(this.locks, 0);
  }

  async stop() {
    this.stopped = true;
    this.alive = false;
    Atomics.or(this.locks, 0, 4);
    Atomics.notify(this.locks, 0);
    if (this.worker) await this.worker.terminate();
  }
}

module.exports = { Mover };
