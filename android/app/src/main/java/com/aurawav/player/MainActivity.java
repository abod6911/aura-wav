package com.aurawav.player;

import android.Manifest;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.webkit.WebSettings;
import android.webkit.WebView;

import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(AuraNativeMediaPlugin.class);
        super.onCreate(savedInstanceState);

        // Hardened dark status bar & navigation bar matching #09090B obsidian theme
        Window window = getWindow();
        if (window != null) {
            WindowCompat.setDecorFitsSystemWindows(window, true);
            window.setStatusBarColor(Color.parseColor("#09090B"));
            window.setNavigationBarColor(Color.parseColor("#09090B"));
            WindowInsetsControllerCompat insets = WindowCompat.getInsetsController(window, window.getDecorView());
            if (insets != null) {
                insets.setAppearanceLightStatusBars(false);
                insets.setAppearanceLightNavigationBars(false);
            }
        }

        // Configure WebView for smooth gapless HTML5 media playback & hardened security
        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView wv = this.bridge.getWebView();
            wv.setBackgroundColor(Color.parseColor("#09090B"));
            WebSettings ws = wv.getSettings();
            ws.setMediaPlaybackRequiresUserGesture(false);
            ws.setDomStorageEnabled(true);
            ws.setDatabaseEnabled(true);
            ws.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }

        // Request Android 13+ notification permission cleanly for lock-screen media controls
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                    this,
                    new String[]{Manifest.permission.POST_NOTIFICATIONS},
                    1001
                );
            }
        }

        // Route hardware Back button into AURA.WAV JS navigation/modals before minimizing
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                boolean dispatched = AuraNativeMediaPlugin.emitHardwareBack();
                if (!dispatched) {
                    moveTaskToBack(true);
                }
            }
        });
    }

    @Override
    public void onPause() {
        super.onPause();
        // Keep WebView timers alive while background audio is playing so track-to-track transitions never stall
        if (AuraMediaService.isPlayingNow() && this.bridge != null && this.bridge.getWebView() != null) {
            try {
                this.bridge.getWebView().resumeTimers();
            } catch (Exception ignored) {}
        }
    }
}
