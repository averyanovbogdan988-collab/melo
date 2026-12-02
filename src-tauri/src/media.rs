//! Системные медиа-кнопки: Windows (SMTC, оверлей громкости, клавиши ⏯) и Linux (MPRIS — виджет KDE).
//! Объект souvlaki живёт в главном потоке, обновления приходят через run_on_main_thread.

use std::cell::RefCell;
use std::time::Duration;

use souvlaki::{
    MediaControlEvent, MediaControls, MediaMetadata, MediaPlayback, MediaPosition, PlatformConfig,
};
use tauri::{AppHandle, Manager};

#[derive(Default)]
struct Last {
    meta: String,
    playing: Option<bool>,
    time_bucket: u64,
}

thread_local! {
    static CONTROLS: RefCell<Option<MediaControls>> = const { RefCell::new(None) };
    static LAST: RefCell<Last> = RefCell::new(Last::default());
}

fn main_hwnd(app: &AppHandle) -> Option<*mut std::ffi::c_void> {
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};
    let window = app.get_webview_window("main")?;
    let handle = window.window_handle().ok()?;
    match handle.as_raw() {
        RawWindowHandle::Win32(h) => Some(h.hwnd.get() as *mut std::ffi::c_void),
        _ => None,
    }
}

/// Вызывается из setup (главный поток).
pub fn init(app: &AppHandle) {
    // Linux: без сессионной шины D-Bus MPRIS не поднять (souvlaki паникует в своём потоке)
    #[cfg(target_os = "linux")]
    {
        let has_bus = std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some()
            || std::env::var_os("XDG_RUNTIME_DIR")
                .map(|d| std::path::Path::new(&d).join("bus").exists())
                .unwrap_or(false);
        if !has_bus {
            return;
        }
    }
    let hwnd = main_hwnd(app);
    if cfg!(target_os = "windows") && hwnd.is_none() {
        return;
    }
    let config = PlatformConfig {
        dbus_name: "melo",
        display_name: "Melo",
        hwnd,
    };
    let Ok(mut controls) = MediaControls::new(config) else {
        return;
    };
    let app2 = app.clone();
    let attached = controls.attach(move |event: MediaControlEvent| {
        let action = match event {
            MediaControlEvent::Play => "play",
            MediaControlEvent::Pause => "pause",
            MediaControlEvent::Toggle => "toggle",
            MediaControlEvent::Next => "next",
            MediaControlEvent::Previous => "prev",
            MediaControlEvent::Stop => "pause",
            MediaControlEvent::Raise => {
                let app3 = app2.clone();
                let _ = app2.run_on_main_thread(move || crate::show_main(&app3));
                return;
            }
            _ => return,
        };
        crate::engine_cmd(&app2, action, None);
    });
    if attached.is_err() {
        return;
    }
    CONTROLS.with(|c| *c.borrow_mut() = Some(controls));
}

pub fn update(
    app: &AppHandle,
    title: String,
    artist: String,
    art: String,
    playing: bool,
    time: f64,
    duration: f64,
) {
    let _ = app.run_on_main_thread(move || {
        CONTROLS.with(|cell| {
            let mut guard = cell.borrow_mut();
            let Some(ctrl) = guard.as_mut() else {
                return;
            };
            LAST.with(|last| {
                let mut last = last.borrow_mut();
                let meta = format!("{title}\u{1}{artist}\u{1}{art}\u{1}{duration}");
                if last.meta != meta {
                    last.meta = meta;
                    let _ = ctrl.set_metadata(MediaMetadata {
                        title: Some(&title),
                        artist: Some(&artist),
                        album: None,
                        cover_url: if art.is_empty() { None } else { Some(&art) },
                        duration: if duration > 0.0 {
                            Some(Duration::from_secs_f64(duration))
                        } else {
                            None
                        },
                    });
                }
                // позицию обновляем раз в 5 секунд или при паузе/старте
                let bucket = (time.max(0.0) / 5.0) as u64;
                if last.playing != Some(playing) || last.time_bucket != bucket {
                    last.playing = Some(playing);
                    last.time_bucket = bucket;
                    let progress = Some(MediaPosition(Duration::from_secs_f64(time.max(0.0))));
                    let _ = ctrl.set_playback(if playing {
                        MediaPlayback::Playing { progress }
                    } else {
                        MediaPlayback::Paused { progress }
                    });
                }
            });
        });
    });
}
