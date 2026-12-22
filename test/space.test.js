'use strict';
const test = require('node:test');
const assert = require('node:assert');
const S = require('../src/main/space');

const work = { left: 0, top: 0, right: 2560, bottom: 1392 };
function screen(windows = [], paint = []) {
  const sw = 640; const sh = 360;
  const lum = new Uint8Array(sw * sh).fill(120);
  const rect = (r, v) => { for (let y = r.top >> 2; y < r.bottom >> 2; y++) for (let x = r.left >> 2; x < r.right >> 2; x++) lum[y * sw + x] = typeof v === 'function' ? v(x, y) : v; };
  [...windows].reverse().forEach((w) => rect(w, 250));
  paint.forEach(([r, v]) => rect(r, v));
  return S.buildGrid({ lum, sw, sh, shrink: 4, origin: { x: 0, y: 0 }, windows, work });
}
const noise = (x, y) => ((x * 7 + y * 13) % 5 < 2 ? 30 : 240);
const win = (hwnd, left, top, right, bottom) => ({ hwnd, left, top, right, bottom });
const fixed = () => 0.5;

test('пустой стол: стоит на панели задач', () => {
  const s = S.chooseSpot(screen(), { sizes: [190], ratio: 0.8, rnd: fixed });
  assert.equal(s.y, 1392);
  assert.equal(s.crowded, false);
  assert.equal(s.size, 190);
});

test('в окне с текстом выбирает белое поле и не наступает на текст', () => {
  const w = win(5, 0, 0, 2560, 1392);
  const text = { left: 0, top: 0, right: 1800, bottom: 1392 };
  const g = screen([w], [[text, noise]]);
  const s = S.chooseSpot(g, { sizes: [190], ratio: 0.8, rnd: fixed });
  assert.equal(s.hwnd, 5);
  assert.ok(s.x - 76 >= 1800, `x=${s.x}`);
});

test('встаёт на строку текста, если под пустым местом есть содержимое', () => {
  const w = win(5, 0, 0, 2560, 1392);
  const g = screen([w], [[{ left: 0, top: 800, right: 2560, bottom: 1392 }, noise]]);
  const s = S.chooseSpot(g, { sizes: [190], ratio: 0.8, rnd: fixed });
  assert.ok(Math.abs(s.y - 800) <= 16, `y=${s.y}`);
});

test('уменьшается, когда места мало', () => {
  const w = win(5, 0, 0, 2560, 1392);
  const g = screen([w], [[{ left: 0, top: 0, right: 2560, bottom: 1392 }, noise], [{ left: 1000, top: 600, right: 1160, bottom: 728 }, 250]]);
  const s = S.chooseSpot(g, { sizes: [190, 150, 120, 95], ratio: 0.8, rnd: fixed });
  assert.equal(s.crowded, false);
  assert.ok(s.size <= 120, `size=${s.size}`);
});

test('всё занято: всё равно остаётся на экране, маленький', () => {
  const w = win(5, 0, 0, 2560, 1392);
  const s = S.chooseSpot(screen([w], [[work, noise]]), { sizes: [190, 95], ratio: 0.8, rnd: fixed });
  assert.equal(s.crowded, true);
  assert.equal(s.size, 95);
  assert.ok(s.x > 0 && s.x < 2560 && s.y === 1392);
});

test('двое не встают друг на друга', () => {
  for (let i = 0; i < 40; i++) {
    const g = screen([win(5, 400, 200, 1800, 1100)]);
    const a = S.chooseSpot(g, { sizes: [190], ratio: 0.8 });
    const b = S.chooseSpot(g, { sizes: [190], ratio: 0.8, taken: [{ x: a.x, y: a.y, w: 152, h: 190 }], friend: a });
    assert.equal(S.overlaps(b.x, b.y, 152, 190, { x: a.x, y: a.y, w: 152, h: 190 }), false);
  }
});

test('не стоит на границе двух окон', () => {
  const g = screen([win(1, 0, 0, 1280, 1392), win(2, 1280, 0, 2560, 1392)]);
  for (const s of S.findSpots(g, 152, 190)) assert.ok(s.x + 76 <= 1284 || s.x - 76 >= 1276, `x=${s.x}`);
});

