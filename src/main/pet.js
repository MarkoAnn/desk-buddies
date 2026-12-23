'use strict';
// Поведение персонажа: где стоять, куда идти, как не мешать. Само движение и окошко живут в body.js.
const { Body } = require('./body');
const native = require('./native');
const space = require('./space');
const { clock, stay, walk, hop, endOf } = require('./path');
const { plan, throwSpeed, GRAVITY } = require('./flight');
const { solids, touches, under, around, topBelow } = require('./solid');

const STEPS = [1, 0.8, 0.63, 0.5];
const AIM = 250; // мс: курсор навели и задержали на столько, значит, хотят взять
const PATIENCE = 3000; // мс: столько терпит курсор на себе, а потом не спеша отходит
const REST = 60000; // мс: столько хотя бы посидит, прежде чем пересесть просто для разнообразия
const DWELL = 6000; // мс: только что сел, за человеком в другое окно пока не бежит
const TINY = 56; // меньше этого роста персонажа уже не разглядеть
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
    this.overSince = 0; // с какого момента курсор на персонаже
    this.nearSince = 0; // и с какого рядом с ним
    this.apart = false; // курсор был в стороне: значит, если окажется на персонаже, то его навели нарочно
    this.expected = false; // навели и ждут: сейчас возьмут
    this.passAt = 0; // над персонажем крутили колёсико: пока курсор не сдвинется, мышку не ловим
    this.keep = null; // рабочее окно (0: рабочий стол), при котором персонажа бросили мышкой: пока оно впереди, живём там, где упали
    this.nest = null; // где упали
    this.banned = []; // откуда унесли мышкой: туда нельзя, пока то окно не откроют заново
    this.heading = 0; // какое окно было рабочим, когда вышли в дорогу
    this.bothered = 0; // с какого момента на нас стоит курсор
    this.tempo = 1; // быстрота в дороге: меньше 1, если отходим не спеша
    this.hurry = false; // догоняем человека, который перешёл в другое окно
    this.seek = false; // пора искать место в рабочем окне, даже если уже стоим в нём
    this.seekFor = 0; // в каком окне искали последний раз
    this.seekAt = 0; // когда можно поискать снова
  }

  /** own: скорость, при которой ступни не скользят (ростов в секунду), 0 у безногих. Коротконогие семенят быстрее. */
  setStride(own) {
    this.gait = own ? Math.max(1, Math.min(1.7, 0.55 / own)) : 1;
    this.stride = own ? Math.min(1.1, own * this.gait) : 0.6;
  }

  sizes(scale) { return STEPS.map((k) => Math.max(Math.round(TINY * scale), Math.round(this.userSize * scale * k))); }
  halfSize(scale) { return Math.max(TINY * scale, (this.userSize * scale) / 2); }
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
  findSpot(world, from, fresh = false, more = {}) {
    const inside = world.focus && this.spotIn(world, world.focus.hwnd, from, fresh, more);
    if (inside) return inside;
    const near = world.activeScreen();
    let best = null;
    let bestRank = -Infinity;
    for (const screen of world.openScreens()) {
      const here = Boolean(from) && screen === this.home;
      const spot = space.chooseSpot(screen.grid, { ...this.wish(world, screen, here ? from : null, fresh), ...more });
      const step = spot.size / (this.userSize * screen.scale);
      const rank = spot.score + step * 45 + (spot.crowded ? -100 : 0) + (screen === near ? 80 : 0) + (here && !fresh ? 20 : 0);
      if (rank > bestRank) { bestRank = rank; best = { ...spot, screen }; }
    }
    return best;
  }

  /** Лучшее место внутри одного окна или null, если свободного там нет. */
  spotIn(world, hwnd, from, fresh = false, more = {}) {
    let best = null;
    let bestRank = -Infinity;
    for (const screen of world.openScreens()) {
      const spot = space.chooseSpot(screen.grid, { ...this.wish(world, screen, from && screen === this.home ? from : null, fresh), ...more, only: hwnd });
      if (!spot) continue;
      const rank = spot.score + (spot.size / (this.userSize * screen.scale)) * 45;
      if (rank > bestRank) { bestRank = rank; best = { ...spot, screen }; }
    }
    return best;
  }

  /** Место, где содержимое не движется, или null. Сначала в рабочем окне, потом где угодно. */
  calmSpot(world, patient = false) {
    const good = (spot) => (spot && !spot.crowded ? spot : null);
    const look = (steady) => (this.kept(world) ? this.nearSpot(world, { steady }) : world.focus ? this.spotIn(world, world.focus.hwnd, this.pos, false, { steady }) : this.findSpot(world, this.pos, false, { steady }));
    const best = good(look('wide'));
    if (best || patient) return best; // patient: на худшее пока не согласны, через мгновение будет видно лучше
    return good(look(true)) || (this.kept(world) ? null : good(this.findSpot(world, this.pos, false, { steady: true })));
  }

  /** Движется ли содержимое под нами. */
  stirred(world) {
    const g = world.gridFor(this);
    if (!g) return { now: 0, past: 0 };
    const s = space.stir(g, this.pos.x, this.pos.y, this.width, this.size);
    return { now: world.now - g.at < 2000 ? s.now : 0, past: s.past };
  }

  wish(world, screen, from, fresh) {
    const other = this.other(world);
    const taken = other ? [other.box()] : [];
    if (fresh) taken.push(this.box());
    return { sizes: this.sizes(screen.scale), ratio: this.ratio, from, cursor: world.cursor, taken, avoid: [this.pos, ...this.recent], banned: this.bans(world), friend: other && !other.corner ? other.box() : null };
  }

  // --- Посадили мышкой: слушаемся ---

  /** Человек открыл это окно (заново): прежние запреты в нём забываем и снова ходим за человеком. */
  opened(hwnd) {
    this.keep = null;
    this.banned = this.banned.filter((b) => b.hwnd !== hwnd);
  }

  kept(world) { return this.keep !== null && this.keep === (world.focus ? world.focus.hwnd : 0); }

  /** Круги, куда сейчас нельзя. Места в окнах помним относительно окна: его могли сдвинуть. */
  bans(world) {
    const out = [];
    for (const b of this.banned) {
      const w = b.hwnd ? world.windows.find((v) => v.hwnd === b.hwnd) : { left: 0, top: 0 };
      if (w && (b.hwnd || Date.now() - b.at < 600000)) out.push({ x: w.left + b.x, y: w.top + b.y, r: b.r });
    }
    return out;
  }

  /** Ближайшее свободное место к тому, где упали. */
  nearSpot(world, more = {}) {
    const screen = this.home;
    if (!screen.grid || screen.fullscreen) return null;
    const spot = space.chooseSpot(screen.grid, { ...this.wish(world, screen, null, false), avoid: [], close: this.nest || this.pos, ...more });
    return !spot || spot.crowded ? null : { ...spot, screen };
  }

  /** Куда пересесть, если здесь стало нельзя. */
  refuge(world) {
    const near = this.kept(world) ? this.nearSpot(world) : null;
    if (!near) this.keep = null;
    return near || this.findSpot(world, this.pos);
  }

  // --- Курсор ---

  /**
   * Навели курсор и задержали: персонажа хотят взять. Тогда он хорошо виден, ловит мышку и не уходит, даже если стоит на тексте или видео.
   * Не считается, если курсор здесь уже был, когда персонаж пришёл или сменилось окно: тогда человек занят своим делом.
   */
  reach(world) {
    const { cursor: c, now } = world;
    if (Math.hypot(c.x - this.pos.x, c.y - (this.pos.y - this.size / 2)) >= this.size) this.nearSince = 0; else if (!this.nearSince) this.nearSince = now;
    if (this.mode !== 'rest' || this.leaving) { this.overSince = 0; this.apart = false; this.expected = false; return; }
    const over = this.hover || (Math.abs(c.x - this.pos.x) < this.width * 0.5 && c.y > this.pos.y - this.size * 1.05 && c.y < this.pos.y + 4);
    if (!over) { this.overSince = 0; this.apart = true; this.expected = false; return; }
    if (!this.overSince) this.overSince = now;
    if (this.doubt > this.overSince || now - this.overSince > PATIENCE + 1000) this.apart = false;
    if (!this.apart) { this.expected = false; return; }
    if (!this.expected && now - this.overSince >= AIM && now - world.cursorAt >= 100) this.expected = true;
    if (this.expected) this.loudUntil = Math.max(this.loudUntil, now + 500);
  }

  /** Крутят колёсико: листают то, что под персонажем. Пропускаем мышку насквозь и не держимся за место. */
  letPass(world) {
    this.passAt = Date.now();
    this.apart = false;
    this.expected = false;
    this.loudUntil = 0;
    this.setHover(false);
    world.requestScan(0);
  }

  /** Курсор стоит на персонаже уже несколько секунд: значит, он загораживает. */
  shy(world) {
    const { cursor: c, now } = world;
    const near = Math.abs(c.x - this.pos.x) < this.width * 0.75 && c.y > this.pos.y - this.size * 1.15 && c.y < this.pos.y + this.size * 0.2;
    if (!near || this.mode !== 'rest' || world.menu || this.leaving || this.act === 'pulled' || this.act === 'flop') { this.bothered = 0; return; }
    if (!this.bothered) { this.bothered = now; return; }
    if (now - this.bothered < PATIENCE) return;
    this.bothered = 0;
    this.stepAside(world);
  }

  /** Не спеша отойти от курсора: пешком в сторону, а если некуда, то на ближайшее место подальше от него. */
  stepAside(world) {
    const g = world.gridFor(this);
    if (!g) return;
    const { cursor: c } = world;
    const other = this.other(world);
    const { hwnd = 0 } = this.attach || {};
    const side = Math.sign(this.pos.x - c.x) || -this.dir;
    const range = this.crowded ? { min: this.pos.x, max: this.pos.x } : space.walkRange(g, this.pos.x, this.pos.y, this.width, this.size);
    const x = Math.max(range.min, Math.min(range.max, c.x + side * this.size * rand(1.7, 2.4)));
    const bans = this.bans(world);
    const free = !(other && space.overlaps(x, this.pos.y, this.width, this.size, other.box(), 4)) && !bans.some((b) => Math.hypot(x - b.x, this.pos.y - b.y) < b.r);
    let spot = null;
    if (free && Math.abs(x - c.x) > this.size * 1.2) spot = { x, y: this.pos.y, size: this.size, hwnd, crowded: false };
    else {
      const f = world.focus;
      const away = { x: c.x, y: c.y + this.size * 0.5, r: this.size * 1.5 };
      const more = { close: this.pos, banned: [...bans, away] };
      if (this.corner && world.explorer) spot = this.nearSpot(world, { ...more, sizes: [this.size], only: world.explorer.hwnd });
      else spot = this.nearSpot(world, { ...more, only: f && this.under === f.hwnd ? f.hwnd : 0 });
    }
    if (!spot) return;
    this.go(world, spot, this.corner ? this.onSeat(world, spot) : () => { this.settle(spot, world); this.nest = { ...this.pos }; }, 0.5);
  }

  // --- Идём за человеком ---

  /** Пока шли, человек перешёл в другое окно, а мы идём не туда. */
  astray(world) {
    const f = world.focus;
    if (!f || !this.goal || this.leaving || this.snooze || this.keep !== null || this.heading === f.hwnd) return false;
    if (world.windowAt(this.goal.x, this.goal.y - (this.goalSize || this.size) / 2) !== f.hwnd) return true;
    this.heading = f.hwnd;
    return false;
  }

  /** Новая цель для того, кто уже в дороге: { spot, done } или null, если окна ещё не видно. */
  aim(world) {
    if (!world.focusSeen()) return null;
    const seat = Boolean(world.explorer) && world.explorer.hwnd === world.focus.hwnd;
    const spot = seat ? this.findSeat(world) : this.findSpot(world, null);
    if (!spot) return null;
    this.corner = seat;
    return { spot, done: seat ? this.onSeat(world, spot) : () => this.settle(spot, world) };
  }

  /**
   * Тянется в окно, где человек сейчас работает. Зовём после свежего снимка. true, если пошёл.
   * Не идёт, если его только что посадили куда-то мышкой: тогда ждёт, пока человек не перейдёт в другое окно.
   */
  seekFocus(world) {
    const f = world.focus;
    const { now } = world;
    if (!f || world.explorer || this.kept(world) || this.snooze || this.leaving || now < this.loudUntil || ['wave', 'dance'].includes(this.act)) return false;
    if (!world.focusSeen()) { world.requestScan(200); return false; }
    if (!this.seek && this.under === f.hwnd) {
      // Окно сменилось, а мы случайно и в нём стоим на свободном. Обычно всё равно пересаживаемся, чтобы не торчать
      // на одном месте, но не чаще раза в REST: если окна переключают часто, беготня мешала бы.
      // Исключение: в новом окне это место посередине, на самом виду. Тогда отходим к краю, не дожидаясь.
      const g = world.gridFor(this);
      const inWay = Boolean(g) && space.centre(g, this.pos.x, this.pos.y, this.size) > 0.35;
      if (this.seated.focus === f.hwnd || now - this.seated.at < (inWay ? DWELL : REST)) return false;
      this.seated.focus = f.hwnd;
      if (!inWay && Math.random() > 0.5) return false;
      const other = this.spotIn(world, f.hwnd, null, true);
      if (!other || Math.hypot(other.x - this.pos.x, other.y - this.pos.y) < this.size * 1.5) return false; // выбирать не из чего
      this.go(world, other, () => this.settle(other, world));
      return true;
    }
    if (!this.seek && now - this.seated.at < DWELL) return false; // окна часто переключают: не мельтешим
    if (this.seekFor === f.hwnd && now < this.seekAt) return false;
    this.seekFor = f.hwnd;
    this.seekAt = now + 5000; // места там нет: попробуем позже, вдруг освободится
    let spot = this.spotIn(world, f.hwnd, this.pos, false, { steady: 'wide' }) || this.spotIn(world, f.hwnd, this.pos, false, { steady: true });
    if (!spot) {
      spot = this.spotIn(world, f.hwnd, this.pos);
      if (spot) { // свободно только там, где всё время листают: лучше постоять рядом с окном
        if (!this.seek && this.home === world.activeScreen()) return false;
        const near = this.findSpot(world, this.pos, false, { steady: true });
        if (near && !near.crowded && near.screen === world.activeScreen()) spot = near;
      }
    }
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
    this.airSince = 0;
    this.recent = [{ ...this.pos }, ...this.recent].slice(0, 6);
    this.seated = { at: world.now, focus: world.focus ? world.focus.hwnd : 0 };
    this.badSince = 0;
    this.doubt = 0;
    this.crowded = Boolean(spot.crowded);
    this.moveAfter = world.now + rand(240000, 480000);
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
    const spot = this.refuge(world);
    if (spot) this.go(world, spot, () => this.settle(spot, world));
  }

  /** Пересесть для разнообразия, но из рабочего окна не уходить. asked: попросил человек, тогда можно и рядом с окном. */
  stroll(world, asked = false) {
    if (this.mode === 'drag' || this.mode === 'fly' || !this.visible) return;
    if (this.kept(world) && !asked) {
      // Посадили мышкой: значит, здесь и нравится. Разве что рядом есть место, где можно стать побольше.
      const roomy = this.size < this.userSize * this.home.scale * 0.95 && this.nearSpot(world);
      if (roomy && roomy.size > this.size * 1.1 && Math.hypot(roomy.x - this.pos.x, roomy.y - this.pos.y) < this.size * 6) this.go(world, roomy, () => this.settle(roomy, world));
      return;
    }
    this.keep = null;
    const f = world.focus;
    let spot = f ? this.spotIn(world, f.hwnd, this.pos, true) : this.findSpot(world, this.pos, true);
    if (!spot && asked) { spot = this.findSpot(world, this.pos, true); this.keep = f.hwnd; this.nest = spot; }
    if (spot && !spot.crowded) this.go(world, spot, () => this.settle(spot, world));
  }

  // --- Дорога ---

  /**
   * Идёт на новое место так, чтобы не мешать: пешком, если дорога свободна; прыжком, если недалеко и по пути почти пусто;
   * иначе тихо уходит здесь и появляется там. spot = null: просто уйти. tempo меньше 1: не спеша.
   */
  go(world, spot, done, tempo = 1, hurry = false) {
    this.done = done;
    this.tempo = tempo;
    this.heading = world.focus ? world.focus.hwnd : 0;
    this.hurry = hurry || (tempo === 1 && Boolean(world.focus) && world.now - world.focus.since < 4000);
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
      this.pace = this.gait * tempo;
      this.setPath(walk(this.pos, spot, this.stride * this.size * tempo));
      this.setMode('walk');
      return;
    }
    // На другой монитор не прыгаем: они бывают разной высоты, и по дороге он пропадал бы из виду.
    if (tempo === 1 && dist < NEAR * this.size && world.screenAt(spot.x, spot.y - 1) === this.home && this.arcCover(world, spot) < 0.3) { this.jump(world, spot, dist); return; }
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
      if (x === null || Math.abs(x - p.x) > size * (this.hurry ? 0.8 : 2.6)) continue;
      if (side < 0 ? r.min - w / 2 - x < 24 : x - r.max - w / 2 < 24) return { x: x + side * w * 0.75, side, edge: true };
    }
    const room = prefer < 0 ? p.x - r.min : r.max - p.x;
    return { x: p.x + prefer * Math.min(size * 0.6, room), side: prefer, edge: false };
  }

  /** Во сколько раз быстрее обычного шага уходим и приходим. */
  get rush() { return this.tempo < 1 ? 0.75 : this.hurry ? 1.6 : 1.3; }

  leave(world, spot) {
    const prefer = spot && Math.abs(spot.x - this.pos.x) > 8 ? Math.sign(spot.x - this.pos.x) : this.dir;
    const d = this.door(world, this.pos, this.size, this.home, prefer);
    const dist = Math.abs(d.x - this.pos.x);
    if (dist > 4) this.dir = d.side;
    this.pace = this.gait * this.rush;
    const route = dist > 4 ? walk(this.pos, { x: d.x, y: this.pos.y }, this.stride * this.size * this.rush) : stay(this.pos.x, this.pos.y);
    this.setPath(route);
    this.setMode('slip', dist > 4 ? 'walk' : this.act);
    const t = clock();
    const melt = this.hurry ? 260 : 320 / Math.min(1, this.tempo);
    const ms = Math.max(melt, endOf(route) - t);
    this.slip = { spot, meltAt: d.edge ? t + ms * 0.6 : t, melt: d.edge ? ms * 0.4 : melt, end: t + ms + 50 };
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
    this.pace = this.gait * this.rush;
    if (dist > 4) this.setPath(walk(this.pos, spot, this.stride * spot.size * this.rush));
    this.setMode('slip', dist > 4 ? 'walk' : 'idle');
    this.slip = null;
    this.doubt = 0;
    this.crowded = Boolean(spot.crowded);
    this.fadeTo(this.seen(world, spot.x, spot.y), from.edge ? 160 : this.hurry ? 280 : 380);
  }

  finish(world) {
    const { done } = this;
    this.done = null;
    this.size = this.goalSize || this.size;
    this.rest(world.now);
    if (done) done();
  }

  // --- Полёт и падение ---

  /** Летит с заданной скоростью, отскакивает и скользит, пока сам не остановится. */
  fly(world, vx, vy) {
    this.untie();
    this.grip = null;
    this.goal = null;
    this.corner = false;
    const w = this.width;
    const h = this.size;
    const blocks = (x, y) => { const { grid } = world.screenAt(x, y - 1); return grid ? solids(grid) : null; };
    const flight = plan({
      x: this.pos.x, y: this.pos.y, vx, vy, w, h, scale: this.home.scale, t: clock(),
      room: (x, y) => {
        const s = world.screenAt(x, y - 1);
        return { ...s.rect, openLeft: this.edge(world, s, y, -1) === null, openRight: this.edge(world, s, y, 1) === null };
      },
      floor: (x, y) => {
        const s = world.screenAt(x, y - 1);
        const f = s.grid && space.landing(s.grid, x, y, w, h);
        return f ? { y: f.y, hwnd: f.hwnd, free: true } : { y: s.work.bottom, hwnd: 0, free: false };
      },
      solid: (l, top, r, b, skip) => { const s = blocks((l + r) / 2, b); return Boolean(s) && touches(s, l, top, r, b, skip); },
      under: (l, top, r, b) => { const s = blocks((l + r) / 2, b); return s ? under(s, l, top, r, b) : new Set(); },
      around: (l, top, r, b, ...least) => { const s = blocks((l + r) / 2, b); return s && around(s, l, top, r, b, ...least); },
      top: (l, r, y, skip) => { const s = blocks((l + r) / 2, y); return s && topBelow(s, l, r, y, skip); },
    });
    this.flight = flight;
    this.hard = false;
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
      if (hit.kind !== 'floor' || this.hard) continue;
      // Шлёпнулся: дальше отскакивает и скользит уже лёжа. На ноги встанет, только когда остановится.
      const fell = (hit.vy * hit.vy) / (2 * GRAVITY * this.home.scale);
      if (fell <= this.size * 1.6 && Math.abs(hit.vx) <= 200 * this.home.scale) continue; // мягко поставили
      this.hard = true;
      this.act = 'flop';
      if (Math.random() < 0.5) this.say(pick(['ой!', 'уф', 'бух!']), 1100);
      this.sync();
    }
    if (t < f.end) return;
    this.flight = null;
    const { land } = f;
    this.goal = null;
    this.settle({ hwnd: land.hwnd, crowded: !land.free }, world);
    if (this.keep !== null) this.nest = { ...this.pos };
    this.rest(world.now, this.hard ? 'flop' : 'idle', this.hard ? 1.15 : 1.5);
    if (!land.free) { this.crowded = false; this.badSince = world.now; world.requestScan(200); }
    // Только что бросили: не бледнеет, пока лежит и пока не отошёл, чтобы его можно было сразу взять снова.
    this.loudUntil = Math.max(this.loudUntil, world.now + (this.hard ? 1150 : 0) + 2200);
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
    this.shy(world);
    this.reach(world);
    this.veil(world);
    this.lookAround(world);
  }

  slipping(world, t) {
    const s = this.slip;
    if (!s) { if (this.arrived(t)) this.finish(world); return; }
    if (t >= s.meltAt) this.fadeTo(0, s.melt);
    if (t < s.end) return;
    if (s.spot && this.astray(world)) {
      // Уже скрылись с глаз, а человек тем временем в другом окне: выходим сразу там. Недолго ждём, пока оно покажется.
      const next = this.aim(world);
      if (next) { s.spot = next.spot; this.done = next.done; this.heading = world.focus.hwnd; } else if (t < s.end + 1500) { world.requestScan(100); return; }
    }
    if (s.spot && !s.checked) {
      // Пока уходили, место могли занять: тогда сразу берём другое.
      s.checked = true;
      const g = world.screenAt(s.spot.x, s.spot.y - 1).grid;
      const w = s.spot.size * this.ratio;
      if (!this.corner && !s.spot.crowded && g && (!space.stillFree(g, s.spot.x, s.spot.y, w, s.spot.size) || space.stir(g, s.spot.x, s.spot.y, w, s.spot.size).now > 0.3)) {
        const next = this.calmSpot(world);
        if (next) { s.spot = next; this.done = () => this.settle(next, world); }
      }
    }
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
    // Курсор задержался рядом с персонажем, который стоит на тексте: человек читает или пишет именно здесь. Почти исчезаем.
    const near = this.nearSince && world.now - this.nearSince > 700 && Math.hypot(world.cursor.x - x, world.cursor.y - (y - this.size / 2)) < this.size;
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
      const act = pick(['work', 'work', 'look', 'sit', 'sit', 'eat', 'idle']);
      this.rest(now, act, act === 'sit' ? rand(20, 45) : rand(6, 14));
      return;
    }
    const g = world.gridFor(this);
    if (now > this.moveAfter) { this.moveAfter = now + 60000; this.stroll(world); if (this.mode !== 'rest') return; }
    const roll = Math.random();
    if (roll < 0.1 && g && !this.crowded && !this.doubt) {
      const r = space.walkRange(g, this.pos.x, this.pos.y, this.width, this.size);
      const other = this.other(world);
      const home = this.kept(world) && this.nest;
      const far = home ? this.size : 260; // где посадили, там и топчется
      const mid = home ? this.nest.x : this.pos.x;
      const x = Math.max(r.min, Math.min(r.max, rand(mid - far, mid + far)));
      const blocked = (other && space.overlaps(x, this.pos.y, this.width, this.size, other.box(), 4)) || this.bans(world).some((b) => Math.hypot(x - b.x, this.pos.y - b.y) < b.r);
      const c = world.cursor; // сквозь курсор и под него не ходим
      const poked = c.y > this.pos.y - this.size * 1.15 && c.y < this.pos.y + this.size * 0.2
        && c.x > Math.min(x, this.pos.x) - this.size * 0.9 && c.x < Math.max(x, this.pos.x) + this.size * 0.9;
      if (Math.abs(x - this.pos.x) > 40 && !blocked && !poked && space.stir(g, x, this.pos.y, this.width, this.size).past < 0.4 && space.centre(g, x, this.pos.y, this.size) <= Math.max(0.3, space.centre(g, this.pos.x, this.pos.y, this.size))) {
        this.go(world, { x, y: this.pos.y, size: this.size, hwnd: this.attach ? this.attach.hwnd : 0 }, null);
        return;
      }
    }
    if (Math.random() < 0.25) this.dir *= -1;
    // Спит персонаж, только когда человека долго нет: см. doze().
    if (roll < 0.62) this.rest(now, 'sit', rand(30, 70));
    else if (roll < 0.66) this.rest(now, 'happy', rand(2, 4));
    else if (roll < 0.75) this.rest(now, pick(['look', 'look', 'eat', 'dance']), rand(3, 6));
    else this.rest(now, 'idle', rand(10, 25));
  }

  /** Пришла свежая карта экрана: проверяем, не мешаем ли и есть ли пол под ногами. */
  afterScan(world) {
    const g = world.gridFor(this);
    if ((this.mode === 'walk' || (this.mode === 'slip' && !this.slip)) && this.astray(world)) {
      const next = this.aim(world);
      if (next) this.go(world, next.spot, next.done); else world.requestScan(100);
      return;
    }
    if (this.mode === 'drag' && g) solids(g); // держат: заранее узнаём, обо что он ударится
    if (this.mode !== 'rest' || !g) return;
    if (this.act === 'pulled' || this.act === 'flop') { world.requestScan(400); return; }
    if (this.doubt && world.scanAt < this.doubt + 40) { world.requestScan(60); return; } // снимок сделан раньше, чем сменилось окно
    if (this.expected) { world.requestScan(300); return; } // его вот-вот возьмут
    if (this.corner) { this.checkSeat(world, g); return; }
    if (this.crowded) {
      if (!world.focusSeen()) { world.requestScan(170); return; }
      const spot = this.calmSpot(world) || this.refuge(world);
      if (spot && !spot.crowded) this.go(world, spot, () => this.settle(spot, world)); else this.doubt = 0;
      return;
    }
    const out = this.outside();
    const stir = this.stirred(world);
    if (stir.now <= 0.15) this.stirSince = 0; else if (!this.stirSince) this.stirSince = world.now; // с какого времени под нами листают
    if (out || !space.stillFree(g, this.pos.x, this.pos.y, this.width, this.size)) {
      const { now } = world;
      if (!this.badSince) this.badSince = now;
      // Под нами листают: уходим немедленно. После переключения окна немного ждём, вдруг окна просто перебирают,
      // а если только что сели, то подольше: бегать за каждым переключением хуже, чем побыть бледным.
      const moving = !out && stir.now > 0.15;
      const wait = out || moving ? 0 : this.doubt ? (now - this.seated.at < 15000 ? 3000 : 600) : 900;
      if (now - this.badSince < wait) { world.requestScan(170); return; }
      if (!out && !world.focusSeen()) { world.requestScan(170); return; } // новое окно ещё не показалось: пока просто бледный
      const calm = this.calmSpot(world, moving && now - this.stirSince < 1200);
      if (!calm && moving && now - this.stirSince < 1200) { world.requestScan(200); return; } // движется всё сразу: чуть подождём
      if (!calm && moving && now - this.seated.at < 10000) { world.requestScan(800); return; } // спокойного места нет нигде (видео на весь экран): не скачем без толку
      if (calm && moving) this.flee(world, calm);
      else {
        this.badSince = 0;
        this.doubt = 0;
        if (calm) this.go(world, calm, () => this.settle(calm, world)); else this.relocate(world);
      }
      return;
    }
    // Сейчас под нами просвет, но вокруг листают: через мгновение окажемся поверх текста. Уходим заранее.
    if (stir.now > 0.3 && !this.doubt && world.now - this.seated.at > 1500) {
      const calm = this.calmSpot(world, world.now - this.stirSince < 1200);
      if (calm) { this.flee(world, calm); return; }
    }
    this.badSince = 0;
    this.doubt = 0;
    if (this.seekFocus(world)) return;
    const f = space.floorBelow(g, this.pos.x, this.pos.y, this.width * 0.8, this.size * 0.9);
    // Пол исчез. Падаем, только если он не вернулся через пару секунд: в окнах всё время что-то мигает.
    if (f && f.y - this.pos.y > 24) {
      if (!this.airSince) this.airSince = world.now;
      if (world.now - this.airSince >= 1800) { this.airSince = 0; this.fly(world, 0, 0); return; }
      world.requestScan(1850);
    } else this.airSince = 0;
    this.hold(world, space.hwndAt(g, this.pos.x, this.pos.y - this.size / 2));
    this.remember(world);
  }

  /** Прокрутка прогнала: быстро, но плавно уходим на спокойное место. */
  flee(world, spot) {
    this.badSince = 0;
    this.stirSince = 0;
    this.doubt = 0;
    this.go(world, spot, () => this.settle(spot, world), 1, true);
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
  findSeat(world, steady = true) {
    if (!world.explorerSeen()) return null;
    const { hwnd, rect: r, scale, work: m } = world.explorer;
    const half = this.halfSize(scale);
    const other = this.other(world);
    const low = { x: Math.min(r.right, m.right), y: Math.min(r.bottom, m.bottom) };
    let best = null;
    for (const s of world.openScreens()) {
      const spot = space.chooseSpot(s.grid, {
        sizes: [...new Set([half, Math.max(TINY * scale, half * 0.8)])], ratio: this.ratio, only: hwnd, prefer: low, cursor: world.cursor, banned: this.bans(world), steady,
        ...(this.kept(world) ? { close: this.nest || this.pos } : { avoid: this.recent.slice(0, 3) }), taken: other ? [other.box()] : [],
      });
      if (spot && (!best || spot.score > best.score)) best = spot;
    }
    if (best) return best;
    if (steady) return this.findSeat(world, false); // спокойного места нет: хотя бы свободное
    if (this.kept(world)) return null; // бросили сюда мышкой: в угол не побежим, поищем рядом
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
    if (!here && this.kept(world) && world.windowAt(this.pos.x, this.pos.y - this.size / 2) !== hwnd) return; // вынесли из Проводника мышкой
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
    this.go(world, seat, this.onSeat(world, seat));
  }

  /** Что сделать, когда дошли до места в Проводнике. */
  onSeat(world, seat) {
    return () => {
      this.recent = [{ ...this.pos }, ...this.recent].slice(0, 6);
      this.seated = { at: world.now, focus: seat.hwnd };
      if (this.keep !== null) this.nest = { ...this.pos };
      this.crowded = Boolean(seat.crowded);
      this.doubt = 0;
      this.hold(world, seat.hwnd);
    };
  }

  /** Свежий снимок: место в Проводнике ещё свободно? */
  checkSeat(world, g) {
    if (!world.explorer) return;
    if (!world.explorerSeen()) { world.requestScan(150); return; }
    const out = this.outside();
    const moving = !out && this.stirred(world).now > 0.15;
    if (!out && !this.crowded && !(moving && world.now - this.seated.at > 1500) && space.hwndAt(g, this.pos.x, this.pos.y - this.size / 2) === world.explorer.hwnd
      && space.stillFree(g, this.pos.x, this.pos.y, this.width, this.size)) { this.badSince = 0; this.doubt = 0; return; }
    if (!out && !this.crowded && !moving) {
      if (!this.badSince) this.badSince = world.now;
      if (world.now - this.badSince < 500) { world.requestScan(200); return; }
    }
    this.doubt = 0;
    const seat = this.findSeat(world);
    if (seat && moving && Math.hypot(seat.x - this.pos.x, seat.y - this.pos.y) < this.size * 0.5) return; // лучше места нет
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
    const hwnd = world.windowAt(this.pos.x, this.pos.y - this.size / 2);
    const w = world.windows.find((v) => v.hwnd === hwnd) || { left: 0, top: 0 };
    this.taken = ['rest', 'walk'].includes(this.mode) ? { hwnd, x: this.pos.x - w.left, y: this.pos.y - w.top, r: this.size * 1.7, at: Date.now(), was: { ...this.pos } } : null;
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
    world.requestScan(0); // чтобы к броску знать, что сейчас на экране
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
    const { taken } = this;
    this.taken = null;
    if (taken && Math.hypot(this.goal.x - taken.was.x, this.goal.y - taken.was.y) > this.size) this.banned = [taken, ...this.banned].slice(0, 8);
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
