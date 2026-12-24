'use strict';
// Тело персонажа: его окошко, движение по пути, привязка к чужому окну и прозрачность. Что делать, решает pet.js.
// Координаты: точка под ногами, физические пиксели.
const path = require('node:path');
const { BrowserWindow } = require('electron');
const native = require('./native');
const { clock, stay, at, endOf } = require('./path');

// Окошко больше самого персонажа: сверху место для облачка, снизу для тени. То же самое в src/pet/preload.js
const FRAME = { WIDE: 1.9, TALL: 1.75, FOOT: 0.2 };

class Body {
  constructor(who, mover) {
    this.who = who; // 'me' или 'friend'
    this.mover = mover;
    this.slot = who === 'me' ? 0 : 1;
    this.userSize = 190; // рост из настроек, без учёта масштаба монитора
    this.base = 190; // он же в пикселях монитора, где персонаж сейчас
    this.size = 190;
    this.home = null; // монитор, на котором стоит
    this.ratio = 0.8; // ширина относительно роста, у каждой модели своя
    this.pos = { x: 0, y: 0 };
    this.path = stay(0, 0);
    this.grip = null; // держат мышкой: расстояние от курсора до ног
    this.attach = null; // к какому окну привязан
    this.mode = 'hidden'; // hidden | rest | walk | hop | slip | fly | drag
    this.act = 'idle';
    this.dir = -1;
    this.pace = 1; // скорость шага относительно естественной для модели
    this.alpha = 0; // к какой видимости стремимся: 1 обычный, 0 невидимый
    this.fade = 200; // за сколько миллисекунд
    this.snap = 0; // растёт, когда рост надо сменить мгновенно, пока никто не видит
    this.name = '';
    this.shadow = true; // рисовать ли тень под ногами
    this.sent = '';
    this.hover = false;
    this.lag = { x: 0, y: 0, at: 0 }; // сдвиги, о которых ещё не знает рэгдолл
    this.openWindow();
  }

