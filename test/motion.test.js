'use strict';
const test = require('node:test');
const assert = require('node:assert');
const P = require('../src/main/path');
const F = require('../src/main/flight');

const smooth = (path, limit) => { // без скачков: соседние кадры не дальше limit
  let a = P.at(path, path[0].t);
  for (let t = path[0].t; t <= P.endOf(path) + 50; t += 5) {
    const b = P.at(path, t);
    assert.ok(Math.hypot(b.x - a.x, b.y - a.y) <= limit, `скачок ${Math.hypot(b.x - a.x, b.y - a.y)} на ${t}`);
    a = b;
  }
};

test('прогулка: без скачков и точно в цель, даже короткая', () => {
  for (const d of [3, 20, 400, -700]) {
    const p = P.walk({ x: 100, y: 500 }, { x: 100 + d, y: 503 }, 160, 1000);
    smooth(p, 1.2);
    const e = P.at(p, P.endOf(p) + 10);
    assert.deepEqual([e.x, e.y, e.vx], [100 + d, 503, 0]);
    const almost = P.at(p, P.endOf(p) - 0.01);
    assert.ok(Math.abs(almost.x - e.x) < 0.1 && Math.abs(almost.vx) < 1);
  }
});

test('прыжок: дуга проходит выше обеих точек и заканчивается в цели', () => {
  const p = P.hop({ x: 0, y: 900 }, { x: 300, y: 600 }, 60, 0.6, 0);
  smooth(p, 14);
  let top = Infinity;
  for (let t = 0; t < 800; t++) top = Math.min(top, P.at(p, t).y);
  assert.ok(Math.abs(top - 540) < 2, `вершина ${top}`);
  const e = P.at(p, P.endOf(p) - 0.01);
  assert.ok(Math.hypot(e.x - 300, e.y - 600) < 0.5);
});

const room = () => ({ left: 0, right: 2560, top: 0, bottom: 1392, openLeft: false, openRight: true });
const floor = () => ({ y: 1392, hwnd: 0, free: true });
const base = { x: 1000, y: 700, w: 150, h: 190, scale: 1, t: 0, room, floor };

test('бросок вправо летит вправо, влево влево, и садится на пол', () => {
  const right = F.plan({ ...base, vx: 1200, vy: -600 });
  const left = F.plan({ ...base, vx: -900, vy: 0 });
  assert.ok(right.land.x > 1300, `x=${right.land.x}`);
  assert.ok(left.land.x < 750, `x=${left.land.x}`);
  for (const f of [right, left]) {
    assert.equal(f.land.y, 1392);
    smooth(f.path, 30);
    assert.equal(P.at(f.path, f.end + 1).y, 1392);
    assert.ok(f.hits.some((h) => h.kind === 'floor'));
  }
});

test('от края экрана отскакивает, а на соседний монитор пролетает', () => {
  const left = F.plan({ ...base, x: 300, vx: -2500, vy: -500 });
  assert.ok(left.hits.some((h) => h.kind === 'wall'));
  assert.ok(left.land.x >= 75);
  const right = F.plan({ ...base, x: 2300, vx: 2000, vy: -500 });
  assert.ok(!right.hits.some((h) => h.kind === 'wall'));
  assert.ok(right.land.x > 2560);
});

test('просто отпустили: падает ровно вниз и никуда не скользит', () => {
  const f = F.plan({ ...base, vx: 0, vy: 0 });
  assert.equal(f.land.x, 1000);
  assert.ok(f.end > 500 && f.end < 1600, `время ${f.end}`);
});

test('скорость руки: движение даёт скорость, а остановка перед отпусканием обнуляет', () => {
  const move = Array.from({ length: 20 }, (_, i) => ({ t: i * 8, x: i * 8, y: -i * 4 }));
  const v = F.throwSpeed(move, 160);
  assert.ok(Math.abs(v.vx - 1000) < 1 && Math.abs(v.vy + 500) < 1);
  assert.deepEqual(F.throwSpeed(move, 400), { vx: 0, vy: 0 });
});

/** Самая большая потеря скорости не при ударе, а просто так: на стыке отрезков или в самом конце. */
function lost(f) {
  let worst = 0;
  for (const s of f.path.slice(1)) {
    if (f.hits.some((h) => Math.abs(h.t - s.t) < 6)) continue;
    const before = P.at(f.path, s.t - 0.01);
    const after = P.at(f.path, s.t + 0.01);
    worst = Math.max(worst, Math.hypot(before.vx - after.vx, before.vy - after.vy));
  }
  return worst;
}

test('бросок заканчивается, только когда персонаж остановился сам, как бы сильно ни бросили', () => {
  for (const [vx, vy] of [[4000, -800], [-3500, 300], [1500, 0], [600, -1200], [-250, 0], [0, 3000], [3000, -3000]]) {
    const f = F.plan({ ...base, vx, vy, room: () => ({ ...room(), openRight: false }) });
    assert.ok(lost(f) < 20, `${vx},${vy}: пропало ${lost(f)}`);
    const last = P.at(f.path, f.end - 0.5);
    assert.ok(Math.abs(last.vx) < 20, `${vx},${vy}: перед остановкой ещё ${last.vx}`);
    assert.ok(Math.abs(last.vy) <= 500, 'в воздухе не замирает');
    assert.ok(f.path.length <= F.SEGMENTS && f.end < 12000, `${f.path.length} отрезков, ${f.end} мс`);
    assert.ok(f.land.x >= 75 && f.land.x <= 2485 && f.land.y === 1392);
  }
});

test('занятое место внизу полёт не обрывает: доезжает по инерции', () => {
  const busy = F.plan({ ...base, vx: 1800, vy: 0, floor: () => ({ y: 1392, hwnd: 0, free: false }) });
  const free = F.plan({ ...base, vx: 1800, vy: 0 });
  assert.equal(busy.land.x, free.land.x);
  assert.ok(!busy.land.free);
});

test('доехал до края уступа: падает с него, не теряя скорости', () => {
  const f = F.plan({ ...base, x: 700, y: 600, vx: 1500, vy: 0, floor: (x) => ({ y: x < 1000 ? 600 : 1392, hwnd: x < 1000 ? 5 : 0, free: true }) });
  assert.equal(f.land.y, 1392);
  assert.ok(f.land.x > 1200, `${f.land.x}`);
  assert.ok(lost(f) < 20, `${lost(f)}`);
});

test('много мелких уступов: отрезков пути всё равно хватает', () => {
  const f = F.plan({ ...base, x: 100, y: 100, vx: 3000, vy: 0, floor: (x) => ({ y: 150 + 12 * Math.floor(x / 25), hwnd: 0, free: true }) });
  assert.ok(f.path.length <= F.SEGMENTS, `${f.path.length}`);
});
