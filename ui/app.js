// Melo — интерфейс. Без сборщиков: Tauri API берётся из window.__TAURI__ (withGlobalTauri).
(() => {
  'use strict';
  const TAURI = window.__TAURI__;
  const invoke = (cmd, args) => (TAURI ? TAURI.core.invoke(cmd, args) : Promise.reject(new Error('нет Tauri')));
  const listen = (name, cb) => (TAURI ? TAURI.event.listen(name, (e) => cb(e.payload)) : Promise.resolve());
  const $ = (id) => document.getElementById(id);
  const app = $('app');

  // ── настройки (запоминаются) ─────────────────────────────────────────────
  const prefs = Object.assign({ manga: true, sfx: true, accent: '#F2F0EB' }, (() => {
    try { return JSON.parse(localStorage.getItem('melo-prefs') || '{}'); } catch (e) { return {}; }
  })());
  const savePrefs = () => { try { localStorage.setItem('melo-prefs', JSON.stringify(prefs)); } catch (e) { /* ок */ } };
  function applyPrefs() {
    document.documentElement.style.setProperty('--accent', prefs.accent);
    app.classList.toggle('no-sfx', !prefs.sfx);
    app.classList.toggle('manga-on', prefs.manga);
    $('art').classList.toggle('manga', prefs.manga);
    $('optManga').checked = prefs.manga;
    $('optSfx').checked = prefs.sfx;
    document.querySelectorAll('.sw').forEach((b) => b.classList.toggle('sel', b.dataset.c === prefs.accent));
  }

  // ── рисунки обложки (скоростные линии, вспышка, лучи) ─────────────────────
  (function drawGeometry() {
    let seed = 11;
    const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    const cx = 171, cy = 165;
    const P = (a, r, k) => (cx + Math.cos(a) * r).toFixed(1) + ',' + (cy + Math.sin(a) * r * (k || 1)).toFixed(1);
    let lines = '';
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * Math.PI * 2 + rnd() * 0.04;
      const w = 0.008 + rnd() * 0.018;
      lines += 'M' + P(a - w, 280) + 'L' + P(a + w, 280) + 'L' + P(a, 125 + rnd() * 30) + 'Z';
    }
    $('linesPath').setAttribute('d', lines);
    let bubble = '';
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2;
      bubble += (i ? 'L' : 'M') + P(a, i % 2 === 0 ? 120 + rnd() * 12 : 104, 0.92);
    }
    bubble += 'Z';
    $('bubblePath').setAttribute('d', bubble);
    $('bubbleFill').style.clipPath = "path('" + bubble + "')";
    let burst = '';
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + 0.26;
      burst += 'M' + (75 + Math.cos(a) * 52).toFixed(1) + ',' + (75 + Math.sin(a) * 52).toFixed(1) +
        'L' + (75 + Math.cos(a) * 70).toFixed(1) + ',' + (75 + Math.sin(a) * 70).toFixed(1);
    }
    $('burstPath').setAttribute('d', burst);
  })();

  // ── анимации ─────────────────────────────────────────────────────────────
  function restart(el, cls) {
    if (!el) return;
    el.classList.remove(cls);
    void el.getBoundingClientRect(); // перезапуск CSS-анимации
    el.classList.add(cls);
  }
  function burst() {
    restart($('playIco'), 'pop');
    restart($('burst'), 'on');
    document.querySelectorAll('.spark').forEach((s) => restart(s, 'on'));
  }
  function swoosh(dir) {
    restart($(dir === 'next' ? 'nextIco' : 'prevIco'), 'pop');
    restart($(dir === 'next' ? 'dashNext' : 'dashPrev'), 'on');
    const cover = $('cover');
    cover.classList.remove('flipL', 'flipR');
    restart(cover, dir === 'next' ? 'flipL' : 'flipR');
    if (prefs.sfx) restart($(dir === 'next' ? 'sfxNext' : 'sfxPrev'), 'on');
  }
  function hearts() {
    const box = $('hearts');
    const spots = [[4, 4, 14, 0], [30, 0, 10, 120], [18, -6, 12, 240]];
    spots.forEach(([x, y, s, d]) => {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.style.cssText = `left:${x}px;top:${y}px;width:${s}px;height:${s}px;animation-delay:${d}ms`;
      const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      p.setAttribute('d', 'M12 21s-8-4.9-8-10.7A4.6 4.6 0 0 1 12 7.2a4.6 4.6 0 0 1 8 3.1C20 16.1 12 21 12 21z');
      svg.appendChild(p);
      box.appendChild(svg);
      setTimeout(() => svg.remove(), 1300);
    });
    restart($('likeIco'), 'pop');
    if (prefs.sfx) restart($('sfxDoki'), 'on');
  }

  // ── состояние плеера ─────────────────────────────────────────────────────
  const S = { st: null, pending: null, lastVid: null, dragging: false, dragRatio: 0, likeLocal: null, volTouch: 0, ready: false };
  const fmt = (t) => { t = Math.max(0, Math.floor(t || 0)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
  const bigArt = (u) => (u || '').replace(/=w\d+-h\d+/, '=w544-h544');

  function setTitle(text) {
    const el = $('title');
    if (el.textContent === text) return;
    el.textContent = text;
    el.classList.remove('marquee');
    requestAnimationFrame(() => {
      const clip = $('titleClip');
      const over = el.scrollWidth - clip.clientWidth;
      if (over > 4) {
        el.style.setProperty('--shift', -(over + 18) + 'px');
        el.style.setProperty('--marquee-t', Math.max(5, over / 22) + 's');
        el.classList.add('marquee');
      }
    });
  }

  function render() {
    const st = S.st || {};
    const pend = S.pending && (!st.videoId || st.videoId !== S.pending.videoId) ? S.pending : null;
    const title = pend ? pend.title : st.title;
    const artist = pend ? pend.artist : st.artist;
    const art = pend ? pend.art : st.art;
    const has = !!(title || st.videoId);

    setTitle(has ? (title || '…') : 'Найди музыку');
    $('artist').textContent = has ? (artist || '') : 'Нажми на лупу наверху';

    const img = $('art');
    if (art) {
      if (img.getAttribute('src') !== art) img.setAttribute('src', art);
      img.hidden = false;
      $('cover').classList.add('has-art');
    } else {
      img.hidden = true;
      img.removeAttribute('src');
      $('cover').classList.remove('has-art');
    }

    const playing = !!st.playing && !pend;
    app.classList.toggle('playing', playing);
    $('btnPlay').setAttribute('aria-label', playing ? 'Пауза' : 'Играть');

    const dur = pend ? 0 : (st.duration || 0);
    const time = S.dragging ? S.dragRatio * dur : (pend ? 0 : (st.time || 0));
    const pct = dur > 0 ? Math.min(100, (time / dur) * 100) : 0;
    $('fill').style.width = pct + '%';
    $('paw').style.left = pct + '%';
    $('tCur').textContent = fmt(time);
    $('tDur').textContent = fmt(dur);

    const liked = S.likeLocal !== null ? S.likeLocal : st.like === 'LIKE';
    $('btnLike').classList.toggle('on', liked);
    $('btnLike').setAttribute('aria-pressed', String(liked));
    $('btnLike').setAttribute('aria-label', liked ? 'Убрать из любимых' : 'Нравится');

    const rep = (st.repeat || '').toUpperCase();
    const repOn = rep === 'ALL' || rep === 'ONE';
    $('btnRepeat').classList.toggle('on', repOn);
    $('btnRepeat').classList.toggle('one', rep === 'ONE');
    $('btnRepeat').setAttribute('aria-pressed', String(repOn));

    if (typeof st.volume === 'number' && Date.now() - S.volTouch > 1500) paintVol(st.volume);

    // мини-плеер на экранах поиска и «Моей музыки»
    document.querySelectorAll('.mini').forEach((m) => {
      m.hidden = !has;
      m.querySelector('.mini-title').textContent = title || '';
      m.querySelector('.mini-artist').textContent = artist || '';
      const img = m.querySelector('img');
      if (art && img.getAttribute('src') !== art) img.setAttribute('src', art);
      m.querySelector('.icon-btn').setAttribute('aria-label', playing ? 'Пауза' : 'Играть');
    });
    document.querySelectorAll('.result').forEach((r) => r.classList.toggle('now', r.dataset.vid === (st.videoId || '')));
    renderNextUp();
  }

  function paintVol(v) {
    const pct = Math.round(Math.max(0, Math.min(1, v)) * 100);
    $('vol').value = pct;
    $('vol').style.setProperty('--v', pct + '%');
    $('volRow').classList.toggle('zero', pct === 0);
  }

  function onState(st) {
    if (!st || typeof st !== 'object') return;
    const prev = S.st;
    S.st = st;
    if (st.ready && !S.ready) {
      S.ready = true;
      $('loading').classList.add('gone');
      setTimeout(() => { $('loading').hidden = true; }, 450);
    }
    // плейлист без конкретного трека: ждём, пока заиграет что-то новое
    if (S.pending && (st.videoId === S.pending.videoId ||
      (!S.pending.videoId && st.videoId && st.videoId !== S.pending.from))) S.pending = null;
    // вошли в аккаунт или вышли — «Моя музыка» показывает уже другое
    if (prev && !!prev.loggedIn !== !!st.loggedIn) {
      L.id = '';
      L.page = null;
      if (view() === 'lib') loadTab(L.tab);
    }
    if (st.videoId && st.videoId !== S.lastVid) {
      if (S.lastVid && !S.justSkipped) { const c = $('cover'); c.classList.remove('flipL', 'flipR'); restart(c, 'flipL'); }
      S.lastVid = st.videoId;
      S.likeLocal = null;
    }
    S.justSkipped = false;
    if (prev && prev.like !== st.like) S.likeLocal = null;
    render();
  }

  // ── кнопки плеера ────────────────────────────────────────────────────────
  const act = (action, value) => invoke('player', value === undefined ? { action } : { action, value }).catch(() => {});

  $('btnPlay').addEventListener('click', () => {
    burst();
    if (S.st) S.st.playing = !S.st.playing; // мгновенный отклик, движок подтвердит
    render();
    act('toggle');
  });
  document.querySelectorAll('.mini .icon-btn').forEach((b) => b.addEventListener('click', () => {
    if (S.st) S.st.playing = !S.st.playing;
    render();
    act('toggle');
  }));
  $('btnNext').addEventListener('click', () => { S.justSkipped = true; swoosh('next'); act('next'); });
  $('btnPrev').addEventListener('click', () => { S.justSkipped = true; swoosh('prev'); act('prev'); });
  $('btnShuffle').addEventListener('click', () => { restart($('shufIco'), 'spin'); act('shuffle'); toast('Очередь перемешана ✦', 1800); });
  $('btnRepeat').addEventListener('click', () => { restart($('repIco'), 'spin'); act('repeat'); });
  $('btnLike').addEventListener('click', () => {
    const was = S.likeLocal !== null ? S.likeLocal : (S.st && S.st.like === 'LIKE');
    S.likeLocal = !was;
    if (!was) hearts();
    render();
    act('like');
    if (S.st && !S.st.loggedIn && !was) toast('Лайки сохраняются, когда ты в аккаунте YouTube Music', 3200);
  });

  // перемотка лапкой
  const track = $('track');
  const ratioAt = (e) => { const r = track.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
  track.addEventListener('pointerdown', (e) => {
    if (!S.st || !S.st.duration) return;
    S.dragging = true; S.dragRatio = ratioAt(e);
    track.setPointerCapture(e.pointerId);
    $('progress').classList.add('dragging');
    render();
  });
  track.addEventListener('pointermove', (e) => { if (S.dragging) { S.dragRatio = ratioAt(e); render(); } });
  const endDrag = () => {
    if (!S.dragging) return;
    S.dragging = false;
    $('progress').classList.remove('dragging');
    const t = Math.round(S.dragRatio * (S.st ? S.st.duration : 0));
    if (S.st) S.st.time = t;
    act('seek', t);
    render();
  };
  track.addEventListener('pointerup', endDrag);
  track.addEventListener('pointercancel', endDrag);

  // ── экраны: плеер, поиск, «Моя музыка» ───────────────────────────────────
  function show(name) {
    app.classList.toggle('show-search', name === 'search');
    app.classList.toggle('show-lib', name === 'lib');
    app.classList.toggle('show-queue', name === 'queue');
    $('viewNp').setAttribute('aria-hidden', String(name !== 'np'));
    $('viewSearch').setAttribute('aria-hidden', String(name !== 'search'));
    $('viewLib').setAttribute('aria-hidden', String(name !== 'lib'));
    $('viewQueue').setAttribute('aria-hidden', String(name !== 'queue'));
  }
  function view() {
    for (const name of ['search', 'lib', 'queue']) if (app.classList.contains('show-' + name)) return name;
    return 'np';
  }

  // ── поиск ────────────────────────────────────────────────────────────────
  let reqId = 0;
  let typeTimer = 0;
  function openSearch() {
    show('search');
    setTimeout(() => $('q').focus(), 260);
  }
  const closeSearch = () => show('np');
  function status(text, spin, id) {
    const el = $(id || 'searchStatus');
    el.textContent = '';
    if (!text) return;
    if (spin) el.insertAdjacentHTML('beforeend', '<div class="paw-spin"><svg viewBox="0 0 20 20"><ellipse cx="10" cy="13" rx="5" ry="4.2"/><circle cx="4.6" cy="7.6" r="2.2"/><circle cx="10" cy="5.2" r="2.3"/><circle cx="15.4" cy="7.6" r="2.2"/></svg></div>');
    el.appendChild(document.createTextNode(text));
  }
  function doSearch(q) {
    q = (q || '').trim();
    if (q.length < 2) return;
    reqId += 1;
    $('results').textContent = '';
    status('Ищу…', true);
    invoke('search', { query: q, req: reqId }).catch(() => status('Движок ещё не готов — попробуй через пару секунд'));
    const my = reqId;
    setTimeout(() => { if (my === reqId && !$('results').children.length && $('searchStatus').textContent === 'Ищу…') status('YouTube Music долго отвечает… 🙈'); }, 12000);
  }
  function trackRow(it, i, onPick) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.className = 'result';
    b.style.setProperty('--i', String(Math.min(i, 12)));
    b.dataset.vid = it.videoId;
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    if (it.thumb) img.src = it.thumb;
    const t = document.createElement('div');
    t.className = 'r-t';
    const tt = document.createElement('div');
    tt.className = 'r-title';
    tt.textContent = it.title;
    const sub = document.createElement('div');
    sub.className = 'r-sub';
    sub.textContent = [it.artist, it.duration].filter(Boolean).join(' · ');
    t.append(tt, sub);
    b.append(img, t);
    b.addEventListener('click', () => (onPick || playItem)(it));
    li.appendChild(b);
    return li;
  }
  function renderResults(items) {
    const list = $('results');
    list.textContent = '';
    if (!items.length) { status('Ничего не нашлось. Попробуй по-другому ✦'); return; }
    status('');
    items.forEach((it, i) => list.appendChild(trackRow(it, i)));
    render();
  }
  // Плеер сразу показывает выбранное, не дожидаясь движка
  function pend(it) {
    S.pending = { videoId: it.videoId || '', from: S.st ? S.st.videoId : '', title: it.title, artist: it.artist || it.sub || '', art: bigArt(it.thumb) };
    S.justSkipped = true;
    show('np');
    swoosh('next');
    render();
  }
  // Трек, трек внутри плейлиста (тогда дальше играет этот плейлист) или плейлист целиком
  function playItem(it) {
    invoke('play_track', { videoId: it.videoId || null, playlistId: it.playlistId || null })
      .catch(() => toast('Не получилось включить трек', 2500));
    pend(it);
  }

  // ── очередь «Далее» ──────────────────────────────────────────────────────
  const Q = { items: [] };
  const plural = (n, forms) => forms[n % 10 === 1 && n % 100 !== 11 ? 0
    : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 1 : 2];
  function queueIdx() {
    const i = Q.items.findIndex((x) => x.now);
    return i >= 0 ? i : Q.items.findIndex((x) => S.st && x.videoId === S.st.videoId);
  }
  function renderNextUp() {
    const cur = queueIdx();
    const next = cur >= 0 ? Q.items[cur + 1] : null;
    $('nextUp').hidden = !next;
    if (!next) return;
    $('nextTitle').textContent = next.title;
    $('nextArtist').textContent = next.artist || '';
    $('nextUp').setAttribute('aria-label', `Далее: ${next.title}${next.artist ? ' — ' + next.artist : ''}. Открыть очередь`);
    const img = $('nextArt');
    if (next.thumb && img.getAttribute('src') !== next.thumb) img.setAttribute('src', next.thumb);
  }
  function renderQueue() {
    const list = $('queueList');
    const cur = queueIdx();
    const left = cur >= 0 ? Q.items.length - cur - 1 : Q.items.length;
    list.textContent = '';
    $('queueSub').textContent = Q.items.length ? `ещё ${left} ${plural(left, ['трек', 'трека', 'треков'])}` : '';
    status(Q.items.length ? '' : 'Очередь пуста — включи трек или плейлист ✦', false, 'queueStatus');
    Q.items.forEach((it, i) => {
      const li = trackRow(it, i, () => jumpTo(it, i));
      if (i < cur) li.firstChild.classList.add('past');
      list.appendChild(li);
    });
    render();
  }
  function openQueue() {
    show('queue');
    renderQueue();
    const cur = $('queueList').children[Math.max(0, queueIdx())];
    if (cur) cur.scrollIntoView({ block: 'center' });
  }
  function jumpTo(it, i) {
    invoke('queue_play', { videoId: it.videoId, index: i }).catch(() => toast('Не получилось включить трек', 2500));
    pend(it);
  }
  $('nextUp').addEventListener('click', openQueue);
  $('queueBack').addEventListener('click', () => show('np'));
  $('btnOpenSearch').addEventListener('click', openSearch);
  $('btnBack').addEventListener('click', closeSearch);
  $('q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(typeTimer); doSearch(e.target.value); } });
  $('q').addEventListener('input', (e) => {
    clearTimeout(typeTimer);
    const v = e.target.value;
    typeTimer = setTimeout(() => doSearch(v), 550);
  });
  $('chips').addEventListener('click', (e) => {
    const c = e.target.closest('.chip');
    if (!c) return;
    $('q').value = c.textContent;
    doSearch(c.dataset.q);
  });

  // ── моя музыка: рекомендации, любимые, плейлисты и история из аккаунта ──
  const TABS = { home: 'FEmusic_home', liked: 'VLLM', playlists: 'FEmusic_liked_playlists', history: 'FEmusic_history' };
  const L = { tab: 'home', id: '', page: null, stack: [], req: 0, list: null };

  function openLib() {
    show('lib');
    if (!L.id) loadTab(L.tab);
  }
  function libBack() {
    const prev = L.stack.pop();
    if (!prev) { show('np'); return; }
    L.req += 1; // ответ на незаконченную загрузку больше не нужен
    L.id = prev.id;
    L.page = prev.page;
    renderLib();
    $('libWrap').scrollTop = prev.scroll;
  }
  function loadTab(tab) {
    L.tab = tab;
    L.stack = [];
    document.querySelectorAll('#libTabs .chip').forEach((c) => c.classList.toggle('sel', c.dataset.tab === tab));
    if (tab === 'home' || (S.st && S.st.loggedIn)) { libLoad(TABS[tab]); return; }
    L.req += 1;
    L.id = '';
    L.page = null;
    renderLib();
    status('Войди в YouTube Music — тогда здесь будут твои лайки, плейлисты и история', false, 'libStatus');
    const b = document.createElement('button');
    b.className = 'chip more';
    b.textContent = 'Войти';
    b.addEventListener('click', login);
    $('libBody').appendChild(b);
  }
  function libLoad(id, next) {
    L.req += 1;
    if (!next) {
      L.id = id;
      L.page = null;
      renderLib();
      status('Загружаю…', true, 'libStatus');
    }
    invoke('browse', { req: L.req, browseId: id, next: next || null })
      .catch(() => status('Движок ещё не готов — попробуй через пару секунд', false, 'libStatus'));
  }
  function onPage(ev) {
    if (ev.error || !ev.page) {
      const more = $('libBody').querySelector('.more');
      if (ev.more && more) { more.disabled = false; more.textContent = 'Показать ещё'; toast('Не получилось загрузить ещё', 2500); }
      else status('YouTube Music не ответил. Нажми на вкладку ещё раз', false, 'libStatus');
      return;
    }
    if (ev.more && L.page) {
      L.page.sections = L.page.sections.concat(ev.page.sections);
      L.page.next = ev.page.next;
      renderSections(ev.page.sections, true);
      if (!ev.page.sections.length) toast('Это всё ✦', 1800);
      render();
      return;
    }
    L.page = ev.page;
    renderLib();
  }
  function firstTrack() {
    for (const s of (L.page ? L.page.sections : [])) for (const x of s.items) if (x.kind !== 'card') return x;
    return null;
  }
  function renderLib() {
    const sub = L.stack.length > 0;
    $('libTitle').textContent = sub && L.page ? (L.page.title || '…') : 'Моя музыка';
    $('libSub').textContent = sub && L.page ? L.page.sub : '';
    $('libBack').setAttribute('aria-label', sub ? 'Назад' : 'Назад к плееру');
    $('libPlay').hidden = !firstTrack();
    $('libBody').textContent = '';
    L.list = null;
    status('', false, 'libStatus');
    if (!L.page) return;
    if (!L.page.sections.length) { status('Здесь пока пусто ✦', false, 'libStatus'); return; }
    renderSections(L.page.sections, false);
    $('libWrap').scrollTop = 0;
    render();
  }
  function renderSections(sections, more) {
    const body = $('libBody');
    const old = body.querySelector('.more');
    if (old) old.remove();
    sections.forEach((sec, si) => {
      const tracks = sec.items.filter((x) => x.kind !== 'card');
      const cards = sec.items.filter((x) => x.kind === 'card');
      // продолжение того же списка треков (длинный плейлист)
      if (more && si === 0 && !sec.title && L.list && !cards.length) {
        tracks.forEach((t) => L.list.appendChild(trackRow(t, 0)));
        return;
      }
      if (sec.title) {
        const h = document.createElement('h3');
        h.className = 'sec-title';
        h.textContent = sec.title;
        body.appendChild(h);
      }
      if (cards.length) {
        const row = document.createElement('div');
        row.className = !more && sections.length === 1 ? 'cards wrap' : 'cards';
        cards.forEach((c, i) => row.appendChild(card(c, i)));
        body.appendChild(row);
      }
      if (tracks.length) {
        const ol = document.createElement('ol');
        ol.className = 'results';
        tracks.forEach((t, i) => ol.appendChild(trackRow(t, i)));
        body.appendChild(ol);
        L.list = ol;
      }
    });
    if (L.page && L.page.next) {
      const b = document.createElement('button');
      b.className = 'chip more';
      b.textContent = 'Показать ещё';
      b.addEventListener('click', () => { b.disabled = true; b.textContent = 'Загружаю…'; libLoad(L.id, L.page.next); });
      body.appendChild(b);
    }
  }
  function card(c, i) {
    const b = document.createElement('button');
    b.className = c.round ? 'card round' : 'card';
    b.style.setProperty('--i', String(Math.min(i, 12)));
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    if (c.thumb) img.src = c.thumb;
    const t = document.createElement('div');
    t.className = 'c-title';
    t.textContent = c.title;
    const s = document.createElement('div');
    s.className = 'c-sub';
    s.textContent = c.sub;
    b.append(img, t, s);
    b.addEventListener('click', () => openCard(c));
    return b;
  }
  // Песня — играем сразу, альбом/плейлист/артист — открываем, микс без страницы — играем целиком
  function openCard(c) {
    if (c.videoId || !c.browseId) { playItem(c); return; }
    L.stack.push({ id: L.id, page: L.page, scroll: $('libWrap').scrollTop });
    libLoad(c.browseId);
    $('libTitle').textContent = c.title;
    $('libSub').textContent = c.sub;
  }
  $('btnOpenLib').addEventListener('click', openLib);
  $('libBack').addEventListener('click', libBack);
  $('libPlay').addEventListener('click', () => { const t = firstTrack(); if (t) playItem(t); });
  $('libTabs').addEventListener('click', (e) => { const c = e.target.closest('.chip'); if (c) loadTab(c.dataset.tab); });

  // ── громкость ────────────────────────────────────────────────────────────
  let volTimer = 0;
  function setVol(v) {
    v = Math.max(0, Math.min(1, v));
    S.volTouch = Date.now();
    if (S.st) S.st.volume = v;
    paintVol(v);
    clearTimeout(volTimer);
    volTimer = setTimeout(() => act('volume', v), 60);
  }
  const volNow = () => Number($('vol').value) / 100;
  $('vol').addEventListener('input', (e) => setVol(Number(e.target.value) / 100));
  $('btnVolDown').addEventListener('click', () => setVol(volNow() - 0.1));
  $('btnVolUp').addEventListener('click', () => setVol(volNow() + 0.1));
  $('volRow').addEventListener('wheel', (e) => { e.preventDefault(); setVol(volNow() + (e.deltaY < 0 ? 0.05 : -0.05)); }, { passive: false });

  // ── настройки ────────────────────────────────────────────────────────────
  function openSheet() { $('sheetBg').hidden = false; $('sheet').classList.add('open'); $('sheet').setAttribute('aria-hidden', 'false'); }
  function closeSheet() { $('sheet').classList.remove('open'); $('sheet').setAttribute('aria-hidden', 'true'); $('sheetBg').hidden = true; }
  $('btnSettings').addEventListener('click', openSheet);
  $('sheetBg').addEventListener('click', closeSheet);
  $('optManga').addEventListener('change', (e) => { prefs.manga = e.target.checked; savePrefs(); applyPrefs(); });
  $('optSfx').addEventListener('change', (e) => { prefs.sfx = e.target.checked; savePrefs(); applyPrefs(); });
  $('swatches').addEventListener('click', (e) => {
    const b = e.target.closest('.sw');
    if (!b) return;
    prefs.accent = b.dataset.c; savePrefs(); applyPrefs();
  });
  function login() {
    invoke('show_youtube').catch(() => {});
    closeSheet();
    const android = document.documentElement.classList.contains('android');
    toast(android ? 'Войди в аккаунт Google — окно закроется само ✦' : 'Окно YouTube Music открыто. Войди в аккаунт и закрой его крестиком ✦', 4200);
  }
  $('btnLogin').addEventListener('click', login);

  // ── обновления ───────────────────────────────────────────────────────────
  let toastTimer = 0;
  function toast(text, ms, withButton) {
    clearTimeout(toastTimer);
    $('toastText').textContent = text;
    $('toastBtn').hidden = !withButton;
    $('toastBar').hidden = true;
    const t = $('toast');
    t.hidden = false;
    restart(t, 'show');
    if (ms) toastTimer = setTimeout(() => { t.hidden = true; }, ms);
  }
  function offerUpdate(info) {
    if (!info) return;
    toast(`Вышла новая версия ${info.version} ✦`, 0, true);
  }
  $('toastBtn').addEventListener('click', () => {
    $('toastBtn').hidden = true;
    $('toastText').textContent = 'Скачиваю обновление…';
    $('toastBar').hidden = false;
    invoke('install_update').catch((e) => toast('Не получилось обновиться: ' + e, 5000));
  });
  $('btnCheckUpd').addEventListener('click', () => {
    $('btnCheckUpd').textContent = 'Проверяю…';
    invoke('check_update')
      .then((info) => { if (info) { closeSheet(); offerUpdate(info); } else toast('У тебя последняя версия ✦', 2500); })
      .catch(() => toast('Не получилось проверить обновления', 3000))
      .finally(() => { $('btnCheckUpd').textContent = 'Проверить обновления'; });
  });

  // ── окно ─────────────────────────────────────────────────────────────────
  const win = () => (TAURI && TAURI.window ? TAURI.window.getCurrentWindow() : null);
  $('wMin').addEventListener('click', () => { const w = win(); if (w) w.minimize(); });
  $('wClose').addEventListener('click', () => { const w = win(); if (w) w.close(); });
  $('btnRetry').addEventListener('click', () => {
    $('btnRetry').hidden = true;
    $('loadingText').textContent = 'Подключаюсь к YouTube Music…';
    invoke('reload_engine').catch(() => {});
    armLoadingTimeout();
  });
  let loadTimer = 0;
  function armLoadingTimeout() {
    clearTimeout(loadTimer);
    loadTimer = setTimeout(() => {
      if (S.ready) return;
      $('loadingText').textContent = 'YouTube Music не открывается. Проверь интернет 🙈';
      $('btnRetry').hidden = false;
    }, 25000);
  }

  document.addEventListener('keydown', (e) => {
    const typing = e.target && (e.target.tagName === 'INPUT');
    if (e.key === 'Escape') {
      if ($('sheet').classList.contains('open')) closeSheet();
      else if (view() === 'lib') libBack();
      else closeSearch();
      return;
    }
    if ((e.ctrlKey && e.key.toLowerCase() === 'f') || (!typing && e.key === '/')) { e.preventDefault(); openSearch(); return; }
    if (typing) return;
    if (e.code === 'Space') { e.preventDefault(); $('btnPlay').click(); }
    else if (e.key === 'ArrowRight' && e.ctrlKey) $('btnNext').click();
    else if (e.key === 'ArrowLeft' && e.ctrlKey) $('btnPrev').click();
    else if (e.key === 'ArrowRight' && S.st && S.st.duration) act('seek', Math.min(S.st.duration, (S.st.time || 0) + 5));
    else if (e.key === 'ArrowLeft' && S.st && S.st.duration) act('seek', Math.max(0, (S.st.time || 0) - 5));
    else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && view() === 'np') {
      e.preventDefault();
      setVol(volNow() + (e.key === 'ArrowUp' ? 0.05 : -0.05));
    }
  });

  // ── связь с Rust ─────────────────────────────────────────────────────────
  listen('melo://state', onState);
  listen('melo://event', (ev) => {
    if (!ev) return;
    if (ev.type === 'search' && ev.req === reqId) {
      if (ev.error && !(ev.items || []).length) status('Поиск не ответил. Попробуй ещё раз');
      else renderResults(ev.items || []);
    } else if (ev.type === 'browse' && ev.req === L.req) {
      onPage(ev);
    } else if (ev.type === 'queue') {
      Q.items = ev.items || [];
      if (view() === 'queue') renderQueue(); else render();
    }
  });
  listen('melo://update', offerUpdate);
  listen('melo://update-progress', (p) => {
    if (!p) return;
    const pct = p.total ? Math.min(100, (p.got / p.total) * 100) : 50;
    $('toastFill').style.width = pct.toFixed(0) + '%';
    if (pct >= 100) $('toastText').textContent = 'Устанавливаю… приложение перезапустится ✦';
  });
  invoke('app_version').then((v) => { $('verText').textContent = 'Версия ' + v; }).catch(() => {});

  applyPrefs();
  render();
  armLoadingTimeout();

  // для автотестов и отладки
  window.__meloUi = { openSearch, closeSearch, doSearch, openSheet, closeSheet, onState, burst, swoosh, hearts, S, openLib, loadTab, libBack, setVol, L, openQueue, Q };
})();