  openWindow() {
    const win = new BrowserWindow({
      width: 200, height: 200, show: false, frame: false, transparent: true, resizable: true, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, focusable: false, skipTaskbar: true,
      hasShadow: false, thickFrame: false, alwaysOnTop: true, title: 'Desk Buddies', backgroundColor: '#00000000',
      webPreferences: { preload: path.join(__dirname, '../pet/preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    this.win = win;
    this.hwnd = Number(win.getNativeWindowHandle().readBigInt64LE());
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    // Если рисующая часть упала (например, обновился драйвер видеокарты), поднимаем её и одеваем заново.
    win.webContents.on('render-process-gone', (_e, d) => {
      if (win.isDestroyed() || d.reason === 'clean-exit') return;
      console.error('персонаж перестал рисоваться, перезапускаю:', d.reason);
      this.crashes = (this.crashes || 0) + 1;
      setTimeout(() => { if (!win.isDestroyed()) this.reload(); }, Math.min(30000, 500 * 2 ** this.crashes));
    });
    this.loaded = win.loadFile(path.join(__dirname, '../pet/pet.html'));
  }

  async reload() {
    // Новая страница не знает, что персонажа держали мышкой: отпускаем сами, иначе он прилипнет к курсору.
    this.setHover(false);
    this.probing = false;
    if (this.onCrash) this.onCrash();
    this.loaded = this.win.loadFile(path.join(__dirname, '../pet/pet.html'));
    await this.loaded;
    this.sent = '';
    this.sync();
    if (this.model) this.send('model', this.model);
  }

  get width() { return this.size * this.ratio; }
  get visible() { return this.mode !== 'hidden'; }
  get moving() { return this.visible && this.mode !== 'rest'; }

  send(channel, data) { if (!this.win.isDestroyed()) this.win.webContents.send(channel, data); }

  async setModel(bytes, type) {
    this.model = { bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), type };
    await this.loaded;
    this.send('model', this.model);
  }

  setUserSize(v) {
    const k = v / this.userSize;
    this.userSize = v;
    this.size *= k;
    if (this.goalSize) this.goalSize *= k;
    this.base = Math.round(v * (this.home ? this.home.scale : 1));
    this.resize();
    this.sync();
  }

  /** Перешли на другой монитор: у него может быть свой масштаб, и Windows могла сама поменять размер окошка. */
  settleOn(screen) {
    const k = this.home ? screen.scale / this.home.scale : 1;
    this.home = screen;
    if (k === 1 && this.base === Math.round(this.userSize * screen.scale)) return;
    if (this.mode !== 'hop' && this.mode !== 'walk') this.size *= k; // у прыжка рост уже посчитан для нового монитора
    this.base = Math.round(this.userSize * screen.scale);
    this.resize();
    this.sync();
    clearTimeout(this.fixTimer);
    this.fixTimer = setTimeout(() => { if (!this.win.isDestroyed()) this.resize(); }, 120);
  }

  say(text, ms) { if (this.visible && this.alpha > 0.5) this.send('say', { text, ms }); }

  sync() {
    const s = {
      act: this.act, dir: this.dir, size: this.size / this.base, visible: this.visible, name: this.name,
      alpha: this.alpha, fade: this.fade, pace: this.pace, snap: this.snap, slow: this.snooze && this.act === 'sleep', shadow: this.shadow,
    };
    const key = JSON.stringify(s);
    if (key === this.sent) return;
    this.sent = key;
    this.send('state', s);
  }

  setShadow(on) {
    this.shadow = on;
    this.sync();
  }

  /** Плавно меняет видимость за ms миллисекунд. */
  fadeTo(alpha, ms = 220) {
    const a = Math.round(alpha * 50) / 50;
    if (a === this.alpha) return;
    this.alpha = a;
    this.fade = ms;
    this.sync();
  }

  // --- Положение ---

  /** Отступ левого верхнего угла окошка от точки под ногами. */
  offset() {
    const w = Math.round(this.base * FRAME.WIDE);
    const h = Math.round(this.base * FRAME.TALL);
    return { x: -w / 2, y: this.base * FRAME.FOOT - h, w, h };
  }

  /** Прямоугольник окошка на экране прямо сейчас. */
  get rect() {
    const o = this.offset();
    return { x: Math.round(this.pos.x + o.x), y: Math.round(this.pos.y + o.y), w: o.w, h: o.h };
  }

  resize() {
    const r = this.rect;
    native.place(this.hwnd, r.x, r.y, r.w, r.h);
    this.drive();
  }

  /** Отдаёт путь потоку, который двигает окошко в такт кадрам монитора. */
  drive() {
    const o = this.offset();
    const a = this.attach;
    this.mover.drive(this.slot, {
      pet: this.hwnd, ox: o.x, oy: o.y, route: this.path, grip: this.grip,
      ...(a ? { win: a.hwnd, right: a.right, low: a.low, ex: a.ex, ey: a.ey } : {}),
    });
  }

  /** Новый путь. Координаты пути: экран, каким он был в эту минуту; если окно уедет, путь уедет с ним. */
  setPath(route) {
    if (this.attach) this.bake();
    this.path = route;
    this.drive();
  }

  /** Пересчитывает, где персонаж сейчас. */
  track(now = clock()) {
    if (this.grip) {
      const c = native.cursor();
      this.pos = { x: c.x + this.grip.x, y: c.y + this.grip.y };
      return;
    }
    const p = at(this.path, now);
    const a = this.attach;
    this.pos = a ? { x: p.x + a.nx - a.ex, y: p.y + a.ny - a.ey } : { x: p.x, y: p.y };
  }

  arrived(now = clock()) { return now >= endOf(this.path); }

  /** Замереть там, где стоим. */
  freeze() { this.setPath(stay(this.pos.x, this.pos.y)); }

  // --- Привязка к окну ---

  /** Привязывается к окну возле точки spot. Помним ближайшие края, поэтому и сдвиг, и растягивание окна место не сбивают. */
  tie(hwnd, spot, onMove) {
    const r = hwnd ? native.bounds(hwnd) : null;
    if (!r) { this.untie(); return; }
    const right = spot.x - r.left > r.right - spot.x;
    const low = spot.y - r.top > r.bottom - spot.y;
    const old = this.attach;
    if (old && old.hwnd === hwnd && old.right === right && old.low === low) return;
    this.untie();
    const nx = right ? r.right : r.left;
    const ny = low ? r.bottom : r.top;
    this.attach = { hwnd, right, low, ex: nx, ey: ny, nx, ny, stop: native.watch(hwnd, onMove) };
    this.drive();
  }

  /** Вписывает пройденный вместе с окном путь в собственные координаты. */
  bake() {
    const a = this.attach;
    const dx = a.nx - a.ex;
    const dy = a.ny - a.ey;
    if (dx || dy) this.path = this.path.map((s) => ({ ...s, x: s.x + dx, y: s.y + dy }));
    a.ex = a.nx;
    a.ey = a.ny;
  }

  untie() {
    if (!this.attach) return;
    this.bake();
    this.attach.stop();
    this.attach = null;
    this.drive();
  }

  /** Окно сдвинулось? Окошко уже переставил отдельный поток, здесь догоняем расчётами. Возвращает сдвиг или null. */
  windowShift() {
    const a = this.attach;
    const r = native.bounds(a.hwnd);
    if (!r) return null;
    const nx = a.right ? r.right : r.left;
    const ny = a.low ? r.bottom : r.top;
    const dx = nx - a.nx;
    const dy = ny - a.ny;
    if (!dx && !dy) return null;
    a.nx = nx;
    a.ny = ny;
    this.pos.x += dx;
    this.pos.y += dy;
    this.mover.wake();
    return { dx, dy };
  }

  /** Рассказывает рэгдоллу, на сколько сдвинулось окошко. */
  trail(dx, dy) {
    this.lag.x += dx / this.base;
    this.lag.y += dy / this.base;
    if (performance.now() - this.lag.at > 5) this.flush();
  }

  flush() {
    const { lag } = this;
    if (!lag.x && !lag.y) return;
    this.send('shift', { x: lag.x, y: lag.y });
    this.lag = { x: 0, y: 0, at: performance.now() };
  }

  /** Если поток движения не работает, двигаем окошко сами, пусть и не так плавно. */
  spare() {
    if (this.mover.alive || !this.visible) return;
    const r = this.rect;
    const key = `${r.x},${r.y}`;
    if (key !== this.spared) { this.spared = key; native.move(this.hwnd, r.x, r.y); }
  }

  // --- Мышь ---

  setHover(v) {
    if (this.hover === v) return;
    this.hover = v;
    if (this.win.isDestroyed()) return;
    this.win.setIgnoreMouseEvents(!v);
    if (v) native.takeClicks(this.hwnd);
  }

  sendCursor(cursor, catchMouse) {
    const r = this.rect;
    const inside = catchMouse && this.visible && cursor.x >= r.x && cursor.x < r.x + r.w && cursor.y >= r.y && cursor.y < r.y + r.h;
    if (!inside && !this.probing) return;
    this.probing = Boolean(inside);
    if (inside && this.hover) native.takeClicks(this.hwnd); // под нагрузкой Chromium прячет внутреннее окно с опозданием, уже под курсором
    this.send('cursor', inside ? { x: cursor.x - r.x, y: cursor.y - r.y, w: r.w, h: r.h } : null);
  }

  destroy() {
    clearTimeout(this.hideTimer);
    clearTimeout(this.fixTimer);
    this.untie();
    this.mover.free(this.slot);
    if (!this.win.isDestroyed()) this.win.destroy();
  }
}

module.exports = { Body, FRAME };
