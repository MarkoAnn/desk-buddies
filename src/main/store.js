'use strict';
// Настройки и свои модели. Всё лежит в папке программы в профиле пользователя.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULTS = { name: '', model: 'Cat', custom: null, size: 125, sizing: 2, ghost: 30, shareAway: true, quack: true, shadow: true, code: null, autostart: true, catchMouse: true, shown: true, trayHint: false, library: [], welcomed: false };
const MAX_LOCAL = 60 * 1024 * 1024;

class Store {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'settings.json');
    this.models = path.join(dir, 'models');
    fs.mkdirSync(this.models, { recursive: true });
    this.data = { ...DEFAULTS };
    // Если компьютер выключился посреди записи и файл испорчен, берём предыдущую копию.
    for (const file of [this.file, `${this.file}.bak`]) {
      try {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        // До версии 1.5 персонажи были в полтора раза крупнее: один раз уменьшаем тот рост, что был выбран.
        if (saved.size && !saved.sizing) saved.size = Math.max(70, Math.round(saved.size / 7.5) * 5);
        Object.assign(this.data, saved, { sizing: 2 });
        break;
      } catch { /* первый запуск или файл повреждён */ }
    }
  }

  save(patch) {
    Object.assign(this.data, patch);
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    try { JSON.parse(fs.readFileSync(this.file, 'utf8')); fs.copyFileSync(this.file, `${this.file}.bak`); } catch { /* копируем только целый файл */ }
    fs.renameSync(tmp, this.file);
  }

  modelPath(hash, type) { return path.join(this.models, `${hash}.${type}`); }

  readModel(hash) {
    for (const type of ['glb', 'png']) {
      const p = this.modelPath(hash, type);
      if (fs.existsSync(p)) return { bytes: fs.readFileSync(p), type };
    }
    return null;
  }

  writeModel(hash, bytes) {
    const type = sniff(bytes);
    if (!type) return null;
    fs.writeFileSync(this.modelPath(hash, type), bytes);
    return type;
  }

  importFile(file) {
    if (fs.statSync(file).size > MAX_LOCAL) throw new Error('Файл больше 60 МБ. Найди версию модели полегче.');
    const bytes = fs.readFileSync(file);
    const type = sniff(bytes);
    if (!type) throw new Error('Подходят только модели GLB и картинки PNG.');
    if (type === 'glb') checkGlb(bytes);
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    this.writeModel(hash, bytes);
    const item = { hash, type, size: bytes.length, title: path.basename(file, path.extname(file)).slice(0, 40) };
    if (!this.data.library.some((x) => x.hash === hash)) this.save({ library: [...this.data.library, item] });
    return item;
  }

  forget(hash) {
    const item = this.data.library.find((x) => x.hash === hash);
    if (!item) return;
    const patch = { library: this.data.library.filter((x) => x.hash !== hash) };
    if (this.data.custom && this.data.custom.hash === hash) patch.custom = null;
    this.save(patch);
    fs.rmSync(this.modelPath(hash, item.type), { force: true });
  }
}

/** Программа раньше называлась Sosediki. При первом запуске забираем оттуда настройки, код и свои модели. */
function adopt(dir, old) {
  if (fs.existsSync(path.join(dir, 'settings.json')) || !fs.existsSync(path.join(old, 'settings.json'))) return false;
  try {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(path.join(old, 'models'))) fs.cpSync(path.join(old, 'models'), path.join(dir, 'models'), { recursive: true });
    fs.copyFileSync(path.join(old, 'settings.json'), path.join(dir, 'settings.json'));
    return true;
  } catch (e) { console.error('старые настройки не перенеслись:', e); return false; }
}

function sniff(b) {
  if (b.length > 20 && b.toString('latin1', 0, 4) === 'glTF') return 'glb';
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47) return 'png';
  return null;
}

function checkGlb(b) {
  let json;
  try { json = JSON.parse(b.toString('utf8', 20, 20 + b.readUInt32LE(12))); } catch { throw new Error('Этот файл GLB повреждён.'); }
  const packed = (json.extensionsRequired || []).filter((e) => /draco|meshopt|basisu/i.test(e));
  if (packed.length) throw new Error('Эта модель сжата особым способом. Скачай её без сжатия (без Draco).');
  if (!(json.meshes || []).length) throw new Error('В этом файле нет самой модели.');
}

module.exports = { Store, adopt, sniff };
