'use strict';
// Что сейчас происходит на экранах: мониторы, окна, курсор, карты пустых мест. Двигает персонажей.
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const native = require('./native');
const space = require('./space');
const { Mover } = require('./mover');

const SHRINK = 4;
const SCAN_EVERY = 2500;
const EXPLORER = 'CabinetWClass';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const inside = (r, x, y) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
const gap = (r, x, y) => Math.hypot(Math.max(r.left - x, 0, x - r.right + 1), Math.max(r.top - y, 0, y - r.bottom + 1));

class World {
  constructor() {
    this.pets = [];
    this.windows = [];
    this.screens = []; // { rect, work, scale, primary, grid, fullscreen }
    this.explorer = null;
    this.catchMouse = true;
    this.friendlyWindows = new Set(); // своё окно настроек: по нему гулять можно
    this.ownPids = new Set([process.pid]);
    this.now = Date.now();
    this.nextScan = 0;
    this.scanAt = 0; // когда начался последний удачный снимок
    this.windowMovedAt = 0; // когда последний раз двигали окно, к которому привязан персонаж
    this.scans = 0;
    this.scanMs = 0;
    this.cursor = native.cursor();
    this.cursorAt = 0; // когда курсор последний раз двигался
    this.mover = new Mover();
    this.ghost = 0.3; // видимость персонажа над текстом
    this.front = 0; // окно на переднем плане
    this.lookScreens();
  }

