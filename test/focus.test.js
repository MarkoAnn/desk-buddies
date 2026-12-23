'use strict';
// Персонаж живёт в окне, где человек работает, и спит, только когда человека нет.
const test = require('node:test');
const assert = require('node:assert');
const space = require('../src/main/space');
const { World } = require('../src/main/world');
const { Pet } = require('../src/main/pet');

const LEFT = { left: 0, top: 0, right: 1280, bottom: 720 };
const RIGHT = { left: 1280, top: 0, right: 2560, bottom: 720 };

function screen(rect, windows, busy = [], more = {}) {
  const sw = 320; const sh = 180;
  const lum = new Uint8Array(sw * sh).fill(240);
  for (const b of busy) for (let y = b.top / 4; y < b.bottom / 4; y++) for (let x = (b.left - rect.left) / 4; x < (b.right - rect.left) / 4; x++) lum[y * sw + x] = (x + y) % 2 ? 0 : 255;
  const grid = space.buildGrid({ lum, sw, sh, shrink: 4, origin: { x: rect.left, y: rect.top }, windows, work: rect, ...more });
  return { rect, work: rect, scale: 1, grid, fullscreen: false };
}

/** Два монитора, на каждом по окну. Персонаж стоит на правом. */
function scene({ focus = 1, busy = [], at = { x: 2000, y: 700 } } = {}) {
  const windows = [{ hwnd: 1, left: 100, top: 100, right: 900, bottom: 600 }, { hwnd: 2, left: 1400, top: 60, right: 2500, bottom: 700 }];
  const world = Object.assign(Object.create(World.prototype), {
    pets: [], windows, screens: [screen(LEFT, windows, busy), screen(RIGHT, windows)], cursor: { x: 5, y: 5 }, now: 1e6,
    front: focus, focus: focus ? { hwnd: focus, since: 0 } : null, scanAt: 1e6, nextScan: Infinity, explorer: null,
  });
  const went = [];
  const pet = Object.assign(Object.create(Pet.prototype), {
    who: 'me', userSize: 160, ratio: 0.8, size: 160, pos: at, home: world.screenAt(at.x, at.y - 1), mode: 'rest', act: 'idle', alpha: 1,
    places: new Map(), recent: [], seated: { at: 0, focus: 1 }, keep: null, nest: null, banned: [], heading: 0, bothered: 0, tempo: 1, leaving: false, corner: false, crowded: false, attach: null, goal: null, dir: 1, seek: false, seekFor: 0, seekAt: 0, loudUntil: 0, under: world.windowAt(at.x, at.y - 80),
    go(w, spot, done, tempo = 1) { went.push({ ...spot, tempo }); },
  });
  Object.defineProperty(pet, 'visible', { value: true });
  Object.defineProperty(pet, 'width', { value: 128 });
  world.pets.push(pet);
  return { world, pet, went };
}
const within = (s, w) => s.x > w.left && s.x < w.right && s.y > w.top && s.y <= w.bottom;

test('идёт с другого монитора в окно, где работает человек', () => {
  const { world, pet, went } = scene();
  assert.ok(pet.seekFocus(world));
  assert.equal(went[0].hwnd, 1);
  assert.ok(within(went[0], world.windows[0]));
});

test('уже в рабочем окне: никуда не идёт, а для разнообразия пересаживается внутри него', () => {
  const { world, pet, went } = scene({ at: { x: 300, y: 600 } });
  assert.ok(!pet.seekFocus(world));
  for (let i = 0; i < 20; i++) pet.stroll(world);
  assert.equal(went.length, 20);
  for (const s of went) { assert.equal(s.hwnd, 1); assert.ok(!space.overlaps(s.x, s.y, 128, 160, pet.box(), 4), 'место другое'); }
});

