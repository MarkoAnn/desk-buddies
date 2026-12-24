'use strict';
// Отдельный поток: делает сильно уменьшенный чёрно-белый снимок экрана.
// Снимок живёт только в памяти этой программы: никуда не сохраняется и никому не отправляется.
// Место под персонажем смотрим через экранную лупу Windows: её можно попросить его не замечать. Прятать его от записи
// экрана (SetWindowDisplayAffinity) нельзя: NVIDIA принимает это за защищённое видео и останавливает запись игр.
const { parentPort } = require('node:worker_threads');
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const gdi32 = koffi.load('gdi32.dll');

koffi.struct('BITMAPINFOHEADER', {
  biSize: 'uint32', biWidth: 'int32', biHeight: 'int32', biPlanes: 'uint16', biBitCount: 'uint16',
  biCompression: 'uint32', biSizeImage: 'uint32', biXPelsPerMeter: 'int32', biYPelsPerMeter: 'int32',
  biClrUsed: 'uint32', biClrImportant: 'uint32',
});

koffi.struct('RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
koffi.struct('MAGIMAGEHEADER', { width: 'uint32', height: 'uint32', format: koffi.array('uint8', 16), stride: 'uint32', offset: 'uint32', cbSize: 'size_t' });
const Scaling = koffi.proto('int __stdcall MagImageScaling(intptr_t hwnd, void *from, MAGIMAGEHEADER head, void *to, MAGIMAGEHEADER toHead, RECT a, RECT b, intptr_t dirty)');

const SetThreadDpiAwarenessContext = user32.func('intptr_t __stdcall SetThreadDpiAwarenessContext(intptr_t)');
const GetDC = user32.func('intptr_t __stdcall GetDC(intptr_t)');
const ReleaseDC = user32.func('int __stdcall ReleaseDC(intptr_t, intptr_t)');
const CreateCompatibleDC = gdi32.func('intptr_t __stdcall CreateCompatibleDC(intptr_t)');
const CreateCompatibleBitmap = gdi32.func('intptr_t __stdcall CreateCompatibleBitmap(intptr_t, int, int)');
const SelectObject = gdi32.func('intptr_t __stdcall SelectObject(intptr_t, intptr_t)');
const DeleteObject = gdi32.func('bool __stdcall DeleteObject(intptr_t)');
const DeleteDC = gdi32.func('bool __stdcall DeleteDC(intptr_t)');
const SetStretchBltMode = gdi32.func('int __stdcall SetStretchBltMode(intptr_t, int)');
const StretchBlt = gdi32.func('bool __stdcall StretchBlt(intptr_t, int, int, int, int, intptr_t, int, int, int, int, uint32)');
const GetDIBits = gdi32.func('int __stdcall GetDIBits(intptr_t, intptr_t, uint32, uint32, _Out_ uint8_t*, BITMAPINFOHEADER*, uint32)');

SetThreadDpiAwarenessContext(-4); // видеть настоящие пиксели при любом масштабе Windows

const StretchDIBits = gdi32.func('int __stdcall StretchDIBits(intptr_t, int, int, int, int, int, int, int, int, void*, BITMAPINFOHEADER*, uint32, uint32)');
const CreateWindowExW = user32.func('intptr_t __stdcall CreateWindowExW(uint32, str16, str16, uint32, int, int, int, int, intptr_t, intptr_t, intptr_t, void*)');
koffi.struct('POINT', { x: 'int32', y: 'int32' });
koffi.struct('MSG', { hwnd: 'intptr_t', message: 'uint32', wParam: 'intptr_t', lParam: 'intptr_t', time: 'uint32', pt: 'POINT', extra: 'uint32' });
const PeekMessageW = user32.func('bool __stdcall PeekMessageW(_Out_ MSG*, intptr_t, uint32, uint32, uint32)');
const DispatchMessageW = user32.func('intptr_t __stdcall DispatchMessageW(MSG*)');
const SetWindowPos = user32.func('bool __stdcall SetWindowPos(intptr_t, intptr_t, int, int, int, int, uint32)');
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(intptr_t, _Out_ RECT*)');
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr_t)');
const DestroyWindow = user32.func('bool __stdcall DestroyWindow(intptr_t)');

