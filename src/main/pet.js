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
    this.lag = { x: 0, y: 0, at: 0 }; // сдвиги, о которых ещё не знает рэгдолл
    this.tug = 0; // сколько пикселей протащили вместе с окном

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
    // В Проводнике рост зависит только от масштаба монитора, поэтому меняется вместе с ним.
    if (this.corner && this.home && this.mode === 'rest') this.size *= screen.scale / this.home.scale;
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

  /** Левый верхний угол окошка для текущего места. */
  topLeft() {
    const w = Math.round(this.base * FRAME.WIDE);
    const h = Math.round(this.base * FRAME.TALL);
    return { x: Math.round(this.pos.x - w / 2), y: Math.round(this.pos.y - h + this.base * FRAME.FOOT), w, h };
  }

  placeWindow(resize = false) {
    const { x, y, w, h } = this.topLeft();
    this.rect = { x, y, w, h };
    if (resize) native.place(this.hwnd, x, y, w, h); else native.move(this.hwnd, x, y);
    if (resize && this.tied) this.tie();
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
    this.settle(spot, world);
    this.act = 'wave';
    this.until = world.now + 2500;
    this.placeWindow(true);
    this.win.showInactive();
    this.placeWindow(true);
    this.sync();
  }

  vanish() {
    if (!this.visible) return;
    this.unpin();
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
    this.unpin();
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

  settle(spot, world) {
    this.strikes = 0;
    this.crowded = Boolean(spot.crowded);
    this.moveAfter = world.now + rand(90000, 210000);
    this.hold(world, this.pos, spot.hwnd);
  }

  // --- Привязка к окну ---

  /**
   * Привязывает точку at к окну: на чьей крышке стоим, а если не на крышке, то внутри чьего окна (hwnd).
   * Помним расстояние до ближайших краёв, поэтому и сдвиг, и растягивание окна место не сбивают.
   */
  hold(world, at, hwnd) {
    const g = world.gridFor(this);
    const on = (!this.corner && g && space.roofUnder(g, at.x, at.y)) || hwnd;
    const r = on ? native.bounds(on) : null;
    if (!r) { this.unpin(); return; }
    if (!this.attach || this.attach.hwnd !== on) {
      this.unpin();
      this.attach = { hwnd: on, stop: native.watch(on, () => this.follow(world)) };
    }
    const right = at.x - r.left > r.right - at.x;
    const low = at.y - r.top > r.bottom - at.y;
    Object.assign(this.attach, { right, low, dx: at.x - (right ? r.right : r.left), dy: at.y - (low ? r.bottom : r.top), at: { x: at.x, y: at.y } });
    this.tether = world.tether;
    this.tie();
  }

  /** Пока стоим на месте, окошко держит сторож. Когда идём или летим, двигаемся сами. */
  tie() {
    const a = this.attach;
    if (!a || this.mode !== 'rest' || !this.tether.worker) { this.untie(); return; }
    const c = this.topLeft();
    this.tied = true;
    this.tether.tie(this.who === 'me' ? 0 : 1, { hwnd: a.hwnd, pet: this.hwnd, right: a.right, low: a.low, dx: c.x - (a.at.x - a.dx), dy: c.y - (a.at.y - a.dy) });
  }

  /** Окошко точно там, где должно быть? Если сторож не справился, поправляем сами. */
  checkPlace() {
    const r = native.bounds(this.hwnd);
    if (r && (r.left !== this.rect.x || r.top !== this.rect.y)) { this.placeWindow(); if (!this.tether.worker) this.tied = false; }
  }

  untie() {
    if (!this.tied) return;
    this.tied = false;
    this.tether.untie(this.who === 'me' ? 0 : 1);
  }

  unpin() {
    if (!this.attach) return;
    this.untie();
    this.attach.stop();
    this.attach = null;
  }

  /** Окно сдвинулось: в тот же миг переезжаем вместе с ним. Зовёт сама Windows, поэтому здесь ничего долгого. */
  follow(world) {
    const a = this.attach;
    if (!a || !this.visible) return;
    const r = native.isAlive(a.hwnd) ? native.bounds(a.hwnd) : null;
    if (!r) { this.lose(world); return; }
    const x = (a.right ? r.right : r.left) + a.dx;
    const y = (a.low ? r.bottom : r.top) + a.dy;
    const dx = x - a.at.x;
    const dy = y - a.at.y;
    if (!dx && !dy) return;
    a.at = { x, y };
    if (this.tied) this.tether.wake();
    if (this.goal) { this.goal.x += dx; this.goal.y += dy; }
    world.windowMovedAt = Date.now();
    world.requestScan(400);
    if (this.mode !== 'rest' && this.mode !== 'walk') return; // ещё летит туда: сдвинулась только цель
    this.pos.x += dx;
    this.pos.y += dy;
    if (this.tied) this.rect = { ...this.rect, ...this.topLeft() }; else this.placeWindow(); // окошко уже переставил сторож
    this.trail(dx, dy);
    this.tug += Math.hypot(dx, dy);
    if (this.tug < 4 || this.mode !== 'rest') return;
    if (this.act !== 'pulled') this.setMode('rest', 'pulled');
    this.until = Date.now() + 260;
  }

  /** Окно закрыли или свернули: держаться больше не за что. */
  lose(world) {
    this.unpin();
    this.corner = false;
    this.strikes = 2;
    if (this.mode === 'rest') this.rest(Date.now(), 'idle', 2);
    world.requestScan(40);
  }

  /** Рассказывает рэгдоллу, на сколько сдвинулось окошко. Не чаще, чем он успевает рисовать. */
  trail(dx, dy) {
    this.lag.x += dx / this.base;
    this.lag.y += dy / this.base;
    if (performance.now() - this.lag.at > 5) this.flush();
  }

  flush() {
    const { lag } = this;
    if (!lag.x && !lag.y) return;
    this.win.webContents.send('shift', { x: lag.x, y: lag.y });
    this.lag = { x: 0, y: 0, at: performance.now() };
  }

  relocate(world, wander = false) {
    if (this.mode === 'drag' || !this.visible) return;
    const spot = this.findSpot(world, this.pos, wander);
    if (!spot) return;
    this.goTo(spot, spot.size, world, () => this.settle(spot, world));
  }

  goTo(target, size, world, done) {
    const dx = target.x - this.pos.x;
    const dy = target.y - this.pos.y;
    this.goal = { x: target.x, y: target.y };
    this.goalSize = size;
    this.done = done;
    this.hold(world, this.goal, target.hwnd); // если окно утащат, пока идём, цель уедет вместе с ним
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
    const was = this.mode;
    this.mode = mode;
    if (mode !== was) this.tie();
    this.act = act || { walk: 'walk', jump: 'jump', fall: 'fall', drag: 'drag' }[mode] || 'idle';
    this.sync();
  }

  rest(now, act = 'idle', sec = rand(2, 5)) {
    this.goal = null;
    this.goalSize = 0;
    this.tug = 0;
    this.setMode('rest', act);
    this.until = now + sec * 1000;
  }

  // --- Каждый кадр ---

  tick(world, dt) {
    if (!this.visible) return;
    const { now } = world;
    const screen = world.screenAt(this.pos.x, this.pos.y - 1);
    if (screen !== this.home) this.settleOn(screen);
    this.flush();
    if (this.mode === 'drag') {
      const x = world.cursor.x + this.grip.x;
      const y = world.cursor.y + this.grip.y;
      this.trail(x - this.pos.x, y - this.pos.y);
      this.pos = { x, y };
      this.placeWindow();
      return;
    }
    this.follow(world); // на случай, если Windows о сдвиге не сообщила
    if (this.tied && now - world.windowMovedAt > 80) this.checkPlace();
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
      const y = Math.min(this.goal.y, this.pos.y + this.speed * dt);
      this.trail(this.goal.x - this.pos.x, y - this.pos.y);
      this.pos = { x: this.goal.x, y };
      this.placeWindow();
      if (y >= this.goal.y) this.land(now);
      return;
    }
    if (now >= this.until) this.next(world);
  }

  finish(now) {
    const done = this.done;
    this.done = null;
    this.rest(now);
    if (done) done();
  }

  /** Долетел до пола. С большой высоты шлёпается, немного лежит и встаёт. */
  land(now) {
    const far = this.goal.y - this.dropFrom > this.size * 0.7;
    this.finish(now);
    if (!far) return;
    this.rest(now, 'flop', 1.25);
    if (Math.random() < 0.6) this.say('ой!', 1100);
  }

  /** Чем заняться дальше. */
  next(world) {
    const { now } = world;
    if (this.act === 'pulled' || this.act === 'flop') { this.rest(now, 'idle', rand(1.2, 2.5)); return; }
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
        this.goTo({ x, y: this.pos.y, hwnd: this.attach ? this.attach.hwnd : 0 }, this.size, world, null);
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
    if (this.mode !== 'rest' || !g) return;
    if (this.act === 'pulled' || this.act === 'flop') { world.requestScan(500); return; }
    if (this.corner) { this.checkSeat(world, g); return; }
    if (this.crowded) {
      const spot = this.findSpot(world, this.pos);
      if (spot && !spot.crowded) this.goTo(spot, spot.size, world, () => this.settle(spot, world));
      return;
    }
    const out = this.outside();
    if (out || !space.stillFree(g, this.pos.x, this.pos.y, this.width, this.size)) {
      this.strikes += out ? 2 : 1;
      if (this.strikes >= 2) this.relocate(world); else world.requestScan(700);
      return;
    }
    this.strikes = 0;
    const f = space.floorBelow(g, this.pos.x, this.pos.y, this.width * 0.8, this.size * 0.9);
    if (f && f.y - this.pos.y > 24) { this.fallTo(f, world); return; }
    this.hold(world, this.pos, space.hwndAt(g, this.pos.x, this.pos.y - this.size / 2));
  }

  fallTo(floor, world) {
    this.goal = { x: floor.x, y: floor.y };
    this.goalSize = this.size;
    this.speed = 0;
    this.dropFrom = this.pos.y;
    this.done = () => {
      this.settle(floor, world);
      if (this.size < this.userSize * this.home.scale * 0.95) this.moveAfter = world.now + 3000; // упал маленьким: скоро найдёт место, где вырасти
    };
    this.setMode('fall');
    this.hold(world, this.goal, floor.hwnd);
  }

  /** Утащили за край экрана или под панель задач. */
  outside() {
    const m = this.home.work;
    const pad = 6;
    const half = this.width / 2;
    return this.pos.x - half < m.left - pad || this.pos.x + half > m.right + pad || this.pos.y > m.bottom + pad || this.pos.y - this.size < m.top - pad;
  }

  // --- Проводник: становимся вдвое меньше и садимся на пустое место внутри окна ---

  /** Место внутри Проводника. null, если подходящего снимка ещё нет. */
  findSeat(world) {
    if (!world.explorerSeen()) return null;
    const { hwnd, rect: r, scale, work: m } = world.explorer;
    const half = Math.max(64 * scale, (this.userSize * scale) / 2);
    const other = world.pets.find((p) => p !== this && p.visible);
    const taken = other ? [other.box()] : [];
    const low = { x: Math.min(r.right, m.right), y: Math.min(r.bottom, m.bottom) };
    let best = null;
    for (const s of world.openScreens()) {
      const spot = space.chooseSpot(s.grid, {
        sizes: [...new Set([half, Math.max(64 * scale, half * 0.8)])], ratio: this.ratio, only: hwnd, prefer: low, cursor: world.cursor, taken,
      });
      if (spot && (!best || spot.score > best.score)) best = spot;
    }
    if (best) return best;
    // Всё занято файлами: садимся в правый нижний угол, друг левее.
    const w = half * this.ratio;
    let x = low.x - 26 * scale - w / 2;
    const y = low.y - 34 * scale;
    if (other && space.overlaps(x, y, w, half, other.box(), 4)) x = other.box().x - (other.box().w + w) / 2 - 8;
    return { x, y, size: half, hwnd, crowded: true };
  }

  enterCorner(world) {
    if (this.corner || !this.visible || !['rest', 'walk'].includes(this.mode) || ['flop', 'pulled'].includes(this.act)) return;
    if (!world.explorerSeen()) { world.requestScan(120); return; }
    // Если уже стоит в Проводнике на свободном месте (например, посадили мышкой), остаётся там и только уменьшается.
    const { hwnd, scale } = world.explorer;
    const g = world.gridFor(this);
    const here = g && !this.outside() && space.hwndAt(g, this.pos.x, this.pos.y - 24) === hwnd && space.stillFree(g, this.pos.x, this.pos.y, this.width, this.size);
    if (!here) { this.sitIn(world, this.findSeat(world)); return; }
    const size = Math.max(64 * scale, (this.userSize * scale) / 2);
    if (Math.abs(size - this.size) > 1) { this.sitIn(world, { x: this.pos.x, y: this.pos.y, size, hwnd, crowded: false }); return; }
    Object.assign(this, { corner: true, strikes: 0, crowded: false });
    this.hold(world, this.pos, hwnd);
  }

  sitIn(world, seat) {
    if (!seat) return;
    this.corner = true;
    this.strikes = 0;
    this.crowded = Boolean(seat.crowded);
    this.goTo(seat, seat.size, world, null);
  }

  /** Свежий снимок: место в Проводнике ещё свободно? */
  checkSeat(world, g) {
    if (!world.explorer) return;
    if (!world.explorerSeen()) { world.requestScan(150); return; }
    const out = this.outside();
    if (!out && !this.crowded && space.hwndAt(g, this.pos.x, this.pos.y - this.size / 2) === world.explorer.hwnd
      && space.stillFree(g, this.pos.x, this.pos.y, this.width, this.size)) { this.strikes = 0; return; }
    if (!out && !this.crowded && ++this.strikes < 2) { world.requestScan(600); return; }
    const seat = this.findSeat(world);
    if (seat && (out || !this.crowded || !seat.crowded)) this.sitIn(world, seat);
  }

  leaveCorner(world) {
    if (!this.corner) return;
    this.corner = false;
    if (this.mode === 'drag') return;
    this.relocate(world);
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
    this.unpin();
    this.goal = null;
    this.goalSize = 0;
    this.done = null;
    this.setMode('drag');
    this.win.webContents.send('grab', { x: -this.grip.x / this.size, y: this.grip.y / this.size });
    world.cursor = c;
  }

  endDrag(world) {
    if (this.mode !== 'drag') return;
    this.home = world.screenAt(this.pos.x, this.pos.y - 1);
    const g = world.gridFor(this);
    const f = g && space.landing(g, this.pos.x, this.pos.y, this.width, this.size);
    this.rest(world.now);
    if (f) this.fallTo(f, world); else this.relocate(world);
    this.moveAfter = world.now + 180000;
  }

  greet(now, act = 'wave') {
    if (this.mode === 'rest') this.rest(now, act, 3);
  }
}

module.exports = { Pet };
