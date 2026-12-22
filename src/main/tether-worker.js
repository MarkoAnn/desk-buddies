'use strict';
// Сторож: держит персонажей на привязанных окнах. Отдельный поток, чтобы его не задерживала остальная программа.
// Пока окна стоят, почти всё время спит. Пока окно тащат, смотрит на него непрерывно.
const { workerData } = require('node:worker_threads');
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(intptr_t, _Out_ int32_t*)');
const SetWindowPos = user32.func('bool __stdcall SetWindowPos(intptr_t, intptr_t, int, int, int, int, uint32)');
const SwitchToThread = kernel32.func('bool __stdcall SwitchToThread()');
const FLAGS = 0x1 | 0x4 | 0x10 | 0x200 | 0x400; // не менять размер, порядок окон и активное окно, не спрашивать разрешения

const { memory, slots, size } = workerData;
const s = new Int32Array(memory);
const r = new Int32Array(4);
const known = Array.from({ length: slots }, () => ({ version: 0, x: 0, y: 0 }));
let hotUntil = 0;

for (;;) {
  const now = performance.now();
  for (let i = 0; i < slots; i++) {
    const o = 1 + i * size;
    const version = Atomics.load(s, o);
    if (!version) continue;
    const win = s[o + 1];
    const pet = s[o + 2];
    const right = s[o + 3];
    const low = s[o + 4];
    const dx = s[o + 5];
    const dy = s[o + 6];
    if (!GetWindowRect(win, r) || r[0] < -30000) continue;
    if (Atomics.load(s, o) !== version) continue; // пока читали, персонаж пересел
    const x = (right ? r[2] : r[0]) + dx;
    const y = (low ? r[3] : r[1]) + dy;
    const k = known[i];
    const fresh = k.version !== version;
    if (!fresh && x === k.x && y === k.y) continue;
    k.version = version;
    k.x = x;
    k.y = y;
    SetWindowPos(pet, 0, x, y, 0, 0, FLAGS);
    if (!fresh) hotUntil = now + 150;
  }
  if (Atomics.load(s, 0) === -1) break;
  if (now < hotUntil) SwitchToThread(); else { const seen = Atomics.load(s, 0); if (Atomics.wait(s, 0, seen, 16) === 'ok') hotUntil = performance.now() + 150; }
}
