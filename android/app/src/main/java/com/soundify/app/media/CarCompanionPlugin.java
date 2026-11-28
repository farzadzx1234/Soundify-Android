package com.soundify.app.media;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.UiModeManager;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.os.Build;
import android.util.DisplayMetrics;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

import java.util.Set;

@CapacitorPlugin(
    name = "CarCompanionPlugin",
    permissions = {
        @Permission(
            alias = "bluetooth",
            strings = {
                Manifest.permission.BLUETOOTH_CONNECT,
                Manifest.permission.BLUETOOTH_SCAN
            }
        )
    }
)
public class CarCompanionPlugin extends Plugin {

    private final CarBluetoothCompanion.Listener companionListener = new CarBluetoothCompanion.Listener() {
        @Override
        public void onTrackPayload(JSONObject payload) {
            try {
                JSObject data = JSObject.fromJSONObject(payload);
                notifyListeners("carCompanionTrackUpdate", data);
            } catch (Exception ignored) {}
        }

        @Override
        public void onCommandReceived(String command) {
            JSObject data = new JSObject();
            data.put("command", command);
            notifyListeners("carCompanionCommand", data);

            SoundifyMediaService media = SoundifyMediaService.getInstance();
            if (media != null) {
                if ("PLAY".equals(command)) {
                    media.nativePlay();
                } else if ("PAUSE".equals(command)) {
                    media.nativePause();
                }
            }
        }

        @Override
        public void onConnectionState(String state, String deviceName, String detail) {
            JSObject data = new JSObject();
            data.put("state", state);
            data.put("deviceName", deviceName != null ? deviceName : "");
            data.put("detail", detail != null ? detail : "");
            notifyListeners("carCompanionStatus", data);
        }
    };

    @Override
    public void load() {
        super.load();
        CarBluetoothCompanion.getInstance().addListener(companionListener);
    }

    @Override
    protected void handleOnDestroy() {
        CarBluetoothCompanion.getInstance().removeListener(companionListener);
        super.handleOnDestroy();
    }

    private boolean hasBluetoothPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
        return getPermissionState("bluetooth") == PermissionState.GRANTED;
    }

    @PluginMethod
    public void detectCarEnvironment(PluginCall call) {
        Context ctx = getContext();
        boolean uiModeCar = false;
        boolean hasAutoFeature = false;
        boolean landscapeWideScreen = false;

        try {
            UiModeManager uiModeManager = (UiModeManager) ctx.getSystemService(Context.UI_MODE_SERVICE);
            if (uiModeManager != null) {
                uiModeCar = uiModeManager.getCurrentModeType() == Configuration.UI_MODE_TYPE_CAR;
            }
        } catch (Throwable ignored) {}

        try {
            PackageManager pm = ctx.getPackageManager();
            hasAutoFeature = pm.hasSystemFeature(PackageManager.FEATURE_AUTOMOTIVE);
        } catch (Throwable ignored) {}

        try {
            DisplayMetrics dm = ctx.getResources().getDisplayMetrics();
            float widthDp = dm.widthPixels / Math.max(dm.density, 1f);
            float heightDp = dm.heightPixels / Math.max(dm.density, 1f);
            boolean isLandscape = widthDp > heightDp;
            // Typical Android car head units are fixed landscape 7"-12" screens (~800dp+ wide, ~420-650dp tall)
            landscapeWideScreen = isLandscape && widthDp >= 780f && heightDp <= 700f;
        } catch (Throwable ignored) {}

        BluetoothAdapter bt = BluetoothAdapter.getDefaultAdapter();
        JSObject ret = new JSObject();
        ret.put("isCarHeadUnit", uiModeCar || hasAutoFeature);
        ret.put("likelyCarMonitor", uiModeCar || hasAutoFeature || landscapeWideScreen);
        ret.put("uiModeCar", uiModeCar);
        ret.put("hasAutomotiveFeature", hasAutoFeature);
        ret.put("bluetoothSupported", bt != null);
        ret.put("bluetoothEnabled", bt != null && bt.isEnabled());
        ret.put("bluetoothPermissionGranted", hasBluetoothPermission());
        ret.put("connected", CarBluetoothCompanion.getInstance().isConnected());
        ret.put("connectedDeviceName", CarBluetoothCompanion.getInstance().getConnectedDeviceName());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestBluetoothPermission(PluginCall call) {
        if (hasBluetoothPermission()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("bluetooth", call, "bluetoothPermissionCallback");
    }

    @PermissionCallback
    private void bluetoothPermissionCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", hasBluetoothPermission());
        call.resolve(ret);
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void listPairedDevices(PluginCall call) {
        if (!hasBluetoothPermission()) {
            call.reject("BLUETOOTH_PERMISSION_REQUIRED");
            return;
        }
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            call.reject("BLUETOOTH_DISABLED");
            return;
        }
        JSArray devices = new JSArray();
        try {
            Set<BluetoothDevice> bonded = adapter.getBondedDevices();
            if (bonded != null) {
                for (BluetoothDevice d : bonded) {
                    JSObject item = new JSObject();
                    item.put("name", d.getName() != null ? d.getName() : "Bluetooth Device");
                    item.put("address", d.getAddress());
                    devices.put(item);
                }
            }
        } catch (Throwable t) {
            call.reject("LIST_DEVICES_FAILED: " + t.getMessage());
            return;
        }
        JSObject ret = new JSObject();
        ret.put("devices", devices);
        call.resolve(ret);
    }

    @PluginMethod
    public void startCompanionHost(PluginCall call) {
        if (!hasBluetoothPermission()) {
            call.reject("BLUETOOTH_PERMISSION_REQUIRED");
            return;
        }
        CarBluetoothCompanion.getInstance().startHost();
        JSObject ret = new JSObject();
        ret.put("started", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void connectToPhone(PluginCall call) {
        if (!hasBluetoothPermission()) {
            call.reject("BLUETOOTH_PERMISSION_REQUIRED");
            return;
        }
        String address = call.getString("address", "");
        CarBluetoothCompanion.getInstance().connectToDevice(address);
        JSObject ret = new JSObject();
        ret.put("connecting", true);
        call.resolve(ret);
    }

    @PluginMethod
    public void broadcastTrackState(PluginCall call) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("id", call.getString("id", ""));
            payload.put("title", call.getString("title", ""));
            payload.put("artist", call.getString("artist", ""));
            payload.put("album", call.getString("album", ""));
            payload.put("positionMs", call.getInt("positionMs", 0));
            payload.put("durationMs", call.getInt("durationMs", 0));
            payload.put("isPlaying", call.getBoolean("isPlaying", false));
            payload.put("lyricsLrc", call.getString("lyricsLrc", ""));
            payload.put("coverBase64", call.getString("coverBase64", ""));
            CarBluetoothCompanion.getInstance().broadcastTrack(payload);
            call.resolve();
        } catch (Exception e) {
            call.reject("BROADCAST_FAILED: " + e.getMessage());
        }
    }

    @PluginMethod
    public void sendCompanionCommand(PluginCall call) {
        String cmd = call.getString("command", "");
        CarBluetoothCompanion.getInstance().sendCommand(cmd);
        call.resolve();
    }

    @PluginMethod
    public void disconnectCompanion(PluginCall call) {
        CarBluetoothCompanion.getInstance().stopAll();
        call.resolve();
    }
}
