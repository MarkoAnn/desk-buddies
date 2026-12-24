'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, Tray, Menu, ipcMain, dialog, nativeImage, screen, clipboard, powerMonitor } = require('electron');

const arg = (name) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : null; };
const profile = arg('profile-dir'); // отдельный профиль нужен, чтобы запустить две копии для проверки
if (profile) app.setPath('userData', path.resolve(profile));
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion'); // слежка Chromium за перекрытием окон: персонажи всегда сверху, она только тратит процессор
if (!app.requestSingleInstanceLock() || process.argv.includes('--quit')) app.exit(0);

require('./log').keepLog(path.join(app.getPath('userData'), 'log.txt'));
process.on('uncaughtException', (e) => console.error('непредвиденная ошибка:', e));
process.on('unhandledRejection', (e) => console.error('непредвиденная ошибка:', e));

const { World } = require('./world');
const { Pet } = require('./pet');
const { Link, cleanText } = require('./link');
const { Store, adopt } = require('./store');
const { Updates } = require('./updates');
const { createCode, normalizeCode } = require('./secret');
const native = require('./native');
const roster = require('./roster');

const ASSETS = path.join(__dirname, '../../assets');
const debugFile = arg('debug-file');
const brokers = arg('brokers');

let delay = null; let store; let world; let updates; let link; let me; let friend; let tray; let settings;
let away = false; let locked = false; let heardAt = 0; let quack = null; let quacks = 0; let quacking = null;
const toTell = []; const toRepeat = []; let tellAt = 0; // слова друга: ждут очереди и ждут человека
let friendProfile = null; let servers = { up: 0, total: 0 }; let quitting = false;

app.on('second-instance', (_e, argv) => { if (argv.includes('--quit')) app.quit(); else openSettings(); }); // --quit присылает установщик новой версии
app.on('window-all-closed', () => { /* живём возле часов */ });

app.whenReady().then(startUp).catch((e) => {
  console.error('не удалось запуститься:', e);
  dialog.showErrorBox('Desk Buddies', `Программа не смогла запуститься. Попробуй установить её заново.\n\n${e.message}`);
  app.exit(1);
});

async function startUp() {
  const moved = !profile && adopt(app.getPath('userData'), path.join(app.getPath('appData'), 'Sosediki'));
  store = new Store(app.getPath('userData'));
  world = new World();
  world.catchMouse = store.data.catchMouse;
  world.paused = !store.data.shown;
  world.ghost = store.data.ghost / 100;
  updates = new Updates({ onChange: refreshTray, beforeInstall: goodbye });

  me = new Pet('me', world.mover);
  me.onCrash = () => me.endDrag(world);
  me.name = store.data.name;
  me.wanted = true;
  world.pets.push(me);
  me.setUserSize(store.data.size);
  me.setShadow(store.data.shadow);
  await me.setModel(...ownModel());
  world.start();

  link = new Link({ readFile: (hash) => { const m = store.readModel(hash); return m && m.bytes; }, brokers: brokers ? brokers.split(',') : undefined });
  link.on('friend', onFriend);
  link.on('event', onFriendEvent);
  link.on('file', async (hash, bytes) => { if (store.writeModel(hash, bytes)) await dressFriend(); });
  link.on('progress', (p) => { if (friend) friend.say(`переодеваюсь… ${Math.round(p * 100)}%`, 4000); });
  link.on('servers', (s) => { servers = s; pushStatus(); });
  link.on('log', (m) => console.log('связь:', m));
  if (store.data.code) link.start(store.data.code, myProfile());

  makeTray();
  applyAutostart();
  if (moved) hint('Настройки перенесены', 'Старую программу Sosediki можно удалить в параметрах Windows: она больше не нужна.');
  for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) screen.on(ev, () => world.lookScreens());
  powerMonitor.on('suspend', () => { link.stop(); world.nap(true); });
  powerMonitor.on('resume', () => { if (!locked) world.nap(false); if (store.data.code) link.start(store.data.code, myProfile()); });
  powerMonitor.on('lock-screen', () => { locked = true; world.nap(true); checkAway(); });
  powerMonitor.on('unlock-screen', () => { locked = false; world.nap(false); checkAway(); });
  setInterval(checkAway, 2000);

  if (!store.data.welcomed && !process.argv.includes('--no-welcome')) openSettings();
  if (debugFile) { delay = require('node:perf_hooks').monitorEventLoopDelay({ resolution: 5 }); delay.enable(); setInterval(writeDebug, 250); }
  if (debugFile && arg('wander')) setInterval(() => { for (const p of world.pets) if (p.mode === 'rest') p.moveAfter = 0; }, Number(arg('wander')) * 1000);
  if (debugFile && arg('meet')) setInterval(() => { world.duo.at = 0; }, Number(arg('meet')) * 1000);
  if (debugFile && arg('script')) setTimeout(async () => { openSettings(); await new Promise((r) => setTimeout(r, 1500)); console.log('сценарий:', JSON.stringify(await settings.webContents.executeJavaScript(fs.readFileSync(arg('script'), 'utf8')))); }, 5000);
  if (debugFile && arg('nap')) setInterval(() => world.nap(!world.napping), Number(arg('nap')) * 1000);
  if (debugFile && process.argv.includes('--test-update')) testUpdate();
}

