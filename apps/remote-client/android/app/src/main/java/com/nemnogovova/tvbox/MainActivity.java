package com.nemnogovova.tvbox;

import android.content.Intent;
import android.os.Bundle;
import android.util.Log;
import android.view.KeyEvent;

import androidx.core.content.pm.ShortcutInfoCompat;
import androidx.core.content.pm.ShortcutManagerCompat;
import androidx.core.graphics.drawable.IconCompat;

import com.getcapacitor.BridgeActivity;

import java.util.Collections;

public class MainActivity extends BridgeActivity {
    /** Direct Share target: must match res/xml/shortcuts.xml */
    static final String SHARE_CATEGORY = "com.nemnogovova.tvbox.SHARE_TO_TV";
    static final String SHARE_SHORTCUT = "share_to_tv";

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(TvboxNativePlugin.class);
        super.onCreate(savedInstanceState);
        publishShareTarget();
        noteShare(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        noteShare(intent);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (TvboxNativePlugin.handleKey(event)) return true;
        return super.dispatchKeyEvent(event);
    }

    /** "На телевизор" in the first row of the share sheet. */
    private void publishShareTarget() {
        try {
            ShortcutInfoCompat sc = new ShortcutInfoCompat.Builder(this, SHARE_SHORTCUT)
                    .setShortLabel("На телевизор")
                    .setLongLabel("Показать на телевизоре")
                    .setIcon(IconCompat.createWithResource(this, R.mipmap.ic_launcher))
                    .setIntent(new Intent(Intent.ACTION_MAIN, null, this, MainActivity.class))
                    .setLongLived(true)
                    .setCategories(Collections.singleton(SHARE_CATEGORY))
                    .build();
            ShortcutManagerCompat.pushDynamicShortcut(this, sc);
        } catch (Exception e) {
            Log.w("TvboxShare", "share target: " + e.getMessage());
        }
    }

    /** Every share to TVBox keeps the target ranked at the front of the share sheet. */
    private void noteShare(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        try {
            ShortcutManagerCompat.reportShortcutUsed(this, SHARE_SHORTCUT);
        } catch (Exception e) {
            // ignore
        }
    }
}
