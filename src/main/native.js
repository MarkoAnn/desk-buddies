'use strict';
// Прямой доступ к функциям Windows: какие окна открыты, где курсор, куда поставить персонажа.
// Все координаты здесь в физических пикселях.
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const dwmapi = koffi.load('dwmapi.dll');
const shcore = koffi.load('shcore.dll');

koffi.struct('RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
koffi.struct('LASTINPUTINFO', { cbSize: 'uint32', dwTime: 'uint32' });
koffi.struct('POINT', { x: 'int32', y: 'int32' });
koffi.struct('MONITORINFO', { cbSize: 'uint32', rcMonitor: 'RECT', rcWork: 'RECT', dwFlags: 'uint32' });

const GetTopWindow = user32.func('intptr_t __stdcall GetTopWindow(intptr_t)');
const GetWindow = user32.func('intptr_t __stdcall GetWindow(intptr_t, uint32)');
const IsWindow = user32.func('bool __stdcall IsWindow(intptr_t)');
const IsWindowVisible = user32.func('bool __stdcall IsWindowVisible(intptr_t)');
const IsIconic = user32.func('bool __stdcall IsIconic(intptr_t)');
const FindWindowExW = user32.func('intptr_t __stdcall FindWindowExW(intptr_t, intptr_t, str16, str16)');
const ShowWindow = user32.func('bool __stdcall ShowWindow(intptr_t, int)');
const IsZoomed = user32.func('bool __stdcall IsZoomed(intptr_t)');
const GetWindowRect = user32.func('bool __stdcall GetWindowRect(intptr_t, _Out_ RECT*)');
const GetClassNameW = user32.func('int __stdcall GetClassNameW(intptr_t, _Out_ uint16_t*, int)');
const GetWindowThreadProcessId = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr_t, _Out_ uint32*)');
const GetWindowLongW = user32.func('int32 __stdcall GetWindowLongW(intptr_t, int)');
const WinEventProc = koffi.proto('void __stdcall WinEventProc(intptr_t, uint32, intptr_t, int32, int32, uint32, uint32)');
const SetWinEventHook = user32.func('SetWinEventHook', 'intptr_t', ['uint32', 'uint32', 'intptr_t', koffi.pointer(WinEventProc), 'uint32', 'uint32', 'uint32']);
const UnhookWinEvent = user32.func('bool __stdcall UnhookWinEvent(intptr_t)');
const winmm = koffi.load('winmm.dll');
const timeBeginPeriod = winmm.func('uint32 __stdcall timeBeginPeriod(uint32)');
const timeEndPeriod = winmm.func('uint32 __stdcall timeEndPeriod(uint32)');
const PlaySoundW = winmm.func('bool __stdcall PlaySoundW(void*, intptr_t, uint32)');
const GetForegroundWindow = user32.func('intptr_t __stdcall GetForegroundWindow()');
const GetLastInputInfo = user32.func('bool __stdcall GetLastInputInfo(_Inout_ LASTINPUTINFO*)');
const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ POINT*)');
const SetWindowPos = user32.func('bool __stdcall SetWindowPos(intptr_t, intptr_t, int, int, int, int, uint32)');
const SetWindowDisplayAffinity = user32.func('bool __stdcall SetWindowDisplayAffinity(intptr_t, uint32)');
const MonitorEnumProc = koffi.proto('bool __stdcall MonitorEnumProc(intptr_t, intptr_t, void*, intptr_t)');
const EnumDisplayMonitors = user32.func('EnumDisplayMonitors', 'bool', ['intptr_t', 'void*', koffi.pointer(MonitorEnumProc), 'intptr_t']);
const GetDpiForMonitor = shcore.func('int32 __stdcall GetDpiForMonitor(intptr_t, int, _Out_ uint32*, _Out_ uint32*)');
const GetMonitorInfoW = user32.func('bool __stdcall GetMonitorInfoW(intptr_t, _Inout_ MONITORINFO*)');
const DwmRect = dwmapi.func('int32 __stdcall DwmGetWindowAttribute(intptr_t, uint32, _Out_ RECT*, uint32)');
const DwmInt = dwmapi.func('int32 __stdcall DwmGetWindowAttribute(intptr_t, uint32, _Out_ uint32*, uint32)');