test('посадили мышкой: ждёт, пока человек не перейдёт в другое окно', () => {
  const { world, pet, went } = scene();
  pet.keep = 1;
  assert.ok(!pet.seekFocus(world));
  pet.stroll(world);
  assert.equal(went.length, 0);
  for (const hwnd of [2, 1]) { world.front = hwnd; world.lookFocus(); }
  world.scanAt = Date.now() + 5000;
  assert.ok(pet.seekFocus(world));
});

test('в рабочем окне нет места: садится рядом на том же мониторе и не дёргается каждую секунду', () => {
  const { world, pet, went } = scene({ busy: [{ left: 100, top: 100, right: 900, bottom: 600 }] });
  assert.ok(pet.seekFocus(world));
  assert.ok(went[0].x < 1280 && !went[0].crowded);
  pet.home = world.screens[0];
  pet.under = 0;
  world.now += 1000;
  assert.ok(!pet.seekFocus(world));
  world.now += 6000;
  assert.ok(!pet.seekFocus(world), 'уже на нужном мониторе');
});

test('окна листают: ждёт свежего снимка; в Проводник и во сне не вмешивается', () => {
  const { world, pet } = scene();
  world.focus.since = world.scanAt - 100;
  assert.ok(!pet.seekFocus(world));
  assert.ok(world.nextScan < Infinity);
  world.focus.since = 0;
  assert.ok(!pet.seekFocus(Object.assign(Object.create(world), { explorer: {} })));
  pet.snooze = true;
  assert.ok(!pet.seekFocus(world));
});

test('рабочее окно: меню и мелкие окошки не считаются, закрытое забывается', () => {
  const { world } = scene({ focus: 2 });
  world.windows.push({ hwnd: 3, left: 200, top: 200, right: 420, bottom: 330 });
  world.front = 3; world.lookFocus();
  assert.equal(world.focus.hwnd, 2);
  world.front = 999; world.lookFocus();
  assert.equal(world.focus.hwnd, 2);
  world.front = 1; world.lookFocus();
  assert.equal(world.focus.hwnd, 1);
  assert.equal(world.activeScreen(), world.screens[0]);
  world.windows.shift(); world.front = 0; world.lookFocus();
  assert.equal(world.focus, null);
});

test('сам по себе не спит, только когда человека нет', () => {
  const { world, pet } = scene({ at: { x: 300, y: 600 } });
  const acts = new Set();
  Object.assign(pet, { moveAfter: Infinity, rest(now, act) { acts.add(act); } });
  for (let i = 0; i < 3000; i++) pet.next(world);
  assert.ok(!acts.has('sleep'));
  assert.ok(acts.has('sit') && acts.has('happy') && acts.has('idle'));
  pet.snooze = true; acts.clear(); pet.next(world);
  assert.deepEqual([...acts], ['sleep']);
});

test('там, где недавно бежал текст, не садится, а через пару минут уже можно', () => {
  const windows = [{ hwnd: 1, left: 0, top: 0, right: 1280, bottom: 720 }];
  const text = [{ left: 0, top: 320, right: 640, bottom: 720 }];
  const before = screen(LEFT, windows, text).grid;
  const pickAll = (grid) => Array.from({ length: 40 }, () => space.chooseSpot(grid, { sizes: [160], ratio: 0.8, from: { x: 200, y: 720 } }).x);
  assert.ok(pickAll(screen(LEFT, windows, [], { before, age: 3000 }).grid).every((x) => x > 640));
  const gone = screen(LEFT, windows, [], { before, age: 3000 }).grid;
  assert.ok(pickAll(screen(LEFT, windows, [], { before: gone, age: 240000 }).grid).some((x) => x < 640));
  const other = screen(LEFT, [{ ...windows[0], hwnd: 7 }], [], { before, age: 0 }).grid;
  assert.equal(other.heat.reduce((a, b) => a + b, 0), 0, 'другое окно: память не про него');
});

