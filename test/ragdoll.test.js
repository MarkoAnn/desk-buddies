'use strict';
const test = require('node:test');
const assert = require('node:assert');

const load = async () => ({ THREE: await import('three'), ...(await import('../src/pet/ragdoll.js')) });

/** Человечек из костей: туловище, рука из двух частей, голова. У каждой кости своя коробочка. */
async function doll() {
  const { THREE, Ragdoll } = await load();
  const bone = (name, x, y, parent) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(x, y, 0);
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.1, 0.05));
    m.position.y = name === 'head' ? 0.1 : -0.08;
    b.add(m);
    if (parent) parent.add(b);
    return b;
  };
  const chest = bone('chest', 0, 0.6);
  const upper = bone('upperarml', 0.15, 0.05, chest);
  const lower = bone('lowerarml', 0, -0.2, upper);
  const head = bone('head', 0, 0.12, chest);
  const inner = new THREE.Group();
  inner.add(chest);
  const body = new THREE.Group();
  body.add(inner);
  const d = new Ragdoll({ inner, flat: false, ratio: 0.8 }, body);
  const tip = () => lower.localToWorld(new THREE.Vector3(0, -0.2, 0));
  return { d, body, upper, lower, head, tip };
}

test('узнаёт кости по названиям из разных наборов', async () => {
  const { kindOf } = await load();
  const is = (kind, names) => names.forEach((n) => assert.equal(kindOf(n), kind, n));
  is('arm', ['upperarml', 'LowerArmR', 'mixamorigLeftForeArm']);
  is('leg', ['upperlegr', 'FrontLowerLegL', 'mixamorigLeftUpLeg', 'Thigh_L']);
  is('head', ['head', 'Neck1', 'Head2']);
  is('ear', ['Ear1L', 'LeftEar']);
  is('tail', ['Tail2']);
  is('wing', ['Wing3R']);
  is(null, ['kneeIKl', 'IKFrontLegL', 'handslotr', 'PoleTargetBackL', 'chest', 'hips', 'Armature', 'footl', 'Middle1L', 'control-toe-rolll']);
});

test('тянут вправо: рука и туловище отстают влево, после остановки поза возвращается точно', async () => {
  const { d, body, upper, lower, tip } = await doll();
  const before = [upper, lower].map((b) => b.quaternion.toArray());
  const start = tip().x;
  d.setAct('pulled');
  for (let i = 0; i < 40; i++) { d.restore(); d.shift(0.09, 0); d.step(1 / 60, 1); }
  assert.ok(tip().x < start - 0.1, `кисть на ${tip().x}`);
  assert.ok(body.rotation.z < -0.15, `наклон ${body.rotation.z}`);
  d.setAct('idle');
  for (let i = 0; i < 200; i++) { d.restore(); d.step(1 / 60, 1); }
  d.restore();
  assert.equal(d.awake, false);
  assert.deepEqual([upper, lower].map((b) => b.quaternion.toArray()), before);
  assert.ok(Math.abs(body.rotation.z) < 0.01 && body.position.length() < 0.01);
});

test('окно тянут вниз: руки взлетают вверх', async () => {
  const { d, tip } = await doll();
  const start = tip().y;
  d.setAct('pulled');
  for (let i = 0; i < 40; i++) { d.restore(); d.shift(0, -0.16); d.step(1 / 60, 1); }
  assert.ok(tip().y > start + 0.1, `кисть на ${tip().y}, была на ${start}`);
});

test('сильные рывки не растягивают кости и не дают чисел-ошибок', async () => {
  const { d, upper, lower, tip } = await doll();
  d.setAct('drag');
  for (let i = 0; i < 300; i++) {
    d.restore();
    d.shift(Math.sin(i * 1.7) * 3, Math.cos(i * 2.3) * 3);
    d.step(i % 7 ? 1 / 60 : 0.04, 0.5 + (i % 50) / 100);
    const a = upper.getWorldPosition(upper.position.clone());
    const b = lower.getWorldPosition(lower.position.clone());
    assert.ok(Math.abs(a.distanceTo(b) - 0.2) < 1e-6);
    assert.ok(Number.isFinite(tip().x));
  }
});

test('шлёпнулся: ложится, не проваливается под пол и встаёт', async () => {
  const { d, body, tip } = await doll();
  d.setAct('fall');
  for (let i = 0; i < 20; i++) { d.restore(); d.shift(0, -0.1); d.step(1 / 60, 1); }
  d.setAct('flop');
  for (let i = 0; i < 75; i++) { d.restore(); d.step(1 / 60, 1); }
  assert.ok(Math.abs(body.rotation.z) > 1.2, `наклон ${body.rotation.z}`);
  assert.ok(tip().y > -0.02, `кисть на ${tip().y}`);
  d.setAct('idle');
  for (let i = 0; i < 200; i++) { d.restore(); d.step(1 / 60, 1); }
  assert.ok(Math.abs(body.rotation.z) < 0.01);
});

test('катится лёжа: отскоки и удары о край подбрасывают, но на ноги не ставят', async () => {
  for (const dir of [1, -1]) {
    const { d, body } = await doll();
    d.setAct('fly');
    for (let i = 0; i < 20; i++) { d.restore(); d.shift(0.12 * dir, -0.1); d.step(1 / 60, 1); }
    d.hit('floor', 8 * dir, 10);
    d.setAct('flop');
    for (let i = 0; i < 25; i++) { d.restore(); d.shift(0.1 * dir, 0); d.step(1 / 60, 1); }
    let least = 9;
    for (let i = 0; i < 90; i++) {
      if (i === 5) d.hit('floor', 6 * dir, 9);
      if (i === 30) d.hit('wall', 12 * dir, 0);
      if (i === 45) d.hit('floor', -4 * dir, 5);
      d.restore(); d.shift((i < 30 ? 0.1 : -0.04) * dir, 0); d.step(1 / 60, 1);
      least = Math.min(least, Math.abs(body.rotation.z));
    }
    assert.ok(least > 0.7, `поднялся до ${least}`);
    assert.ok(Math.abs(body.rotation.z) > 1.2);
  }
});