app.on('before-quit', async (e) => {
  if (quitting) return;
  e.preventDefault();
  await goodbye();
  app.exit(0);
});

async function goodbye() {
  if (quitting) return;
  quitting = true;
  if (link) await link.stopAndFlush(); // друг сразу увидит, что нас нет
  if (world) await world.stop();
  for (const p of world ? world.pets : []) p.destroy();
}

// --- Персонажи ---

function builtin(id) {
  const known = roster.some((r) => r.id === id) ? id : 'Cat';
  return [fs.readFileSync(path.join(ASSETS, 'models', `${known}.glb`)), 'glb'];
}

function ownModel() {
  const c = store.data.custom;
  const m = c && store.readModel(c.hash);
  return m ? [m.bytes, m.type] : builtin(store.data.model);
}

const AWAY = 600; // секунд

/** Если десять минут никто не трогает мышь и клавиатуру, персонаж засыпает, а у друга на экране это тоже видно. */
function checkAway() {
  world.idle = debugFile && arg('idle') ? (Date.now() % 30000 > 15000 ? Number(arg('idle')) : 0) : powerMonitor.getSystemIdleTime();
  if (!locked && world.idle < 5 && toRepeat.length) toTell.push(...toRepeat.splice(0));
  tellNext();
  const now = locked || world.idle >= AWAY;
  if (now === away) return;
  away = now;
  me.doze(away);
  if (store.data.shareAway) link.setMe(myProfile());
}

// --- Приветы и сообщения ---

const EMOTES = { wave: ['wave', 'привет!', 3], heart: ['happy', '♥ ♥ ♥', 3.5], dance: ['dance', '♪ ♫', 8], say: ['wave', '', 3] };

const sayTime = (text) => Math.min(14000, 4500 + text.length * 90);

function perform(p, name, text) {
  const [act, words, sec] = EMOTES[name];
  p.greet(Date.now(), act, sec);
  const said = text || words;
  p.tell(said, text ? sayTime(said) : 2600);
}

/** Мой персонаж делает это здесь и на экране у друга. */
function sendEmote(name, text = '') {
  perform(me, name, text);
  if (name === 'dance' && friend) friend.greet(Date.now(), 'dance', 8);
  link.sendEvent(name, text);
}

/**
 * Нажали на персонажа друга: зовём его, и у него на компьютере раздаётся «кря».
 * Летит как обычное «помахать» с пометкой: если у друга старая версия, мой персонаж ему просто помашет.
 */
const QUACK = 'кря';
function callFriend() {
  friend.greet(Date.now(), 'happy', 2);
  perform(me, 'wave', 'кря!');
  link.sendEvent('wave', QUACK); // каждое нажатие: кряками можно засыпать
}

