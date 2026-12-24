'use strict';
// Лишняя работа: не рисуем то, чего не видно, и не снимаем весь экран, когда вокруг персонажа ничего не изменилось.
const test = require('node:test');
const assert = require('node:assert');
const { World, differs } = require('../src/main/world');

/** Туловище с ухом: у каждой кости своя коробочка, всё на экране 200 пикселей на единицу. */
async function figure() {
  const THREE = await import('three');
  const { Change } = await import('../src/pet/change.js');
  const inner = new THREE.Group();
  const box = (w, h, y) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.1)); m.position.y = y; return m; };
  const chest = new THREE.Bone();
  chest.add(box(0.4, 0.8, 0.4));
  const ear = new THREE.Bone();
  ear.position.y = 0.8;
  ear.add(box(0.05, 0.2, 0.1));
  chest.add(ear);
  inner.add(chest);
  const scene = new THREE.Scene();
  scene.add(inner);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 30);
  camera.position.z = 10;
  const change = new Change({ inner });
  const seen = () => { scene.updateMatrixWorld(); return change.seen(camera, 400, 400); };
  return { THREE, Change, change, seen, chest, ear, inner };
}

test('первый кадр рисуем, а такой же второй нет', async () => {
  const { change, seen } = await figure();
  assert.ok(seen());
  change.keep();
  assert.ok(!seen());
});

test('медленное движение не теряется: копится и показывается, как только становится заметным', async () => {
  const { change, seen, chest } = await figure();
  seen();
  change.keep();
  let frames = 0;
  let shownAt = 0;
  for (let i = 1; i <= 100; i++) {
    chest.position.x = (i * 0.05) / 200; // по двадцатой доле пикселя за шаг
    if (seen()) { frames++; shownAt = i; change.keep(); }
    assert.ok((i - shownAt) * 0.05 < 0.21, 'показанное отстаёт от настоящего меньше чем на четверть пикселя');
  }
  assert.ok(frames >= 20 && frames <= 26, `кадров ${frames}`);
});

test('шевельнулось одно ухо: это видно', async () => {
  const { change, seen, ear } = await figure();
  seen();
  change.keep();
  ear.rotation.z = 0.03;
  assert.ok(seen());
});

test('кадр нарисовали, не сравнивая: следующий сравнивать не с чем, поэтому рисуем', async () => {
  const { change, seen } = await figure();
  seen();
  change.keep();
  change.keep();
  assert.ok(seen());
});

test('у модели меняются сами формы: рисуем всегда', async () => {
  const { THREE, Change } = await figure();
  const inner = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry());
  mesh.geometry.morphAttributes.position = [mesh.geometry.attributes.position.clone()];
  inner.add(mesh);
  const c = new Change({ inner });
  c.keep();
  assert.ok(c.seen(new THREE.OrthographicCamera(), 400, 400));
});

const RECT = { left: 2560, top: 0, right: 4480, bottom: 1080 };
function world(more = {}) {
  const seen = new Uint8Array(480 * 270).map((_, i) => (i * 37) % 251);
  const home = { rect: RECT, seen, seenMark: 'окна', fullscreen: false };
  const pet = { visible: true, mode: 'rest', home, pos: { x: 3000, y: 900 }, size: 125, width: 100, ...more };
  const asked = [];
  const w = Object.assign(Object.create(World.prototype), {
    pets: [pet], screens: [home], focus: null, explorer: null, paused: false,
    shoot(job) { // снимаем «экран», который хранится в live
      asked.push(job);
      const lum = new Uint8Array(job.sw * job.sh);
      for (let y = 0; y < job.sh; y++) for (let x = 0; x < job.sw; x++) lum[y * job.sw + x] = this.live[(y + (job.y - RECT.top) / 4) * 480 + x + (job.x - RECT.left) / 4];
      return Promise.resolve({ lum });
    },
  });
  w.live = seen.slice();
  return { w, pet, home, asked };
}

test('вокруг персонажа всё по-старому: полный снимок не нужен, а маленький действительно маленький', async () => {
  const { w, pet, asked } = world();
  assert.ok(w.canPeek('окна'));
  assert.ok(await w.quiet([pet]));
  assert.equal(asked.length, 1);
  assert.ok(asked[0].w * asked[0].h < (1920 * 1080) / 20);
  assert.ok(asked[0].x % 4 === 0 && asked[0].y % 4 === 0 && asked[0].w % 4 === 0);
});

test('изменилось под персонажем или рядом: замечаем, а далеко в стороне не мешает', async () => {
  const { w, pet } = world();
  const poke = (x, y) => { w.live = pet.home.seen.slice(); for (let k = 0; k < 3; k++) w.live[(y >> 2) * 480 + ((x - RECT.left) >> 2) + k] ^= 128; return w.quiet([pet]); };
  assert.ok(!(await poke(3000, 850)), 'под ним');
  assert.ok(!(await poke(3000 + 50 + 60, 850)), 'в шестидесяти пикселях сбоку');
  assert.ok(await poke(4000, 200), 'на другом краю');
});

test('персонаж у самого угла монитора: кусочек не вылезает за край', async () => {
  const { w, pet, asked } = world({ pos: { x: 4470, y: 1078 } });
  assert.ok(await w.quiet([pet]));
  const [j] = asked;
  assert.ok(j.x + j.w <= RECT.right && j.y + j.h <= RECT.bottom);
});

test('если персонажу тесно, он в дороге или окна сдвинулись, смотрим на весь экран, как раньше', () => {
  assert.ok(!world({ crowded: true }).w.canPeek('окна'));
  assert.ok(!world({ mode: 'walk' }).w.canPeek('окна'));
  assert.ok(!world({ badSince: 5 }).w.canPeek('окна'));
  assert.ok(!world({ doubt: 5 }).w.canPeek('окна'));
  assert.ok(!world().w.canPeek('другие окна'));
});

test('персонажей спрятали: экран не снимаем, пока их не вернут', () => {
  const { w, pet } = world();
  w.paused = true;
  assert.ok(w.needed(), 'ещё виден: уходит');
  pet.visible = false;
  assert.ok(!w.needed());
  w.paused = false;
  assert.ok(w.needed());
  w.screens[0].fullscreen = true;
  assert.ok(!w.needed(), 'фильм на весь экран');
});

test('одна случайная точка это ещё не перемена', () => {
  const whole = new Uint8Array(100 * 100).fill(200);
  const part = new Uint8Array(20 * 20).fill(200);
  part[10 * 20 + 10] = 0;
  assert.ok(!differs(part, 20, 20, whole, 100, 30, 30));
  part[10 * 20 + 11] = 0;
  assert.ok(differs(part, 20, 20, whole, 100, 30, 30));
});
