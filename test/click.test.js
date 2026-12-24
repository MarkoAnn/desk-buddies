'use strict';
// Левый клик должен доходить до персонажа и после того, как его прятали. Проверяем на настоящем окошке.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { execFile } = require('node:child_process');

test('персонажа спрятали и показали снова: левый клик до него доходит', { timeout: 30000 }, async () => {
  const text = await new Promise((resolve, reject) => {
    execFile(require('electron'), [path.join(__dirname, 'electron/inner.js')], { timeout: 25000 }, (e, stdout, stderr) => (e ? reject(new Error(`${e.message}\n${stdout}\n${stderr}`)) : resolve(stdout)));
  });
  const line = text.split('\n').find((l) => l.startsWith('ИТОГ '));
  assert.ok(line, text);
  const r = JSON.parse(line.slice(5));
  assert.ok(r.first, 'в первый раз');
  assert.ok(r.second, 'после того как спрятали и показали');
  assert.ok(r.third, 'и ещё раз');
  assert.ok(r.lost && r.healed, 'клики пропали под курсором и вернулись, как только мышка двинулась');
});
