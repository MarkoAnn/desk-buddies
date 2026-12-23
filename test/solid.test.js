'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const space = require('../src/main/space');
const { solids, touches, under, around, topBelow } = require('../src/main/solid');
const F = require('../src/main/flight');
const P = require('../src/main/path');

const W = 1280;
const H = 720;
const BOX = { left: 0, top: 0, right: W, bottom: H };
/** Экран с белым окном. paint рисует на уменьшенном снимке: (x, y в точках экрана) => яркость или undefined. */
function page(paint, windows = [{ hwnd: 1, ...BOX }]) {
  const sw = W / 4;
  const sh = H / 4;
  const lum = new Uint8Array(sw * sh).fill(250);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) { const v = paint(x * 4, y * 4); if (v !== undefined) lum[y * sw + x] = v; }
  return space.buildGrid({ lum, sw, sh, shrink: 4, origin: { x: 0, y: 0 }, windows, work: BOX });
}
const within = (x, y, l, t, r, b) => x >= l && x < r && y >= t && y < b;
const text = (l, t, r, b) => (x, y) => (within(x, y, l, t, r, b) && (y - t) % 24 < 16 ? ((x * 7 + y * 13) % 11) * 22 : undefined);
const both = (...f) => (x, y) => { for (const p of f) { const v = p(x, y); if (v !== undefined) return v; } return undefined; };

test('абзац, картинка, кнопка и отдельное слово твёрдые, а линии и рамки нет', () => {
  const s = solids(page(both(
    text(80, 80, 480, 300),
    (x, y) => (within(x, y, 700, 80, 1100, 330) ? 60 + ((x + y) % 90) : undefined),
    (x, y) => (within(x, y, 80, 400, 240, 440) ? 90 : undefined),
    (x, y) => (y === 520 ? 40 : undefined),
    text(700, 600, 740, 616),
    (x, y) => (within(x, y, 900, 560, 1200, 700) && !within(x, y, 904, 564, 1196, 696) ? 90 : undefined),
  )));
  assert.ok(touches(s, 200, 150, 260, 200), 'абзац');
  assert.ok(touches(s, 800, 150, 860, 200), 'картинка');
  assert.ok(touches(s, 120, 405, 180, 430), 'однотонная кнопка');
  assert.ok(!touches(s, 540, 80, 640, 300), 'пустое поле между ними');
  assert.ok(!touches(s, 300, 490, 1200, 560), 'линия');
  assert.ok(touches(s, 690, 590, 750, 630), 'одно слово');
  assert.ok(!touches(s, 1000, 550, 1100, 710), 'рамка');
  assert.ok(Math.abs(topBelow(s, 750, 850, 10) - 80) <= 8, `верх картинки ${topBelow(s, 750, 850, 10)}`);
});

test('большое светлое пятно внутри видео тоже твёрдое, а поле между разными блоками пустое', () => {
  const s = solids(page((x, y) => (within(x, y, 100, 60, 900, 560) && !within(x, y, 400, 200, 640, 420) ? 60 + ((x + y) % 90) : undefined)));
  assert.ok(touches(s, 500, 280, 540, 330));
  const ring = solids(page(both(text(100, 60, 600, 160), text(100, 440, 600, 560), text(100, 200, 200, 400), text(500, 200, 600, 400))));
  assert.ok(!touches(ring, 300, 260, 400, 340));
});

test('светлый кусок кадра сливается со страницей снизу: видео всё равно целое', () => {
  const s = solids(page((x, y) => (within(x, y, 100, 60, 900, 560) && !within(x, y, 400, 300, 640, 560) ? 60 + ((x + y) % 90) : undefined)));
  assert.ok(touches(s, 500, 400, 540, 500));
});

test('панели вокруг пустого листа: сам лист твёрдым не становится', () => {
  const s = solids(page(both(text(0, 0, 1280, 60), text(0, 60, 200, 720), text(1100, 60, 1280, 720))));
  assert.ok(touches(s, 50, 300, 100, 340));
  assert.ok(!touches(s, 260, 120, 1040, 700));
});

test('видео и список рядом с узким промежутком: это разные блоки', () => {
  const photo = (l, t, r, b) => (x, y) => (within(x, y, l, t, r, b) ? 60 + ((x + y) % 90) : undefined);
  const s = solids(page(both(photo(40, 80, 700, 560), photo(716, 80, 1200, 700), photo(200, 0, 1000, 56))));
  const [a, b, c] = [under(s, 300, 300, 340, 340), under(s, 900, 300, 940, 340), under(s, 500, 20, 540, 40)].map((v) => [...v]);
  assert.ok(a.length === 1 && b.length === 1 && c.length === 1);
  assert.equal(new Set([...a, ...b, ...c]).size, 3);
});

test('тёмная страница: видео отдельно от названия под ним и от картинок рядом, хотя просветы узкие', () => {
  const photo = (l, t, r, b) => (x, y) => (within(x, y, l, t, r, b) ? 60 + ((x * 7 + y * 3) % 150) : undefined);
  const title = (x, y) => { const v = text(44, 576, 500, 640)(x, y); return v === undefined ? undefined : 255 - v; };
  const paint = both(photo(40, 80, 700, 564), title, photo(710, 80, 1000, 280), photo(710, 290, 1000, 490));
  const s = solids(page((x, y) => { const v = paint(x, y); return v === undefined ? 15 : v; }));
  const ids = [[300, 300], [200, 610], [850, 180], [850, 390]].map(([x, y]) => [...under(s, x, y, x + 24, y + 16)]);
  assert.ok(ids.every((v) => v.length === 1), JSON.stringify(ids));
  assert.equal(new Set(ids.flat()).size, 4, JSON.stringify(ids));
});

