//! Melo — оболочка на Rust (Tauri 2).
//!
//! Два окна:
//! - `main`   — наш аниме-интерфейс (папка `ui/`);
//! - `engine` — скрытое окно с music.youtube.com и внедрённым `engine.js`
//!   (вырезает рекламу, слушается команд, отдаёт состояние).
//!
//! Связь с движком без прав для YouTube: Rust сам опрашивает `window.__meloEngine.drain()`
//! через `eval_with_callback`, а команды отправляет через `eval`. Странице YouTube
//! никакие команды приложения не доступны.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
    Wry,
};

#[cfg(desktop)]
mod media;

const ENGINE_JS: &str = include_str!("engine.js");
const ENGINE_URL: &str = "https://music.youtube.com/";
const POLL_JS: &str = "(function(){try{return window.__meloEngine?window.__meloEngine.drain():{s:null,ev:[]};}catch(e){return {s:null,ev:[],err:String(e)};}})()";
const POLL_EVERY: Duration = Duration::from_millis(400);
const ACTIONS: [&str; 11] = [
    "play", "pause", "toggle", "next", "prev", "stop", "seek", "volume", "like", "shuffle",
    "repeat",
];
/// Те же аргументы, что и у главного окна в tauri.conf.json: у окон WebView2 они должны совпадать.
#[cfg(windows)]
const WIN_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,HardwareMediaKeyHandling --autoplay-policy=no-user-gesture-required";

#[derive(Default)]
struct Shared {
    last_state: Mutex<String>,
    last_track: Mutex<(String, bool)>,
    quitting: AtomicBool,
    tray_toggle: Mutex<Option<MenuItem<Wry>>>,
}

#[derive(Serialize, Clone)]
struct UpdateInfo {
    version: String,
    notes: Option<String>,
}

// ── движок ───────────────────────────────────────────────────────────────────

fn engine_url() -> Url {
    std::env::var("MELO_ENGINE_URL")
        .ok()
        .and_then(|u| u.parse().ok())
        .unwrap_or_else(|| ENGINE_URL.parse().expect("valid url"))
}

fn engine(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("engine")
}

fn create_engine(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let builder = WebviewWindowBuilder::new(app, "engine", WebviewUrl::External(engine_url()))
        .title("Melo — YouTube Music")
        .inner_size(1100.0, 760.0)
        .visible(false)
        .initialization_script(ENGINE_JS);
    #[cfg(windows)]
    let builder = builder.additional_browser_args(WIN_BROWSER_ARGS);
    builder.build()
}

pub(crate) fn engine_cmd(app: &AppHandle, action: &str, value: Option<f64>) {
    if !ACTIONS.contains(&action) {
        return;
    }
    let js = match value {
        Some(v) if v.is_finite() => {
            format!("window.__meloEngine&&window.__meloEngine.cmd('{action}',{v})")
        }
        _ => format!("window.__meloEngine&&window.__meloEngine.cmd('{action}')"),
    };
    if let Some(e) = engine(app) {
        let _ = e.eval(js);
    }
}

fn start_polling(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(POLL_EVERY);
        if app.state::<Shared>().quitting.load(Ordering::SeqCst) {
            break;
        }
        if let Some(e) = engine(&app) {
            let app2 = app.clone();
            let _ = e.eval_with_callback(POLL_JS, move |raw: String| handle_poll(&app2, &raw));
        }
    });
}

fn str_field(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or("").to_string()
}

