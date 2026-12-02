// Melo engine — внедряется в скрытое окно с music.youtube.com (Tauri initialization_script).
// Сам ничего не показывает: вырезает рекламу, слушается команд и отдаёт состояние Rust-оболочке.
// Rust опрашивает window.__meloEngine.drain() ~2–3 раза в секунду (eval_with_callback),
// поэтому у страницы YouTube нет доступа к командам приложения.
(function () {
  'use strict';
  if (window.top !== window || window.__meloEngine) return;
  var host = location.hostname;

  // Экран согласия на cookies (ЕС/ЕЭЗ, в т.ч. Норвегия): в скрытом окне его никто не нажмёт —
  // отвечаем «Отклонить всё» сами. Работает на любом языке: ищем форму с set_eom=true.
  if (/^consent\.(youtube|google)\./.test(host)) {
    var tries = 0;
    var timer = setInterval(function () {
      var forms = document.querySelectorAll('form[action*="consent"]');
      for (var i = 0; i < forms.length; i++) {
        var eom = forms[i].querySelector('input[name="set_eom"]');
        if (eom && eom.value === 'true') {
          var b = forms[i].querySelector('button');
          if (b) b.click(); else forms[i].submit();
          clearInterval(timer);
          return;
        }
      }
      if (++tries > 60) clearInterval(timer);
    }, 500);
    return;
  }
  // Страницы входа Google не трогаем
  if (/(^|\.)google\./.test(host) || host === 'accounts.youtube.com') return;

  // ── антиреклама, «вы ещё здесь?», всегда-видимая страница (тот же код, что на ПК-бете) ──
  (function meloMain(opts) {
  'use strict';
  if (window.__melo) return;
  opts = opts || {};

  // ── 1. Реклама: вычищаем рекламные поля из ответов плеера ──────────────────
  // Плеер YouTube получает рекламу внутри JSON (adPlacements, playerAds, adSlots).
  // Если их удалить до того, как плеер их прочтёт, рекламная пауза просто не создаётся.
  var AD_KEYS = ['adPlacements', 'playerAds', 'adSlots', 'adBreakHeartbeatParams'];
  var hasOwn = Object.prototype.hasOwnProperty;

  function prune(o) {
    if (!o || typeof o !== 'object') return o;
    try {
      for (var i = 0; i < AD_KEYS.length; i++) {
        if (hasOwn.call(o, AD_KEYS[i])) delete o[AD_KEYS[i]];
      }
      if (o.playerResponse && typeof o.playerResponse === 'object') prune(o.playerResponse);
      if (Array.isArray(o)) {
        for (var j = 0; j < o.length; j++) {
          var x = o[j];
          if (x && typeof x === 'object' && x.playerResponse) prune(x.playerResponse);
        }
      }
    } catch (e) { /* не мешаем странице */ }
    return o;
  }

  try {
    JSON.parse = new Proxy(JSON.parse, {
      apply: function (target, self, args) { return prune(Reflect.apply(target, self, args)); }
    });
  } catch (e) {}

  try {
    var RP = window.Response && window.Response.prototype;
    if (RP && typeof RP.json === 'function') {
      RP.json = new Proxy(RP.json, {
        apply: function (target, self, args) { return Reflect.apply(target, self, args).then(prune); }
      });
    }
  } catch (e) {}

  try {
    var XP = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    var rd = XP && Object.getOwnPropertyDescriptor(XP, 'response');
    if (rd && rd.get && rd.configurable) {
      Object.defineProperty(XP, 'response', {
        configurable: true,
        enumerable: rd.enumerable,
        get: function () {
          var r = rd.get.call(this);
          return this.responseType === 'json' ? prune(r) : r;
        }
      });
    }
  } catch (e) {}

  try {
    var ipr;
    var d = Object.getOwnPropertyDescriptor(window, 'ytInitialPlayerResponse');
    if (!d || d.configurable) {
      if (d && 'value' in d) ipr = prune(d.value);
      Object.defineProperty(window, 'ytInitialPlayerResponse', {
        configurable: true,
        enumerable: true,
        get: function () { return ipr; },
        set: function (v) { ipr = prune(v); }
      });
    }
  } catch (e) {}

  // ── 2. Управление плеером (трей, уведомление) ──────────────────────────────
  // Запоминаем обработчики MediaSession, которые ставит сам YouTube Music.
  var handlers = Object.create(null);
  try {
    var MSP = window.MediaSession && window.MediaSession.prototype;
    if (MSP && typeof MSP.setActionHandler === 'function') {
      MSP.setActionHandler = new Proxy(MSP.setActionHandler, {
        apply: function (target, self, args) {
          try { handlers[args[0]] = args[1]; } catch (e) {}
          return Reflect.apply(target, self, args);
        }
      });
    }
  } catch (e) {}

  function video() { return document.querySelector('video'); }

  function safePlay(v) {
    try { var p = v.play(); if (p && typeof p.catch === 'function') p.catch(function () {}); } catch (e) {}
  }

  function call(action) {
    var h = handlers[action];
    if (typeof h !== 'function') return false;
    try { h({ action: action }); return true; } catch (e) { return false; }
  }

  function clickFirst(selectors) {
    for (var i = 0; i < selectors.length; i++) {
      var el = document.querySelector(selectors[i]);
      if (el) { el.click(); return true; }
    }
    return false;
  }

  function cmd(name) {
    var v = video();
    switch (name) {
      case 'play':
        if (!call('play') && v) safePlay(v);
        break;
      case 'pause':
        if (!call('pause') && v) v.pause();
        break;
      case 'toggle':
        if (v && !v.paused) {
          if (!call('pause')) v.pause();
        } else if (!call('play')) {
          if (!clickFirst(['ytmusic-player-bar #play-pause-button', '#play-pause-button']) && v) safePlay(v);
        }
        break;
      case 'next':
        if (!call('nexttrack')) clickFirst(['ytmusic-player-bar .next-button', '.next-button']);
        break;
      case 'prev':
        if (!call('previoustrack')) clickFirst(['ytmusic-player-bar .previous-button', '.previous-button']);
        break;
    }
  }

  // ── 3. «Вы ещё здесь?» — отвечаем сами ────────────────────────────────────
  function shown(el) {
    return !!el && el.isConnected && (el.offsetParent !== null || el.getClientRects().length > 0);
  }
  setInterval(function () {
    try {
      var r = document.querySelector('ytmusic-you-there-renderer');
      if (shown(r)) {
        var b = r.querySelector('button, #button, yt-button-renderer');
        if (b) b.click();
      }
      window._lact = Date.now(); // «последняя активность» — плеер не считает нас ушедшими
    } catch (e) {}
  }, 2000);

  // ── 4. Только Android: страница всегда «видна», чтобы музыка не вставала на паузу ──
  if (opts.keepVisible) {
    var define = function (obj, prop, value) {
      try { Object.defineProperty(obj, prop, { configurable: true, get: function () { return value; } }); } catch (e) {}
    };
    define(Document.prototype, 'hidden', false);
    define(Document.prototype, 'webkitHidden', false);
    define(Document.prototype, 'visibilityState', 'visible');
    define(Document.prototype, 'webkitVisibilityState', 'visible');
    try { Document.prototype.hasFocus = function hasFocus() { return true; }; } catch (e) {}
    var stop = function (e) { e.stopImmediatePropagation(); };
    ['visibilitychange', 'webkitvisibilitychange'].forEach(function (t) {
      window.addEventListener(t, stop, true);
      document.addEventListener(t, stop, true);
    });
  }

  // ── 5. Только Android: что сейчас играет → уведомление ─────────────────────
  if (opts.bridge && window.top === window) {
    var last = '';
    setInterval(function () {
      try {
        var B = window[opts.bridge];
        if (!B || typeof B.postMessage !== 'function') return;
        var m = navigator.mediaSession && navigator.mediaSession.metadata;
        var v = video();
        var art = m && m.artwork && m.artwork.length ? m.artwork[m.artwork.length - 1].src : '';
        var s = JSON.stringify({
          title: (m && m.title) || '',
          artist: (m && m.artist) || '',
          art: art || '',
          playing: !!(v && !v.paused && !v.ended)
        });
        if (s !== last) { last = s; B.postMessage(s); }
      } catch (e) {}
    }, 1000);
  }

  Object.defineProperty(window, '__melo', {
    value: Object.freeze({ cmd: cmd, version: 1 }),
    configurable: false,
    enumerable: false,
    writable: false
  });
})({ keepVisible: true, bridge: null });

  var E = { ev: [] };
  var SONGS = 'EgWKAQIIAWoMEA4QChADEAQQCRAF'; // фильтр «Песни» (как в ytmusicapi)
  var ORIGIN = 'https://music.youtube.com';
  var hasOwn = Object.prototype.hasOwnProperty;

  function video() { return document.querySelector('video'); }
  function player() { return document.getElementById('movie_player'); }
  function cfg(k) { try { return window.ytcfg && window.ytcfg.get ? window.ytcfg.get(k) : null; } catch (e) { return null; } }
  function vidFromUrl() { try { return new URL(location.href).searchParams.get('v'); } catch (e) { return null; } }
  function listFromUrl() { try { return new URL(location.href).searchParams.get('list'); } catch (e) { return null; } }
  function clickFirst(sels) {
    for (var i = 0; i < sels.length; i++) {
      var el = document.querySelector(sels[i]);
      if (el) { el.click(); return true; }
    }
    return false;
  }

  function state() {
    var m = navigator.mediaSession && navigator.mediaSession.metadata;
    var v = video();
    var p = player();
    var vol = null;
    try { if (p && p.getVolume) vol = p.getVolume() / 100; } catch (e) {}
    if (vol === null && v) vol = v.volume;
    var art = '';
    if (m && m.artwork && m.artwork.length) art = m.artwork[m.artwork.length - 1].src || '';
    var like = document.querySelector('ytmusic-player-bar ytmusic-like-button-renderer');
    var bar = document.querySelector('ytmusic-player-bar');
    // запасной путь (если движок браузера без MediaSession): берём из плеер-бара
    var tEl = bar && bar.querySelector('.title');
    var bEl = bar && bar.querySelector('.byline');
    var iEl = bar && bar.querySelector('img.image, .image img, img');
    var title = (m && m.title) || (tEl && tEl.textContent.trim()) || '';
    var artist = (m && m.artist) || (bEl && bEl.textContent.split('•')[0].trim()) || '';
    if (!art && iEl && iEl.src && iEl.src.indexOf('http') === 0) art = iEl.src;
    art = art.replace(/=w\d+-h\d+/, '=w544-h544');
    return {
      ready: !!document.querySelector('ytmusic-app'),
      videoId: vidFromUrl(),
      title: title,
      artist: artist,
      album: (m && m.album) || '',
      art: art,
      playing: !!(v && !v.paused && !v.ended),
      time: v ? Math.floor(v.currentTime || 0) : 0,
      duration: v && isFinite(v.duration) ? Math.floor(v.duration) : 0,
      like: like ? (like.getAttribute('like-status') || '') : '',
      repeat: bar ? (bar.getAttribute('repeat-mode') || bar.getAttribute('repeat-mode_') || '') : '',
      volume: vol === null ? null : Math.round(vol * 100) / 100,
      loggedIn: !!cfg('LOGGED_IN')
    };
  }

  function cmd(name, val) {
    var v = video();
    var p = player();
    switch (name) {
      case 'play': case 'pause': case 'toggle': case 'next': case 'prev':
        if (window.__melo) window.__melo.cmd(name);
        break;
      case 'stop':
        if (window.__melo) window.__melo.cmd('pause');
        break;
      case 'seek':
        if (typeof val === 'number') {
          if (p && p.seekTo) p.seekTo(val, true); else if (v) v.currentTime = val;
        }
        break;
      case 'volume':
        if (typeof val === 'number') {
          var x = Math.max(0, Math.min(1, val));
          try { if (p && p.setVolume) { p.setVolume(Math.round(x * 100)); if (x > 0 && p.unMute) p.unMute(); } } catch (e) {}
          if (v) v.volume = x;
        }
        break;
      case 'like':
        clickFirst(['ytmusic-player-bar ytmusic-like-button-renderer #button-shape-like button',
          'ytmusic-player-bar ytmusic-like-button-renderer #button-shape-like',
          'ytmusic-player-bar ytmusic-like-button-renderer .like']);
        break;
      case 'shuffle':
        clickFirst(['ytmusic-player-bar .shuffle', 'ytmusic-player-bar [aria-label*="huffle"]']);
        break;
      case 'repeat':
        clickFirst(['ytmusic-player-bar .repeat', 'ytmusic-player-bar [aria-label*="epeat"]']);
        break;
    }
  }

  // Включить трек и/или плейлист: сначала «мягко» (навигация внутри YouTube Music), если не вышло — перезагрузкой.
  // Трек без плейлиста включаем радио по нему — дальше играет похожее.
  function play(id, list) {
    var hasId = /^[A-Za-z0-9_-]{11}$/.test(id || '');
    if (!/^[A-Za-z0-9_-]{2,100}$/.test(list || '')) list = hasId ? 'RDAMVM' + id : '';
    if (!list) return;
    if (hasId && vidFromUrl() === id && listFromUrl() === list) { cmd('play'); return; }
    var ep = hasId ? { watchEndpoint: { videoId: id, playlistId: list } } : { watchPlaylistEndpoint: { playlistId: list } };
    try {
      var app = document.querySelector('ytmusic-app');
      if (app) app.dispatchEvent(new CustomEvent('yt-navigate', { bubbles: true, composed: true, detail: { endpoint: ep } }));
    } catch (e) {}
    setTimeout(function () {
      if (hasId ? vidFromUrl() !== id : listFromUrl() !== list) {
        try { sessionStorage.setItem('melo-autoplay', hasId ? id : '*'); } catch (e) {}
        location.href = '/watch?' + (hasId ? 'v=' + id + '&' : '') + 'list=' + list;
      }
    }, 1800);
  }

  // ── поиск через внутренний API самой страницы (её же контекст и cookies) ──
  function runsText(runs) { return runs ? runs.map(function (r) { return r.text || ''; }).join('') : ''; }

  function parseItem(it) {
    var r = it && it.musicResponsiveListItemRenderer;
    if (!r) return null;
    var cols = r.flexColumns || [];
    var col = function (i) {
      var c = cols[i] && cols[i].musicResponsiveListItemFlexColumnRenderer;
      return c && c.text && c.text.runs ? c.text.runs : null;
    };
    var t = col(0);
    if (!t) return null;
    var we = {};
    try { we = r.overlay.musicItemThumbnailOverlayRenderer.content.musicPlayButtonRenderer.playNavigationEndpoint.watchEndpoint || {}; } catch (e) {}
    var vid = we.videoId || (r.playlistItemData && r.playlistItemData.videoId);
    if (!vid) return null;

    var runs = (col(1) || []).slice();
    var c2 = col(2);
    if (c2) runs = runs.concat([{ text: '' }], c2);
    var isPlain = function (run) {
      var s = run.text || '';
      return !run.navigationEndpoint && !/^(\d+:)*\d+:\d+$/.test(s) && !/^\d{4}$/.test(s) && !/^\d/.test(s);
    };
    // «Песня • Исполнитель…» — пропускаем подпись типа (как в ytmusicapi)
    if (runs.length > 2 && isPlain(runs[0]) && runs[1].text === ' • ') runs = runs.slice(2);

    var artists = [], album = '', duration = '';
    for (var i = 0; i < runs.length; i += 2) {
      var run = runs[i];
      var s = run.text || '';
      var be = run.navigationEndpoint && run.navigationEndpoint.browseEndpoint;
      if (be && be.browseId && be.browseId.indexOf('MPRE') === 0) album = s;
      else if (be) artists.push(s);
      else if (/^(\d+:)*\d+:\d+$/.test(s)) duration = s;
      else if (s && isPlain(run)) artists.push(s);
    }
    if (!duration) { // в плейлистах длительность лежит в отдельной колонке
      try { duration = runsText(r.fixedColumns[0].musicResponsiveListItemFixedColumnRenderer.text.runs); } catch (e) {}
    }
    return { videoId: vid, title: runsText(t), artist: artists.join(', '), album: album, duration: duration,
      thumb: thumbOf(r.thumbnail), playlistId: we.playlistId || '' };
  }

  function parseSearch(j) {
    var out = [];
    var sections = [];
    try {
      var c = j.contents;
      var root = c.tabbedSearchResultsRenderer ? c.tabbedSearchResultsRenderer.tabs[0].tabRenderer.content : c;
      sections = root.sectionListRenderer.contents || [];
    } catch (e) { return out; }
    sections.forEach(function (s) {
      var items = (s.musicShelfRenderer && s.musicShelfRenderer.contents) ||
        (s.itemSectionRenderer && s.itemSectionRenderer.contents) || [];
      items.forEach(function (it) { var p = parseItem(it); if (p) out.push(p); });
    });
    return out.slice(0, 40);
  }

  // Если в YouTube Music выполнен вход, подписываем запрос так же, как сама страница (SAPISIDHASH):
  // тогда YouTube отдаёт данные аккаунта — рекомендации, лайки, плейлисты, историю.
  function authHeaders() {
    var h = { 'Content-Type': 'application/json', 'X-Origin': ORIGIN };
    var ctx = cfg('INNERTUBE_CONTEXT') || {};
    var cv = cfg('INNERTUBE_CLIENT_VERSION');
    var cn = cfg('INNERTUBE_CONTEXT_CLIENT_NAME');
    var pageId = cfg('DELEGATED_SESSION_ID'); // канал-бренд, если вошли в него
    if (cv) h['X-Youtube-Client-Version'] = String(cv);
    if (cn) h['X-Youtube-Client-Name'] = String(cn);
    if (ctx.client && ctx.client.visitorData) h['X-Goog-Visitor-Id'] = ctx.client.visitorData;
    if (pageId) h['X-Goog-PageId'] = String(pageId);
    var m = document.cookie.match(/(?:^|;\s*)(?:SAPISID|__Secure-3PAPISID)=([^;]+)/);
    if (!m || !window.crypto || !crypto.subtle) return Promise.resolve(h);
    h['X-Goog-AuthUser'] = String(cfg('SESSION_INDEX') || 0);
    var ts = Math.floor(Date.now() / 1000);
    return crypto.subtle.digest('SHA-1', new TextEncoder().encode(ts + ' ' + m[1] + ' ' + ORIGIN)).then(function (buf) {
      var hex = Array.prototype.map.call(new Uint8Array(buf), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
      h.Authorization = 'SAPISIDHASH ' + ts + '_' + hex;
      return h;
    });
  }

  function api(endpoint, body, query) {
    var key = cfg('INNERTUBE_API_KEY');
    body.context = cfg('INNERTUBE_CONTEXT') || {};
    return authHeaders().then(function (h) {
      return fetch('/youtubei/v1/' + endpoint + '?prettyPrint=false' + (key ? '&key=' + encodeURIComponent(key) : '') + (query || ''), {
        method: 'POST', credentials: 'include', headers: h, body: JSON.stringify(body)
      });
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  function search(q, req) {
    api('search', { query: String(q).slice(0, 200), params: SONGS })
      .then(function (j) { E.ev.push({ type: 'search', req: req, items: parseSearch(j) }); })
      .catch(function (e) { E.ev.push({ type: 'search', req: req, items: [], error: String(e) }); });
  }

  // ── страницы аккаунта: главная, любимые, плейлисты, история, альбомы ──
  // Обёртки вокруг полок YouTube переставляет часто, поэтому сами полки ищем по всему ответу.
  var SHELVES = {
    musicCarouselShelfRenderer: 1, musicImmersiveCarouselShelfRenderer: 1, musicShelfRenderer: 1,
    musicPlaylistShelfRenderer: 1, gridRenderer: 1, musicShelfContinuation: 1,
    musicPlaylistShelfContinuation: 1, gridContinuation: 1, appendContinuationItemsAction: 1
  };

  function walk(o, visit) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { for (var i = 0; i < o.length; i++) walk(o[i], visit); return; }
    for (var k in o) {
      if (hasOwn.call(o, k) && visit(k, o[k]) !== false) walk(o[k], visit);
    }
  }

  function find(o, test) {
    var found = null;
    walk(o, function (k, v) {
      if (found) return false;
      found = test(k, v) || null;
      return !found;
    });
    return found;
  }

  function thumbOf(o) {
    var url = find(o, function (k, v) { return k === 'thumbnails' && Array.isArray(v) && v.length ? v[v.length - 1].url : null; }) || '';
    return url.indexOf('//') === 0 ? 'https:' + url : url;
  }

  // Продолжение списка: старый вид — nextContinuationData (токен в адресе), новый — continuationCommand (в теле).
  function nextToken(o) {
    return find(o, function (k, v) {
      if (k === 'nextContinuationData' && v && v.continuation) return 'q' + v.continuation;
      if (k === 'continuationCommand' && v && v.token) return 'b' + v.token;
      return null;
    }) || '';
  }

  // Карточка: альбом, плейлист, микс, артист или отдельная песня
  function parseCard(it) {
    var r = it && it.musicTwoRowItemRenderer;
    if (!r) return null;
    var nav = r.navigationEndpoint || {};
    var pe = {};
    try { pe = r.thumbnailOverlay.musicItemThumbnailOverlayRenderer.content.musicPlayButtonRenderer.playNavigationEndpoint || {}; } catch (e) {}
    var we = nav.watchEndpoint || pe.watchEndpoint || {};
    var wpe = nav.watchPlaylistEndpoint || pe.watchPlaylistEndpoint || {};
    var be = nav.browseEndpoint || {};
    var c = {
      kind: 'card',
      title: runsText(r.title && r.title.runs),
      sub: runsText(r.subtitle && r.subtitle.runs),
      thumb: thumbOf(r.thumbnailRenderer),
      browseId: be.browseId || '',
      videoId: (nav.watchEndpoint && nav.watchEndpoint.videoId) || '',
      playlistId: we.playlistId || wpe.playlistId || '',
      round: /ARTIST/.test(JSON.stringify(be.browseEndpointContextSupportedConfigs || ''))
    };
    return c.title && (c.browseId || c.videoId || c.playlistId) ? c : null;
  }

  function parsePage(j) {
    var page = { title: '', sub: '', thumb: '', sections: [], next: '' };
    var artist = '', listNext = '';
    walk(j, function (k, v) {
      if (!v || typeof v !== 'object') return;
      if (!page.title && /HeaderRenderer$/.test(k) && v.title && v.title.runs) {
        var runs = (v.straplineTextOne || v.subtitle || {}).runs || [];
        page.title = runsText(v.title.runs);
        page.sub = runsText(runs);
        page.thumb = thumbOf(v.thumbnail || v.foregroundThumbnail || v.thumbnailRenderer);
        artist = runs.filter(function (r) {
          var b = r.navigationEndpoint && r.navigationEndpoint.browseEndpoint;
          return b && /^UC/.test(b.browseId || '');
        }).map(function (r) { return r.text; }).join(', ');
        return false;
      }
      if (SHELVES[k]) {
        var list = v.contents || v.items || v.continuationItems || [];
        var head = find(v.header || {}, function (hk, hv) { return hk === 'title' && hv && hv.runs ? hv : null; }) || v.title;
        var sec = { title: runsText(head && head.runs), items: [] };
        list.forEach(function (it) { var x = parseItem(it) || parseCard(it); if (x) sec.items.push(x); });
        if (!page.next) page.next = nextToken([v.continuations, list[list.length - 1]]);
        if (sec.items.length) page.sections.push(sec);
        return false;
      }
      if ((k === 'sectionListRenderer' || k === 'sectionListContinuation') && !listNext) listNext = nextToken(v.continuations);
    });
    if (!page.next) page.next = listNext;
    // у треков альбома нет своих обложек и исполнителя — берём из шапки
    page.sections.forEach(function (s) {
      s.items.forEach(function (x) {
        if (x.kind) return;
        if (!x.thumb) x.thumb = page.thumb;
        if (!x.artist) x.artist = artist;
      });
    });
    return page;
  }

  function browse(req, id, next) {
    var body = { browseId: String(id) }, query = '';
    if (next && next.charAt(0) === 'q') { // старый вид: тело как у самой страницы, токен — в адресе
      var t = encodeURIComponent(next.slice(1));
      query = '&ctoken=' + t + '&continuation=' + t;
    } else if (next) {
      body = { continuation: next.slice(1) };
    }
    var who = { loggedIn: !!cfg('LOGGED_IN'), signed: /(?:^|;\s*)(?:SAPISID|__Secure-3PAPISID)=/.test(document.cookie) };
    api('browse', body, query)
      .then(function (j) { E.ev.push({ type: 'browse', req: req, more: !!next, who: who, page: parsePage(j) }); })
      .catch(function (e) { E.ev.push({ type: 'browse', req: req, more: !!next, who: who, error: String(e) }); });
  }

  // ── очередь «Далее»: список самого плеера (с перемешиванием и автомиксом) ──
  function queueEls() { return document.querySelectorAll('ytmusic-player-queue ytmusic-player-queue-item'); }
  var queueSig = '';
  function queueEvent() {
    var els = queueEls(), sig = '';
    for (var i = 0; i < els.length; i++) sig += ((els[i].data || {}).videoId || '') + (els[i].hasAttribute('selected') ? '*,' : ',');
    if (sig === queueSig) return;
    queueSig = sig;
    var items = [];
    for (var j = 0; j < els.length; j++) {
      var d = els[j].data || {};
      if (!d.videoId) continue;
      items.push({ videoId: d.videoId, title: runsText(d.title && d.title.runs), artist: runsText(d.shortBylineText && d.shortBylineText.runs),
        duration: runsText(d.lengthText && d.lengthText.runs), thumb: thumbOf(d.thumbnail), now: els[j].hasAttribute('selected') });
    }
    E.ev.push({ type: 'queue', items: items });
  }
  // Перейти к треку очереди: нажимаем его же кнопку ▶ — так очередь остаётся прежней
  function queuePlay(id, index) {
    var els = queueEls();
    var el = els[index] && (els[index].data || {}).videoId === id ? els[index] : null;
    for (var i = 0; !el && i < els.length; i++) if ((els[i].data || {}).videoId === id) el = els[i];
    var b = el && el.querySelector('ytmusic-play-button-renderer');
    if (b) b.click(); else play(id, listFromUrl());
  }

  // Держим страницу «живой» в фоне (Chromium не замораживает вкладку с открытым Web Lock)
  try {
    if (navigator.locks) navigator.locks.request('melo-keepalive', function () { return new Promise(function () {}); });
  } catch (e) {}

  // После перезагрузки на выбранный трек — убедиться, что он заиграл
  try {
    var want = sessionStorage.getItem('melo-autoplay');
    if (want) {
      sessionStorage.removeItem('melo-autoplay');
      setTimeout(function () {
        var v = video();
        if ((want === '*' || vidFromUrl() === want) && (!v || v.paused)) cmd('play');
      }, 3500);
    }
  } catch (e) {}

  Object.defineProperty(window, '__meloEngine', {
    value: Object.freeze({
      version: 1,
      drain: function () {
        try { queueEvent(); } catch (e) {}
        return { s: state(), ev: E.ev.splice(0, E.ev.length) };
      },
      cmd: cmd,
      play: play,
      search: search,
      browse: browse,
      queuePlay: queuePlay,
      parseSearch: parseSearch,
      parsePage: parsePage
    }),
    configurable: false, enumerable: false, writable: false
  });
})();
