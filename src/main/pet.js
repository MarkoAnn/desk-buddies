'use strict';
// Один персонаж: его окошко и поведение. Координаты: точка под ногами, физические пиксели.
const path = require('node:path');
const { BrowserWindow } = require('electron');
const native = require('./native');
const space = require('./space');

// Окно больше самого персонажа: сверху место для облачка, снизу для тени. То же самое в src/pet/preload.js
const FRAME = { WIDE: 1.9, TALL: 1.75, FOOT: 0.2 };
const STEPS = [1, 0.8, 0.63, 0.5];

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

class Pet {
  constructor(who) {
    this.who = who; // 'me' или 'friend'
    this.userSize = 190; // рост из настроек, без учёта масштаба монитора
    this.base = 190; // он же в пикселях монитора, где персонаж сейчас
    this.size = 190;
    this.home = null; // монитор, на котором стоит
    this.ratio = 0.8; // ширина относительно роста, у каждой модели своя
    this.pos = { x: 0, y: 0 };
    this.mode = 'hidden'; // hidden | rest | walk | jump | fall | drag
    this.act = 'idle';
    this.dir = -1;
    this.until = 0;
    this.moveAfter = 0;
    this.strikes = 0;
    this.attach = null;
    this.corner = false;
    this.caps = [];
    this.hover = false;
    this.sent = '';
    this.name = '';
    this.wanted = false; // должен ли вообще быть на экране

    const win = new BrowserWindow({
      width: 200, height: 200, show: false, frame: false, transparent: true, resizable: true, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, focusable: false, skipTaskbar: true,
      hasShadow: false, thickFrame: false, alwaysOnTop: true, title: 'Соседик', backgroundColor: '#00000000',
      webPreferences: { preload: path.join(__dirname, '../pet/preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    this.win = win;
    this.hwnd = Number(win.getNativeWindowHandle().readBigInt64LE());
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    this.loaded = win.loadFile(path.join(__dirname, '../pet/pet.html'));
  }

  get width() { return this.size * this.ratio; }
  get visible() { return this.mode !== 'hidden'; }
  get busyMoving() { return this.mode === 'walk' || this.mode === 'jump' || this.mode === 'fall' || this.mode === 'drag'; }
  sizes(scale) { return STEPS.map((k) => Math.max(Math.round(64 * scale), Math.round(this.userSize * scale * k))); }
  box() { const p = this.goal || this.pos; const s = this.goalSize || this.size; return { x: p.x, y: p.y, w: s * this.ratio, h: s }; }

  async setModel(bytes, type) {
    await this.loaded;
    this.win.webContents.send('model', { bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), type });
  }

  setUserSize(v) {
    const k = v / this.userSize;
    this.userSize = v;
    this.size *= k;
    if (this.goalSize) this.goalSize *= k;
    if (this.jump) this.jump.size *= k;
    this.base = Math.round(v * (this.home ? this.home.scale : 1));
    this.placeWindow(true);
    this.sync();
  }

  /** Перешли на другой монитор: у него может быть свой масштаб, и Windows могла сама поменять размер окна. */
  settleOn(screen) {
    this.home = screen;
    this.base = Math.round(this.userSize * screen.scale);
    this.placeWindow(true);
    this.sync();
    clearTimeout(this.fixTimer);
    this.fixTimer = setTimeout(() => { if (!this.win.isDestroyed()) this.placeWindow(true); }, 120);
  }

  say(text, ms) { if (this.visible) this.win.webContents.send('say', { text, ms }); }

  sync() {
    const s = { act: this.act, dir: this.dir, size: this.size / this.base, visible: this.visible, name: this.name };
    const key = JSON.stringify(s);
    if (key === this.sent) return;
    this.sent = key;
    this.win.webContents.send('state', s);
  }

  placeWindow(resize = false) {
    const w = Math.round(this.base * FRAME.WIDE);
    const h = Math.round(this.base * FRAME.TALL);
    const x = Math.round(this.pos.x - w / 2);
    const y = Math.round(this.pos.y - h + this.base * FRAME.FOOT);
    this.rect = { x, y, w, h };
    if (resize) native.place(this.hwnd, x, y, w, h); else native.move(this.hwnd, x, y);
  }

  // --- Появление и исчезновение ---

  appear(world) {
    if (this.visible || !world.openScreens().length) return;
    world.appears = (world.appears || 0) + 1;
    clearTimeout(this.hideTimer);
    const spot = this.findSpot(world, null);
    this.size = spot.size;
    this.pos = { x: spot.x, y: spot.y };
    this.home = spot.screen;
    this.base = Math.round(this.userSize * spot.screen.scale);
    this.mode = 'rest';
    this.settle(spot, world.now);
    this.act = 'wave';
    this.until = world.now + 2500;
    this.placeWindow(true);
    this.win.showInactive();
    this.placeWindow(true);
    this.sync();
  }

  vanish() {
    if (!this.visible) return;
    this.mode = 'hidden';
    this.goal = null;
    this.goalSize = 0;
    this.corner = false;
    this.setHover(false);
    this.sync();
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => { if (!this.visible && !this.win.isDestroyed()) this.win.hide(); }, 700);
  }

  destroy() {
    clearTimeout(this.hideTimer);
    clearTimeout(this.fixTimer);
    if (!this.win.isDestroyed()) this.win.destroy();
  }

  // --- Выбор места ---

  /** Лучшее место среди всех мониторов. Обычно остаёмся на своём, а при wander тянет на случайный. */
  findSpot(world, from, wander = false) {
    const other = world.pets.find((p) => p !== this && p.visible);
    const screens = world.openScreens();
    const lure = wander ? pick(screens) : null;
    let best = null;
    let bestRank = -Infinity;
    for (const screen of screens) {
      const here = Boolean(from) && screen === this.home;
      const spot = space.chooseSpot(screen.grid, {
        sizes: this.sizes(screen.scale), ratio: this.ratio, from: here ? from : null, cursor: world.cursor,
        taken: other ? [other.box()] : [], friend: other && !other.corner ? other.box() : null,
      });
      const step = spot.size / (this.userSize * screen.scale);
      const rank = spot.score + step * 45 + (spot.crowded ? -100 : 0) + (wander ? (screen === lure ? 60 : 0) : here ? 20 : 0);
      if (rank > bestRank) { bestRank = rank; best = { ...spot, screen }; }
    }
    return best;
  }

  settle(spot, now) {
    this.strikes = 0;
    this.crowded = Boolean(spot.crowded);
    this.moveAfter = now + rand(90000, 210000);
    this.hold(spot.hwnd);
  }

  hold(hwnd) {
    const r = hwnd ? native.frame(hwnd) : null;
    this.attach = r ? { hwnd, r } : null;
  }

  relocate(world, wander = false) {
    if (this.mode === 'drag' || !this.visible) return;
    const spot = this.findSpot(world, this.pos, wander);
    if (!spot) return;
    this.goTo(spot, spot.size, world, () => this.settle(spot, world.now));
  }

  goTo(target, size, world, done) {
    const dx = target.x - this.pos.x;
    const dy = target.y - this.pos.y;
    this.goal = { x: target.x, y: target.y };
    this.goalSize = size;
    this.done = done;
    this.attach = null;
    if (Math.abs(dx) > 4) this.dir = Math.sign(dx);
    const grid = world.gridFor(this);
    const range = grid && !this.corner ? space.walkRange(grid, this.pos.x, this.pos.y, this.width, this.size) : null;
    if (range && Math.abs(dy) < 6 && size === this.size && target.x >= range.min - 2 && target.x <= range.max + 2) {
      this.setMode('walk');
      return;
    }
    const dist = Math.hypot(dx, dy);
    const to = world.screenAt(target.x, target.y - 1);
    const top = Math.min(this.home ? this.home.rect.top : to.rect.top, to.rect.top);
    this.jump = { from: { ...this.pos }, top, size: this.size, t: 0, len: Math.min(1.35, Math.max(0.55, dist / 1000)), high: Math.min(260, 50 + dist * 0.22) };
    this.setMode('jump');
  }

  setMode(mode, act) {
    this.mode = mode;
    this.act = act || { walk: 'walk', jump: 'jump', fall: 'fall', drag: 'drag' }[mode] || 'idle';
    this.sync();
  }

  rest(now, act = 'idle', sec = rand(2, 5)) {
    this.goal = null;
    this.goalSize = 0;
    this.setMode('rest', act);
    this.until = now + sec * 1000;
  }

  // --- Каждый кадр ---

  tick(world, dt) {
    if (!this.visible) return;
    const { now } = world;
    const screen = world.screenAt(this.pos.x, this.pos.y - 1);
    if (screen !== this.home) this.settleOn(screen);
    if (this.mode === 'drag') {
      this.pos.x = world.cursor.x + this.grip.x;
      this.pos.y = world.cursor.y + this.grip.y;
      this.placeWindow();
      return;
    }
    if (this.mode === 'walk') {
      const step = this.size * 0.75 * dt;
      const left = this.goal.x - this.pos.x;
      if (Math.abs(left) <= step) { this.pos = { ...this.goal }; this.finish(now); } else this.pos.x += Math.sign(left) * step;
      this.placeWindow();
      return;
    }
    if (this.mode === 'jump') {
      const j = this.jump;
      j.t = Math.min(1, j.t + dt / j.len);
      this.pos.x = j.from.x + (this.goal.x - j.from.x) * j.t;
      const arc = 4 * j.t * (1 - j.t) * j.high;
      this.pos.y = Math.max(j.top + this.size, j.from.y + (this.goal.y - j.from.y) * j.t - arc);
      this.size = j.size + (this.goalSize - j.size) * j.t;
      if (j.t >= 1) { this.pos = { ...this.goal }; this.size = this.goalSize; this.finish(now); }
      this.placeWindow();
      this.sync();
      return;
    }
    if (this.mode === 'fall') {
      this.speed += 3600 * dt;
      this.pos.y += this.speed * dt;
      if (this.pos.y >= this.goal.y) { this.pos = { ...this.goal }; this.finish(now); }
      this.placeWindow();
      return;
    }
    if (this.corner) { this.stickToCorner(world); } else if (this.attach) { this.followWindow(world); }
    if (now >= this.until) this.next(world);
  }

  finish(now) {
    const done = this.done;
    this.done = null;
    this.rest(now);
    if (done) done();
  }

  /** Окно, на котором стоит персонаж, могли передвинуть: едем вместе с ним. */
  followWindow(world) {
    const a = this.attach;
    const r = native.isAlive(a.hwnd) ? native.frame(a.hwnd) : null;
    if (!r) { this.attach = null; this.strikes = 2; world.requestScan(150); return; }
    const dx = r.left - a.r.left;
    const dy = r.top - a.r.top;
    if (!dx && !dy && r.right === a.r.right && r.bottom === a.r.bottom) return;
    const sameSize = r.right - r.left === a.r.right - a.r.left && r.bottom - r.top === a.r.bottom - a.r.top;
    a.r = r;
    if (sameSize) {
      this.pos.x += dx;
      this.pos.y += dy;
      this.placeWindow();
    }
    world.windowMovedAt = world.now;
    world.requestScan(500);
  }

  /** Чем заняться дальше. */
  next(world) {
    const { now } = world;
    if (this.corner) {
      this.dir = -1;
      const act = pick(['work', 'work', 'look', 'sit', 'eat', 'idle', 'happy']);
      this.rest(now, act, act === 'sit' ? rand(8, 20) : rand(3, 7));
      return;
    }
    const grid = world.gridFor(this);
    if (now > this.moveAfter) { this.moveAfter = now + 60000; this.relocate(world, true); return; }
    const roll = Math.random();
    if (roll < 0.36 && grid && !this.crowded) {
      const r = space.walkRange(grid, this.pos.x, this.pos.y, this.width, this.size);
      const other = world.pets.find((p) => p !== this && p.visible);
      const x = rand(Math.max(r.min, this.pos.x - 420), Math.min(r.max, this.pos.x + 420));
      const blocked = other && space.overlaps(x, this.pos.y, this.width, this.size, other.box(), 4);
      if (Math.abs(x - this.pos.x) > 40 && !blocked) {
        const back = this.attach && this.attach.hwnd;
        this.goTo({ x, y: this.pos.y }, this.size, world, () => this.hold(back));
        return;
      }
    }
    if (Math.random() < 0.4) this.dir *= -1;
    if (roll < 0.56) this.rest(now, 'sit', rand(14, 35));
    else if (roll < 0.66) this.rest(now, 'sleep', rand(25, 60));
    else if (roll < 0.74) this.rest(now, 'happy', rand(2, 4));
    else if (roll < 0.84) this.rest(now, pick(['look', 'eat', 'dance']), rand(3, 6));
    else this.rest(now, 'idle', rand(4, 9));
  }

  /** Пришла свежая карта экрана: проверяем, не мешаем ли, и есть ли пол под ногами. */
  afterScan(world) {
    const g = world.gridFor(this);
    if (this.corner || this.mode !== 'rest' || !g) return;
    if (world.now - (world.windowMovedAt || 0) < 300) { world.requestScan(400); return; }
    if (this.crowded) {
      const spot = this.findSpot(world, this.pos);
      if (spot && !spot.crowded) this.goTo(spot, spot.size, world, () => this.settle(spot, world.now));
      return;
    }
    if (!space.stillFree(g, this.pos.x, this.pos.y, this.width, this.size)) {
      this.strikes++;
      if (this.strikes >= 2) this.relocate(world); else world.requestScan(700);
      return;
    }
    this.strikes = 0;
    const f = space.floorBelow(g, this.pos.x, this.pos.y, this.width * 0.8, this.size * 0.9);
    if (f && f.y - this.pos.y > 24) { this.fallTo(f, world); return; }
    this.hold(space.hwndAt(g, this.pos.x, this.pos.y - this.size / 2));
  }

  fallTo(floor, world) {
    this.goal = { x: floor.x, y: floor.y };
    this.goalSize = this.size;
    this.speed = 0;
    this.attach = null;
    this.done = () => { this.settle(floor, world.now); };
    this.setMode('fall');
  }

  // --- Уголок Проводника ---

  cornerPoint(world) {
    const { rect: r, scale } = world.explorer;
    const size = Math.max(64 * scale, (this.userSize * scale) / 2);
    const w = size * this.ratio;
    // Друг садится левее, с учётом ширины соседа.
    const near = this.who === 'me' ? null : world.pets.find((p) => p !== this && p.visible);
    return { x: r.right - 26 * scale - w / 2 - (near ? size * near.ratio + 8 : 0), y: r.bottom - 34 * scale, size };
  }

  enterCorner(world) {
    if (this.corner || this.mode === 'drag' || !this.visible) return;
    this.corner = true;
    const p = this.cornerPoint(world);
    this.goTo(p, p.size, world, null);
  }

  leaveCorner(world) {
    if (!this.corner) return;
    this.corner = false;
    if (this.mode === 'drag') return;
    this.relocate(world);
  }

  stickToCorner(world) {
    if (!world.explorer) return;
    const p = this.cornerPoint(world);
    if (p.x === this.pos.x && p.y === this.pos.y) return;
    this.pos = { x: p.x, y: p.y };
    this.placeWindow();
  }

  // --- Мышь ---

  setHover(v) {
    if (this.hover === v) return;
    this.hover = v;
    if (!this.win.isDestroyed()) this.win.setIgnoreMouseEvents(!v);
  }

  sendCursor(world) {
    const r = this.rect;
    const c = world.cursor;
    const inside = world.catchMouse && this.visible && r && c.x >= r.x && c.x < r.x + r.w && c.y >= r.y && c.y < r.y + r.h;
    if (!inside && !this.probing) return;
    this.probing = Boolean(inside);
    this.win.webContents.send('cursor', inside ? { x: c.x - r.x, y: c.y - r.y, w: r.w, h: r.h } : null);
  }

  startDrag(world) {
    if (!this.visible) return;
    const c = native.cursor();
    this.grip = { x: this.pos.x - c.x, y: this.pos.y - c.y };
    this.corner = false;
    this.attach = null;
    this.goal = null;
    this.goalSize = 0;
    this.done = null;
    this.setMode('drag');
    world.cursor = c;
  }

  endDrag(world) {
    if (this.mode !== 'drag') return;
    this.home = world.screenAt(this.pos.x, this.pos.y - 1);
    const g = world.gridFor(this);
    const f = g && space.floorBelow(g, this.pos.x, this.pos.y, this.width, this.size);
    this.rest(world.now);
    if (f) this.fallTo(f, world); else this.relocate(world);
    this.moveAfter = world.now + 180000;
  }

  greet(now, act = 'wave') {
    if (this.mode === 'rest') this.rest(now, act, 3);
  }
}

module.exports = { Pet };