const HALFTONE = 4;
const SRCCOPY = 0x00cc0020;
const KEEP = 600000; // столько лупа ждёт следующего снимка
const MARGIN = 12; // персонаж мог чуть сдвинуться, пока снимали экран

const headOf = (w, h) => ({
  biSize: 40, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, biCompression: 0,
  biSizeImage: 0, biXPelsPerMeter: 0, biYPelsPerMeter: 0, biClrUsed: 0, biClrImportant: 0,
});

/** Уменьшает картинку до sw на sh и делает чёрно-белой. paint рисует её на переданном холсте. */
function shrink(sw, sh, paint) {
  const screen = GetDC(0);
  if (!screen) return null;
  const mem = CreateCompatibleDC(screen);
  const bmp = CreateCompatibleBitmap(screen, sw, sh);
  const old = SelectObject(mem, bmp);
  SetStretchBltMode(mem, HALFTONE);
  const ok = paint(mem, screen);
  SelectObject(mem, old);
  let lum = null;
  if (ok) {
    const bits = new Uint8Array(sw * sh * 4);
    if (GetDIBits(mem, bmp, 0, sh, bits, headOf(sw, sh), 0) === sh) {
      lum = new Uint8Array(sw * sh);
      for (let i = 0, j = 0; i < lum.length; i++, j += 4) {
        lum[i] = (bits[j] * 29 + bits[j + 1] * 150 + bits[j + 2] * 77) >> 8;
      }
    }
  }
  DeleteObject(bmp);
  DeleteDC(mem);
  ReleaseDC(0, screen);
  return lum;
}

/** Обычный снимок: видно всё, вместе с персонажами. */
const plain = ({ x, y, w, h, sw, sh }) => shrink(sw, sh, (mem, screen) => StretchBlt(mem, 0, 0, sw, sh, screen, x, y, w, h, SRCCOPY));

let lens = null; // функции лупы, null: на этом компьютере её нет
let want = null; // какой кусок сейчас снимает лупа
let seen = null;
try {
  const mag = koffi.load('magnification.dll');
  if (mag.func('int __stdcall MagInitialize()')()) {
    lens = {
      source: mag.func('int __stdcall MagSetWindowSource(intptr_t, RECT)'),
      skip: mag.func('int __stdcall MagSetWindowFilterList(intptr_t, uint32, int, intptr_t*)'),
      onImage: mag.func('int __stdcall MagSetImageScalingCallback(intptr_t, MagImageScaling*)'),
      // Windows зовёт нас прямо во время source() и даёт взглянуть на картинку, пока та в памяти.
      callback: koffi.register((_hwnd, from, head) => {
        const { w, h, sw, sh } = want;
        if (head.width !== w || head.height !== h) return 1;
        seen = shrink(sw, sh, (mem) => StretchDIBits(mem, 0, 0, sw, sh, 0, 0, w, h, from, headOf(head.stride / 4, h), 0, SRCCOPY) > 0);
        return 1;
      }, koffi.pointer(Scaling)),
    };
  }
} catch { /* останется обычный снимок */ }

let glass = null; // готовая лупа: { host, hwnd, key, at, pump }

function dropGlass() {
  if (!glass) return;
  clearInterval(glass.pump);
  DestroyWindow(glass.host);
  glass = null;
}

/** Невидимому окну тоже приходят письма от Windows и других программ. Если на них не отвечать, те будут ждать. */
function answer() {
  const msg = {};
  while (PeekMessageW(msg, 0, 0, 0, 1)) DispatchMessageW(msg);
  if (glass && Date.now() - glass.at > KEEP) dropGlass();
}

