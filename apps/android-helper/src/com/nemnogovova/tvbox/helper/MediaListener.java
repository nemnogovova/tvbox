package com.nemnogovova.tvbox.helper;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.os.SystemClock;
import android.service.notification.NotificationListenerService;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The whole helper: a notification listener (the one way Android lets an app see other apps'
 * media sessions) that also answers TVBox's few HTTP questions on 127.0.0.1:8790.
 *   GET  /ping            {"v":1}
 *   GET  /apps            [{pkg, name, icon (data: URL)}] — apps that can be opened, TV ones first
 *   GET  /media           what is playing (null when nothing)
 *   POST /media/{play|pause|toggle|next|previous|stop}   POST /media/seek?ms=…
 */
public class MediaListener extends NotificationListenerService {
    static final int PORT = 8790;
    static final int VERSION = 1;
    private ServerSocket server;
    private Thread thread;
    private final Map<String, String> iconCache = new HashMap<>();
    private String artKey = null;
    private String artData = null;

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        startServer();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        startServer();
    }

    @Override
    public void onDestroy() {
        try {
            if (server != null) server.close();
        } catch (Exception ignored) {
        }
        server = null;
        super.onDestroy();
    }

    private synchronized void startServer() {
        if (thread != null && thread.isAlive()) return;
        thread = new Thread(() -> {
            try {
                server = new ServerSocket(PORT, 8, InetAddress.getByName("127.0.0.1"));
                server.setReuseAddress(true);
                while (!server.isClosed()) {
                    final Socket s = server.accept();
                    new Thread(() -> handle(s)).start();
                }
            } catch (Exception ignored) {
                // port busy or closed: TVBox falls back to adb
            }
        }, "tvbox-helper");
        thread.setDaemon(true);
        thread.start();
    }

    // ------------------------------------------------------------------ http
    private void handle(Socket s) {
        try {
            s.setSoTimeout(5000);
            BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8));
            String line = in.readLine();
            if (line == null) return;
            String[] parts = line.split(" ");
            String method = parts.length > 0 ? parts[0] : "GET";
            String target = parts.length > 1 ? parts[1] : "/";
            while ((line = in.readLine()) != null && !line.isEmpty()) {
                // headers are not needed
            }
            String path = target;
            String query = "";
            int q = target.indexOf('?');
            if (q >= 0) {
                path = target.substring(0, q);
                query = target.substring(q + 1);
            }
            Object body;
            int status = 200;
            if (path.equals("/ping")) body = new JSONObject().put("v", VERSION);
            else if (path.equals("/apps")) body = apps();
            else if (path.equals("/media") && method.equals("GET")) body = media();
            else if (path.startsWith("/media/") && method.equals("POST")) body = control(path.substring(7), query);
            else {
                status = 404;
                body = new JSONObject().put("error", "not_found");
            }
            byte[] out = String.valueOf(body).getBytes(StandardCharsets.UTF_8);
            OutputStream os = s.getOutputStream();
            os.write(("HTTP/1.1 " + status + " OK\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: " + out.length + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.UTF_8));
            os.write(out);
            os.flush();
        } catch (Exception ignored) {
        } finally {
            try {
                s.close();
            } catch (Exception ignored) {
            }
        }
    }

    // ------------------------------------------------------------------ apps
    private JSONArray apps() throws Exception {
        PackageManager pm = getPackageManager();
        JSONArray out = new JSONArray();
        Set<String> seen = new HashSet<>();
        String[] cats = { Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER };
        for (String cat : cats) {
            Intent i = new Intent(Intent.ACTION_MAIN).addCategory(cat);
            List<ResolveInfo> list = pm.queryIntentActivities(i, 0);
            for (ResolveInfo r : list) {
                String pkg = r.activityInfo.packageName;
                if (seen.contains(pkg) || pkg.equals(getPackageName())) continue;
                seen.add(pkg);
                JSONObject a = new JSONObject();
                a.put("pkg", pkg);
                a.put("name", String.valueOf(r.loadLabel(pm)));
                a.put("tv", cat.equals(Intent.CATEGORY_LEANBACK_LAUNCHER));
                String icon = iconCache.get(pkg);
                if (icon == null) {
                    // the TV banner when there is one (that is what the app shows on a TV), else the icon
                    Drawable d = null;
                    try {
                        d = pm.getApplicationBanner(pkg);
                    } catch (Exception ignored) {
                    }
                    boolean banner = d != null;
                    if (d == null) d = r.loadIcon(pm);
                    icon = (banner ? "banner:" : "") + "data:image/png;base64," + Base64.encodeToString(png(d, banner ? 320 : 128, banner ? 180 : 128, Bitmap.CompressFormat.PNG), Base64.NO_WRAP);
                    iconCache.put(pkg, icon);
                }
                if (icon.startsWith("banner:")) {
                    a.put("banner", icon.substring(7));
                    a.put("icon", JSONObject.NULL);
                } else a.put("icon", icon);
                out.put(a);
            }
        }
        return out;
    }

    private static byte[] png(Drawable d, int w, int h, Bitmap.CompressFormat fmt) {
        Bitmap b;
        if (d instanceof BitmapDrawable && ((BitmapDrawable) d).getBitmap() != null) {
            b = Bitmap.createScaledBitmap(((BitmapDrawable) d).getBitmap(), w, h, true);
        } else {
            b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(b);
            d.setBounds(0, 0, w, h);
            d.draw(c);
        }
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        b.compress(fmt, fmt == Bitmap.CompressFormat.PNG ? 100 : 82, bo);
        return bo.toByteArray();
    }

    // ------------------------------------------------------------------ media
    private MediaController current() {
        try {
            MediaSessionManager m = (MediaSessionManager) getSystemService(Context.MEDIA_SESSION_SERVICE);
            List<MediaController> list = m.getActiveSessions(new ComponentName(this, MediaListener.class));
            MediaController best = null;
            for (MediaController c : list) {
                PlaybackState st = c.getPlaybackState();
                if (st != null && st.getState() == PlaybackState.STATE_PLAYING) return c;
                if (best == null) best = c;
            }
            return best;
        } catch (Exception e) {
            return null;
        }
    }

    private Object media() throws Exception {
        MediaController c = current();
        if (c == null) return JSONObject.NULL;
        MediaMetadata md = c.getMetadata();
        PlaybackState st = c.getPlaybackState();
        JSONObject o = new JSONObject();
        o.put("pkg", c.getPackageName());
        try {
            PackageManager pm = getPackageManager();
            o.put("app", String.valueOf(pm.getApplicationLabel(pm.getApplicationInfo(c.getPackageName(), 0))));
        } catch (Exception e) {
            o.put("app", c.getPackageName());
        }
        if (md != null) {
            o.put("title", str(md.getString(MediaMetadata.METADATA_KEY_TITLE), md.getString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE)));
            o.put("artist", str(md.getString(MediaMetadata.METADATA_KEY_ARTIST), md.getString(MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE)));
            o.put("album", str(md.getString(MediaMetadata.METADATA_KEY_ALBUM), null));
            o.put("duration", md.getLong(MediaMetadata.METADATA_KEY_DURATION) / 1000.0);
            Bitmap art = md.getBitmap(MediaMetadata.METADATA_KEY_ART);
            if (art == null) art = md.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART);
            if (art == null) art = md.getBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON);
            String key = c.getPackageName() + "|" + o.optString("title") + "|" + (art == null ? 0 : art.getGenerationId());
            if (!key.equals(artKey)) {
                artKey = key;
                artData = art == null ? null : "data:image/jpeg;base64," + Base64.encodeToString(png(new BitmapDrawable(getResources(), art), 320, Math.max(1, Math.round(320f * art.getHeight() / Math.max(1, art.getWidth()))), Bitmap.CompressFormat.JPEG), Base64.NO_WRAP);
            }
            o.put("art", artData == null ? JSONObject.NULL : artData);
            String artUri = str(md.getString(MediaMetadata.METADATA_KEY_ART_URI), md.getString(MediaMetadata.METADATA_KEY_ALBUM_ART_URI));
            if (artUri != null && artUri.startsWith("http")) o.put("artUrl", artUri);
        }
        if (st != null) {
            int s = st.getState();
            o.put("state", s == PlaybackState.STATE_PLAYING ? "playing" : s == PlaybackState.STATE_PAUSED ? "paused" : s == PlaybackState.STATE_BUFFERING || s == PlaybackState.STATE_CONNECTING ? "loading" : s == PlaybackState.STATE_ERROR ? "error" : "stopped");
            long pos = st.getPosition();
            if (s == PlaybackState.STATE_PLAYING && st.getLastPositionUpdateTime() > 0) {
                pos += (long) ((SystemClock.elapsedRealtime() - st.getLastPositionUpdateTime()) * st.getPlaybackSpeed());
            }
            o.put("position", Math.max(0, pos) / 1000.0);
            long actions = st.getActions();
            o.put("canNext", (actions & PlaybackState.ACTION_SKIP_TO_NEXT) != 0);
            o.put("canPrevious", (actions & PlaybackState.ACTION_SKIP_TO_PREVIOUS) != 0);
            o.put("canSeek", (actions & PlaybackState.ACTION_SEEK_TO) != 0);
        } else o.put("state", "stopped");
        return o;
    }

    private Object control(String action, String query) throws Exception {
        MediaController c = current();
        if (c == null) return new JSONObject().put("ok", false).put("error", "nothing_playing");
        MediaController.TransportControls t = c.getTransportControls();
        PlaybackState st = c.getPlaybackState();
        switch (action) {
            case "play": t.play(); break;
            case "pause": t.pause(); break;
            case "toggle":
                if (st != null && st.getState() == PlaybackState.STATE_PLAYING) t.pause();
                else t.play();
                break;
            case "next": t.skipToNext(); break;
            case "previous": t.skipToPrevious(); break;
            case "stop": t.stop(); break;
            case "seek": {
                long ms = 0;
                for (String kv : query.split("&")) if (kv.startsWith("ms=")) ms = Long.parseLong(kv.substring(3));
                t.seekTo(ms);
                break;
            }
            default:
                return new JSONObject().put("ok", false).put("error", "bad_action");
        }
        return new JSONObject().put("ok", true);
    }

    private static String str(String a, String b) {
        if (a != null && !a.isEmpty()) return a;
        return b != null && !b.isEmpty() ? b : null;
    }
}