test('рабочий стол не твёрдый: ярлыки и фото на обоях пролетает', () => {
  const s = solids(page(text(80, 80, 900, 600), []));
  assert.ok(!touches(s, 0, 0, W, H));
});

/** Бросок на такой странице. */
function throwOn(g, o) {
  const s = solids(g);
  return F.plan({
    w: 80, h: 100, scale: 1, t: 0, vx: 0, vy: 0, ...o,
    room: () => ({ left: 0, right: W, top: 0, bottom: H, openLeft: false, openRight: false }),
    floor: (x, y) => { const f = space.landing(g, x, y, 80, 100); return f ? { ...f, free: true } : { y: H, hwnd: 0, free: false }; },
    solid: (...a) => touches(s, ...a),
    under: (...a) => under(s, ...a),
    around: (...a) => around(s, ...a),
    top: (...a) => topBelow(s, ...a),
  });
}
/** Сколько раз за полёт тело оказывалось внутри блока. */
function through(g, f) {
  const s = solids(g);
  let n = 0;
  for (let t = 0; t < f.end; t += 2) { const p = P.at(f.path, t); if (touches(s, p.x - 24, p.y - 80, p.x + 24, p.y - 16)) n++; }
  return n;
}

test('бросили в картинку сбоку: отскакивает и насквозь не пролетает', () => {
  const g = page((x, y) => (within(x, y, 560, 200, 900, 720) ? 60 + ((x + y) % 90) : undefined));
  const f = throwOn(g, { x: 200, y: 500, vx: 2500, vy: -200 });
  const wall = f.hits.find((h) => h.kind === 'wall');
  assert.ok(wall && wall.vx > 0);
  assert.equal(through(g, f), 0);
  assert.ok(f.land.x < 560, `${f.land.x}`);
});

test('бросили сверху на абзац: падает на него и может с него соскользнуть', () => {
  const g = page(text(400, 400, 900, 640));
  const on = throwOn(g, { x: 650, y: 200 });
  assert.ok(Math.abs(on.land.y - 400) <= 8 && on.land.free, JSON.stringify(on.land));
  const off = throwOn(g, { x: 650, y: 200, vx: 1500 });
  assert.equal(off.land.y, H);
  assert.equal(through(g, off), 0);
});

test('подбросили под картинку: стукается головой', () => {
  const g = page((x, y) => (within(x, y, 300, 100, 900, 300) ? 60 + ((x + y) % 90) : undefined));
  const f = throwOn(g, { x: 600, y: 700, vy: -2500 });
  assert.ok(f.hits.some((h) => h.kind === 'top'));
  assert.equal(through(g, f), 0);
});

test('взяли поверх абзаца и бросили: сначала спокойно вылетает из него', () => {
  const g = page(text(100, 380, 500, 580));
  const f = throwOn(g, { x: 400, y: 500, vx: 2000, vy: -400 });
  assert.ok(f.land.x > 540 || f.hits.some((h) => h.kind === 'wall' && h.vx > 0), JSON.stringify(f.land));
  assert.ok(P.at(f.path, 200).x > 600, 'не застрял на месте');
});

test('сотня случайных бросков по пёстрой странице: не застревает, не теряется, путь не длиннее положенного', () => {
  let seed = 5;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const g = page(both(text(60, 60, 360, 260), text(60, 330, 360, 430), text(430, 60, 760, 160), (x, y) => (within(x, y, 830, 60, 1200, 280) ? 60 + ((x * y) % 90) : undefined), text(430, 420, 700, 560), text(860, 430, 1180, 480)));
  for (let i = 0; i < 100; i++) {
    const f = throwOn(g, { x: 60 + rnd() * 1160, y: 130 + rnd() * 560, vx: (rnd() - 0.5) * 8000, vy: (rnd() - 0.6) * 5000 });
    assert.ok(f.path.length <= F.SEGMENTS && f.end < 12000, `${i}: ${f.path.length} отрезков, ${f.end} мс`);
    assert.ok(f.land.x >= 40 && f.land.x <= W - 40 && f.land.y > 0 && f.land.y <= H, `${i}: ${JSON.stringify(f.land)}`);
    for (const s of f.path.slice(1)) { const p = P.at(f.path, s.t - 0.01); assert.ok(Math.hypot(p.x - s.x, p.y - s.y) < 24, `${i}: скачок ${Math.hypot(p.x - s.x, p.y - s.y)}`); }
  }
});

test('отпустили поверх видео: бьётся о его края изнутри', () => {
  const photo = (l, t, r, b) => (x, y) => (within(x, y, l, t, r, b) ? 60 + ((x + y) % 90) : undefined);
  const g = page(both(photo(40, 40, 700, 560), photo(780, 40, 1200, 720)));
  const f = throwOn(g, { x: 350, y: 400, vx: 2500, vy: -300 });
  const wall = f.hits.find((h) => h.kind === 'wall');
  assert.ok(wall, 'ударился');
  const at = P.at(f.path, wall.t);
  assert.ok(at.x > 640 && at.x < 700, `ударился в x=${at.x}`);
  assert.ok(f.land.y <= 568 && f.land.x < 700, JSON.stringify(f.land));
});
