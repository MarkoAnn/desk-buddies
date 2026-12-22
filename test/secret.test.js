'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createCode, normalizeCode, deriveRoom, seal, open } = require('../src/main/secret');

test('код переживает пробелы, регистр и похожие буквы', () => {
  const c = createCode();
  assert.match(c, /^([0-9A-Z]{5}-){3}[0-9A-Z]{5}$/);
  assert.equal(normalizeCode(` ${c.toLowerCase().replace(/-/g, ' ')} `), c);
  assert.equal(normalizeCode(c.replace(/0/g, 'O').replace(/1/g, 'l')), c);
  for (const bad of ['', 'abc', c + 'A', null, 'U'.repeat(20)]) assert.equal(normalizeCode(bad), null);
});

test('одинаковый код даёт одну комнату, разный разные', () => {
  const c = createCode();
  assert.deepEqual(deriveRoom(c), deriveRoom(c));
  assert.notEqual(deriveRoom(c).topic, deriveRoom(createCode()).topic);
  assert.ok(!c.replace(/-/g, '').includes(deriveRoom(c).topic));
});

test('чужой ключ и порча данных не проходят', () => {
  const a = deriveRoom(createCode()); const b = deriveRoom(createCode());
  const p = seal(a.key, Buffer.from('привет'));
  assert.equal(open(a.key, p).toString(), 'привет');
  assert.equal(open(b.key, p), null);
  p[p.length - 1] ^= 1;
  assert.equal(open(a.key, p), null);
  assert.equal(open(a.key, Buffer.alloc(3)), null);
});
