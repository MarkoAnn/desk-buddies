'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { cleanText, cleanProfile } = require('../src/main/link');
const { Store, adopt } = require('../src/main/store');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { beside, calm } = require('../src/main/duo');
const space = require('../src/main/space');

test('сообщение другу: одна строка, без служебных знаков, не длиннее 80', () => {
  assert.equal(cleanText('  привет,\n\tкак   дела? \u0007 '), 'привет, как дела?');
  assert.equal([...cleanText('😀'.repeat(200))].length, 80);
  assert.equal(cleanText({ evil: 1 }), '');
  assert.deepEqual(cleanProfile({ name: 'Оля', model: 'Cat', away: 1, extra: 'x' }), { name: 'Оля', model: 'Cat', away: true });
});

test('испорченный файл настроек восстанавливается из копии', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-'));
  const a = new Store(dir);
  a.save({ code: 'СТАРЫЙ' });
  a.save({ code: 'НОВЫЙ' });
  fs.writeFileSync(path.join(dir, 'settings.json'), '{"code": "НОВ');
  assert.equal(new Store(dir).data.code, 'СТАРЫЙ');
  new Store(dir).save({ name: 'Аня' }); // испорченный файл не должен затереть хорошую копию
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json.bak'), 'utf8')).code, 'СТАРЫЙ');
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Пустой экран 1280x720, пол внизу; busy: занятый прямоугольник. */
function empty(busy) {
  const sw = 320; const sh = 180;
  const lum = new Uint8Array(sw * sh).fill(240);
  if (busy) for (let y = busy.top / 4; y < busy.bottom / 4; y++) for (let x = busy.left / 4; x < busy.right / 4; x++) lum[y * sw + x] = (x + y) % 2 ? 0 : 255;
  return space.buildGrid({ lum, sw, sh, shrink: 4, origin: { x: 0, y: 0 }, windows: [], work: { left: 0, top: 0, right: 1280, bottom: 720 } });
}
const pet = (x, grid, extra) => ({ pos: { x, y: 720 }, size: 160, ratio: 0.8, width: 128, home: { grid, fullscreen: false }, mode: 'rest', act: 'idle', alpha: 1, ...extra });

test('в гости встают вплотную со свободной стороны', () => {
  const free = empty();
  const spot = beside({}, pet(200, free), pet(700, free));
  assert.equal(spot.x, 700 - 128 - 8);
  assert.equal(spot.side, -1);
  const blocked = empty({ left: 480, top: 400, right: 620, bottom: 720 });
  assert.equal(beside({}, pet(200, blocked), pet(700, blocked)).side, 1);
});

test('спящего, занятого и прозрачного не беспокоим', () => {
  const g = empty();
  assert.ok(calm(pet(1, g)));
  for (const bad of [{ act: 'sleep' }, { mode: 'walk' }, { alpha: 0.3 }, { corner: true }, { snooze: true }, { doubt: 5 }]) assert.ok(!calm(pet(1, g, bad)), JSON.stringify(bad));
});

test('насколько персонаж закрывает чужой текст: пусто, наполовину, целиком, за краем экрана', () => {
  const g = empty({ left: 480, top: 400, right: 800, bottom: 720 });
  assert.equal(space.cover(g, 200, 720, 128, 160), 0);
  assert.ok(space.cover(g, 640, 720, 128, 160) > 0.95);
  const half = space.cover(g, 480, 720, 128, 160);
  assert.ok(half > 0.35 && half < 0.65, `половина: ${half}`);
  assert.equal(space.cover(g, -500, 720, 128, 160), 0);
});

test('настройки прежней программы переносятся один раз и не затирают новые', () => {
  const old = fs.mkdtempSync(path.join(os.tmpdir(), 'db-'));
  const dir = path.join(old, 'new');
  assert.equal(adopt(dir, old), false);
  new Store(old).save({ code: 'КОД' });
  fs.writeFileSync(path.join(old, 'models', 'a.glb'), 'x');
  assert.equal(adopt(dir, old), true);
  assert.equal(new Store(dir).data.code, 'КОД');
  assert.ok(fs.existsSync(path.join(dir, 'models', 'a.glb')));
  assert.equal(adopt(dir, old), false);
  fs.rmSync(old, { recursive: true, force: true });
});

test('рост из прежних версий один раз уменьшается в полтора раза', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'db-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ size: 190, name: 'Аня' }));
  assert.equal(new Store(dir).data.size, 125);
  const s = new Store(dir);
  s.save({ size: 190 }); // выбрали крупного сами: больше не трогаем
  assert.equal(new Store(dir).data.size, 190);
  assert.equal(new Store(dir).data.name, 'Аня');
  fs.rmSync(dir, { recursive: true, force: true });
});
