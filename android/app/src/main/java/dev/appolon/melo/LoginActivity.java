package dev.appolon.melo;

import android.app.Activity;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * Вход в YouTube Music. Обычная страница входа Google; cookies у всех WebView приложения общие,
 * так что после входа движок перезагружается уже с аккаунтом. Окно закрывается само.
 */
public final class LoginActivity extends Activity {
    private static final String START = "https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F";
    private WebView web;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                String c = CookieManager.getInstance().getCookie("https://music.youtube.com");
                if (url.startsWith("https://music.youtube.com") && c != null && c.contains("SAPISID=")) {
                    CookieManager.getInstance().flush();
                    finish();
                }
            }
        });
        setContentView(web);
        web.loadUrl(START);
    }

    @Override
    protected void onDestroy() {
        Engine.reload();   // движок подхватывает вход
        web.destroy();
        super.onDestroy();
    }
}