  start() {
    this.running = true;
    this.mover.start();
    this.stopFront = native.onForeground(() => this.glance());
    this.worker = new Worker(path.join(__dirname, 'scan-worker.js').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep));
    this.worker.on('error', (e) => { console.error('снимок экрана:', e); this.worker = null; });
    this.lookTimer = setInterval(() => this.look(), 120);
    this.look();
    this.loop();
  }

  async stop() {
    this.running = false;
    if (this.stopFront) this.stopFront();
    native.fineTimer(false);
    for (const p of this.pets) p.untie();
    await this.mover.stop();
    clearInterval(this.lookTimer);
    clearTimeout(this.loopTimer);
    if (this.worker) await this.worker.terminate();
  }

  // --- Мониторы ---

  lookScreens() {
    this.screensAt = Date.now();
    const fresh = native.listMonitors();
    if (!fresh.length) return; // бывает на миг, когда монитор засыпает
    const key = JSON.stringify(fresh);
    if (key === this.screensKey) return;
    this.screensKey = key;
    this.screens = fresh.map((m) => ({ ...m, grid: null, fullscreen: false, fullSince: 0 }));
    for (const p of this.pets) if (p.visible) p.settleOn(this.screenAt(p.pos.x, p.pos.y - 1));
    this.lostScreen = true; // после снимка проверим, не остался ли кто-то на отключённом мониторе
    this.requestScan(200);
  }

  /** Монитор, на котором лежит точка, а если она мимо всех, то ближайший. */
  screenAt(x, y) {
    let best = this.screens[0];
    let far = Infinity;
    for (const s of this.screens) {
      const d = gap(s.rect, x, y);
      if (d < far) { far = d; best = s; }
    }
    return best;
  }

  gridFor(pet) { return (pet.home || this.screenAt(pet.pos.x, pet.pos.y - 1)).grid; }

  openScreens() { return this.screens.filter((s) => s.grid && !s.fullscreen); }

  // --- Кадры ---

  loop() {
    if (!this.running) return;
    this.now = Date.now();
    const c = native.cursor();
    if (c.x !== this.cursor.x || c.y !== this.cursor.y) this.cursorAt = this.now;
    this.cursor = c;
    let fast = false;
    for (const p of this.pets) {
      try { p.tick(this); p.sendCursor(this.cursor, this.catchMouse && p.alpha > 0.6); } catch (e) { console.error('персонаж:', e); }
      if (p.moving || p.hover) fast = true;
    }
    if (this.now - this.windowMovedAt < 600) fast = true;
    native.fineTimer(fast);
    this.loopTimer = setTimeout(() => this.loop(), fast ? 6 : 70);
  }

  /** Не ждать следующего ленивого шага. */
  wake() {
    clearTimeout(this.loopTimer);
    this.loopTimer = setTimeout(() => this.loop(), 0);
  }

  /** Верхнее окно в этой точке, 0 для рабочего стола. По списку окон, без снимка. */
  windowAt(x, y) {
    const w = this.windows.find((b) => inside(b, x, y));
    return w ? w.hwnd : 0;
  }

  /** На переднем плане другое окно: сразу смотрим, не закрыли ли персонажи что-то важное. */
  glance() {
    this.windows = native.listWindows(this.ownPids, this.friendlyWindows);
    this.front = native.GetForegroundWindow();
    for (const p of this.pets) p.glance(this);
    this.wake();
  }

  /** Какие окна открыты и не идёт ли где-то что-то на весь экран. */
  look() {
    // Пока окно тащат, не отвлекаемся на долгие проверки: важнее успевать за ним.
    if (Date.now() - this.windowMovedAt < 160 && Date.now() - this.lookedAt < 700) return;
    this.lookedAt = Date.now();
    if (Date.now() - this.screensAt > 1000) this.lookScreens();
    const windows = native.listWindows(this.ownPids, this.friendlyWindows);
    const mark = windows.map((w) => `${w.hwnd}:${w.left},${w.top},${w.right},${w.bottom}`).join('|');
    if (mark !== this.mark) { this.mark = mark; this.requestScan(350); }
    this.windows = windows;
    this.front = native.GetForegroundWindow();
    for (const p of this.pets) p.glance(this);
    this.lookFullscreen(windows);
    this.lookExplorer(windows);
    if (Date.now() >= this.nextScan && !this.scanning && Date.now() - this.windowMovedAt > 250 && this.screens.some((s) => !s.fullscreen)) this.scan();
  }

  lookFullscreen(windows) {
    let changed = false;
    for (const s of this.screens) {
      // Прячемся, только если полный экран держится дольше секунды: вспышки при переключении окон не считаем.
      if (!native.fullscreenClass(windows, s)) s.fullSince = 0; else if (!s.fullSince) s.fullSince = Date.now();
      const full = s.fullSince > 0 && Date.now() - s.fullSince > 1000;
      if (full === s.fullscreen) continue;
      s.fullscreen = full;
      changed = true;
      if (!full) this.requestScan(200);
    }
    if (changed) this.refreshPets();
    if (!this.openScreens().length) return;
    // Монитор заняли фильмом или игрой: переходим на свободный.
    for (const p of this.pets) if (p.home && p.home.fullscreen && (p.mode === 'rest' || p.mode === 'walk')) { p.corner = false; p.relocate(this); }
  }

  lookExplorer(windows) {
    const w = windows.find((x) => x.hwnd === this.front);
    const screen = w && w.cls === EXPLORER ? this.screenAt((w.left + w.right) / 2, (w.top + w.bottom) / 2) : null;
    const fits = screen && !screen.fullscreen && w.right - w.left > 420 * screen.scale && w.bottom - w.top > 260 * screen.scale;
    if (fits) {
      this.leftExplorerAt = 0;
      const fresh = !this.explorer || this.explorer.hwnd !== w.hwnd;
      this.explorer = { hwnd: w.hwnd, rect: w, scale: screen.scale, work: screen.work, since: fresh ? Date.now() : this.explorer.since };
      if (fresh) for (const p of this.pets) p.corner = false;
      for (const p of this.pets) if (p.mode === 'rest' || p.mode === 'walk') p.enterCorner(this);
      return;
    }
    if (!this.explorer) return;
    // Небольшая пауза, чтобы не скакать туда-сюда при быстром переключении окон.
    if (!this.leftExplorerAt) { this.leftExplorerAt = Date.now(); return; }
    if (Date.now() - this.leftExplorerAt < 550) return;
    this.explorer = null;
    this.leftExplorerAt = 0;
    for (const p of this.pets) p.leaveCorner(this);
  }

  /** Есть ли снимок, на котором Проводник уже успел показать файлы и стоит там же, где сейчас. */
  explorerSeen() { return Boolean(this.explorer) && this.scanAt > Math.max(this.explorer.since + 350, this.windowMovedAt); }

  refreshPets() {
    const room = this.screens.some((s) => !s.fullscreen);
    for (const p of this.pets) if (p.wanted && room && !this.paused) p.appear(this); else if (!p.leaving) p.vanish();
  }

  // --- Снимки ---

  requestScan(delay) { this.nextScan = Math.min(this.nextScan, Date.now() + delay); }

  async scan() {
    if (!this.worker) return;
    this.scanning = true;
    this.nextScan = Date.now() + SCAN_EVERY;
    const began = Date.now();
    const shown = this.pets.filter((p) => p.visible);
    try {
      for (const p of shown) native.hideFromCapture(p.hwnd, true);
      if (shown.length) await sleep(45); // Windows применяет это со следующего кадра
      let ms = 0;
      for (const s of this.screens.filter((x) => !x.fullscreen)) {
        const m = s.rect;
        const w = m.right - m.left;
        const h = m.bottom - m.top;
        const sw = Math.floor(w / SHRINK);
        const sh = Math.floor(h / SHRINK);
        const windows = native.listWindows(this.ownPids, this.friendlyWindows);
        const res = await this.shoot({ x: m.left, y: m.top, w, h, sw, sh });
        if (!res || !res.lum) continue;
        s.grid = space.buildGrid({ lum: res.lum, sw, sh, shrink: SHRINK, origin: { x: m.left, y: m.top }, windows, work: s.work });
        ms += res.ms;
      }
      this.scans++;
      this.scanMs = ms;
    } finally {
      for (const p of shown) if (!p.win.isDestroyed()) native.hideFromCapture(p.hwnd, false);
      this.scanning = false;
    }
    this.now = Date.now();
    this.scanAt = began;
    this.refreshPets();
    if (this.windowMovedAt >= began) { this.requestScan(350); return; } // пока снимали, окно уехало
    if (this.lostScreen) {
      this.lostScreen = false;
      for (const p of this.pets) if (p.visible && !this.screens.some((s) => inside(s.rect, p.pos.x, p.pos.y - 1))) p.relocate(this);
    }
    for (const p of this.pets) if (p.visible) p.afterScan(this);
  }

  shoot(job) {
    const { worker } = this;
    return new Promise((resolve) => {
      const id = (this.jobId = (this.jobId || 0) + 1);
      const timer = setTimeout(() => finish(null), 3000);
      const onMessage = (m) => { if (m.id === id) finish(m); };
      const finish = (v) => { clearTimeout(timer); worker.off('message', onMessage); resolve(v); };
      worker.on('message', onMessage);
      worker.postMessage({ id, ...job });
    });
  }
}

module.exports = { World };