test('в просторном окне держится боков, а не середины, и меняет места', () => {
  const windows = [{ hwnd: 1, left: 0, top: 0, right: 1280, bottom: 720 }];
  const { grid } = screen(LEFT, windows);
  let recent = [];
  const xs = [];
  let same = 0;
  for (let i = 0; i < 200; i++) {
    const s = space.chooseSpot(grid, { sizes: [100, 80], ratio: 0.8, avoid: recent, only: 1 });
    if (recent.length && Math.abs(s.x - recent[0].x) < 60) same++;
    recent = [{ x: s.x, y: s.y }, ...recent].slice(0, 6);
    xs.push(s.x);
  }
  const mid = xs.filter((x) => Math.abs(x - 640) < 200).length;
  assert.ok(mid <= 3, `в средней трети окна: ${mid} из 200`);
  assert.ok(xs.some((x) => x < 320) && xs.some((x) => x > 960), 'бывает с обеих сторон');
  assert.ok(same < 50, `почти там же, где только что: ${same} из 200`);
});

test('место есть и посередине, и сбоку поменьше: сядет сбоку', () => {
  const windows = [{ hwnd: 1, left: 0, top: 0, right: 1280, bottom: 720 }];
  const { grid } = screen(LEFT, windows, [{ left: 0, top: 0, right: 480, bottom: 720 }, { left: 800, top: 0, right: 1280, bottom: 600 }]);
  for (let i = 0; i < 20; i++) {
    const s = space.chooseSpot(grid, { sizes: [160, 100], ratio: 0.8, only: 1 });
    assert.ok(s.x > 800 && s.size === 100, `${s.x}, рост ${s.size}`);
  }
});

test('места мало: остаётся на том же, а не пропадает', () => {
  const windows = [{ hwnd: 1, left: 0, top: 0, right: 200, bottom: 200 }];
  const s = space.chooseSpot(screen(LEFT, windows).grid, { sizes: [160], ratio: 0.8, only: 1, avoid: [{ x: 100, y: 200 }] });
  assert.equal(s.hwnd, 1);
});

test('переключили окно, а под ногами и там свободно: иногда пересаживается, но не чаще раза в минуту', () => {
  let moved = 0;
  for (let i = 0; i < 200; i++) {
    const { world, pet, went } = scene({ at: { x: 300, y: 600 } });
    pet.seated = { at: world.now - 70000, focus: 2 };
    if (pet.seekFocus(world)) { moved++; assert.equal(went[0].hwnd, 1); assert.ok(Math.hypot(went[0].x - 300, went[0].y - 600) >= 240); }
    assert.ok(!pet.seekFocus(world), 'на одно переключение решаем один раз');
    pet.seated = { at: world.now - 40000, focus: 2 };
    assert.ok(!pet.seekFocus(world), 'недавно сел');
  }
  assert.ok(moved > 60 && moved < 140, `пересел ${moved} из 200`);
});

test('курсор стоит на персонаже: через 3 секунды не спеша отходит в сторону, раньше нет', () => {
  const { world, pet, went } = scene({ at: { x: 300, y: 600 } });
  world.cursor = { x: 280, y: 540 };
  pet.shy(world);
  world.now += 2900; pet.shy(world);
  assert.equal(went.length, 0);
  world.now += 200; pet.shy(world);
  assert.equal(went.length, 1);
  assert.ok(went[0].tempo < 1, 'не спеша');
  assert.equal(went[0].y, 600);
  assert.ok(went[0].x - 280 > 190, `от курсора вправо: ${went[0].x}`);
});

test('курсор просто проехал мимо или человек открыл меню: остаётся', () => {
  const { world, pet, went } = scene({ at: { x: 300, y: 600 } });
  for (let i = 0; i < 20; i++) { world.cursor = i % 2 ? { x: 280, y: 540 } : { x: 900, y: 100 }; world.now += 2000; pet.shy(world); }
  world.menu = true; world.cursor = { x: 280, y: 540 };
  for (let i = 0; i < 20; i++) { world.now += 2000; pet.shy(world); }
  assert.equal(went.length, 0);
});

