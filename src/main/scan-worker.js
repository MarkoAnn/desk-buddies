'use strict';
// Отдельный поток: делает сильно уменьшенный чёрно-белый снимок экрана.
// Снимок живёт только в памяти этой программы: никуда не сохраняется и никому не отправляется.
const { parentPort } = require('node:worker_threads');
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const gdi32 = koffi.load('gdi32.dll');

koffi.struct('BITMAPINFOHEADER', {
  biSize: 'uint32', biWidth: 'int32', biHeight: 'int32', biPlanes: 'uint16', biBitCount: 'uint16',
  biCompression: 'uint32', biSizeImage: 'uint32', biXPelsPerMeter: 'int32', biYPelsPerMeter: 'int32',
  biClrUsed: 'uint32', biClrImportant: 'uint32',
});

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

const HALFTONE = 4;
const SRCCOPY = 0x00cc0020;

function grab({ x, y, w, h, sw, sh }) {
  const screen = GetDC(0);
  if (!screen) return null;
  const mem = CreateCompatibleDC(screen);
  const bmp = CreateCompatibleBitmap(screen, sw, sh);
  const old = SelectObject(mem, bmp);
  SetStretchBltMode(mem, HALFTONE);
  const ok = StretchBlt(mem, 0, 0, sw, sh, screen, x, y, w, h, SRCCOPY);
  SelectObject(mem, old);
  let lum = null;
  if (ok) {
    const bits = new Uint8Array(sw * sh * 4);
    const head = {
      biSize: 40, biWidth: sw, biHeight: -sh, biPlanes: 1, biBitCount: 32, biCompression: 0,
      biSizeImage: 0, biXPelsPerMeter: 0, biYPelsPerMeter: 0, biClrUsed: 0, biClrImportant: 0,
    };
    if (GetDIBits(mem, bmp, 0, sh, bits, head, 0) === sh) {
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

parentPort.on('message', (job) => {
  const t = performance.now();
  let lum = null;
  let error = null;
  try { lum = grab(job); } catch (e) { error = String(e); }
  parentPort.postMessage({ id: job.id, lum, error, ms: performance.now() - t }, lum ? [lum.buffer] : []);
});
