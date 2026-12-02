// Melo для Android: вместо Tauri API — мост MeloNative (Java). app.js тот же, что на компьютере.
(() => {
  'use strict';
  const listeners = {};
  const pending = {};
  let seq = 0;
  document.documentElement.classList.add('android');

  window.__meloAndroid = {
    resolve(id, ok, payload) {
      const p = pending[id];
      if (!p) return;
      delete pending[id];
      (ok ? p.res : p.rej)(payload);
    },
    emit(name, payload) {
      (listeners[name] || []).forEach((cb) => { try { cb({ payload }); } catch (e) { /* ок */ } });
    },
    // Кнопка «Назад»: закрыть открытый экран или настройки; false — экранов нет, сворачиваемся
    back() {
      const open = document.getElementById('sheet').classList.contains('open') ||
        /show-(search|lib|queue)/.test(document.getElementById('app').className);
      if (open) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      return open;
    },
  };

  const call = (cmd, args) => new Promise((res, rej) => {
    const id = ++seq;
    pending[id] = { res, rej };
    MeloNative.invoke(id, cmd, JSON.stringify(args || {}));
  });

  window.__TAURI__ = {
    core: { invoke: call },
    event: {
      listen(name, cb) {
        (listeners[name] = listeners[name] || []).push(cb);
        return Promise.resolve(() => {});
      },
    },
    window: { getCurrentWindow: () => ({ minimize: () => call('minimize'), close: () => call('minimize') }) },
  };
})();