/**
 * Держим одну маленькую лупу: на каждую новую Windows навсегда тратит память размером с её картинку.
 * Кого пропускать, она слушает только до первого снимка, поэтому новую делаем, лишь когда сменился список.
 */
function takeGlass(skip) {
  const key = skip.join();
  if (glass && glass.key !== key) dropGlass();
  if (!glass) {
    const host = CreateWindowExW(0x80000 | 0x20 | 0x80 | 0x08000000, 'Static', '', 0x80000000, 0, 0, 8, 8, 0, 0, 0, null);
    if (!host) return null;
    const hwnd = CreateWindowExW(0, 'Magnifier', '', 0x40000000, 0, 0, 8, 8, host, 0, 0, null);
    if (!hwnd || !lens.skip(hwnd, 0, skip.length, skip) || !lens.onImage(hwnd, lens.callback)) { DestroyWindow(host); return null; }
    glass = { host, hwnd, key, at: 0, pump: setInterval(answer, 500) };
  }
  glass.at = Date.now();
  return glass.hwnd;
}

/** Кусок экрана без окошек из skip. */
function through(piece, skip) {
  const hwnd = takeGlass(skip);
  if (!hwnd) return null;
  const { x, y, w, h } = piece;
  want = piece;
  seen = null;
  // Размер меняем обоим окнам: если лупа окажется больше внешнего окна, Windows падает вместе с программой.
  for (const v of [glass.host, hwnd]) SetWindowPos(v, 0, 0, 0, w, h, 0x16); // не двигать, не менять порядок, не делать активным
  lens.source(hwnd, { left: x, top: y, right: x + w, bottom: y + h });
  const lum = seen;
  seen = null;
  if (!lum) dropGlass(); // в следующий раз попробуем с новой
  return lum;
}

const placeOf = (hwnd) => {
  const r = {};
  return IsWindowVisible(hwnd) && GetWindowRect(hwnd, r) ? r : null;
};

/** Обычный снимок, в котором места с персонажами заменены на то, что под ними. */
function without(job) {
  const { x, y, w, h, sw, sh, skip } = job;
  const before = skip.map(placeOf);
  const lum = plain(job);
  const out = { lum, lens: false };
  if (!lum) return out;
  const kx = w / sw;
  const ky = h / sh;
  for (const [i, hwnd] of skip.entries()) {
    const now = placeOf(hwnd);
    const a = before[i] || now;
    const b = now || a;
    if (!a) continue;
    const left = Math.max(0, Math.floor((Math.min(a.left, b.left) - MARGIN - x) / kx));
    const top = Math.max(0, Math.floor((Math.min(a.top, b.top) - MARGIN - y) / ky));
    const cols = Math.min(sw, Math.ceil((Math.max(a.right, b.right) + MARGIN - x) / kx)) - left;
    const rows = Math.min(sh, Math.ceil((Math.max(a.bottom, b.bottom) + MARGIN - y) / ky)) - top;
    if (cols <= 0 || rows <= 0) continue; // персонаж не здесь
    const px = Math.round(left * kx);
    const py = Math.round(top * ky);
    const piece = { x: x + px, y: y + py, w: Math.round((left + cols) * kx) - px, h: Math.round((top + rows) * ky) - py, sw: cols, sh: rows };
    const patch = lens && through(piece, skip);
    if (!patch) return { lum: null, lens: false, blind: true };
    for (let r = 0; r < rows; r++) lum.set(patch.subarray(r * cols, (r + 1) * cols), (top + r) * sw + left);
    out.lens = true;
  }
  return out;
}

parentPort.on('message', (job) => {
  const t = performance.now();
  let res = { lum: null };
  let error = null;
  try { res = job.skip.length ? without(job) : { lum: plain(job) }; } catch (e) { error = String(e); }
  parentPort.postMessage({ id: job.id, error, ms: performance.now() - t, ...res }, res.lum ? [res.lum.buffer] : []);
});