fn handle_poll(app: &AppHandle, raw: &str) {
    let mut v: Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(_) => return,
    };
    // Некоторые движки возвращают JSON строкой — разворачиваем
    if let Value::String(s) = &v {
        v = serde_json::from_str(s).unwrap_or(Value::Null);
    }
    if let Some(events) = v.get("ev").and_then(Value::as_array) {
        for ev in events {
            #[cfg(debug_assertions)]
            {
                let sections: Vec<String> = ev
                    .pointer("/page/sections")
                    .and_then(Value::as_array)
                    .map(|a| {
                        a.iter()
                            .map(|s| {
                                let n = s.get("items").and_then(Value::as_array).map_or(0, |i| i.len());
                                format!("{}:{n}", s.get("title").and_then(Value::as_str).unwrap_or(""))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                eprintln!(
                    "[melo] событие движка: {} ({} шт.) {} {} {}",
                    ev.get("type").and_then(Value::as_str).unwrap_or("?"),
                    ev.get("items").and_then(Value::as_array).map_or(sections.len(), |a| a.len()),
                    ev.get("who").map(Value::to_string).unwrap_or_default(),
                    sections.join(" | "),
                    ev.get("error").and_then(Value::as_str).unwrap_or("")
                );
            }
            let _ = app.emit_to("main", "melo://event", ev.clone());
        }
    }
    let Some(s) = v.get("s").filter(|s| s.is_object()) else {
        return;
    };
    let shared = app.state::<Shared>();
    {
        let text = s.to_string();
        let mut last = shared.last_state.lock().unwrap();
        if *last == text {
            return;
        }
        *last = text;
    }
    let _ = app.emit_to("main", "melo://state", s.clone());

    let title = str_field(s, "title");
    let artist = str_field(s, "artist");
    let playing = s.get("playing").and_then(Value::as_bool).unwrap_or(false);
    let changed = {
        let mut last = shared.last_track.lock().unwrap();
        let key = (format!("{title}\u{1}{artist}"), playing);
        if *last != key {
            *last = key;
            true
        } else {
            false
        }
    };
    if changed {
        #[cfg(debug_assertions)]
        eprintln!("[melo] трек: «{title}» — {artist}, играет: {playing}");
        update_tray(app, &title, &artist, playing);
    }
    #[cfg(desktop)]
    media::update(
        app,
        title,
        artist,
        str_field(s, "art"),
        playing,
        s.get("time").and_then(Value::as_f64).unwrap_or(0.0),
        s.get("duration").and_then(Value::as_f64).unwrap_or(0.0),
    );
}

// ── окна и трей ──────────────────────────────────────────────────────────────

pub(crate) fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn toggle_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let shown = w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false);
        if shown {
            let _ = w.hide();
        } else {
            show_main(app);
        }
    }
}

