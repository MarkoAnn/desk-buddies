import { portrait } from '../pet/actor.js';

const $ = (id) => document.getElementById(id);
const { app } = window;
let status = null;

async function call(ch, data) {
  const r = await app.call(ch, data);
  $('note').hidden = !r.error;
  if (r.error) $('note').textContent = r.error;
  return r;
}

function friendLine(s) {
  if (!s.code) return 'Создай код и отправь другу. Он вставит его у себя, и вы увидите друг друга.';
  if (s.friend) return `${s.friend.name || 'Друг'} ${s.friend.away ? 'в сети, но сейчас не за компьютером.' : 'сейчас в сети.'}`;
  if (!s.servers.up) return 'Подключаюсь к интернету…';
  return 'Друга пока нет в сети. Код у вас должен быть одинаковый.';
}

function cell({ title, img, pressed, onPick, onForget }) {
  const wrap = document.createElement('div');
  wrap.className = 'cell';
  const b = document.createElement('button');
  b.className = 'pick';
  b.setAttribute('aria-pressed', String(pressed));
  const i = document.createElement('img');
  i.src = img;
  i.alt = '';
  const t = document.createElement('span');
  t.textContent = title;
  b.append(i, t);
  b.onclick = onPick;
  wrap.append(b);
  if (onForget) {
    const x = document.createElement('button');
    x.className = 'forget';
    x.textContent = '×';
    x.setAttribute('aria-label', `Убрать модель «${title}»`);
    x.onclick = onForget;
    wrap.append(x);
  }
  return wrap;
}

const TOGGLES = ['autostart', 'catchMouse', 'shown', 'shareAway', 'quack', 'shadow'];
function sliders() {
  $('size-text').textContent = $('size').value;
  $('ghost-text').textContent = `${$('ghost').value}%`;
}

let gridKey = '';
function render(s) {
  status = s;
  document.querySelector('.friend').classList.toggle('online', Boolean(s.friend));
  $('friend-line').textContent = friendLine(s);
  $('no-code').hidden = Boolean(s.code);
  $('has-code').hidden = !s.code;
  $('talk').hidden = !s.friend;
  $('code').textContent = s.code || '';
  if (document.activeElement !== $('name')) $('name').value = s.name;
  if (document.activeElement !== $('size')) $('size').value = s.size;
  if (document.activeElement !== $('ghost')) $('ghost').value = s.ghost;
  sliders();
  for (const key of TOGGLES) $(key).checked = s[key];
  $('version').textContent = s.version;

  const worn = s.custom ? s.custom.hash : s.model;
  const key = JSON.stringify([worn, s.library.map((x) => [x.hash, Boolean(x.thumb)])]);
  if (key === gridKey) return;
  gridKey = key;
  const cells = s.library.map((x) => cell({
    title: x.title, img: x.thumb || '../../assets/icon.png', pressed: worn === x.hash,
    onPick: () => call('choose', { custom: x.hash }), onForget: () => call('forget', x.hash),
  })).concat(s.roster.map((x) => cell({
    title: x.title, img: `../../assets/thumbs/${x.id}.png`, pressed: worn === x.id, onPick: () => call('choose', { model: x.id }),
  })));
  $('grid').replaceChildren(...cells);
}

$('new-code').onclick = () => call('code:new');
$('copy').onclick = async () => { await call('code:copy'); $('copy').textContent = 'Скопировано'; setTimeout(() => { $('copy').textContent = 'Скопировать'; }, 1600); };
$('leave').onclick = () => call('code:leave');
$('join').onsubmit = async (e) => { e.preventDefault(); const r = await call('code:join', $('join-code').value); if (!r.error) $('join-code').value = ''; };
let nameTimer = 0;
$('name').oninput = () => { clearTimeout(nameTimer); nameTimer = setTimeout(() => call('name', $('name').value), 500); };
$('size').oninput = sliders;
$('ghost').oninput = () => { sliders(); call('ghost', $('ghost').value); };
$('size').onchange = () => call('size', $('size').value);
for (const key of TOGGLES) $(key).onchange = (e) => call('toggle', { key, value: e.target.checked });
$('import').onclick = async () => {
  const r = await call('import');
  if (!r.item) return;
  try {
    const b = r.bytes;
    const { url } = await portrait(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), r.item.type);
    await call('thumb:save', { hash: r.item.hash, url });
    await call('choose', { custom: r.item.hash });
    if (r.item.size > 15 * 1024 * 1024) { $('note').hidden = false; $('note').textContent = 'Модель больше 15 МБ и другу не отправится: он увидит твоего последнего готового персонажа.'; }
  } catch (e) {
    await call('forget', r.item.hash);
    $('note').hidden = false;
    $('note').textContent = `Не получилось открыть эту модель: ${e.message}`;
  }
};

let saidTimer = 0;
function said(text) {
  $('said').textContent = text;
  clearTimeout(saidTimer);
  saidTimer = setTimeout(() => { $('said').textContent = ''; }, 3000);
}
$('say-form').onsubmit = async (e) => {
  e.preventDefault();
  if (!$('say').value.trim()) return;
  const r = await call('say', $('say').value);
  if (r.error) return;
  $('say').value = '';
  said('Отправлено: слова появятся над твоим персонажем.');
};
for (const b of document.querySelectorAll('[data-emote]')) b.onclick = async () => { const r = await call('emote', b.dataset.emote); if (!r.error) said('Отправлено.'); };
app.onFocus((id) => { if (id === 'say' && !$('talk').hidden) $('say').focus(); });

app.onStatus(render);
app.call('get').then((r) => r.status && render(r.status));
