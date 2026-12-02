package dev.appolon.melo;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Окно Melo: тот же интерфейс, что на компьютере (папка ui), поверх скрытого движка. */
public final class MainActivity extends Activity implements Engine.Sink {
    private static final String UI_URL = "https://appassets.androidplatform.net/assets/ui/index.html";
    private static final String RELEASES = "https://api.github.com/repos/averyanovbogdan988-collab/melo/releases/latest";

    private final Handler main = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private WebView ui;
    private String apkUrl;   // ссылка на новую версию, если нашлась

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        root = new FrameLayout(this);
        Engine.start(this);
        attachEngine();

        ui = new WebView(this);
        ui.setBackgroundColor(0xFF0B0B0C);
        WebSettings s = ui.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();
        ui.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assets.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));   // внешние ссылки — в браузер
                return true;
            }
        });
        ui.addJavascriptInterface(new Bridge(), "MeloNative");
        root.addView(ui, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        Engine.sink = this;
        ui.loadUrl(UI_URL);

        // как на компьютере: проверяем обновления через 6 секунд после запуска
        main.postDelayed(() -> checkUpdate(0), 6000);
    }

    /** Движок лежит под интерфейсом: так WebView считает себя видимым и играет без пауз. */
    void attachEngine() {
        WebView e = Engine.web;
        if (e == null || e.getParent() == root) return;
        if (e.getParent() instanceof ViewGroup) ((ViewGroup) e.getParent()).removeView(e);
        root.addView(e, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    @Override
    protected void onDestroy() {
        if (Engine.sink == this) Engine.sink = null;
        // окно закрыто — движок остаётся жить и играть, пока работает PlayerService
        if (Engine.web != null && Engine.web.getParent() == root) root.removeView(Engine.web);
        main.removeCallbacksAndMessages(null);
        ui.destroy();
        super.onDestroy();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        ui.evaluateJavascript("window.__meloAndroid?window.__meloAndroid.back():false", r -> {
            if (!"true".equals(r)) moveTaskToBack(true);   // назад с главного экрана — свернуть, музыка играет
        });
    }

    @Override
    public void emit(String name, String json) {
        ui.evaluateJavascript("window.__meloAndroid&&window.__meloAndroid.emit(" + JSONObject.quote(name) + "," + json + ")", null);
    }

    private void reply(int id, boolean ok, String json) {
        if (id > 0) ui.evaluateJavascript("window.__meloAndroid&&window.__meloAndroid.resolve(" + id + "," + ok + "," + json + ")", null);
    }

    /** Команды интерфейса — те же, что в lib.rs у версии для компьютера. */
    private final class Bridge {
        @JavascriptInterface
        public void invoke(int id, String cmd, String args) {
            main.post(() -> handle(id, cmd, args));
        }
    }

    private void handle(int id, String cmd, String argsJson) {
        try {
            JSONObject a = new JSONObject(argsJson == null || argsJson.isEmpty() ? "{}" : argsJson);
            switch (cmd) {
                case "player": {
                    Double value = a.isNull("value") ? null : a.optDouble("value");
                    Engine.cmd(a.optString("action"), value);
                    break;
                }
                case "play_track": {
                    String v = a.isNull("videoId") ? "" : a.optString("videoId");
                    String l = a.isNull("playlistId") ? "" : a.optString("playlistId");
                    boolean videoOk = v.isEmpty() || (v.length() == 11 && Engine.safeId(v, 11));
                    boolean listOk = l.isEmpty() || Engine.safeId(l, 100);
                    if (!videoOk || !listOk || (v.isEmpty() && l.isEmpty())) throw new IllegalArgumentException("неверный id трека");
                    Engine.eval("window.__meloEngine&&window.__meloEngine.play('" + v + "','" + l + "')");
                    break;
                }
                case "search": {
                    String q = a.optString("query");
                    if (q.length() > 200) q = q.substring(0, 200);
                    Engine.eval("window.__meloEngine&&window.__meloEngine.search(" + JSONObject.quote(q) + "," + a.optInt("req") + ")");
                    break;
                }
                case "browse": {
                    String b = a.optString("browseId");
                    String next = a.isNull("next") ? "" : a.optString("next");
                    if (!Engine.safeId(b, 200) || next.length() > 4000) throw new IllegalArgumentException("неверная страница");
                    Engine.eval("window.__meloEngine&&window.__meloEngine.browse(" + a.optInt("req") + ",'" + b + "'," + JSONObject.quote(next) + ")");
                    break;
                }
                case "queue_play": {
                    String v = a.optString("videoId");
                    if (!(v.length() == 11 && Engine.safeId(v, 11))) throw new IllegalArgumentException("неверный id трека");
                    Engine.eval("window.__meloEngine&&window.__meloEngine.queuePlay('" + v + "'," + a.optInt("index") + ")");
                    break;
                }
                case "show_youtube":
                    startActivity(new Intent(this, LoginActivity.class));
                    break;
                case "reload_engine":
                    Engine.reload();
                    break;
                case "app_version":
                    reply(id, true, JSONObject.quote(version()));
                    return;
                case "check_update":
                    checkUpdate(id);
                    return;
                case "install_update":
                    installUpdate();
                    break;
                case "minimize":
                    moveTaskToBack(true);
                    break;
                default:
                    throw new IllegalArgumentException("неизвестная команда");
            }
            reply(id, true, "null");
        } catch (Exception e) {
            reply(id, false, JSONObject.quote(String.valueOf(e.getMessage())));
        }
    }

    private String version() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    // ── обновления: последний выпуск на GitHub с файлом .apk ─────────────────
    // id > 0 — ответ на кнопку «Проверить обновления», id = 0 — тихая проверка при запуске
    private void checkUpdate(int id) {
        new Thread(() -> {
            String found = null;
            String error = null;
            try {
                JSONObject rel = new JSONObject(get(RELEASES));
                String tag = rel.optString("tag_name").replaceFirst("^v", "");
                JSONArray files = rel.optJSONArray("assets");
                String url = null;
                for (int i = 0; files != null && i < files.length(); i++) {
                    JSONObject f = files.getJSONObject(i);
                    if (f.optString("name").endsWith(".apk")) url = f.optString("browser_download_url");
                }
                if (url != null && newer(tag, version())) {
                    apkUrl = url;
                    found = new JSONObject().put("version", tag).put("notes", rel.optString("body")).toString();
                }
            } catch (Exception e) {
                error = String.valueOf(e.getMessage());
            }
            String info = found;
            String err = error;
            main.post(() -> {
                if (id > 0) reply(id, err == null, err == null ? (info == null ? "null" : info) : JSONObject.quote(err));
                else if (info != null) emit("melo://update", info);
            });
        }).start();
    }

    private static boolean newer(String a, String b) {
        String[] x = a.split("\\."), y = b.split("\\.");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int p = i < x.length ? parse(x[i]) : 0, q = i < y.length ? parse(y[i]) : 0;
            if (p != q) return p > q;
        }
        return false;
    }

    private static int parse(String s) {
        try { return Integer.parseInt(s.replaceAll("\\D.*", "")); } catch (NumberFormatException e) { return 0; }
    }

    private static String get(String url) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestProperty("Accept", "application/vnd.github+json");
        c.setConnectTimeout(15000);
        c.setReadTimeout(15000);
        try (InputStream in = c.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        } finally {
            c.disconnect();
        }
    }

    /** Скачиваем .apk через системный загрузчик и открываем установку: Android спросит подтверждение. */
    private void installUpdate() {
        if (apkUrl == null) throw new IllegalStateException("сначала проверь обновления");
        DownloadManager dm = getSystemService(DownloadManager.class);
        DownloadManager.Request r = new DownloadManager.Request(Uri.parse(apkUrl))
                .setTitle("Melo")
                .setMimeType("application/vnd.android.package-archive")
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
                .setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, "Melo-" + System.currentTimeMillis() + ".apk");
        long id = dm.enqueue(r);
        main.post(new Runnable() {
            @Override
            public void run() {
                try (Cursor c = dm.query(new DownloadManager.Query().setFilterById(id))) {
                    if (c == null || !c.moveToFirst()) return;
                    int status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                    long got = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
                    long total = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
                    emit("melo://update-progress", "{\"got\":" + got + ",\"total\":" + Math.max(total, 0) + "}");
                    if (status == DownloadManager.STATUS_SUCCESSFUL) {
                        Intent install = new Intent(Intent.ACTION_VIEW)
                                .setDataAndType(dm.getUriForDownloadedFile(id), "application/vnd.android.package-archive")
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(install);
                        return;
                    }
                    if (status == DownloadManager.STATUS_FAILED) {
                        emit("melo://event", "{\"type\":\"update-failed\"}");
                        return;
                    }
                }
                main.postDelayed(this, 500);
            }
        });
    }
}