test('прижат курсором к краю: уходит на другое место подальше от курсора, в том же окне', () => {
  const { world, pet, went } = scene({ at: { x: 170, y: 600 } });
  world.cursor = { x: 200, y: 540 };
  pet.stepAside(world);
  assert.equal(went[0].hwnd, 1);
  assert.ok(Math.abs(went[0].x - 200) > 190);
});

test('бросили мышкой: на прежнее место нельзя, пока окно не откроют заново', () => {
  const { world, pet } = scene({ at: { x: 500, y: 600 } });
  pet.keep = 1;
  pet.nest = { x: 500, y: 600 };
  pet.banned = [{ hwnd: 1, x: 400, y: 500, r: 270, at: Date.now() }]; // относительно окна: на экране это 500, 600
  for (let i = 0; i < 40; i++) {
    const near = pet.nearSpot(world);
    assert.ok(Math.hypot(near.x - 500, near.y - 600) >= 270 && Math.hypot(near.x - 500, near.y - 600) < 420, 'рядом, но не там же');
    const any = pet.findSpot(world, null);
    assert.ok(Math.hypot(any.x - 500, any.y - 600) >= 270);
  }
  world.windows[0].left += 1000; world.windows[0].right += 1000;
  assert.equal(pet.bans(world)[0].x, 1500, 'окно сдвинули, и запрет вместе с ним');
  world.front = 2; world.lookFocus();
  assert.equal(pet.keep, null);
  assert.equal(pet.banned.length, 1, 'открыли другое окно: запрет ещё действует');
  world.front = 1; world.lookFocus();
  assert.equal(pet.banned.length, 0);
});

test('упал на занятое: ищет место рядом с падением, а не бежит обратно в рабочее окно', () => {
  const { world, pet } = scene({ at: { x: 2000, y: 400 } });
  pet.keep = 1;
  pet.nest = { x: 2000, y: 400 };
  for (let i = 0; i < 20; i++) { const s = pet.refuge(world); assert.ok(s.x > 1280 && Math.hypot(s.x - 2000, s.y - 400) < 450, `${s.x}, ${s.y}`); }
  assert.equal(pet.keep, 1);
});

test('окно сменилось, пока шёл: понимает, что идёт не туда, и берёт новую цель', () => {
  const { world, pet } = scene();
  Object.assign(pet, { goal: { x: 2000, y: 700 }, goalSize: 160, heading: 2 });
  assert.ok(pet.astray(world));
  assert.equal(pet.aim(world).spot.hwnd, 1);
  world.focus.since = world.scanAt;
  assert.equal(pet.aim(world), null, 'окно ещё не показалось');
  pet.goal = { x: 300, y: 600 };
  assert.ok(!pet.astray(world), 'цель и так в новом окне');
  Object.assign(pet, { goal: { x: 2000, y: 700 }, heading: 2, keep: 1 });
  assert.ok(!pet.astray(world), 'посадили мышкой');
});

test('окна переключают одно за другим: только что севший никуда не бежит', () => {
  const { world, pet, went } = scene();
  pet.seated = { at: world.now - 3000, focus: 2 };
  assert.ok(!pet.seekFocus(world));
  world.now += 4000;
  assert.ok(pet.seekFocus(world));
  assert.equal(went.length, 1);
});

test('больше сидит, чем гуляет', () => {
  const { world, pet, went } = scene({ at: { x: 170, y: 600 } });
  let still = 0;
  Object.assign(pet, { moveAfter: Infinity, rest(now, act, sec) { still += sec; } });
  while (still < 3600) pet.next(world);
  assert.ok(went.length < 40, `прогулок за час: ${went.length}`);
  for (const s of went) assert.ok(s.x < 500, `не к середине: ${s.x}`);
});