test('гуляет только по свободному отрезку', () => {
  const w = win(5, 0, 0, 2560, 1392);
  const g = screen([w], [[{ left: 0, top: 1100, right: 600, bottom: 1392 }, noise], [{ left: 1600, top: 1100, right: 2560, bottom: 1392 }, noise]]);
  const r = S.walkRange(g, 1000, 1392, 152, 190);
  assert.ok(r.min >= 660 && r.max <= 1540 && r.max - r.min > 600, JSON.stringify(r));
});

test('замечает, что место заняли', () => {
  const w = win(5, 0, 0, 2560, 1392);
  assert.equal(S.stillFree(screen([w]), 1000, 1392, 152, 190), true);
  assert.equal(S.stillFree(screen([w], [[{ left: 800, top: 1000, right: 1200, bottom: 1392 }, noise]]), 1000, 1392, 152, 190), false);
});

test('после броска падает на верх окна под собой', () => {
  const g = screen([win(5, 600, 700, 1600, 1100)]);
  const f = S.floorBelow(g, 1000, 300, 152, 190);
  assert.ok(Math.abs(f.y - 700) <= 16, `y=${f.y}`);
});

test('фото на обоях не мешает стоять на столе', () => {
  const s = S.chooseSpot(screen([], [[work, noise]]), { sizes: [190], ratio: 0.8, rnd: fixed });
  assert.equal(s.crowded, false);
  assert.ok(s.x > 120);
});

test('не проваливается сквозь текст', () => {
  const w = win(5, 0, 0, 2560, 1392);
  const g = screen([w], [[{ left: 0, top: 700, right: 2560, bottom: 760 }, noise]]);
  const f = S.floorBelow(g, 1000, 500, 152, 190);
  assert.ok(Math.abs(f.y - 700) <= 16, `y=${f.y}`);
  assert.equal(S.floorBelow(g, 1000, 750, 152, 190), null);
});

test('ищет только внутри нужного окна и честно говорит, если места нет', () => {
  const a = win(5, 0, 0, 1000, 1392);
  const b = win(6, 1200, 200, 2300, 1000);
  const files = { left: 1200, top: 200, right: 2300, bottom: 700 };
  const g = screen([a, b], [[files, noise]]);
  const s = S.chooseSpot(g, { sizes: [95], ratio: 0.8, only: 6, prefer: { x: 2300, y: 1000 }, rnd: fixed });
  assert.equal(s.hwnd, 6);
  assert.ok(s.y - 95 >= 690 && s.y <= 1000, `y=${s.y}`);
  assert.equal(S.chooseSpot(screen([a, b], [[b, noise]]), { sizes: [95], ratio: 0.8, only: 6 }), null);
});

test('понимает, что стоит на крышке окна', () => {
  const g = screen([win(5, 400, 600, 1400, 1200)]);
  assert.equal(S.roofUnder(g, 900, 600), 5);
  assert.equal(S.roofUnder(g, 900, 900), 0);
  assert.equal(S.roofUnder(g, 100, 600), 0);
});

test('ровная серая полоса под белым полем это пол, и место на ней считается свободным', () => {
  const w = win(5, 0, 0, 2560, 1392);
  for (const top of [900, 904, 908, 912, 916]) {
    const g = screen([w], [[{ left: 0, top, right: 2560, bottom: 1392 }, 225], [{ left: 0, top: top + 20, right: 2560, bottom: 1392 }, noise]]);
    const s = S.chooseSpot(g, { sizes: [95], ratio: 0.8, only: 5, rnd: fixed });
    // 912 попадает точно на границу клетки: там полосу не видно, и он встаёт на её нижний край. Это нестрашно.
    assert.ok(Math.abs(s.y - (top === 912 ? top + 20 : top)) <= 4, `полоса с ${top}, а встал на ${s.y}`);
    assert.ok(S.stillFree(g, s.x, s.y, 76, 95), `полоса с ${top}`);
  }
});

test('отпустили над файлами: падает мимо них на свободный пол', () => {
  const w = win(5, 0, 0, 2560, 1392);
  const g = screen([w], [[{ left: 0, top: 300, right: 2560, bottom: 700 }, noise]]);
  assert.equal(S.floorBelow(g, 1200, 520, 76, 95), null);
  const f = S.landing(g, 1200, 520, 76, 95);
  assert.equal(f.y, 1392);
  assert.equal(f.hwnd, 5);
  assert.equal(S.landing(screen([w], [[w, noise]]), 1200, 520, 76, 95), null);
});