const GW_HWNDNEXT = 2;
const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;
const WS_CAPTION = 0x00c00000;
const WS_EX_TRANSPARENT = 0x20;
const HWND_TOPMOST = -1;
const SWP = { NOSIZE: 1, NOMOVE: 2, NOZORDER: 4, NOACTIVATE: 0x10, NOOWNERZORDER: 0x200, NOSENDCHANGING: 0x400 };
const DESKTOP_CLASSES = new Set(['Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd']);
// Служебные окна самой Windows на весь экран: Alt+Tab, Пуск, выбор раскладки окон. Это не игра и не фильм.
const SHELL_OVERLAYS = new Set([
  'XamlExplorerHostIslandWindow', 'MultitaskingViewFrame', 'ForegroundStaging', 'TaskSwitcherWnd', 'Windows.UI.Core.CoreWindow',
  'Shell_InputSwitchTopLevelWindow', 'TopLevelWindowForOverflowXamlIsland', 'EdgeUiInputTopWndClass',
]);

const nameBuf = new Uint16Array(128);
function className(hwnd) {
  const n = GetClassNameW(hwnd, nameBuf, nameBuf.length);
  return String.fromCharCode(...nameBuf.subarray(0, n));
}

function pidOf(hwnd) {
  const out = [0];
  GetWindowThreadProcessId(hwnd, out);
  return out[0];
}

/** Видимые границы окна без невидимой рамки, которую Windows добавляет для тени. */
function frame(hwnd) {
  const r = {};
  if (DwmRect(hwnd, 9, r, 16) === 0 && r.right > r.left) return r;
  return GetWindowRect(hwnd, r) ? r : null;
}

/** Границы окна вместе с невидимой рамкой. Быстрее, чем frame. */
function bounds(hwnd) {
  const r = {};
  return GetWindowRect(hwnd, r) ? r : null;
}

function isCloaked(hwnd) {
  const out = [0];
  return DwmInt(hwnd, 14, out, 4) === 0 && out[0] !== 0;
}

/** Все мониторы: границы, рабочая область без панели задач и масштаб Windows. Главный идёт первым. */
function listMonitors() {
  const out = [];
  EnumDisplayMonitors(0, null, (h) => {
    const info = { cbSize: 40, rcMonitor: {}, rcWork: {}, dwFlags: 0 };
    if (GetMonitorInfoW(h, info)) {
      const x = [96];
      const y = [96];
      GetDpiForMonitor(h, 0, x, y);
      out.push({ rect: info.rcMonitor, work: info.rcWork, scale: x[0] / 96, primary: Boolean(info.dwFlags & 1) });
    }
    return true;
  }, 0);
  return out.sort((a, b) => b.primary - a.primary || a.rect.left - b.rect.left);
}

