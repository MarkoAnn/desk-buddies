'use strict';
// Двигает окошки персонажей. Отдельный поток, чтобы его ничто не задерживало.
// Три режима: спим, если всё стоит; идём шаг в шаг с кадрами монитора, если кто-то движется;
// смотрим без остановки, если тащат окно, к которому кто-то привязан.
const { workerData } = require('node:worker_threads');
const koffi = require('koffi');
const { clock } = require('./path');

const user32 = koffi.load('user32.dll');
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(intptr_t, _Out_ int32_t*)');
const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ int32_t*)');
const SetWindowPos = user32.func('bool __stdcall SetWindowPos(intptr_t, intptr_t, int, int, int, int, uint32)');
const SetThreadDpiAwarenessContext = user32.func('intptr_t __stdcall SetThreadDpiAwarenessContext(intptr_t)');
const SetThreadPriority = koffi.load('kernel32.dll').func('bool __stdcall SetThreadPriority(intptr_t, int)');
const GetCurrentThread = koffi.load('kernel32.dll').func('intptr_t __stdcall GetCurrentThread()');
const SwitchToThread = koffi.load('kernel32.dll').func('bool __stdcall SwitchToThread()');
const DwmFlush = koffi.load('dwmapi.dll').func('int32 __stdcall DwmFlush()');
const FLAGS = 0x1 | 0x4 | 0x10 | 0x200 | 0x400; // не менять размер, порядок окон и активное окно, не спрашивать разрешения

SetThreadDpiAwarenessContext(-4);
SetThreadPriority(GetCurrentThread(), 2);

const { slots, size, head } = workerData;
const locks = new Int32Array(workerData.locks);
const data = new Float64Array(workerData.data);
const r = new Int32Array(4);
const cur = new Int32Array(2);
const known = Array.from({ length: slots }, () => ({ version: 0, x: NaN, y: NaN }));
let hotUntil = 0;
let lastFrame = 0;

/** Ставит окошко на место. Возвращает: 0 нет работы, 1 стоит, 2 движется. */
function step(i, now, frame) {
  const version = Atomics.load(locks, 1 + i);
  if (!version) return 0;
  const o = i * size;
  const k = known[i];
  const fresh = k.version !== version;
  const win = data[o + 1];
  const count = data[o + 9];
  const held = data[o + 8] === 1;
  let s = o + head;
  let moving = held;
  if (!held) {
    for (let n = 1; n < count && data[o + head + n * 7] <= now; n++) s = o + head + n * 7;
    moving = s < o + head + (count - 1) * 7;
  }
  if (moving && !frame && !fresh) return 2; // свой ход делаем раз в кадр, чаще незачем
  let x;
  let y;
  if (held) {
    if (!GetCursorPos(cur)) return 2;
    x = cur[0] + data[o + 4];
    y = cur[1] + data[o + 5];
  } else {
    const dt = Math.max(0, now - data[s]) / 1000;
    x = data[s + 1] + data[s + 3] * dt + (data[s + 5] * dt * dt) / 2;
    y = data[s + 2] + data[s + 4] * dt + (data[s + 6] * dt * dt) / 2;
    if (win) {
      if (!GetWindowRect(win, r) || r[0] < -30000) return 1;
      x += (data[o + 2] ? r[2] : r[0]) - data[o + 4];
      y += (data[o + 3] ? r[3] : r[1]) - data[o + 5];
    }
  }
  x = Math.round(x + data[o + 6]);
  y = Math.round(y + data[o + 7]);
  const pet = data[o];
  if (Atomics.load(locks, 1 + i) !== version) return 2; // пока читали, планы поменялись
  const next = moving ? 2 : win ? 1 : 0;
  if (!fresh && x === k.x && y === k.y) return next;
  if (!fresh && win && !moving) hotUntil = now + 150;
  k.version = version;
  k.x = x;
  k.y = y;
  SetWindowPos(pet, 0, x, y, 0, 0, FLAGS);
  return next;
}

for (;;) {
  const why = Atomics.exchange(locks, 0, 0);
  if (why & 4) break;
  const now = clock();
  if (why & 2) hotUntil = now + 150;
  const frame = now - lastFrame > 3.5;
  if (frame) lastFrame = now;
  let state = 0;
  for (let i = 0; i < slots; i++) state = Math.max(state, step(i, now, frame));
  if (now < hotUntil) SwitchToThread();
  else if (state === 2) {
    const t = clock();
    if (DwmFlush() !== 0 || clock() - t < 0.3) Atomics.wait(locks, 0, 0, 4); // экран выключен или заблокирован: ждать кадра бесполезно
    lastFrame = 0;
  } else Atomics.wait(locks, 0, 0, state ? 16 : 1000);
}
