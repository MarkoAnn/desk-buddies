'use strict';
const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const real = Module._load;
Module._load = function load(id, ...rest) { return id === 'electron' ? { app: {}, dialog: {} } : real.call(this, id, ...rest); };
const { say } = require('../src/main/updates');
Module._load = real;

test('ошибки обновления объясняются по-человечески', () => {
  assert.match(say({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND github.com' }), /интернет/);
  assert.match(say(new Error('net::ERR_INTERNET_DISCONNECTED')), /интернет/);
  assert.match(say(new Error('HttpError: 404')), /Репозиторий на GitHub закрыт/);
  assert.match(say({ code: 'ERR_CHECKSUM_MISMATCH', message: 'sha512 checksum mismatch' }), /скачался с ошибкой/);
  assert.match(say(new Error('что-то ещё')), /что-то ещё/);
});
