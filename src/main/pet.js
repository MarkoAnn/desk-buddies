'use strict';
// Поведение персонажа: где стоять, куда идти, как не мешать. Само движение и окошко живут в body.js.
const { Body } = require('./body');
const native = require('./native');
const space = require('./space');
const { clock, stay, walk, hop, endOf } = require('./path');
const { plan, throwSpeed } = require('./flight');

const STEPS = [1, 0.8, 0.63, 0.5];
const REST = 10000; // мс: столько хотя бы посидит, прежде чем пересесть просто для разнообразия
const NEAR = 3.2; // прыгаем не дальше стольких своих ростов, а дальше уходим и появляемся там

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];
const ramp = (v, a, b) => { const k = Math.max(0, Math.min(1, (v - a) / (b - a))); return k * k * (3 - 2 * k); };

class Pet extends Body {
  constructor(who, mover) {
    super(who, mover);
    this.until = 0;
    this.moveAfter = 0;
    this.badSince = 0; // с какого момента место под ногами занято
    this.doubt = 0; // когда под нами сменилось окно, а нового снимка ещё нет
    this.under = null; // чьё окно было под нами
    this.crowded = false; // свободного места не нашлось вообще
    this.corner = false; // сидит в Проводнике
    this.wanted = false; // должен ли вообще быть на экране
    this.setStride(0);
    this.caps = [];
    this.places = new Map(); // где в каких окнах точно было свободно
    this.recent = []; // где сидел в последнее время, последнее первым: чтобы не сидеть всё время на одном и том же
    this.seated = { at: 0, focus: 0 }; // когда сел и в каком окне тогда работал человек
    this.share = 0;
    this.tug = 0;
    this.snooze = false; // человек отошёл
    this.after = null; // чем заняться после текущего
    this.loudUntil = 0;
    this.keep = 0; // рабочее окно, при котором персонажа посадили мышкой: пока оно впереди, сидим, где посадили
    this.seek = false; // пора искать место в рабочем окне, даже если уже стоим в нём
    this.seekFor = 0; // в каком окне искали последний раз
    this.seekAt = 0; // когда можно поискать снова
  }

  /** own: скорость, при которой ступни не скользят (ростов в секунду), 0 у безногих. Коротконогие семенят быстрее. */
  setStride(own) {
    this.gait = own ? Math.max(1, Math.min(1.7, 0.55 / own)) : 1;
    this.stride = own ? Math.min(1.1, own * this.gait) : 0.6;
  }

  sizes(scale) { return STEPS.map((k) => Math.max(Math.round(64 * scale), Math.round(this.userSize * scale * k))); }
  halfSize(scale) { return Math.max(64 * scale, (this.userSize * scale) / 2); }
  box() { const p = this.goal || this.pos; const s = this.goalSize || this.size; return { x: p.x, y: p.y, w: s * this.ratio, h: s }; }
  other(world) { return world.pets.find((p) => p !== this && p.visible); }

  setMode(mode, act) {
    this.mode = mode;
    this.act = act || { walk: 'walk', hop: 'crouch', slip: 'walk', fly: 'fly', drag: 'drag' }[mode] || 'idle';
    this.sync();
  }

  rest(now, act = 'idle', sec = rand(2, 5)) {
    this.goal = null;
    this.goalSize = 0;
    this.tug = 0;
    this.pace = 1;
    this.setMode('rest', act);
    this.until = now + sec * 1000;
    const { pending } = this;
    this.pending = null;
    if (pending && Date.now() - pending.at < 600000) this.tell(pending.text, pending.ms);
  }

  // --- Появление и исчезновение ---

  appear(world) {
    if (this.visible || !world.openScreens().length) return;
    world.appears = (world.appears || 0) + 1;
    clearTimeout(this.hideTimer);
    const spot = this.findSpot(world, null);
    this.home = spot.screen;
    this.base = Math.round(this.userSize * spot.screen.scale);
    this.size = spot.size;
    this.pos = { x: spot.x, y: spot.y };
    this.path = stay(spot.x, spot.y);
    this.alpha = 0;
    this.fade = 0;
    this.mode = 'slip';
    this.resize();
    this.win.showInactive();
    this.resize();
    this.come(world, spot, () => { this.settle(spot, world); this.rest(world.now, 'wave', 2.5); });
  }