/** Обычные окна сверху вниз. Свои окна и сквозные накладки пропускаем. */
function listWindows(ownPids, allowed = new Set()) {
  const out = [];
  let guard = 0;
  for (let h = GetTopWindow(0); h && guard < 3000; h = GetWindow(h, GW_HWNDNEXT), guard++) {
    if (!IsWindowVisible(h) || IsIconic(h)) continue;
    if (GetWindowLongW(h, GWL_EXSTYLE) & WS_EX_TRANSPARENT) continue;
    const r = frame(h);
    if (!r || r.right - r.left < 90 || r.bottom - r.top < 60) continue;
    if (isCloaked(h)) continue;
    if (!allowed.has(h) && ownPids.has(pidOf(h))) continue;
    const cls = className(h);
    if (DESKTOP_CLASSES.has(cls) || SHELL_OVERLAYS.has(cls)) continue;
    out.push({ hwnd: h, cls, left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  }
  return out;
}

/**
 * Открыто ли на этом мониторе что-то во весь экран: игра, фильм, презентация.
 * Смотрим на верхнее большое окно, а не на активное: фильм может идти здесь, а мышка быть на другом мониторе.
 */
function fullscreenClass(windows, monitor) {
  const m = monitor.rect;
  const area = (m.right - m.left) * (m.bottom - m.top);
  for (const w of windows) {
    const over = Math.max(0, Math.min(w.right, m.right) - Math.max(w.left, m.left)) * Math.max(0, Math.min(w.bottom, m.bottom) - Math.max(w.top, m.top));
    if (over < area / 2) continue;
    if (w.left > m.left || w.top > m.top || w.right < m.right || w.bottom < m.bottom) return '';
    // Накрыло сразу несколько мониторов: это инструмент для скриншотов, а не игра. Не прячемся, вдруг снимают нас.
    if (w.left < m.left - 16 || w.top < m.top - 16 || w.right > m.right + 16 || w.bottom > m.bottom + 16) return '';
    const framed = (GetWindowLongW(w.hwnd, GWL_STYLE) & WS_CAPTION) === WS_CAPTION;
    return IsZoomed(w.hwnd) && framed ? '' : w.cls;
  }
  return '';
}

function place(hwnd, x, y, w, h) {
  SetWindowPos(hwnd, HWND_TOPMOST, x, y, w, h, SWP.NOACTIVATE | SWP.NOOWNERZORDER);
}

function move(hwnd, x, y) {
  SetWindowPos(hwnd, 0, x, y, 0, 0, SWP.NOSIZE | SWP.NOZORDER | SWP.NOACTIVATE | SWP.NOOWNERZORDER);
}

function cursor() {
  const p = {};
  GetCursorPos(p);
  return p;
}

/** Когда последний раз трогали мышь или клавиатуру. Что именно нажали, Windows здесь не говорит, и нам это не нужно. */
function lastInput() {
  const i = { cbSize: 8, dwTime: 0 };
  return GetLastInputInfo(i) ? i.dwTime : 0;
}

const inner = (hwnd) => FindWindowExW(hwnd, 0, 'Chrome_RenderWidgetHostHWND', null);

/** Дойдёт ли до окошка персонажа левый клик, см. takeClicks. */
function takesClicks(hwnd) {
  const h = inner(hwnd);
  return h !== 0 && IsWindowVisible(h);
}

/**
 * Клики принимает невидимое глазу внутреннее окно Chromium. Если окошко прятали, Electron показывает снова только внешнее,
 * а оно неактивное, и Windows левый клик по нему выбрасывает. Поэтому внутреннее показываем сами.
 */
function takeClicks(hwnd) {
  if (!takesClicks(hwnd)) ShowWindow(inner(hwnd), 8); // 8: показать, не делая активным
}

/** На время снимка убираем персонажей из кадра, чтобы видеть, что под ними. На самом экране ничего не мигает. */
function hideFromCapture(hwnd, hidden) {
  return SetWindowDisplayAffinity(hwnd, hidden ? 0x11 : 0);
}

let playing = null; // Windows читает звук прямо из этой памяти, поэтому держим её, пока он играет
/** Проигрывает WAV и сразу возвращается, не дожидаясь конца. */
function playSound(wav) {
  const ok = PlaySoundW(wav, 0, 0x7); // из памяти, не дожидаясь, без звука ошибки
  playing = wav;
  return ok;
}

/** Обычно таймеры Windows срабатывают с точностью 16 мс. Пока кто-то движется, просим точность 1 мс. */
let fine = false;
function fineTimer(on) {
  if (on === fine) return;
  fine = on;
  if (on) timeBeginPeriod(1); else timeEndPeriod(1);
}

// --- Слежка за сдвигом окна. Windows зовёт нас сама, сразу после того как окно сдвинулось. ---

const LOCATION_CHANGE = 0x800b;
const watched = new Map(); // hwnd -> { hook, fns }
let onMove = null;

/** Зовёт fn при каждом сдвиге окна. Возвращает функцию, которая прекращает слежку. */
function watch(hwnd, fn) {
  if (!onMove) {
    onMove = koffi.register((hook, event, h, object) => {
      const w = object === 0 ? watched.get(h) : null;
      if (!w) return;
      for (const f of [...w.fns]) { try { f(); } catch (e) { console.error('слежка за окном:', e); } }
    }, koffi.pointer(WinEventProc));
  }
  let w = watched.get(hwnd);
  if (!w) {
    const pid = [0];
    const thread = GetWindowThreadProcessId(hwnd, pid);
    w = { hook: SetWinEventHook(LOCATION_CHANGE, LOCATION_CHANGE, 0, onMove, pid[0], thread, 0), fns: new Set() };
    watched.set(hwnd, w);
  }
  w.fns.add(fn);
  return () => {
    if (!w.fns.delete(fn) || w.fns.size) return;
    watched.delete(hwnd);
    if (w.hook) UnhookWinEvent(w.hook);
  };
}

/** Зовёт fn, когда на передний план выходит другое окно (Alt+Tab, клик, новое окно). */
function onForeground(fn) {
  const cb = koffi.register(() => { try { fn(); } catch (e) { console.error('смена окна:', e); } }, koffi.pointer(WinEventProc));
  const hook = SetWinEventHook(3, 3, 0, cb, 0, 0, 2);
  return () => { if (hook) UnhookWinEvent(hook); koffi.unregister(cb); };
}

const isAlive = (h) => IsWindow(h) && IsWindowVisible(h) && !IsIconic(h) && !isCloaked(h);

module.exports = { playSound, takesClicks, takeClicks, listWindows, fullscreenClass, listMonitors, frame, bounds, className, place, move, cursor, lastInput, hideFromCapture, isAlive, watch, onForeground, fineTimer, GetForegroundWindow, pidOf };