test('накрыло другим окном: только что сел, ждёт бледным; сидел давно, уходит быстро', () => {
  for (const [sat, early, late] of [[5000, 2500, 3100], [60000, 500, 700]]) {
    const { world, pet, went } = scene({ at: { x: 300, y: 600 }, busy: [{ left: 100, top: 100, right: 480, bottom: 600 }] });
    const t0 = world.now;
    Object.assign(pet, { doubt: 1, badSince: 0, seated: { at: t0 - sat, focus: 1 } });
    pet.outside = () => false;
    pet.afterScan(world);
    world.now = t0 + early; pet.seated.at = world.now - sat; pet.afterScan(world);
    assert.equal(went.length, 0);
    world.now = t0 + late; pet.seated.at = world.now - sat; pet.afterScan(world);
    assert.equal(went.length, 1);
  }
});

test('в новом окне оказался посередине: отходит к краю, не дожидаясь минуты', () => {
  for (let i = 0; i < 20; i++) {
    const { world, pet, went } = scene({ at: { x: 560, y: 600 } });
    pet.seated = { at: world.now - 7000, focus: 2 };
    assert.ok(pet.seekFocus(world));
    assert.ok(Math.abs(went[0].x - 500) > 200, `${went[0].x}`);
  }
});

// --- Прокрутка ---

const TG = [{ hwnd: 1, left: 0, top: 0, right: 1280, bottom: 720 }];
/** Список слева, шириной 480: строки по 40, между ними просветы по 120. shift: насколько прокрутили. */
const list = (shift) => { const out = []; for (let y = -160 + (shift % 160); y < 720; y += 160) if (y + 40 > 0) out.push({ left: 40, top: Math.max(0, y), right: 440, bottom: Math.min(720, y + 40) }); return out; };
/** Листаем список times раз и возвращаем последнюю карту экрана. */
function scrolled(times, { memory = new Map(), from = 1e6, step = 600, windows = TG, before = null } = {}) {
  let grid = before;
  for (let i = 0; i <= times; i++) grid = screen(LEFT, windows, list(i * 56), { before: grid, age: step, memory, now: from + i * step }).grid;
  return grid;
}

test('листают список: просветы между строками тоже считаются движущимися, а поле справа нет', () => {
  const g = scrolled(4);
  assert.ok(space.stir(g, 240, 160, 80, 100).now > 0.9, 'в просвете списка');
  assert.equal(space.stir(g, 900, 700, 80, 100).now, 0, 'справа');
  for (let i = 0; i < 40; i++) {
    const s = space.chooseSpot(g, { sizes: [100, 80], ratio: 0.8, only: 1, steady: true });
    assert.ok(s.x > 500, `${s.x}`);
  }
});

test('перестали листать, ушли в другое окно и вернулись: где список, ещё помнит, а через время забывает', () => {
  const memory = new Map();
  scrolled(4, { memory });
  const other = [{ hwnd: 9, left: 0, top: 0, right: 1280, bottom: 720 }];
  const away = screen(LEFT, other, [], { memory, now: 1e6 + 5000 }).grid;
  const back = (now) => screen(LEFT, TG, list(0), { before: away, age: 5000, memory, now }).grid;
  assert.equal(space.stir(away, 240, 160, 80, 100).past, 0, 'в другом окне списка нет');
  const soon = space.stir(back(1e6 + 10000), 240, 160, 80, 100);
  assert.ok(soon.now === 0 && soon.past > 0.8, JSON.stringify(soon));
  assert.ok(space.stir(back(1e6 + 900000), 240, 160, 80, 100).past < 0.1);
});

test('открыли другую вкладку: это не прокрутка', () => {
  const memory = new Map();
  const page = (k) => [{ left: 0, top: 0, right: 1280, bottom: 600 }].map((b) => ({ ...b, left: k }));
  const a = screen(LEFT, TG, [], { memory, now: 1e6 }).grid;
  const b = screen(LEFT, TG, page(0), { before: a, memory, now: 1e6 + 2500 }).grid;
  assert.ok(!b.moving);
  const c = screen(LEFT, TG, [], { before: b, memory, now: 1e6 + 3100 }).grid;
  assert.ok(c.moving, 'повторилось сразу же: значит, всё-таки движется');
});

