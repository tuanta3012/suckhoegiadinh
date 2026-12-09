package com.suckhoegiadinh.app;

import android.app.Activity;
import android.view.Window;
import android.view.WindowManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "ScreenWake")
public class ScreenWakePlugin extends Plugin {

    private volatile boolean keepScreenOn = false;

    @PluginMethod
    public void setKeepScreenOn(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        keepScreenOn = enabled;

        Activity activity = getActivity();
        if (activity == null) {
            JSObject result = new JSObject();
            result.put("enabled", false);
            call.resolve(result);
            return;
        }

        applyWindowFlag(activity, enabled);
        JSObject result = new JSObject();
        result.put("enabled", enabled);
        call.resolve(result);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        if (keepScreenOn) {
            Activity activity = getActivity();
            if (activity != null) {
                applyWindowFlag(activity, true);
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        keepScreenOn = false;
        Activity activity = getActivity();
        if (activity != null) {
            applyWindowFlag(activity, false);
        }
        super.handleOnDestroy();
    }

    private void applyWindowFlag(Activity activity, boolean enabled) {
        activity.runOnUiThread(() -> {
            Window window = activity.getWindow();
            if (window == null) return;
            if (enabled) {
                window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
        });
    }
}
