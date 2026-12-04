package com.aurawav.player;

import android.content.Context;
import android.content.Intent;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "AuraNativeMedia")
public class AuraNativeMediaPlugin extends Plugin {

    private static volatile AuraNativeMediaPlugin activeInstance;

    @Override
    public void load() {
        super.load();
        activeInstance = this;
    }

    @PluginMethod
    public void updatePlaybackState(PluginCall call) {
        Context ctx = getContext();
        Intent intent = new Intent(ctx, AuraMediaService.class);
        intent.setAction(AuraMediaService.ACTION_UPDATE_STATE);
        intent.putExtra("title", call.getString("title", "AURA.WAV"));
        intent.putExtra("artist", call.getString("artist", "AURA.WAV"));
        intent.putExtra("album", call.getString("album", "AURA.WAV"));
        intent.putExtra("artworkUrl", call.getString("artworkUrl", ""));
        intent.putExtra("duration", call.getDouble("duration", 0.0));
        intent.putExtra("currentTime", call.getDouble("currentTime", 0.0));
        intent.putExtra("isPlaying", Boolean.TRUE.equals(call.getBoolean("isPlaying", false)));

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                ctx.startForegroundService(intent);
            } else {
                ctx.startService(intent);
            }
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void setPlaybackPosition(PluginCall call) {
        double duration = call.getDouble("duration", 0.0);
        double currentTime = call.getDouble("currentTime", 0.0);
        boolean isPlaying = Boolean.TRUE.equals(call.getBoolean("isPlaying", false));
        if (AuraMediaService.updatePositionInProcess(duration, currentTime, isPlaying)) {
            call.resolve();
            return;
        }
        Context ctx = getContext();
        Intent intent = new Intent(ctx, AuraMediaService.class);
        intent.setAction(AuraMediaService.ACTION_UPDATE_POSITION);
        intent.putExtra("duration", duration);
        intent.putExtra("currentTime", currentTime);
        intent.putExtra("isPlaying", isPlaying);
        try {
            ctx.startService(intent);
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void stopService(PluginCall call) {
        Context ctx = getContext();
        try {
            ctx.stopService(new Intent(ctx, AuraMediaService.class));
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void minimizeApp(PluginCall call) {
        if (getActivity() != null) {
            getActivity().runOnUiThread(() -> {
                try {
                    getActivity().moveTaskToBack(true);
                } catch (Exception ignored) {}
            });
        }
        call.resolve();
    }

    public static void emitMediaAction(String action, Double seekTime) {
        AuraNativeMediaPlugin inst = activeInstance;
        if (inst == null) return;
        JSObject data = new JSObject();
        data.put("action", action);
        if (seekTime != null) {
            data.put("seekTime", seekTime);
        }
        inst.notifyListeners("mediaAction", data);
    }

    public static boolean emitHardwareBack() {
        AuraNativeMediaPlugin inst = activeInstance;
        if (inst == null || !inst.hasListeners("hardwareBack")) return false;
        inst.notifyListeners("hardwareBack", new JSObject());
        return true;
    }
}