const QUACK_GAP = 100; // сам кряк умещается примерно в столько миллисекунд, дальше тихий хвост

/** Друг зовёт. Кряки, пришедшие разом, играем по очереди, чтобы был слышен каждый. Когда компьютер заблокирован, молчим. */
function playQuacks() {
  if (!store.data.quack || locked) quacks = 0;
  if (!quacks || quacking) return;
  quacks--;
  quacking = setTimeout(() => { quacking = null; playQuacks(); }, QUACK_GAP);
  try {
    quack = quack || fs.readFileSync(path.join(ASSETS, 'quack.wav'));
    native.playSound(quack);
  } catch (e) { console.error('кряк не прозвучал:', e); }
}

/** Слова друга показываем по одному. Если за компьютером никого, повторим, когда человек вернётся. */
function tellNext() {
  if (!toTell.length || locked || world.napping || Date.now() < tellAt) return;
  const speaker = [friend, me].find((p) => p && p.visible && p.mode !== 'slip');
  if (!speaker) return; // персонажи спрятаны: подождём
  const m = toTell.shift();
  if (world.idle > 60 && toRepeat.length < 10) toRepeat.push(m);
  const words = speaker === friend ? m.text : `${m.from}: ${m.text}`; // друг уже ушёл, передаёт мой персонаж
  perform(speaker, 'say', words);
  tellAt = Date.now() + sayTime(words) + 300;
  setTimeout(tellNext, tellAt - Date.now() + 20);
}

function onFriendEvent(name, text) {
  if (!friend || !Object.hasOwn(EMOTES, name)) return;
  if (name === 'say') {
    if (text && toTell.length < 10) toTell.push({ text, from: friend.name });
    tellNext();
    return;
  }
  const calls = name === 'wave' && text === QUACK;
  if (calls) { quacks = Math.min(quacks + 1, 15); playQuacks(); } // не больше полутора секунд про запас: друг перестал, и мы скоро замолчим
  if (Date.now() - heardAt < 400) return; // случайная очередь из десятков сообщений не должна мельтешить
  heardAt = Date.now();
  perform(friend, name, calls ? 'кря!' : '');
  if (name === 'dance') me.greet(Date.now(), 'dance', 8);
}

function myProfile() {
  const { name, model, custom, shareAway } = store.data;
  return { name, model, ...(away && shareAway ? { away: true } : {}), ...(custom ? { custom: { hash: custom.hash, type: custom.type, size: custom.size } } : {}) };
}

async function onFriend(p) {
  const came = p && !friendProfile;
  friendProfile = p;
  pushStatus();
  if (!p) {
    if (friend) { friend.wanted = false; friend.depart(world); }
    return;
  }
  if (!friend) {
    friend = new Pet('friend', world.mover);
    friend.onCrash = () => friend.endDrag(world);
    friend.setUserSize(store.data.size);
    friend.setShadow(store.data.shadow);
    world.pets.push(friend);
  }
  friend.name = p.name || 'Друг';
  friend.sync();
  friend.doze(Boolean(p.away));
  await dressFriend();
  if (!friendProfile) return; // успел уйти, пока грузилась модель
  friend.wanted = true;
  world.refreshPets();
  if (came) setTimeout(() => friend && friend.say('привет!'), 900);
}

async function dressFriend() {
  if (!friend || !friendProfile) return;
  const { custom, model } = friendProfile;
  const key = custom ? custom.hash : model;
  if (friend.wears === key) return;
  const own = custom && store.readModel(custom.hash);
  if (custom && !own) link.requestFile(custom.hash, custom.size);
  friend.wears = own || !custom ? key : model;
  await friend.setModel(...(own ? [own.bytes, own.type] : builtin(model)));
}

async function changeMe() {
  await me.setModel(...ownModel());
  link.setMe(myProfile());
}