fn quit(app: &AppHandle) {
    app.state::<Shared>().quitting.store(true, Ordering::SeqCst);
    app.exit(0);
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Показать Melo", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "Играть", true, None::<&str>)?;
    let next = MenuItem::with_id(app, "next", "Следующий", true, None::<&str>)?;
    let prev = MenuItem::with_id(app, "prev", "Предыдущий", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Выход", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &toggle, &next, &prev, &sep, &quit_item])?;
    *app.state::<Shared>().tray_toggle.lock().unwrap() = Some(toggle.clone());

    let mut tray = TrayIconBuilder::with_id("melo")
        .tooltip("Melo")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main(app),
            "toggle" => engine_cmd(app, "toggle", None),
            "next" => engine_cmd(app, "next", None),
            "prev" => engine_cmd(app, "prev", None),
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn update_tray(app: &AppHandle, title: &str, artist: &str, playing: bool) {
    if let Some(item) = app.state::<Shared>().tray_toggle.lock().unwrap().as_ref() {
        let _ = item.set_text(if playing { "Пауза" } else { "Играть" });
    }
    if let Some(tray) = app.tray_by_id("melo") {
        let tip = if title.is_empty() {
            "Melo".to_string()
        } else if artist.is_empty() {
            format!("{title} · Melo")
        } else {
            format!("{title} — {artist}")
        };
        let tip: String = tip.chars().take(120).collect();
        let _ = tray.set_tooltip(Some(tip));
    }
}

// ── команды для интерфейса ───────────────────────────────────────────────────

#[tauri::command]
fn player(app: AppHandle, action: String, value: Option<f64>) -> Result<(), String> {
    if !ACTIONS.contains(&action.as_str()) {
        return Err("неизвестное действие".into());
    }
    engine_cmd(&app, &action, value);
    Ok(())
}

/// id трека, плейлиста или страницы YouTube: только латиница, цифры, `-` и `_`.
fn safe_id(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s.len() <= max
        && s
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Включить трек, плейлист или трек внутри плейлиста (тогда очередь — этот плейлист).
#[tauri::command]
fn play_track(
    app: AppHandle,
    video_id: Option<String>,
    playlist_id: Option<String>,
) -> Result<(), String> {
    let video_id = video_id.unwrap_or_default();
    let playlist_id = playlist_id.unwrap_or_default();
    let video_ok = video_id.is_empty() || (video_id.len() == 11 && safe_id(&video_id, 11));
    let list_ok = playlist_id.is_empty() || safe_id(&playlist_id, 100);
    if !video_ok || !list_ok || (video_id.is_empty() && playlist_id.is_empty()) {
        return Err("неверный id трека".into());
    }
    if let Some(e) = engine(&app) {
        e.eval(format!(
            "window.__meloEngine&&window.__meloEngine.play('{video_id}','{playlist_id}')"
        ))
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Страница YouTube Music от имени вошедшего: главная, любимые, плейлисты, история, альбом…
/// `next` — продолжение длинного списка. Ответ придёт событием `browse`.
#[tauri::command]
fn browse(app: AppHandle, req: u32, browse_id: String, next: Option<String>) -> Result<(), String> {
    let next = next.unwrap_or_default();
    if !safe_id(&browse_id, 200) || next.len() > 4000 {
        return Err("неверная страница".into());
    }
    let next = serde_json::to_string(&next).map_err(|e| e.to_string())?;
    if let Some(e) = engine(&app) {
        e.eval(format!(
            "window.__meloEngine&&window.__meloEngine.browse({req},'{browse_id}',{next})"
        ))
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Перейти к треку внутри текущей очереди (очередь при этом не меняется).
#[tauri::command]
fn queue_play(app: AppHandle, video_id: String, index: u32) -> Result<(), String> {
    if !(video_id.len() == 11 && safe_id(&video_id, 11)) {
        return Err("неверный id трека".into());
    }
    if let Some(e) = engine(&app) {
        e.eval(format!(
            "window.__meloEngine&&window.__meloEngine.queuePlay('{video_id}',{index})"
        ))
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn search(app: AppHandle, query: String, req: u32) -> Result<(), String> {
    let q: String = query.chars().take(200).collect();
    let q = serde_json::to_string(&q).map_err(|e| e.to_string())?;
    if let Some(e) = engine(&app) {
        e.eval(format!(
            "window.__meloEngine&&window.__meloEngine.search({q},{req})"
        ))
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Показать окно YouTube Music (для входа в аккаунт). Крестик снова его прячет.
#[tauri::command]
fn show_youtube(app: AppHandle) {
    if let Some(e) = engine(&app) {
        let _ = e.show();
        let _ = e.set_focus();
    }
}

#[tauri::command]
fn reload_engine(app: AppHandle) -> Result<(), String> {
    match engine(&app) {
        Some(e) => e.navigate(engine_url()).map_err(|e| e.to_string()),
        None => create_engine(&app).map(|_| ()).map_err(|e| e.to_string()),
    }
}

#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
async fn check_update(app: AppHandle) -> Result<Option<UpdateInfo>, String> {
    #[cfg(desktop)]
    {
        use tauri_plugin_updater::UpdaterExt;
        let update = app
            .updater()
            .map_err(|e| e.to_string())?
            .check()
            .await
            .map_err(|e| e.to_string())?;
        Ok(update.map(|u| UpdateInfo {
            version: u.version.clone(),
            notes: u.body.clone(),
        }))
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Ok(None)
    }
}

#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        use tauri_plugin_updater::UpdaterExt;
        let update = app
            .updater()
            .map_err(|e| e.to_string())?
            .check()
            .await
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "обновлений нет".to_string())?;
        let progress = app.clone();
        let mut got: u64 = 0;
        update
            .download_and_install(
                move |chunk, total| {
                    got += chunk as u64;
                    let _ = progress.emit_to(
                        "main",
                        "melo://update-progress",
                        json!({ "got": got, "total": total }),
                    );
                },
                || {},
            )
            .await
            .map_err(|e| e.to_string())?;
        app.restart();
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Err("на этой платформе обновление через приложение не поддерживается".into())
    }
}

/// Проверяем обновления через 6 секунд после запуска, потом раз в 6 часов.
#[cfg(desktop)]
fn schedule_update_checks(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(6));
        loop {
            let found = tauri::async_runtime::block_on(async {
                use tauri_plugin_updater::UpdaterExt;
                app.updater().ok()?.check().await.ok()?
            });
            if let Some(u) = found {
                let _ = app.emit_to(
                    "main",
                    "melo://update",
                    UpdateInfo {
                        version: u.version.clone(),
                        notes: u.body.clone(),
                    },
                );
            }
            std::thread::sleep(Duration::from_secs(6 * 60 * 60));
        }
    });
}

/// Только для отладочной сборки: выполнить скрипт из файла в главном окне (автотесты).
#[cfg(debug_assertions)]
fn test_hook(app: &AppHandle) {
    let Ok(path) = std::env::var("MELO_TEST_JS_FILE") else {
        return;
    };
    let Ok(script) = std::fs::read_to_string(path) else {
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(3));
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.eval(script);
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app)
        }));
    }
    builder
        .manage(Shared::default())
        .invoke_handler(tauri::generate_handler![
            player,
            play_track,
            search,
            browse,
            queue_play,
            show_youtube,
            reload_engine,
            app_version,
            check_update,
            install_update
        ])
        .on_window_event(|window, event| {
            // Крестик прячет окно в трей, музыка играет дальше. Выход — из меню трея.
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                if !app.state::<Shared>().quitting.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .setup(|app| {
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            let handle = app.handle().clone();
            create_engine(&handle)?;
            build_tray(&handle)?;
            #[cfg(desktop)]
            media::init(&handle);
            start_polling(handle.clone());
            #[cfg(desktop)]
            schedule_update_checks(handle.clone());
            #[cfg(debug_assertions)]
            test_hook(&handle);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("не удалось запустить Melo");
}
