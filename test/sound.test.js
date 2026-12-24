'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('кряк: обычный WAV, короткий, негромкий, без щелчка в конце', () => {
  const b = fs.readFileSync(path.join(__dirname, '../assets/quack.wav'));
  assert.equal(b.toString('latin1', 0, 4), 'RIFF');
  assert.equal(b.toString('latin1', 8, 16), 'WAVEfmt ');
  assert.equal(b.readUInt32LE(4), b.length - 8);
  const pcm = new Int16Array(b.buffer.slice(b.byteOffset + 44, b.byteOffset + b.length));
  const sec = pcm.length / b.readUInt32LE(24);
  assert.ok(sec > 0.2 && sec < 0.3, `${sec} с`);
  const top = pcm.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(top > 8000 && top < 20000, `громкость ${top}`);
  assert.ok(pcm.slice(-200).every((v) => Math.abs(v) < 200));
});