const petOf = (e) => world.pets.find((p) => !p.win.isDestroyed() && p.win.webContents === e.sender);
const onPet = (ch, fn) => ipcMain.on(ch, (e, data) => { const p = petOf(e); if (p) fn(p, data); });

onPet('pet:ready', (p, d) => { p.caps = d.clips; p.ratio = Math.max(0.6, Math.min(1.25, Number(d.ratio) || 0.8)); p.setStride(Number(d.stride)); world.requestScan(400); });
onPet('pet:failed', (p, m) => {
  console.error('модель не открылась:', m);
  p.setModel(...builtin(p === me ? store.data.model : friendProfile ? friendProfile.model : 'Cat'));
});
onPet('pet:hover', (p, v) => p.setHover(Boolean(v)));
onPet('pet:drag', (p, v) => { if (v) p.startDrag(world); else p.endDrag(world); });
onPet('pet:wheel', (p) => p.letPass(world));
onPet('pet:poke', (p) => {
  p.bothered = 0; // гладят, а не гонят
  if (p === me) { p.greet(Date.now(), 'happy'); p.say(['♥', 'мур', 'хи-хи', '✿', 'ой!'][Math.floor(Math.random() * 5)]); return; }
  if (friendProfile) callFriend();
});
onPet('pet:menu', (p) => {
  const name = friendProfile && (friendProfile.name || 'друг');
  world.menu = true;
  Menu.buildFromTemplate([
    ...(name ? [
      { label: 'Помахать', click: () => sendEmote('wave') },
      { label: 'Послать сердечко', click: () => sendEmote('heart') },
      { label: 'Потанцевать вместе', click: () => sendEmote('dance') },
      { label: 'Написать…', click: () => openSettings('say') },
      { type: 'separator' },
    ] : []),
    { label: p === me ? 'Пересесть в другое место' : 'Пусть пересядет', click: () => p.stroll(world, true) },
    { label: 'Настройки', click: () => openSettings() },
    { label: 'Спрятать персонажей', click: () => showPets(false) },
  ]).popup({ callback: () => { world.menu = false; } });
});

// --- Значок возле часов ---

function trayMenu() {
  return Menu.buildFromTemplate([
    { label: 'Настройки', click: () => openSettings() },
    { label: 'Запускать при старте Windows', type: 'checkbox', checked: store.data.autostart, click: (item) => setAutostart(item.checked) },
    { label: updates.busy || 'Проверить обновления', enabled: !updates.busy, click: () => updates.check() },
    { type: 'separator' },
    { label: 'Закрыть', click: () => app.quit() },
  ]);
}

function showPets(on) {
  store.save({ shown: on });
  world.paused = !on;
  if (on) world.requestScan(0); // пока прятались, экран не снимали: сначала посмотрим, где свободно, потом появимся
  else world.refreshPets();
  pushStatus();
  if (!on) hint('Персонажи спрятались', 'Вернуть их можно в настройках: нажми на значок возле часов.');
}

function setAutostart(on) {
  store.save({ autostart: on });
  applyAutostart();
  pushStatus();
}

function hint(title, content) {
  if (tray) tray.displayBalloon({ title, content, icon: nativeImage.createFromPath(path.join(ASSETS, 'icon.png')) });
}

function makeTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, 'tray.png')));
  tray.on('click', () => openSettings());
  refreshTray();
}

function refreshTray() {
  if (!tray || tray.isDestroyed()) return;
  tray.setToolTip(updates.busy || `Desk Buddies${friendProfile ? ` · ${friendProfile.name || 'друг'} в сети` : ''}`);
  tray.setContextMenu(trayMenu());
}

function applyAutostart() {
  if (!app.isPackaged || profile) return; // во время разработки автозапуск не трогаем
  app.setLoginItemSettings({ openAtLogin: store.data.autostart });
}

// --- Окно настроек ---

