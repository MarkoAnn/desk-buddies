'use strict';
// Обновления из последнего релиза на GitHub. Файл проверяется по контрольной сумме из того же релиза.
const { app, dialog } = require('electron');

const say = (e) => {
  const m = String((e && (e.code || e.message)) || e);
  if (/ENOTFOUND|ETIMEDOUT|ECONN|EAI_AGAIN|ERR_INTERNET|ERR_NAME|ERR_NETWORK|ERR_CONNECTION|ERR_TIMED|ERR_ADDRESS/i.test(m)) return 'Нет связи с GitHub. Проверь интернет и попробуй ещё раз.';
  if (/404|NO_PUBLISHED|LATEST_VERSION/i.test(m)) return 'Репозиторий на GitHub закрыт, поэтому новую версию отсюда не видно. Проверка заработает, когда его откроют.';
  if (/checksum|sha512/i.test(m)) return 'Файл обновления скачался с ошибкой. Попробуй ещё раз.';
  return `Не получилось обновиться: ${m.slice(0, 200)}`;
};

class Updates {
  /** @param {{onChange:()=>void, beforeInstall:()=>Promise<void>}} hooks */
  constructor(hooks) {
    this.hooks = hooks;
    this.busy = '';
  }

  engine() {
    if (this.updater) return this.updater;
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.logger = null;
    autoUpdater.on('error', () => { /* ошибку покажет тот, кто запустил проверку */ });
    autoUpdater.on('download-progress', (p) => this.set(`Скачиваю обновление: ${Math.round(p.percent)}%`));
    this.updater = autoUpdater;
    return autoUpdater;
  }

  set(text) {
    if (this.busy === text) return;
    this.busy = text;
    this.hooks.onChange();
  }

  /** Новая версия или null, если стоит самая свежая. */
  async find() {
    const r = await this.engine().checkForUpdates();
    return r && r.isUpdateAvailable ? r.updateInfo.version : null;
  }

  download() { return this.engine().downloadUpdate(); }

  /** Пункт меню «Проверить обновления». */
  async check() {
    if (this.busy) return;
    if (!app.isPackaged) { this.tell('Обновления работают только в установленной программе.'); return; }
    this.set('Проверяю обновления…');
    try {
      const version = await this.find();
      if (!version) { this.set(''); this.tell('У тебя самая свежая версия.', `Desk Buddies ${app.getVersion()}`); return; }
      const { response } = await dialog.showMessageBox({
        type: 'info', title: 'Desk Buddies', message: `Вышла новая версия: ${version}`, detail: `Сейчас стоит ${app.getVersion()}. Программа скачает обновление и перезапустится.`,
        buttons: ['Обновить', 'Позже'], defaultId: 0, cancelId: 1, noLink: true,
      });
      if (response !== 0) return;
      this.set('Скачиваю обновление…');
      await this.download();
      this.set('Устанавливаю обновление…');
      this.leaving = true;
      await this.hooks.beforeInstall();
      this.engine().quitAndInstall(true, true);
    } catch (e) {
      console.error('обновление:', e);
      if (this.leaving) { app.relaunch(); app.exit(0); return; } // персонажи уже ушли, запускаемся заново
      this.tell(say(e));
    } finally {
      this.set('');
    }
  }

  tell(message, detail) { dialog.showMessageBox({ type: 'info', title: 'Desk Buddies', message, detail, buttons: ['Хорошо'], noLink: true }); }
}

module.exports = { Updates, say };