  /** Быстро пропасть: например, начался фильм на весь экран. */
  vanish() {
    this.leaving = false;
    if (!this.visible) return;
    this.untie();
    this.setHover(false);
    this.goal = null;
    this.goalSize = 0;
    this.grip = null;
    this.done = null;
    this.corner = false;
    this.fadeTo(0, 260);
    this.mode = 'hidden';
    this.freeze();
    this.sync();
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => { if (!this.visible && !this.win.isDestroyed()) this.win.hide(); }, 420);
  }

  /** Попрощаться и уйти не спеша: друг выключил компьютер. */
  depart(world) {
    if (!this.visible || this.leaving) return;
    if (!['rest', 'walk'].includes(this.mode) || this.alpha < 0.5) { this.vanish(); return; }
    if (this.mode === 'walk') { this.done = null; this.freeze(); }
    this.leaving = true;
    this.say('пока!', 1400);
    this.rest(world.now, 'wave', 9);
    setTimeout(() => {
      if (this.wanted || !this.visible) { this.leaving = false; return; }
      const gone = () => { this.leaving = false; this.vanish(); };
      if (this.mode !== 'rest') gone(); else this.go(world, null, gone);
    }, 1500);
  }

  // --- Выбор места ---

  /**
   * Лучшее место. Сначала ищем в окне, где человек сейчас работает, потом рядом на том же мониторе, потом где получится.
   * fresh: нужно именно другое место, а не то, где уже сидим.
   */
  findSpot(world, from, fresh = false) {
    const inside = world.focus && this.spotIn(world, world.focus.hwnd, from, fresh);
    if (inside) return inside;
    const near = world.activeScreen();
    let best = null;
    let bestRank = -Infinity;
    for (const screen of world.openScreens()) {
      const here = Boolean(from) && screen === this.home;
      const spot = space.chooseSpot(screen.grid, this.wish(world, screen, here ? from : null, fresh));
      const step = spot.size / (this.userSize * screen.scale);
      const rank = spot.score + step * 45 + (spot.crowded ? -100 : 0) + (screen === near ? 80 : 0) + (here && !fresh ? 20 : 0);
      if (rank > bestRank) { bestRank = rank; best = { ...spot, screen }; }
    }
    return best;
  }

  /** Лучшее место внутри одного окна или null, если свободного там нет. */
  spotIn(world, hwnd, from, fresh = false) {
    let best = null;
    let bestRank = -Infinity;
    for (const screen of world.openScreens()) {
      const spot = space.chooseSpot(screen.grid, { ...this.wish(world, screen, from && screen === this.home ? from : null, fresh), only: hwnd });
      if (!spot) continue;
      const rank = spot.score + (spot.size / (this.userSize * screen.scale)) * 45;
      if (rank > bestRank) { bestRank = rank; best = { ...spot, screen }; }
    }
    return best;
  }

  wish(world, screen, from, fresh) {
    const other = this.other(world);
    const taken = other ? [other.box()] : [];
    if (fresh) taken.push(this.box());
    return { sizes: this.sizes(screen.scale), ratio: this.ratio, from, cursor: world.cursor, taken, avoid: [this.pos, ...this.recent], friend: other && !other.corner ? other.box() : null };
  }

  /**
   * Тянется в окно, где человек сейчас работает. Зовём после свежего снимка. true, если пошёл.
   * Не идёт, если его только что посадили куда-то мышкой: тогда ждёт, пока человек не перейдёт в другое окно.
   */
  seekFocus(world) {
    const f = world.focus;
    const { now } = world;
    if (f && this.keep && this.keep !== f.hwnd) this.keep = 0;
    if (!f || world.explorer || this.keep || this.snooze || this.leaving || now < this.loudUntil || ['wave', 'dance'].includes(this.act)) return false;
    if (!world.focusSeen()) { world.requestScan(200); return false; }
    if (!this.seek && this.under === f.hwnd) {
      // Окно сменилось, а мы случайно и в нём стоим на свободном. Обычно всё равно пересаживаемся, чтобы не торчать
      // на одном месте, но не чаще раза в REST: если окна переключают часто, беготня мешала бы.
      if (this.seated.focus === f.hwnd || now - this.seated.at < REST) return false;
      this.seated.focus = f.hwnd;
      if (Math.random() > 0.8) return false;
      const other = this.spotIn(world, f.hwnd, null, true);
      if (!other || Math.hypot(other.x - this.pos.x, other.y - this.pos.y) < this.size * 1.5) return false; // выбирать не из чего
      this.go(world, other, () => this.settle(other, world));
      return true;
    }
    if (this.seekFor === f.hwnd && now < this.seekAt) return false;
    this.seekFor = f.hwnd;
    this.seekAt = now + 5000; // места там нет: попробуем позже, вдруг освободится
    let spot = this.spotIn(world, f.hwnd, this.pos);
    if (!spot && (this.seek || this.home !== world.activeScreen())) {
      const near = this.findSpot(world, this.pos);
      if (near && !near.crowded && near.screen === world.activeScreen()) spot = near;
    }
    if (!spot) return false;
    this.go(world, spot, () => this.settle(spot, world));
    return true;
  }

  /** Запоминаем, что в этом окне здесь было свободно: вернувшись, не придётся зря бледнеть, см. glance(). */
  remember(world) {
    const a = this.attach;
    const w = a && !this.corner && world.windows.find((v) => v.hwnd === a.hwnd);
    if (!w || space.roofUnder(world.gridFor(this), this.pos.x, this.pos.y) === a.hwnd) return;
    this.places.delete(a.hwnd);
    this.places.set(a.hwnd, { right: a.right, low: a.low, dx: this.pos.x - (a.right ? w.right : w.left), dy: this.pos.y - (a.low ? w.bottom : w.top), size: this.size });
    if (this.places.size > 40) this.places.delete(this.places.keys().next().value);
  }

  settle(spot, world) {
    this.seek = false;
    this.recent = [{ ...this.pos }, ...this.recent].slice(0, 6);
    this.seated = { at: world.now, focus: world.focus ? world.focus.hwnd : 0 };
    this.badSince = 0;
    this.doubt = 0;
    this.crowded = Boolean(spot.crowded);
    this.moveAfter = world.now + rand(90000, 210000);
    this.hold(world, spot.hwnd);
  }

  /** Держаться за окно: за то, на чьей крышке стоим, а если не на крышке, то за то, внутри которого. */
  hold(world, hwnd) {
    const g = world.gridFor(this);
    const at = this.goal || this.pos;
    this.tie((!this.corner && g && space.roofUnder(g, at.x, at.y)) || hwnd, at, () => this.follow(world));
    this.under = world.windowAt(this.pos.x, this.pos.y - this.size / 2);
  }

  relocate(world) {
    if (this.mode === 'drag' || this.mode === 'fly' || !this.visible) return;
    this.keep = 0;
    const spot = this.findSpot(world, this.pos);
    if (spot) this.go(world, spot, () => this.settle(spot, world));
  }

  /** Пересесть для разнообразия, но из рабочего окна не уходить. asked: попросил человек, тогда можно и рядом с окном. */
  stroll(world, asked = false) {
    if (this.mode === 'drag' || this.mode === 'fly' || !this.visible) return;
    if (this.keep && !asked) return; // посадили мышкой: значит, здесь и нравится
    const f = world.focus;
    let spot = f ? this.spotIn(world, f.hwnd, this.pos, true) : this.findSpot(world, this.pos, true);
    if (!spot && asked) { spot = this.findSpot(world, this.pos, true); this.keep = f.hwnd; }
    if (spot && !spot.crowded) this.go(world, spot, () => this.settle(spot, world));
  }

  // --- Дорога ---

  /**
   * Идёт на новое место так, чтобы не мешать: пешком, если дорога свободна; прыжком, если недалеко и по пути почти пусто;
   * иначе тихо уходит здесь и появляется там. spot = null: просто уйти.
   */
  go(world, spot, done) {
    this.done = done;
    this.goal = spot ? { x: spot.x, y: spot.y } : null;
    this.goalSize = spot ? spot.size : 0;
    this.grip = null;
    if (!spot) { this.leave(world, null); return; }
    const dx = spot.x - this.pos.x;
    const dy = spot.y - this.pos.y;
    const dist = Math.hypot(dx, dy);
    const g = world.gridFor(this);
    const range = g && !this.crowded ? space.walkRange(g, this.pos.x, this.pos.y, this.width, this.size) : null;
    const same = Math.abs(spot.size - this.size) < 1;
    if (range && Math.abs(dy) < 6 && same && spot.x >= range.min - 2 && spot.x <= range.max + 2) {
      if (Math.abs(dx) > 4) this.dir = Math.sign(dx);
      this.hold(world, spot.hwnd);
      this.pace = this.gait;
      this.setPath(walk(this.pos, spot, this.stride * this.size));
      this.setMode('walk');
      return;
    }
    if (dist < NEAR * this.size && this.arcCover(world, spot) < 0.3) { this.jump(world, spot, dist); return; }
    this.leave(world, spot);
  }

  arc(spot, dist, world) {
    const top = Math.min(this.home.rect.top, world.screenAt(spot.x, spot.y - 1).rect.top) + this.size;
    const peak = Math.min(this.pos.y, spot.y);
    return Math.max(6, Math.min(this.size * 0.28 + dist * 0.12, peak - top));
  }

  /** Сколько чужого текста закроем по дороге, если прыгнуть. */
  arcCover(world, spot) {
    const high = this.arc(spot, Math.hypot(spot.x - this.pos.x, spot.y - this.pos.y), world);
    let total = 0;
    for (let i = 1; i <= 7; i++) {
      const t = i / 8;
      const x = this.pos.x + (spot.x - this.pos.x) * t;
      const y = this.pos.y + (spot.y - this.pos.y) * t - 4 * t * (1 - t) * high;
      const g = world.screenAt(x, y - 1).grid;
      total += g ? space.cover(g, x, y, this.width, this.size) : 0;
    }
    return total / 7;
  }

  jump(world, spot, dist) {
    if (Math.abs(spot.x - this.pos.x) > 4) this.dir = Math.sign(spot.x - this.pos.x);
    this.hold(world, spot.hwnd);
    const sec = Math.min(0.85, 0.42 + dist / (this.size * 9));
    const high = this.arc(spot, dist, world);
    this.setPath(hop(this.pos, spot, high, sec));
    this.launchAt = this.path[1].t;
    this.setMode('hop');
  }

  /** Край экрана, за которым ничего нет, или null, если там другой монитор. */
  edge(world, screen, y, side) {
    const x = side < 0 ? screen.rect.left : screen.rect.right;
    return world.screens.some((s) => s !== screen && x + side * 20 >= s.rect.left && x + side * 20 < s.rect.right && y > s.rect.top && y <= s.rect.bottom) ? null : x;
  }

  /**
   * Откуда выйти к месту p или куда с него уйти: за край экрана, если он рядом и дорога до него пустая,
   * а если нет, то пара шагов, за которые персонаж растает.
   */
  door(world, p, size, screen, prefer) {
    const w = size * this.ratio;
    const g = screen.grid;
    const r = g ? space.walkRange(g, p.x, p.y, w, size) : { min: p.x, max: p.x };
    for (const side of [prefer, -prefer]) {
      const x = this.edge(world, screen, p.y, side);
      if (x === null || Math.abs(x - p.x) > size * 2.6) continue;
      if (side < 0 ? r.min - w / 2 - x < 24 : x - r.max - w / 2 < 24) return { x: x + side * w * 0.75, side, edge: true };
    }
    const room = prefer < 0 ? p.x - r.min : r.max - p.x;
    return { x: p.x + prefer * Math.min(size * 0.6, room), side: prefer, edge: false };
  }

  leave(world, spot) {
    const prefer = spot && Math.abs(spot.x - this.pos.x) > 8 ? Math.sign(spot.x - this.pos.x) : this.dir;
    const d = this.door(world, this.pos, this.size, this.home, prefer);
    const dist = Math.abs(d.x - this.pos.x);
    if (dist > 4) this.dir = d.side;
    this.pace = this.gait * 1.3;
    const route = dist > 4 ? walk(this.pos, { x: d.x, y: this.pos.y }, this.stride * this.size * 1.3) : stay(this.pos.x, this.pos.y);
    this.setPath(route);
    this.setMode('slip', dist > 4 ? 'walk' : this.act);
    const t = clock();
    const ms = Math.max(320, endOf(route) - t);
    this.slip = { spot, meltAt: d.edge ? t + ms * 0.6 : t, melt: d.edge ? ms * 0.4 : 320, end: t + ms + 50 };
  }

  /** Появиться на новом месте: выйти из-за края экрана или проступить, сделав пару шагов. */
  come(world, spot, done) {
    this.done = done;
    this.goal = { x: spot.x, y: spot.y };
    this.goalSize = spot.size;
    this.untie();
    this.size = spot.size;
    this.snap++;
    const screen = world.screenAt(spot.x, spot.y - 1);
    const from = this.door(world, spot, spot.size, screen, spot.x > (screen.rect.left + screen.rect.right) / 2 ? 1 : -1);
    const dist = Math.abs(from.x - spot.x);
    if (dist > 4) this.dir = -from.side;
    this.home = screen;
    this.base = Math.round(this.userSize * screen.scale);
    this.pos = { x: from.x, y: spot.y };
    this.path = stay(from.x, spot.y);
    this.resize();
    this.hold(world, spot.hwnd);
    this.pace = this.gait * 1.3;
    if (dist > 4) this.setPath(walk(this.pos, spot, this.stride * spot.size * 1.3));
    this.setMode('slip', dist > 4 ? 'walk' : 'idle');
    this.slip = null;
    this.doubt = 0;
    this.crowded = Boolean(spot.crowded);
    this.fadeTo(this.seen(world, spot.x, spot.y), from.edge ? 160 : 380);
  }

  finish(world) {
    const { done } = this;
    this.done = null;
    this.size = this.goalSize || this.size;
    this.rest(world.now);
    if (done) done();
  }

  // --- Полёт и падение ---

  /** Летит с заданной скоростью, пока не упадёт. */
  fly(world, vx, vy) {
    this.untie();
    this.grip = null;
    this.goal = null;
    this.corner = false;
    const w = this.width;
    const h = this.size;
    const flight = plan({
      x: this.pos.x, y: this.pos.y, vx, vy, w, h, scale: this.home.scale, t: clock(),
      room: (x, y) => {
        const s = world.screenAt(x, y - 1);
        return { ...s.rect, openLeft: this.edge(world, s, y, -1) === null, openRight: this.edge(world, s, y, 1) === null };
      },
      floor: (x, y) => {
        const s = world.screenAt(x, y - 1);
        const f = s.grid && space.landing(s.grid, x, y, w, h);
        if (!f) return { y: s.work.bottom, hwnd: 0, free: false, min: x, max: x };
        const r = space.walkRange(s.grid, x, f.y, w, h);
        return { y: f.y, hwnd: f.hwnd, free: true, min: r.min, max: r.max };
      },
    });
    this.flight = flight;
    this.fallFrom = this.pos.y;
    this.goal = { x: flight.land.x, y: flight.land.y };
    this.goalSize = this.size;
    if (Math.abs(vx) > 60) this.dir = Math.sign(vx);
    this.setPath(flight.path);
    this.setMode('fly');
  }

  flying(world, t) {
    const f = this.flight;
    while (f.hits.length && f.hits[0].t <= t) {
      const hit = f.hits.shift();
      this.send('impact', { kind: hit.kind, vx: hit.vx / this.base, vy: hit.vy / this.base });
      const last = !f.hits.length;
      if (hit.kind !== 'floor' || !last) continue;
      const hard = this.pos.y - this.fallFrom > this.size * 1.6 || Math.abs(hit.vx) > 500 * this.home.scale;
      this.hard = hard;
      this.act = hard ? 'flop' : 'idle';
      if (hard && Math.random() < 0.5) this.say(pick(['ой!', 'уф', 'бух!']), 1100);
      this.sync();
    }
    if (t < f.end) return;
    this.flight = null;
    const { land } = f;
    this.goal = null;
    this.settle({ hwnd: land.hwnd, crowded: !land.free }, world);
    this.rest(world.now, this.hard ? 'flop' : 'idle', this.hard ? 1.15 : 1.5);
    if (!land.free) { this.crowded = false; this.badSince = world.now; world.requestScan(200); }
    if (this.size < this.userSize * this.home.scale * 0.95) this.moveAfter = world.now + 4000; // упал маленьким: скоро найдёт место, где вырасти
  }

  // --- Каждый шаг программы ---

  tick(world) {
    if (!this.visible) return;
    const t = clock();
    this.follow(world);
    if (!this.visible) return;
    const was = this.pos;
    this.track(t);
    if (this.mode === 'drag' || this.mode === 'fly') this.trail(this.pos.x - was.x, this.pos.y - was.y);
    this.flush();
    this.spare();
    const screen = world.screenAt(this.pos.x, this.pos.y - 1);
    if (screen !== this.home && this.mode !== 'slip') this.settleOn(screen);
    if (this.mode === 'drag') { this.trace.push({ t, x: this.pos.x, y: this.pos.y }); if (this.trace.length > 40) this.trace.shift(); }
    else if (this.mode === 'fly') this.flying(world, t);
    else if (this.mode === 'slip') this.slipping(world, t);
    else if (this.mode === 'hop') {
      if (this.act === 'crouch' && t >= this.launchAt) { this.size = this.goalSize; this.act = 'jump'; this.sync(); }
      if (this.arrived(t)) this.finish(world);
    } else if (this.mode === 'walk') { if (this.arrived(t)) this.finish(world); } else if (world.now >= this.until) this.next(world);
    this.veil(world);
    this.lookAround(world);
  }

  slipping(world, t) {
    const s = this.slip;
    if (!s) { if (this.arrived(t)) this.finish(world); return; }
    if (t >= s.meltAt) this.fadeTo(0, s.melt);
    if (t < s.end) return;
    const { done } = this;
    if (s.spot) this.come(world, s.spot, done); else { this.done = null; this.slip = null; if (done) done(); }
  }

  /** Окно, к которому привязаны, могли сдвинуть или закрыть. Зовёт и сама Windows, поэтому здесь ничего долгого. */
  follow(world) {
    const a = this.attach;
    if (!a || !this.visible) return;
    if (!native.isAlive(a.hwnd)) { this.lose(world); return; }
    const d = this.windowShift();
    if (!d) return;
    if (this.goal) { this.goal.x += d.dx; this.goal.y += d.dy; }
    world.windowMovedAt = Date.now();
    world.requestScan(350);
    this.trail(d.dx, d.dy);
    if (this.mode !== 'rest') return;
    // Лёгкий сдвиг просто покачивает. Если тащат всерьёз, сидеть и спать уже не получится.
    const now = Date.now();
    this.tug = (now - this.tugAt > 250 ? 0 : this.tug) + Math.hypot(d.dx, d.dy);
    this.tugAt = now;
    if (this.tug < this.size * 0.5) return;
    if (this.act !== 'pulled') { this.act = 'pulled'; this.sync(); }
    this.until = now + 420;
  }

  /** Окно закрыли или свернули: держаться больше не за что. */
  lose(world) {
    this.untie();
    this.corner = false;
    this.doubt = Date.now();
    this.badSince = 0;
    if (this.mode === 'rest') this.until = Math.max(this.until, Date.now() + 1500);
    world.requestScan(60);
  }

  // --- Не мешать ---

  /** Насколько видимым быть в точке (x, y): над чистым местом обычный, над текстом полупрозрачный. */
  seen(world, x, y, share = null) {
    if (world.ghost > 0.97) return 1; // прозрачность выключена в настройках
    const g = world.screenAt(x, y - 1).grid;
    const s = share !== null ? share : g ? space.cover(g, x, y, this.width * 0.85, this.size * 0.95) : 0;
    let alpha = 1 - (1 - world.ghost) * ramp(s, 0.03, 0.2);
    // Курсор рядом с персонажем, который стоит на тексте: человек читает или пишет именно здесь. Почти исчезаем.
    const near = Math.hypot(world.cursor.x - x, world.cursor.y - (y - this.size / 2)) < this.size;
    if (s > 0.1 && near) alpha = Math.min(alpha, world.ghost * 0.4);
    return alpha;
  }

  veil(world) {
    if (this.mode === 'slip') return;
    if (this.mode === 'drag' || this.mode === 'fly' || world.now < this.loudUntil) { this.fadeTo(1, 160); return; }
    // Пока окно тащат, снимок устарел: верим последнему, что видели.
    if (!this.attach || world.windowMovedAt < world.scanAt) {
      const g = world.gridFor(this);
      this.share = g ? space.cover(g, this.pos.x, this.pos.y, this.width * 0.85, this.size * 0.95) : 0;
    }
    const a = this.seen(world, this.pos.x, this.pos.y, this.doubt ? 1 : this.share);
    this.fadeTo(a, a < this.alpha ? 180 : 320);
  }

  /** Быстрый взгляд без снимка: не подсунули ли под нас другое окно? Тогда сразу становимся прозрачными, а потом разбираемся. */
  glance(world) {
    if (this.mode !== 'rest') return;
    const under = world.windowAt(this.pos.x, this.pos.y - this.size / 2);
    if (under === this.under) return;
    this.under = under;
    this.badSince = 0;
    world.requestScan(70);
    // В этом окне мы уже сидели ровно здесь, и место было свободно: не моргаем, снимок всё равно проверит.
    const w = world.windows.find((v) => v.hwnd === under);
    const p = w && this.places.get(under);
    const same = p && Math.abs((p.right ? w.right : w.left) + p.dx - this.pos.x) < 8 && Math.abs((p.low ? w.bottom : w.top) + p.dy - this.pos.y) < 8;
    this.doubt = same ? 0 : Date.now();
  }

  // --- Взгляд ---

  /** Следит за курсором, если он рядом и движется, а иначе иногда поглядывает на соседа. */
  lookAround(world) {
    let p = null;
    if (this.mode === 'rest' && this.alpha > 0.6) {
      const eye = { x: this.pos.x, y: this.pos.y - this.size * 0.75 };
      const c = world.cursor;
      if (world.now - world.cursorAt < 3500 && Math.hypot(c.x - eye.x, c.y - eye.y) < 620 * this.home.scale) p = c;
      else {
        const o = this.other(world);
        if (o && o.alpha > 0.6 && Math.hypot(o.pos.x - eye.x, o.pos.y - this.pos.y) < this.size * 4 && world.now % 9000 < 5200) p = { x: o.pos.x, y: o.pos.y - o.size * 0.75 };
      }
    }
    const g = p ? { x: Math.round(((p.x - this.pos.x) / this.size) * 20) / 20, y: Math.round(((this.pos.y - p.y) / this.size) * 20) / 20 } : null;
    const key = g ? `${g.x},${g.y}` : '';
    if (key === this.gazeKey) return;
    this.gazeKey = key;
    this.send('look', g);
  }

  // --- Чем заняться дальше ---

  next(world) {
    const { now } = world;
    if (this.act === 'pulled' || this.act === 'flop') { this.rest(now, 'idle', rand(1.2, 2.5)); return; }
    if (this.snooze) { this.rest(now, 'sleep', rand(40, 80)); return; }
    if (this.after) { const act = this.after; this.after = null; this.rest(now, act, rand(14, 30)); return; }
    if (this.corner) {
      const act = pick(['work', 'work', 'look', 'sit', 'eat', 'idle', 'happy']);
      this.rest(now, act, act === 'sit' ? rand(8, 20) : rand(3, 7));
      return;
    }
    const g = world.gridFor(this);
    if (now > this.moveAfter) { this.moveAfter = now + 60000; this.stroll(world); if (this.mode !== 'rest') return; }
    const roll = Math.random();
    if (roll < 0.36 && g && !this.crowded && !this.doubt) {
      const r = space.walkRange(g, this.pos.x, this.pos.y, this.width, this.size);
      const other = this.other(world);
      const x = rand(Math.max(r.min, this.pos.x - 420), Math.min(r.max, this.pos.x + 420));
      const blocked = other && space.overlaps(x, this.pos.y, this.width, this.size, other.box(), 4);
      if (Math.abs(x - this.pos.x) > 40 && !blocked) {
        this.go(world, { x, y: this.pos.y, size: this.size, hwnd: this.attach ? this.attach.hwnd : 0 }, null);
        return;
      }
    }
    if (Math.random() < 0.4) this.dir *= -1;
    // Спит персонаж, только когда человека долго нет: см. doze().
    if (roll < 0.6) this.rest(now, 'sit', rand(14, 35));
    else if (roll < 0.69) this.rest(now, 'happy', rand(2, 4));
    else if (roll < 0.84) this.rest(now, pick(['look', 'eat', 'dance']), rand(3, 6));
    else this.rest(now, 'idle', rand(4, 9));
  }

  /** Пришла свежая карта экрана: проверяем, не мешаем ли и есть ли пол под ногами. */
  afterScan(world) {
    const g = world.gridFor(this);
    if (this.mode !== 'rest' || !g) return;
    if (this.act === 'pulled' || this.act === 'flop') { world.requestScan(400); return; }
    if (this.doubt && world.scanAt < this.doubt + 40) { world.requestScan(60); return; } // снимок сделан раньше, чем сменилось окно
    if (this.corner) { this.checkSeat(world, g); return; }
    if (this.crowded) {
      if (!world.focusSeen()) { world.requestScan(170); return; }
      const spot = this.findSpot(world, this.pos);
      if (spot && !spot.crowded) this.go(world, spot, () => this.settle(spot, world)); else this.doubt = 0;
      return;
    }
    const out = this.outside();
    if (out || !space.stillFree(g, this.pos.x, this.pos.y, this.width, this.size)) {
      const { now } = world;
      if (!this.badSince) this.badSince = now;
      // После переключения окна решаем быстро, но не дёргаемся, пока окна листают одно за другим.
      const wait = out ? 0 : this.doubt ? 380 : 900;
      if (now - this.badSince < wait) { world.requestScan(170); return; }
      if (!out && !world.focusSeen()) { world.requestScan(170); return; } // новое окно ещё не показалось: пока просто бледный
      this.badSince = 0;
      this.doubt = 0;
      this.relocate(world);
      return;
    }
    this.badSince = 0;
    this.doubt = 0;
    if (this.seekFocus(world)) return;
    const f = space.floorBelow(g, this.pos.x, this.pos.y, this.width * 0.8, this.size * 0.9);
    if (f && f.y - this.pos.y > 24) { this.fly(world, 0, 0); return; }
    this.hold(world, space.hwndAt(g, this.pos.x, this.pos.y - this.size / 2));
    this.remember(world);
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
    const half = this.halfSize(scale);
    const other = this.other(world);
    const low = { x: Math.min(r.right, m.right), y: Math.min(r.bottom, m.bottom) };
    let best = null;
    for (const s of world.openScreens()) {
      const spot = space.chooseSpot(s.grid, {
        sizes: [...new Set([half, Math.max(64 * scale, half * 0.8)])], ratio: this.ratio, only: hwnd, prefer: low, cursor: world.cursor, avoid: this.recent.slice(0, 3), taken: other ? [other.box()] : [],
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
    if (this.corner || !['rest', 'walk'].includes(this.mode) || ['flop', 'pulled'].includes(this.act) || this.leaving) return;
    if (!world.explorerSeen()) { world.requestScan(120); return; }
    // Если уже стоит в Проводнике на свободном месте (например, посадили мышкой), остаётся там и только уменьшается.
    const { hwnd, scale } = world.explorer;
    const g = world.gridFor(this);
    const here = g && !this.outside() && space.hwndAt(g, this.pos.x, this.pos.y - 24) === hwnd && space.stillFree(g, this.pos.x, this.pos.y, this.width, this.size);
    if (!here) { this.sitIn(world, this.findSeat(world)); return; }
    this.goal = null;
    this.size = this.halfSize(scale);
    Object.assign(this, { corner: true, badSince: 0, doubt: 0, crowded: false });
    this.freeze();
    this.hold(world, hwnd);
    this.rest(world.now);
  }

  sitIn(world, seat) {
    if (!seat) return;
    this.corner = true;
    this.badSince = 0;
    this.go(world, seat, () => { this.recent = [{ ...this.pos }, ...this.recent].slice(0, 6); this.crowded = Boolean(seat.crowded); this.doubt = 0; this.hold(world, seat.hwnd); });
  }

  /** Свежий снимок: место в Проводнике ещё свободно? */
  checkSeat(world, g) {
    if (!world.explorer) return;
    if (!world.explorerSeen()) { world.requestScan(150); return; }
    const out = this.outside();
    if (!out && !this.crowded && space.hwndAt(g, this.pos.x, this.pos.y - this.size / 2) === world.explorer.hwnd
      && space.stillFree(g, this.pos.x, this.pos.y, this.width, this.size)) { this.badSince = 0; this.doubt = 0; return; }
    if (!out && !this.crowded) {
      if (!this.badSince) this.badSince = world.now;
      if (world.now - this.badSince < 500) { world.requestScan(200); return; }
    }
    this.doubt = 0;
    const seat = this.findSeat(world);
    if (seat && (out || !this.crowded || !seat.crowded)) this.sitIn(world, seat);
  }

  leaveCorner(world) {
    if (!this.corner) return;
    this.corner = false;
    if (this.mode === 'drag' || this.mode === 'fly') return;
    if (world.focus && !world.focusSeen()) { // дождёмся, пока покажется новое окно, и сразу пойдём в него
      this.seek = true;
      this.seekAt = 0;
      this.doubt = Date.now();
      world.requestScan(100);
      return;
    }
    this.relocate(world);
  }

  // --- Мышь ---

  startDrag(world) {
    if (!this.visible) return;
    this.track();
    const c = native.cursor();
    this.untie();
    this.corner = false;
    this.goal = null;
    this.goalSize = 0;
    this.done = null;
    this.leaving = false; // поймали на выходе: попрощается, когда отпустят
    this.doubt = 0;
    this.slip = null;
    this.trace = [];
    this.grip = { x: this.pos.x - c.x, y: this.pos.y - c.y };
    this.drive();
    this.setMode('drag');
    this.send('grab', { x: -this.grip.x / this.size, y: this.grip.y / this.size });
    world.wake();
  }

  endDrag(world) {
    if (this.mode !== 'drag') return;
    this.track();
    const v = throwSpeed(this.trace, clock());
    this.path = stay(this.pos.x, this.pos.y);
    this.grip = null;
    this.settleOn(world.screenAt(this.pos.x, this.pos.y - 1));
    this.keep = world.focus ? world.focus.hwnd : 0; // посадили сюда нарочно
    this.fly(world, v.vx, v.vy);
    world.wake();
  }

  greet(now, act = 'wave', sec = 3) {
    if (this.mode === 'rest' && this.act !== 'pulled' && this.act !== 'flop') this.rest(now, act, sec);
  }

  /** Сказать то, что важно заметить: на это время становимся видимыми, даже если стоим над текстом. */
  tell(text, ms) {
    if (!this.visible || this.mode === 'slip') { this.pending = { text, ms, at: Date.now() }; return; } // скажет, как только появится
    this.loudUntil = Date.now() + ms;
    if (this.mode !== 'slip') this.fadeTo(1, 160);
    this.send('say', { text, ms });
  }

  /** Человек отошёл от компьютера: персонаж засыпает и просыпается, когда тот вернётся. */
  doze(on) {
    if (on === this.snooze) return;
    this.snooze = on;
    this.after = null;
    if (this.mode === 'rest' && this.act !== 'pulled' && this.act !== 'flop') this.rest(Date.now(), on ? 'sleep' : 'wave', on ? 60 : 2.5);
  }
}

module.exports = { Pet };