function openSettings(focus = '') {
  if (settings) { if (settings.isMinimized()) settings.restore(); settings.show(); settings.focus(); settings.webContents.send('focus', focus); return; }
  settings = new BrowserWindow({
    width: 1000, height: 780, minWidth: 560, minHeight: 480, title: 'Desk Buddies', backgroundColor: '#f3ecdf', autoHideMenuBar: true, show: false,
    icon: path.join(ASSETS, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, '../settings/preload.js'), contextIsolation: true, sandbox: true },
  });
  settings.removeMenu();
  settings.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  settings.webContents.on('will-navigate', (e) => e.preventDefault());
  const hwnd = Number(settings.getNativeWindowHandle().readBigInt64LE());
  world.friendlyWindows.add(hwnd);
  // Свернуть или закрыть окно не значит выйти: программа остаётся возле часов.
  const toTray = () => {
    if (quitting || store.data.trayHint) return;
    store.save({ trayHint: true });
    hint('Desk Buddies остаются возле часов', 'Нажми на значок с котиком, чтобы снова открыть настройки.');
  };
  settings.on('minimize', () => { settings.hide(); toTray(); });
  settings.on('closed', () => { world.friendlyWindows.delete(hwnd); settings = null; toTray(); });
  settings.once('ready-to-show', () => { settings.show(); settings.webContents.send('focus', focus); });
  settings.loadFile(path.join(__dirname, '../settings/settings.html'));
  store.save({ welcomed: true });
}

function status() {
  return { ...store.data, roster, friend: friendProfile, servers, version: app.getVersion() };
}
function pushStatus() {
  if (settings) settings.webContents.send('status', status());
  refreshTray();
}

const handle = (ch, fn) => ipcMain.handle(ch, async (e, data) => {
  if (!settings || e.sender !== settings.webContents) return { error: 'нет доступа' };
  try { return { ok: true, ...(await fn(data)) }; } catch (err) { return { error: err.message }; }
});

handle('get', () => ({ status: status() }));
handle('choose', async ({ model, custom }) => {
  if (custom) {
    const item = store.data.library.find((x) => x.hash === custom);
    if (!item) throw new Error('Эта модель не нашлась.');
    store.save({ custom: item });
  } else if (roster.some((r) => r.id === model)) store.save({ model, custom: null });
  await changeMe();
  pushStatus();
});
handle('name', (name) => {
  store.save({ name: String(name).trim().slice(0, 24) });
  me.name = store.data.name;
  me.sync();
  link.setMe(myProfile());
});
handle('size', (v) => {
  store.save({ size: Math.max(70, Math.min(300, Math.round(Number(v) || 125))) });
  for (const p of world.pets) p.setUserSize(store.data.size);
  world.requestScan(300);
});
handle('ghost', (v) => {
  store.save({ ghost: Math.max(10, Math.min(100, Math.round(Number(v) || 30))) });
  world.ghost = store.data.ghost / 100;
});
const needNet = () => { if (!servers.up) throw new Error('Сейчас нет интернета, попробуй чуть позже.'); };
handle('say', (text) => {
  const clean = cleanText(text);
  if (!clean) return;
  if (!friendProfile) throw new Error('Друга сейчас нет в сети, сообщение не дойдёт.');
  needNet();
  sendEmote('say', clean);
});
handle('emote', (name) => { needNet(); if (friendProfile && Object.hasOwn(EMOTES, name) && name !== 'say') sendEmote(name); });
handle('toggle', ({ key, value }) => {
  if (key === 'autostart') { setAutostart(Boolean(value)); return; }
  if (key === 'shown') { showPets(Boolean(value)); return; }
  if (key === 'shareAway') { store.save({ shareAway: Boolean(value) }); link.setMe(myProfile()); pushStatus(); return; }
  if (key === 'shadow') { store.save({ shadow: Boolean(value) }); for (const p of world.pets) p.setShadow(store.data.shadow); pushStatus(); return; }
  if (key === 'quack') { store.save({ quack: Boolean(value) }); pushStatus(); return; }
  if (key !== 'catchMouse') return;
  store.save({ catchMouse: Boolean(value) });
  world.catchMouse = store.data.catchMouse;
  pushStatus();
});
handle('code:new', () => {
  const code = createCode();
  store.save({ code });
  link.start(code, myProfile());
  pushStatus();
});
handle('code:join', (text) => {
  const code = normalizeCode(text);
  if (!code) throw new Error('Код должен состоять из 20 букв и цифр. Проверь, всё ли скопировалось.');
  store.save({ code });
  link.start(code, myProfile());
  pushStatus();
});
handle('code:copy', () => { clipboard.writeText(store.data.code || ''); });
handle('code:leave', () => { store.save({ code: null }); link.stop(); pushStatus(); });
handle('import', async () => {
  const r = await dialog.showOpenDialog(settings, { title: 'Выбери модель', properties: ['openFile'], filters: [{ name: 'Модель GLB или рисунок PNG', extensions: ['glb', 'png'] }] });
  if (r.canceled) return {};
  const item = store.importFile(r.filePaths[0]);
  return { item, bytes: store.readModel(item.hash).bytes };
});
handle('thumb:save', ({ hash, url }) => {
  if (!store.data.library.some((x) => x.hash === hash) || !/^data:image\/png;base64,/.test(url)) return;
  store.save({ library: store.data.library.map((x) => (x.hash === hash ? { ...x, thumb: url } : x)) });
  pushStatus();
});
handle('forget', async (hash) => {
  const worn = store.data.custom && store.data.custom.hash === hash;
  store.forget(hash);
  if (worn) await changeMe();
  pushStatus();
});