test('под персонажем листают: уходит сразу, даже если только что сел, и не обратно в список', () => {
  for (const shift of [3, 4, 5]) { // и когда он поверх строк, и когда случайно в просвете
    const { world, pet, went } = scene({ at: { x: 300, y: 600 } });
    const windows = world.windows;
    const memory = new Map();
    let grid = null;
    const rows = (k) => { const out = []; for (let y = 108 + (k * 24) % 120; y < 590; y += 120) out.push({ left: 120, top: y, right: 440, bottom: Math.min(596, y + 32) }); return out; };
    for (let i = 0; i <= shift; i++) grid = screen(LEFT, windows, rows(i), { before: grid, age: 600, memory, now: world.now - (shift - i) * 600 }).grid;
    world.screens[0].grid = grid;
    pet.home = world.screens[0];
    pet.seated = { at: world.now - 2000, focus: 1 };
    pet.afterScan(world);
    assert.equal(went.length, 1, `прокрутка ${shift}`);
    assert.ok(went[0].x > 480, `ушёл в ${went[0].x}`);
  }
});

test('рядом ничего не движется: с места не срывается', () => {
  const { world, pet, went } = scene({ at: { x: 700, y: 600 } });
  const memory = new Map();
  let grid = null;
  for (let i = 0; i < 5; i++) grid = screen(LEFT, world.windows, [{ left: 120, top: 120 + i * 24, right: 400, bottom: 200 + i * 24 }], { before: grid, age: 600, memory, now: world.now - (4 - i) * 600 }).grid;
  world.screens[0].grid = grid;
  pet.home = world.screens[0];
  pet.under = 1;
  pet.hold = () => {}; pet.remember = () => {};
  pet.afterScan(world);
  assert.equal(went.length, 0);
});

test('листает или печатает: смотрим на экран чаще, просто ведёт мышкой: нет', () => {
  const native = require('../src/main/native');
  const real = native.lastInput;
  let tick = 1;
  native.lastInput = () => tick;
  try {
    const { world } = scene();
    world.input = { tick: 1, x: 5, y: 5, at: 0 };
    assert.ok(!world.busyHands(), 'ничего не трогали');
    tick = 2; world.cursor = { x: 50, y: 5 };
    assert.ok(!world.busyHands(), 'двинули мышкой');
    tick = 3;
    assert.ok(world.busyHands(), 'курсор стоит, а ввод есть: колёсико или клавиши');
  } finally { native.lastInput = real; }
});

test('страницы открывают одну за другой: место остаётся спокойным, это не прокрутка', () => {
  const memory = new Map();
  let grid = null;
  for (let i = 0; i < 8; i++) grid = screen(LEFT, TG, i % 2 ? [{ left: 640, top: 0, right: 1280, bottom: 720 }] : [], { before: grid, age: 10000, memory, now: 1e6 + i * 10000 }).grid;
  grid = screen(LEFT, TG, [], { before: screen(LEFT, TG, [], { before: grid, age: 100, memory, now: 1e6 + 80000 }).grid, age: 2500, memory, now: 1e6 + 82500 }).grid;
  assert.ok(space.stir(grid, 900, 700, 80, 100).past < 0.5);
});

test('свободно только в списке, который листают: стоит рядом с окном, а не возвращается туда', () => {
  const { world, pet, went } = scene({ at: { x: 1100, y: 700 } });
  const memory = new Map();
  let grid = null;
  for (let i = 0; i < 5; i++) {
    const rows = [{ left: 440, top: 100, right: 900, bottom: 600 }];
    for (let y = 108 + (i * 24) % 120; y < 590; y += 120) rows.push({ left: 120, top: y, right: 440, bottom: Math.min(596, y + 32) });
    grid = screen(LEFT, world.windows, rows, { before: grid, age: 600, memory, now: world.now - (4 - i) * 600 }).grid;
  }
  world.screens[0].grid = grid;
  pet.home = world.screens[0];
  pet.under = 0;
  pet.seated = { at: world.now - 90000, focus: 0 };
  assert.ok(!pet.seekFocus(world));
  assert.equal(went.length, 0);
});

