# Melo — контекст для Claude Code

Пользователь пишет по-русски: отвечай по-русски и коротко.

## Что это
Melo — плеер YouTube Music без рекламы для Windows и Linux (CachyOS) на Rust + Tauri 2.
Играет в фоне (трей), понимает медиаклавиши, интерфейс — чёрно-белая манга с анимациями.
Обновляется сам через GitHub Releases.

## Как устроено
- Скрытое окно `engine` открывает https://music.youtube.com/ со скриптом `src-tauri/src/engine.js`
  (initialization_script). Скрипт вырезает рекламу из ответов плеера (`adPlacements`, `playerAds`, `adSlots`),
  держит страницу «видимой», сам закрывает «Вы ещё здесь?», ищет песни через InnerTube (`/youtubei/v1/search`)
  и отдаёт состояние через `window.__meloEngine`.
- У окна `engine` специально **нет прав IPC** (capabilities только у `main`): сайт YouTube не может вызвать Rust.
  Rust раз в 400 мс забирает `__meloEngine.drain()` через `eval_with_callback`, а команды шлёт через `eval`.
  Не выдавай окну `engine` никаких прав.
- Интерфейс — окно `main`, папка `ui/` (`index.html`, `style.css`, `app.js`), `withGlobalTauri`.
  События: `melo://state`, `melo://event`, `melo://update`, `melo://update-progress`.
  Команды: `player`, `play_track` (трек и/или плейлист), `search`, `browse`, `queue_play`, `show_youtube`, `reload_engine`,
  `app_version`, `check_update`, `install_update`.
- «Моя музыка» (данные аккаунта): `engine.js` подписывает запросы InnerTube так же, как сама страница
  (`SAPISIDHASH` из cookie `SAPISID`), поэтому `browse` (`FEmusic_home`, `VLLM`, `FEmusic_liked_playlists`,
  `FEmusic_history`, альбомы `MPRE…`, плейлисты `VL…`, артисты `UC…`) отдаёт данные вошедшего.
  Ответ приходит событием `browse` с `page {title, sub, thumb, sections[{title, items}], next}`.
  Полки ищутся по всему ответу (`SHELVES`, `parseItem`, `parseCard`): если YouTube сменит вёрстку — правь там.
  Проверка без приложения: загрузить `engine.js` в `node:vm` с заглушками `window`/`document`
  и вызвать `__meloEngine.parsePage` на ответе `/youtubei/v1/browse`.
- `src-tauri/src/lib.rs` — окна, трей, опрос движка, обновления. `src-tauri/src/media.rs` — медиаклавиши
  (souvlaki: SMTC на Windows, MPRIS на Linux). Крестик прячет окно в трей, выход — через меню трея.
- У WebView2 выключен `HardwareMediaKeyHandling` (в `additionalBrowserArgs` и `WIN_BROWSER_ARGS` — строки должны
  совпадать): иначе у Windows две медиа-сессии (`melo.exe` и `msedgewebview2.exe`) и клавиши уходят во вторую.
- Очередь «Далее» движок читает из `ytmusic-player-queue-item` (их `data` — `playlistPanelVideoRenderer`)
  и шлёт событием `queue` при изменении; переход — команда `queue_play` (нажатие ▶ этого элемента).
- YouTube Music часто меняет вёрстку: селекторы плеера (`ytmusic-player-bar`, `#movie_player` и др.) — в `engine.js`.
- Стиль: чёрный фон, манга, кошачьи ушки, вспышки, «シュッ», «ドキッ», лапка на перемотке.
  Чужих персонажей и логотипов не рисуем.

## Android (`android/`)
- Java без Kotlin и без androidx, кроме `androidx.webkit`. Интерфейс общий: Gradle-задача `copyMeloAssets` берёт `../ui`
  и `../src-tauri/src/engine.js`, в `index.html` вставляет `android.js` — мост, который подменяет `window.__TAURI__`
  (`core.invoke` → `MeloNative.invoke`, события → `__meloAndroid.emit`). `app.js` для Android не меняется.
- `Engine` — скрытый WebView с music.youtube.com (UA версии для ПК, `engine.js` через `addDocumentStartJavaScript`),
  опрос `drain()` раз в 400 мс. Лежит под интерфейсом в окне и переживает закрытие окна.
- `PlayerService` — foreground-служба `mediaPlayback` + `MediaSession`: фон, шторка, кнопки наушников.
  Стартует, когда музыка заиграла. С громкостью 0 Chromium ставит скрытое видео на паузу — это нормально.
- `LoginActivity` — вход Google обычной страницей (UA не подменяем), cookies общие с движком.
- Обновления: последний релиз на GitHub с `.apk` → DownloadManager → установщик Android.
- Подпись: секрет `MELO_ANDROID_KEYSTORE` (base64 файла `../melo-android.jks`), пароль `melo-android` не секретный.
  Ключ не менять: иначе телефон не примет обновление поверх.
- Проверка: эмулятор `play34` (`emulator -avd play34 -no-window -no-audio`), в debug-сборке WebView открыт
  для DevTools (`adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>`), лог — `adb logcat -s melo`.

## Разработка
- Нужны Rust (stable) и Node.js 22+. На Windows ещё Microsoft C++ Build Tools («Разработка классических
  приложений на C++») и WebView2 (в Windows 10/11 уже есть). На Linux — пакеты из `.github/workflows/release.yml`.
- `npm install`, затем `npm run dev`. Сборка: `npm run build`.
- `MELO_ENGINE_URL` — открыть в движке другой адрес (например, мок YouTube Music).
  В debug-сборке `MELO_TEST_JS_FILE` — выполнить JS из файла в окне `main` через 3 с.

## Выпуск обновлений
- Workflow «Выпустить Melo» (`.github/workflows/release.yml`) запускается вручную с номером версии:
  черновик релиза → сборка Windows (NSIS) и Linux (AppImage) по очереди → публикация.
  Приложение читает `latest.json` из последнего релиза и обновляется само.
- Номер версии каждый раз больше прошлого. В файлах версию менять не нужно: её ставит `scripts/prepare-release.mjs`.
- Открытый ключ обновлений лежит в `plugins.updater.pubkey` в `src-tauri/tauri.conf.json`.
  Секретный ключ хранится в секрете репозитория `TAURI_SIGNING_PRIVATE_KEY`, а его копия у пользователя —
  **рядом с проектом**: `../melo-secret-key.txt`.
- **Никогда** не копируй секретный ключ в проект, не коммить его и не выводи его содержимое.
  Пароль ключа `melo-updater` не секретный: он стоит в workflow по умолчанию.
- Через GitHub CLI:
  `gh secret set TAURI_SIGNING_PRIVATE_KEY < ../melo-secret-key.txt`,
  `gh workflow run release.yml -f version=1.0.0`, `gh run watch`.

## Репозиторий
- https://github.com/averyanovbogdan988-collab/melo — публичный (иначе приложение не скачает обновления),
  ветка `main`, владелец — сам пользователь.
- Первый раз: `git init -b main`, коммит, `git remote add origin https://github.com/averyanovbogdan988-collab/melo.git`,
  `git push -u origin main`. Если в репозитории уже есть файлы, спроси пользователя, прежде чем что-то перезаписывать.
- Блокировка рекламы нарушает правила YouTube: для входа в приложении лучше не основной аккаунт.
