package dev.appolon.melo;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Скрытый YouTube Music с engine.js — то же, что окно engine у версии для компьютера.
 * Живёт дольше окна приложения: музыка играет, пока работает PlayerService.
 * Связь как на компьютере: опрос window.__meloEngine.drain() и команды через evaluateJavascript,
 * у страницы YouTube нет доступа к приложению.
 */
final class Engine {
    interface Sink { void emit(String name, String json); }

    static final String TAG = "melo";
    private static final String URL = "https://music.youtube.com/";
    private static final String POLL_JS = "(function(){try{return window.__meloEngine?window.__meloEngine.drain():{s:null,ev:[]};}catch(e){return {s:null,ev:[],err:String(e)};}})()";
    private static final Set<String> ACTIONS = new HashSet<>(Arrays.asList(
            "play", "pause", "toggle", "next", "prev", "stop", "seek", "volume", "like", "shuffle", "repeat"));

    static WebView web;
    static Sink sink;          // интерфейс (MainActivity); null, пока окна нет
    static JSONObject state;   // последнее состояние плеера
    static boolean debug;      // отладочная сборка: лог событий и отладка WebView через DevTools
    private static Context app;
    private static String lastState = "";
    private static final Handler main = new Handler(Looper.getMainLooper());

    private Engine() {}

    static void start(Context ctx) {
        if (web != null) return;
        app = ctx.getApplicationContext();
        debug = (app.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(debug);
        web = new WebView(app);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        // Версия YouTube Music для компьютера: под её вёрстку написан engine.js
        s.setUserAgentString(desktopUa(s.getUserAgentString()));
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                Log.w(TAG, "движок упал, перезапускаю");
                if (view == web) {
                    web = null;
                    main.post(() -> { start(app); if (sink instanceof MainActivity) ((MainActivity) sink).attachEngine(); });
                }
                view.destroy();
                return true;
            }
        });
        String js = asset(app, "engine.js");
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(web, js,
                    new HashSet<>(Arrays.asList("https://music.youtube.com", "https://consent.youtube.com")));
        } else {
            Log.w(TAG, "WebView без DOCUMENT_START_SCRIPT — обнови Android System WebView");
        }
        web.loadUrl(URL);
        main.removeCallbacks(Engine::poll);
        main.postDelayed(Engine::poll, 400);
    }

    static void reload() {
        if (web != null) web.loadUrl(URL);
    }

    static void cmd(String action, Double value) {
        if (!ACTIONS.contains(action)) return;
        eval(value != null && !value.isNaN() && !value.isInfinite()
                ? "window.__meloEngine&&window.__meloEngine.cmd('" + action + "'," + value + ")"
                : "window.__meloEngine&&window.__meloEngine.cmd('" + action + "')");
    }

    static void eval(String js) {
        if (web != null) web.evaluateJavascript(js, null);
    }

    /** id трека, плейлиста или страницы YouTube: только латиница, цифры, «-» и «_». */
    static boolean safeId(String s, int max) {
        return s != null && !s.isEmpty() && s.length() <= max && s.matches("[A-Za-z0-9_-]+");
    }

    static void emit(String name, String json) {
        if (sink != null) sink.emit(name, json);
    }

    private static void poll() {
        if (web == null) return;
        web.evaluateJavascript(POLL_JS, Engine::onPoll);
        main.postDelayed(Engine::poll, 400);
    }

    private static void onPoll(String raw) {
        if (raw == null || raw.equals("null")) return;
        try {
            JSONObject v = new JSONObject(raw);
            JSONArray ev = v.optJSONArray("ev");
            if (ev != null) {
                for (int i = 0; i < ev.length(); i++) {
                    JSONObject e = ev.optJSONObject(i);
                    if (e == null) continue;
                    if (debug) logEvent(e);
                    emit("melo://event", e.toString());
                }
            }
            JSONObject s = v.optJSONObject("s");
            if (s == null) return;
            String text = s.toString();
            if (text.equals(lastState)) return;
            if (debug && (state == null || !s.optString("title").equals(state.optString("title"))
                    || s.optBoolean("playing") != state.optBoolean("playing"))) {
                Log.d(TAG, "трек: «" + s.optString("title") + "» — " + s.optString("artist") + ", играет: " + s.optBoolean("playing")
                        + ", вход: " + s.optBoolean("loggedIn"));
            }
            lastState = text;
            state = s;
            emit("melo://state", text);
            PlayerService.onState(app, s);
        } catch (JSONException e) {
            // страница ещё загружается
        }
    }

    private static void logEvent(JSONObject e) {
        JSONArray list = e.optJSONArray("items");
        JSONObject page = e.optJSONObject("page");
        if (list == null && page != null) list = page.optJSONArray("sections");
        Log.d(TAG, "событие движка: " + e.optString("type") + " (" + (list == null ? 0 : list.length()) + " шт.) "
                + (e.has("who") ? e.optJSONObject("who") : "") + " " + e.optString("error"));
    }

    static String desktopUa(String ua) {
        Matcher m = Pattern.compile("Chrome/(\\d+)").matcher(ua == null ? "" : ua);
        String major = m.find() ? m.group(1) : "131";
        return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/"
                + major + ".0.0.0 Safari/537.36";
    }

    static String asset(Context ctx, String name) {
        try (InputStream in = ctx.getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            for (int n; (n = in.read(buf)) > 0; ) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        } catch (IOException e) {
            throw new IllegalStateException("нет " + name + " в сборке", e);
        }
    }
}