test('просвет посреди списка не годится, даже если сам не двигался', () => {
  const memory = new Map();
  let grid = null;
  // Две бегущие полосы, между ними 200 точек пустоты, а справа большое спокойное поле.
  for (let i = 0; i < 4; i++) {
    const busy = [];
    for (let y = (i * 24) % 96; y < 700; y += 96) busy.push({ left: 40, top: y, right: 160, bottom: y + 32 }, { left: 360, top: y, right: 480, bottom: y + 32 });
    grid = screen(LEFT, TG, busy, { before: grid, age: 600, memory, now: 1e6 + i * 600 }).grid;
  }
  for (let i = 0; i < 30; i++) {
    const s = space.chooseSpot(grid, { sizes: [100], ratio: 0.8, only: 1, steady: 'wide' });
    assert.ok(s.x > 550, `${s.x}`);
  }
});

test('движется всё сразу: не скачет с места на место', () => {
  const { world, pet, went } = scene({ at: { x: 300, y: 600 } });
  world.screens = [world.screens[0]];
  const memory = new Map();
  let grid = null;
  const t0 = world.now;
  for (let i = 0; i < 40; i++) {
    world.now = t0 + i * 600;
    const busy = [];
    for (let y = (i * 24) % 72; y < 720; y += 72) busy.push({ left: 0, top: y, right: 1280, bottom: Math.min(720, y + 36) });
    grid = screen(LEFT, world.windows, busy, { before: grid, age: 600, memory, now: world.now }).grid;
    world.screens[0].grid = grid; world.scanAt = world.now; pet.home = world.screens[0];
    const n = went.length;
    pet.afterScan(world);
    if (went.length > n) pet.seated = { at: world.now, focus: 1 };
  }
  assert.ok(went.length <= 3, `за 24 секунды пересел ${went.length} раз`);
});

test('навели курсор на персонажа, который стоит на тексте: показывается, ждёт и не уходит, а от колёсика сразу пропускает мышку', () => {
  const busy = [{ left: 100, top: 100, right: 900, bottom: 600 }];
  const { world, pet, went } = scene({ busy, at: { x: 500, y: 500 } });
  Object.assign(pet, { alpha: 0.3, hover: false, doubt: 0, badSince: world.now - 5000, setHover() {}, fadeTo(a) { this.alpha = a; } });
  Object.assign(world, { ghost: 0.3, cursorAt: 0, windowMovedAt: 0, asked: [], requestScan(ms) { this.asked.push(ms); }, focusSeen: () => true });
  const step = (ms) => { world.now += ms; pet.reach(world); pet.veil(world); };
  pet.wanted = true; // должен быть на экране: это решает main.js, и наведение мышки этого не меняет
  step(50);
  assert.ok(pet.alpha < 0.5, 'на тексте бледный');
  Object.assign(world, { cursor: { x: 500, y: 430 }, cursorAt: world.now });
  step(100);
  assert.ok(pet.alpha < 0.5, 'курсор только пролетает');
  step(300);
  assert.equal(pet.alpha, 1);
  pet.afterScan(world);
  assert.equal(went.length, 0, 'ждёт, пока возьмут');
  pet.letPass(world);
  step(50);
  assert.ok(pet.alpha < 0.5, 'листают: снова бледный');
  step(500);
  assert.ok(pet.alpha < 0.5, 'пока курсор не уберут, не показывается');
  world.cursor = { x: 1000, y: 100 };
  step(50);
  world.cursor = { x: 500, y: 430 };
  step(10);
  pet.doubt = world.now + 5; // под ним открыли другое окно, а курсор остался на месте
  step(500);
  assert.ok(pet.alpha < 0.5, 'сменилось окно: человек занят своим делом');
  assert.equal(pet.wanted, true, 'не спрятал сам себя');
});
