'use strict';
// Что сейчас происходит на экранах: мониторы, окна, курсор, карты пустых мест. Двигает персонажей.
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const native = require('./native');
const space = require('./space');
const { Mover } = require('./mover');
const { Duo } = require('./duo');

const SHRINK = 4;
const SCAN_EVERY = 2500;
const SCAN_FAST = 600; // человек листает или печатает: проверяем, не задело ли это персонажа
const SCAN_HANDS = 1800; // и так часто при этом смотрим на весь экран
const SCAN_CALM = 6000; // на экране ничего не меняется
const SCAN_IDLE = 12000; // за компьютером никого нет
const SETTLE = 450; // столько ждём после переключения: вдруг окна просто листают
const AROUND = 80; // пикселей вокруг персонажа: движение на таком расстоянии его уже касается, см. AROUND в space.js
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
    this.peekAt = 0; // когда последний раз смотрели только вокруг персонажа
    this.peeks = 0;
    this.scanMs = 0;
    this.cursor = native.cursor();
    this.cursorAt = 0; // когда курсор последний раз двигался
    this.mover = new Mover();
    this.ghost = 0.3; // видимость персонажа над текстом
    this.front = 0; // окно на переднем плане
    this.menu = false; // открыто меню персонажа
    this.input = { tick: 0, x: 0, y: 0, at: 0 }; // at: когда человек последний раз листал или печатал, а не просто вёл мышкой
    this.rounds = 0;
    this.focus = null; // { hwnd, since }: окно, в котором человек работает
    this.idle = 0; // сколько секунд никто не трогает мышь и клавиатуру
    this.calm = 0; // сколько снимков подряд ничего не менялось
    this.napping = false; // компьютер заблокирован или спит
    this.duo = new Duo();
    this.lookScreens();
  }

  start() {
    this.running = true;
    this.mover.start();
    this.stopFront = native.onForeground(() => this.glance());
    this.startScanner();
    this.lookTimer = setInterval(() => { try { this.look(); } catch (e) { console.error('окна:', e); } }, 120);
    this.look();
    this.loop();
  }

  /** Поток, который смотрит на экран. Если он упадёт, через секунду запускаем заново. */
  startScanner() {
    const worker = new Worker(path.join(__dirname, 'scan-worker.js').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep));
    worker.on('error', (e) => console.error('снимок экрана:', e));
    worker.once('exit', () => {
      this.worker = null;
      if (this.running) setTimeout(() => { if (this.running && !this.worker) this.startScanner(); }, 1000);
    });
    this.worker = worker;
  }

  /** Компьютер заблокировали или усыпили: ничего не считаем и не рисуем, пока человек не вернётся. */
  nap(on) {
    if (on === this.napping) return;
    this.napping = on;
    for (const p of this.pets) p.send('freeze', on);
    if (on) return;
    this.mark = '';
    this.calm = 0;
    for (const p of this.pets) if (p.visible) p.resize();
    this.requestScan(600);
    this.wake();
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
    this.screens = fresh.map((m) => ({ ...m, grid: null, gridAt: 0, memory: new Map(), fullscreen: false, fullSince: 0 }));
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
    if (!this.running || this.napping) return;
    this.now = Date.now();
    const c = native.cursor();
    if (c.x !== this.cursor.x || c.y !== this.cursor.y) this.cursorAt = this.now;
    this.cursor = c;
    let fast = false;
    for (const p of this.pets) {
      try { p.tick(this); p.sendCursor(this.cursor, this.catchMouse && p.alpha > 0.6 && !(p.passAt && this.cursorAt <= p.passAt)); } catch (e) { console.error('персонаж:', e); }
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
    if (!this.running || this.napping) return;
    this.calm = 0;
    this.windows = native.listWindows(this.ownPids, this.friendlyWindows);
    this.front = native.GetForegroundWindow();
    this.lookFocus();
    for (const p of this.pets) p.glance(this);
    this.wake();
  }

  /** Какие окна открыты и не идёт ли где-то что-то на весь экран. */
  look() {
    if (this.napping) return;
    // Пока окно тащат, не отвлекаемся на долгие проверки: важнее успевать за ним.
    if (Date.now() - this.windowMovedAt < 160 && Date.now() - this.lookedAt < 700) return;
    this.lookedAt = Date.now();
    if (Date.now() - this.screensAt > 1000) this.lookScreens();
    const windows = native.listWindows(this.ownPids, this.friendlyWindows);
    const mark = windows.map((w) => `${w.hwnd}:${w.left},${w.top},${w.right},${w.bottom}`).join('|');
    if (mark !== this.mark) { this.mark = mark; this.calm = 0; this.requestScan(350); }
    this.windows = windows;
    this.front = native.GetForegroundWindow();
    this.lookFocus();
    for (const p of this.pets) p.glance(this);
    this.lookFullscreen(windows);
    this.lookExplorer(windows);
    if (!this.explorer) this.duo.tick(this);
    const now = Date.now();
    let peek = false;
    if (this.busyHands() && now - Math.max(this.scanAt, this.peekAt) > SCAN_FAST) {
      if (now - this.scanAt < SCAN_HANDS && this.canPeek(mark)) peek = true; else this.requestScan(0);
    }
    const due = now >= this.nextScan;
    if ((due || peek) && !this.scanning && now - this.windowMovedAt > 250 && this.needed()) this.scan(peek && !due);
  }

  /** В каком окне человек сейчас работает. Меню, мелкие окошки и щелчок по панели задач его не меняют. */
  lookFocus() {
    const w = this.windows.find((v) => v.hwnd === this.front);
    if (w && (!this.focus || this.focus.hwnd !== w.hwnd)) {
      const { scale } = this.screenAt((w.left + w.right) / 2, (w.top + w.bottom) / 2);
      if (w.right - w.left > 360 * scale && w.bottom - w.top > 240 * scale) {
        this.focus = { hwnd: w.hwnd, since: Date.now() };
        for (const p of this.pets) p.opened(w.hwnd);
        this.requestScan(SETTLE + 20);
      }
    }
    if (this.focus && !this.windows.some((v) => v.hwnd === this.focus.hwnd)) this.focus = null; // закрыли или свернули
  }

  /** Есть ли снимок, на котором рабочее окно уже показалось. */
  focusSeen() { return !this.focus || this.scanAt > this.focus.since + SETTLE; }

  /** Монитор, на котором человек сейчас работает. */
  activeScreen() {
    const w = this.focus && this.windows.find((v) => v.hwnd === this.focus.hwnd);
    return w ? this.screenAt((w.left + w.right) / 2, (w.top + w.bottom) / 2) : this.screenAt(this.cursor.x, this.cursor.y);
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

  /** Человек прямо сейчас листает или печатает: было нажатие или прокрутка, а курсор на месте. */
  busyHands() {
    const i = this.input;
    const tick = native.lastInput();
    const { x, y } = this.cursor;
    if (tick !== i.tick && x === i.x && y === i.y) i.at = Date.now();
    Object.assign(i, { tick, x, y });
    return Date.now() - i.at < 900 && this.pets.some((p) => p.visible);
  }

  /** Какие мониторы снимать. Пока листают, чаще всего хватает одного, где все и сидят: так быстрее. */
  toScan(shown) {
    const open = this.screens.filter((x) => !x.fullscreen);
    const main = this.activeScreen();
    this.rounds++;
    const one = Date.now() - this.input.at < 900 && this.rounds % 4 && this.focusSeen() && open.includes(main) && shown.length && shown.every((p) => p.home === main);
    return one ? [main] : open;
  }

  /** Нужны ли снимки вообще: не нужны, если всё занято полным экраном или персонажей спрятали. */
  needed() { return this.screens.some((s) => !s.fullscreen) && (!this.paused || this.pets.some((p) => p.visible)); }

  /** Хватит ли посмотреть только вокруг персонажей: все спокойно сидят, а окна те же, что на прошлом снимке. */
  canPeek(mark) {
    const shown = this.pets.filter((p) => p.visible);
    return shown.length > 0 && this.focusSeen() && (!this.explorer || this.explorerSeen())
      && shown.every((p) => p.mode === 'rest' && !p.crowded && !p.doubt && !p.badSince && p.home && p.home.seen && p.home.seenMark === mark);
  }

  /** Кусочек экрана вокруг персонажа, ровно по точкам уменьшенного снимка: { x, y, w, h } от угла монитора. */
  around(p) {
    const m = p.home.rect;
    const step = (v) => Math.floor(v / SHRINK) * SHRINK;
    const pad = AROUND + 2 * SHRINK;
    const x = step(Math.max(0, p.pos.x - p.width / 2 - pad - m.left));
    const y = step(Math.max(0, p.pos.y - p.size - pad - m.top));
    return { x, y, w: step(Math.min(m.right - m.left, p.pos.x + p.width / 2 + pad - m.left) - x), h: step(Math.min(m.bottom - m.top, p.pos.y + pad - m.top) - y) };
  }

  /** Всё ли вокруг персонажей так же, как на прошлом снимке. */
  async quiet(shown) {
    for (const p of shown) {
      const { home } = p;
      const { x, y, w, h } = this.around(p);
      const sw = w / SHRINK;
      const sh = h / SHRINK;
      if (sw < 8 || sh < 8) return false;
      const res = await this.shoot({ x: home.rect.left + x, y: home.rect.top + y, w, h, sw, sh });
      if (!res || !res.lum || !home.seen || p.home !== home) return false;
      if (differs(res.lum, sw, sh, home.seen, Math.floor((home.rect.right - home.rect.left) / SHRINK), x / SHRINK, y / SHRINK)) return false;
    }
    return true;
  }

  requestScan(delay) { this.nextScan = Math.min(this.nextScan, Date.now() + delay); }

  /** Снимок экрана. peek: сначала посмотреть только вокруг персонажей, и если там всё по-старому, на этом и закончить. */
  async scan(peek = false) {
    if (!this.worker) return;
    this.scanning = true;
    if (!peek) this.nextScan = Date.now() + (this.idle > 90 ? SCAN_IDLE : this.calm > 4 ? SCAN_CALM : SCAN_EVERY);
    let same = true;
    const began = Date.now();
    const shown = this.pets.filter((p) => p.visible);
    try {
      if (this.noLens && shown.length) {
        for (const p of shown) native.hideFromCapture(p.hwnd, true);
        await sleep(45); // Windows применяет это со следующего кадра
      }
      if (peek) {
        this.peekAt = began;
        this.peeks++;
        if (await this.quiet(shown)) return;
      }
      let ms = 0;
      for (const s of this.toScan(shown)) {
        const m = s.rect;
        const w = m.right - m.left;
        const h = m.bottom - m.top;
        const sw = Math.floor(w / SHRINK);
        const sh = Math.floor(h / SHRINK);
        const windows = native.listWindows(this.ownPids, this.friendlyWindows);
        const res = await this.shoot({ x: m.left, y: m.top, w, h, sw, sh });
        if (!res || !res.lum) continue;
        ms += res.ms;
        const mark = windows.map((v) => `${v.hwnd}:${v.left},${v.top},${v.right},${v.bottom}`).join('|');
        const still = s.grid && s.seenMark === mark && s.seen && Buffer.compare(s.seen, res.lum) === 0; // ни одна точка не изменилась
        if (still && !s.grid.moving && !(s.grid.restless && Date.now() - s.gridAt > 20000)) continue;
        if (!still) same = false; // а если всё замерло после прокрутки, карту всё же обновим: там теперь спокойно
        s.seen = res.lum;
        s.seenMark = mark;
        s.grid = space.buildGrid({ lum: res.lum, sw, sh, shrink: SHRINK, origin: { x: m.left, y: m.top }, windows, work: s.work, before: s.grid, age: Date.now() - s.gridAt, memory: s.memory });
        s.gridAt = Date.now();
      }
      this.scans++;
      this.calm = same ? this.calm + 1 : 0;
      this.scanMs = ms;
    } finally {
      if (this.noLens) for (const p of shown) if (!p.win.isDestroyed()) native.hideFromCapture(p.hwnd, false);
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

  /** Снимок куска экрана без персонажей. */
  async shoot(job) {
    const skip = this.noLens ? [] : this.pets.filter((p) => !p.win.isDestroyed()).map((p) => p.hwnd);
    const res = await this.ask({ ...job, skip });
    // Лупы Windows на этом компьютере нет: прячем персонажей на время снимка, как раньше. Но если она хоть раз сработала,
    // значит, просто заблокирован экран или открыт запрос Windows: пропускаем снимок и ждём.
    if (res && res.lens) this.lensWorks = true;
    this.blind = res && res.blind ? (this.blind || 0) + 1 : 0;
    if (this.blind >= 8 && !this.lensWorks && !this.noLens) { this.noLens = true; console.error('экранная лупа не работает:', res.error || 'пустой снимок'); }
    return res;
  }

  ask(job) {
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

/** Отличается ли маленький снимок от того же места большого. Край не сравниваем: там уменьшение видит соседей по-разному. */
function differs(part, sw, sh, whole, width, left, top) {
  let n = 0;
  for (let y = 2; y < sh - 2; y++) {
    for (let x = 2; x < sw - 2; x++) if (Math.abs(part[y * sw + x] - whole[(y + top) * width + x + left]) > 8 && ++n > 1) return true;
  }
  return false;
}

module.exports = { World, differs };
