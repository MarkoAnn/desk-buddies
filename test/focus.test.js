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
  assert.ok(pickAll(screen(LEFT, windows, [], { before, age: 240000 }).grid).some((x) => x < 640));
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
