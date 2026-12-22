'use strict';
// Небольшой журнал рядом с настройками: если что-то пойдёт не так, по нему можно понять, что именно.
// Ни сообщения другу, ни код, ни содержимое экрана сюда не попадают.
const fs = require('node:fs');

const LIMIT = 200 * 1024;
const QUIET = 10 * 60 * 1000; // одну и ту же запись не повторяем чаще

function keepLog(file) {
  const seen = new Map();
  const words = (x) => (x && x.stack ? x.stack : typeof x === 'object' ? JSON.stringify(x) : String(x));
  let size = 0;
  try { size = fs.statSync(file).size; } catch { /* журнала ещё нет */ }
  const write = (text) => {
    const now = Date.now();
    if (now - (seen.get(text) || 0) < QUIET) return;
    if (seen.size > 200) seen.clear();
    seen.set(text, now);
    const line = `${new Date(now).toISOString()} ${text}\n`;
    try {
      if (size > LIMIT) { fs.renameSync(file, file.replace(/\.txt$/, '.old.txt')); size = 0; }
      fs.appendFileSync(file, line);
      size += Buffer.byteLength(line);
    } catch { /* диск занят или переполнен: журнал не важнее программы */ }
  };
  for (const level of ['log', 'warn', 'error']) {
    const say = console[level].bind(console);
    console[level] = (...a) => { try { say(...a); } catch { /* некуда писать */ } write(a.map(words).join(' ')); };
  }
}

module.exports = { keepLog };
