'use strict';
// Запускает click.test.js в настоящем Electron. Окошко персонажа прячем и показываем за краем экрана и смотрим, дойдёт ли до него левый клик.
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const koffi = require('koffi');
const { app } = require('electron');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'desk-buddies-test-')));
const { Body } = require('../../src/main/body');
const native = require('../../src/main/native');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const body = new Body('me', { alive: true, drive() {}, free() {}, wake() {} });
  await body.loaded;
  body.pos = { x: -20000, y: -20000 };
  const out = {};
  const show = async () => { body.resize(); body.win.showInactive(); body.resize(); await wait(200); };
  const hide = async () => { body.setHover(false); body.win.hide(); await wait(200); };
  const moveOver = () => { const r = body.rect; body.mode = 'rest'; body.sendCursor({ x: r.x + r.w / 2, y: r.y + r.h / 2 }, true); };
  const catches = async () => { body.setHover(true); await wait(50); moveOver(); return native.takesClicks(body.hwnd); };
  await show();
  out.first = await catches();
  await hide();
  await show();
  out.broken = !native.takesClicks(body.hwnd); // та самая беда Electron: окошко видно, а внутреннее осталось скрытым
  out.second = await catches();
  await hide();
  await show();
  out.third = await catches();
  const user32 = koffi.load('user32.dll');
  const inner = user32.func('intptr_t __stdcall FindWindowExW(intptr_t, intptr_t, str16, str16)')(body.hwnd, 0, 'Chrome_RenderWidgetHostHWND', null);
  user32.func('bool __stdcall ShowWindow(intptr_t, int)')(inner, 0); // внутреннее окно спряталось прямо под курсором
  out.lost = !native.takesClicks(body.hwnd);
  moveOver();
  out.healed = native.takesClicks(body.hwnd);
  body.setHover(false);
  await wait(50);
  out.after = native.takesClicks(body.hwnd);
  console.log(`ИТОГ ${JSON.stringify(out)}`);
  body.destroy();
  app.exit(0);
}).catch((e) => { console.log('ОШИБКА', e.stack); app.exit(1); });
