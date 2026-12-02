package dev.appolon.melo;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;

import org.json.JSONObject;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Музыка в фоне: держит приложение живым, пока играет, и показывает плеер в шторке,
 * на экране блокировки и для кнопок наушников (MediaSession). Команды уходят в Engine.
 */
public final class PlayerService extends Service {
    private static final String CHANNEL = "playback";
    private static final int NOTIFICATION = 1;
    private static PlayerService self;

    private final Handler main = new Handler(Looper.getMainLooper());
    private MediaSession session;
    private JSONObject st = new JSONObject();
    private String artUrl = "";
    private Bitmap art;

    /** Новое состояние плеера: службу запускаем, когда музыка заиграла впервые. */
    static void onState(Context ctx, JSONObject s) {
        if (self != null) {
            self.update(s);
        } else if (s.optBoolean("playing")) {
            try {
                ctx.startForegroundService(new Intent(ctx, PlayerService.class));
            } catch (RuntimeException e) {
                Log.w(Engine.TAG, "служба не запустилась: " + e);   // Android не даёт стартовать из фона
            }
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        self = this;
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Сейчас играет", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        getSystemService(NotificationManager.class).createNotificationChannel(ch);
        session = new MediaSession(this, "Melo");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { Engine.cmd("play", null); }
            @Override public void onPause() { Engine.cmd("pause", null); }
            @Override public void onStop() { Engine.cmd("pause", null); }
            @Override public void onSkipToNext() { Engine.cmd("next", null); }
            @Override public void onSkipToPrevious() { Engine.cmd("prev", null); }
            @Override public void onSeekTo(long pos) { Engine.cmd("seek", pos / 1000.0); }
        });
        session.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String a = intent == null ? null : intent.getAction();
        if (a != null) Engine.cmd(a, null);   // кнопки в шторке: prev / toggle / next
        if (Engine.state != null) st = Engine.state;
        show(true);   // Android требует показать уведомление сразу после запуска службы
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // приложение смахнули из недавних: если музыка на паузе — закрываемся совсем
        if (!st.optBoolean("playing")) stopSelf();
    }

    @Override
    public void onDestroy() {
        self = null;
        session.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void update(JSONObject s) {
        st = s;
        String url = s.optString("art");
        if (!url.equals(artUrl)) {
            artUrl = url;
            art = null;
            if (!url.isEmpty()) loadArt(url);
        }
        show(false);
    }

    private void show(boolean starting) {
        boolean playing = st.optBoolean("playing");
        String title = st.optString("title", "Melo");
        String artist = st.optString("artist");
        long duration = (long) (st.optDouble("duration", 0) * 1000);
        long time = (long) (st.optDouble("time", 0) * 1000);

        MediaMetadata.Builder meta = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title.isEmpty() ? "Melo" : title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                .putLong(MediaMetadata.METADATA_KEY_DURATION, duration);
        if (art != null) meta.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, art);
        session.setMetadata(meta.build());
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                        | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                        | PlaybackState.ACTION_SEEK_TO | PlaybackState.ACTION_STOP)
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, time, playing ? 1f : 0f)
                .build());

        PendingIntent open = PendingIntent.getActivity(this, 0,
                new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_IMMUTABLE);
        Notification n = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_melo)
                .setContentTitle(title.isEmpty() ? "Melo" : title)
                .setContentText(artist)
                .setLargeIcon(art)
                .setContentIntent(open)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOngoing(playing)
                .addAction(action(android.R.drawable.ic_media_previous, "Предыдущий", "prev"))
                .addAction(playing
                        ? action(android.R.drawable.ic_media_pause, "Пауза", "toggle")
                        : action(android.R.drawable.ic_media_play, "Играть", "toggle"))
                .addAction(action(android.R.drawable.ic_media_next, "Следующий", "next"))
                .setStyle(new Notification.MediaStyle()
                        .setMediaSession(session.getSessionToken())
                        .setShowActionsInCompactView(0, 1, 2))
                .build();

        if (playing || starting) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIFICATION, n);
            }
        }
        if (!playing) {
            // на паузе уведомление остаётся, но его можно смахнуть, а Android может закрыть службу
            stopForeground(STOP_FOREGROUND_DETACH);
            getSystemService(NotificationManager.class).notify(NOTIFICATION, n);
        }
    }

    private Notification.Action action(int icon, String label, String cmd) {
        PendingIntent pi = PendingIntent.getService(this, cmd.hashCode(),
                new Intent(this, PlayerService.class).setAction(cmd), PendingIntent.FLAG_IMMUTABLE);
        return new Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this, icon), label, pi).build();
    }

    private void loadArt(String url) {
        new Thread(() -> {
            Bitmap b = null;
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(10000);
                c.setReadTimeout(10000);
                try (InputStream in = c.getInputStream()) {
                    b = BitmapFactory.decodeStream(in);
                } finally {
                    c.disconnect();
                }
            } catch (Exception e) {
                // без обложки
            }
            Bitmap loaded = b;
            main.post(() -> {
                if (self != this || !url.equals(artUrl)) return;
                art = loaded;
                show(false);
            });
        }).start();
    }
}