// --- Проверка во время разработки ---

async function testUpdate() {
  try {
    const v = await updates.find();
    console.log('обновление: стоит', app.getVersion(), 'найдено', v || 'ничего новее');
    if (v) console.log('обновление скачано и проверено:', (await updates.download()).map((f) => path.basename(f)).join());
  } catch (e) { console.log('обновление, ошибка:', require('./updates').say(e), '|', String(e.message).slice(0, 300)); }
}

function writeDebug() {
  if (settings && !settings.shot) { settings.shot = true; setTimeout(async () => fs.writeFileSync(`${debugFile}.settings.png`, (await settings.webContents.capturePage()).toPNG()), 2500); }
  const data = {
    at: Date.now(), scans: world.scans, peeks: world.peeks, scanMs: world.scanMs, appears: world.appears || 0, paused: world.paused, menu: trayMenu().items.map((i) => (i.type === 'separator' ? '-' : `${i.type === 'checkbox' ? (i.checked ? '[x] ' : '[ ] ') : ''}${i.label}`)),
    screens: world.screens.map((s) => ({ rect: s.rect, work: s.work, scale: s.scale, fullscreen: s.fullscreen, scanned: Boolean(s.grid) })), explorer: world.explorer, servers,
    friend: friendProfile,
stall: [delay.percentile(99) / 1e6, delay.max / 1e6], load: app.getAppMetrics().map((m) => [m.type, m.cpu.cumulativeCPUUsage, m.memory.workingSetSize, m.pid]), idle: world.idle, away, front: world.front, focus: world.focus, calm: world.calm, napping: world.napping, ghost: world.ghost, mover: world.mover.alive, pets: world.pets.map((p) => ({ who: p.who, mode: p.mode, act: p.act, alpha: p.alpha, snooze: p.snooze, dir: p.dir, share: p.share, under: p.under, keep: p.keep, seek: p.seek, heading: p.heading, banned: p.banned.length, stir: world.gridFor(p) ? p.stirred(world) : null, doubt: p.doubt, stride: p.stride, pos: p.pos, size: p.size, base: p.base, corner: p.corner, crowded: p.crowded, caps: p.caps, wears: p.wears, hwnd: p.hwnd, visible: p.win.isVisible(), rect: native.frame(p.hwnd) })),
  };
  fs.writeFile(`${debugFile}.tmp`, JSON.stringify(data), () => fs.rename(`${debugFile}.tmp`, debugFile, () => {}));
}
