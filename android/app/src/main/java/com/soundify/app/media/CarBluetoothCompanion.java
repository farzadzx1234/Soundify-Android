package com.soundify.app.media;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothServerSocket;
import android.bluetooth.BluetoothSocket;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Lightweight Bluetooth RFCOMM (SPP) companion transport allowing an Android phone
 * playing Soundify over Bluetooth to mirror current track metadata, album art thumbnail,
 * playback position, and synced LRC lyrics directly onto an Android car head unit running Soundify,
 * without requiring internet on the car monitor.
 */
public class CarBluetoothCompanion {

    private static final String TAG = "SoundifyCarBT";
    private static final String SERVICE_NAME = "SoundifyCarCompanion";
    private static final UUID COMPANION_UUID = UUID.fromString("8f4e2a10-5c9b-4e7a-9b2d-6a1f0e8c3d42");

    public interface Listener {
        void onTrackPayload(JSONObject payload);
        void onCommandReceived(String command);
        void onConnectionState(String state, String deviceName, String detail);
    }

    private static final CarBluetoothCompanion INSTANCE = new CarBluetoothCompanion();
    public static CarBluetoothCompanion getInstance() {
        return INSTANCE;
    }

    private final CopyOnWriteArrayList<Listener> listeners = new CopyOnWriteArrayList<>();
    private final ExecutorService writeExecutor = Executors.newSingleThreadExecutor();

    private volatile boolean hostRunning = false;
    private volatile boolean clientRunning = false;
    private volatile BluetoothServerSocket serverSocket;
    private volatile BluetoothSocket activeSocket;
    private volatile BufferedWriter activeWriter;
    private volatile String connectedDeviceName = "";
    private volatile String lastSentTrackPayload = null;

    public void addListener(Listener l) {
        if (l != null && !listeners.contains(l)) {
            listeners.add(l);
        }
    }

    public void removeListener(Listener l) {
        listeners.remove(l);
    }

    private void emitState(String state, String deviceName, String detail) {
        for (Listener l : listeners) {
            try {
                l.onConnectionState(state, deviceName, detail);
            } catch (Throwable ignored) {}
        }
    }

    @SuppressLint("MissingPermission")
    public synchronized void startHost() {
        if (hostRunning) return;
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            emitState("error", "", "Bluetooth disabled");
            return;
        }
        hostRunning = true;
        emitState("listening", "", "Waiting for car monitor");

        Thread acceptThread = new Thread(() -> {
            while (hostRunning) {
                try {
                    serverSocket = adapter.listenUsingRfcommWithServiceRecord(SERVICE_NAME, COMPANION_UUID);
                    BluetoothSocket client = serverSocket.accept();
                    try { serverSocket.close(); } catch (Exception ignored) {}
                    serverSocket = null;
                    if (client != null) {
                        String name = "";
                        try { name = client.getRemoteDevice().getName(); } catch (Throwable ignored) {}
                        attachActiveSocket(client, name != null ? name : "Car Monitor", true);
                    }
                } catch (Throwable t) {
                    if (!hostRunning) break;
                    try { Thread.sleep(1500); } catch (InterruptedException ignored) { break; }
                }
            }
        }, "SoundifyCarBTHost");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    @SuppressLint("MissingPermission")
    public synchronized void connectToDevice(String macAddress) {
        stopClientOnly();
        BluetoothAdapter adapter = BluetoothAdapter.getDefaultAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            emitState("error", "", "Bluetooth disabled");
            return;
        }
        if (macAddress == null || macAddress.trim().isEmpty()) {
            emitState("error", "", "Invalid device address");
            return;
        }
        clientRunning = true;
        emitState("connecting", "", macAddress);

        Thread connectThread = new Thread(() -> {
            try {
                BluetoothDevice device = adapter.getRemoteDevice(macAddress.trim());
                String name = "";
                try { name = device.getName(); } catch (Throwable ignored) {}
                BluetoothSocket socket = device.createRfcommSocketToServiceRecord(COMPANION_UUID);
                try { adapter.cancelDiscovery(); } catch (Throwable ignored) {}
                socket.connect();
                attachActiveSocket(socket, name != null && !name.isEmpty() ? name : macAddress, false);
            } catch (Throwable t) {
                Log.w(TAG, "Failed RFCOMM connect: " + t.getMessage());
                clientRunning = false;
                emitState("error", "", t.getMessage() != null ? t.getMessage() : "Connection failed");
            }
        }, "SoundifyCarBTClient");
        connectThread.setDaemon(true);
        connectThread.start();
    }

    private void attachActiveSocket(BluetoothSocket socket, String remoteName, boolean isHost) {
        closeActiveSocketOnly();
        activeSocket = socket;
        connectedDeviceName = remoteName != null ? remoteName : "";
        try {
            activeWriter = new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8));
        } catch (Throwable t) {
            closeActiveSocketOnly();
            emitState("error", connectedDeviceName, "Stream open failed");
            return;
        }
        emitState("connected", connectedDeviceName, isHost ? "host" : "client");

        if (isHost && lastSentTrackPayload != null) {
            sendRawLine(lastSentTrackPayload);
        }

        Thread readThread = new Thread(() -> {
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) {
                    String trimmed = line.trim();
                    if (trimmed.isEmpty()) continue;
                    try {
                        JSONObject obj = new JSONObject(trimmed);
                        String kind = obj.optString("kind", "");
                        if ("cmd".equals(kind)) {
                            String cmd = obj.optString("command", "");
                            for (Listener l : listeners) {
                                try { l.onCommandReceived(cmd); } catch (Throwable ignored) {}
                            }
                        } else if ("track".equals(kind)) {
                            for (Listener l : listeners) {
                                try { l.onTrackPayload(obj); } catch (Throwable ignored) {}
                            }
                        }
                    } catch (Throwable ignored) {}
                }
            } catch (Throwable ignored) {
            } finally {
                closeActiveSocketOnly();
                emitState("disconnected", connectedDeviceName, "Socket closed");
            }
        }, "SoundifyCarBTRead");
        readThread.setDaemon(true);
        readThread.start();
    }

    public void broadcastTrack(JSONObject trackPayload) {
        if (trackPayload == null) return;
        try {
            trackPayload.put("kind", "track");
            String serialized = trackPayload.toString();
            lastSentTrackPayload = serialized;
            if (activeWriter != null) {
                sendRawLine(serialized);
            }
        } catch (Throwable ignored) {}
    }

    public void sendCommand(String command) {
        if (command == null || command.isEmpty() || activeWriter == null) return;
        try {
            JSONObject obj = new JSONObject();
            obj.put("kind", "cmd");
            obj.put("command", command);
            sendRawLine(obj.toString());
        } catch (Throwable ignored) {}
    }

    private void sendRawLine(String line) {
        writeExecutor.execute(() -> {
            BufferedWriter w = activeWriter;
            if (w == null) return;
            try {
                w.write(line);
                w.write('\n');
                w.flush();
            } catch (Throwable t) {
                closeActiveSocketOnly();
                emitState("disconnected", connectedDeviceName, "Write closed");
            }
        });
    }

    private synchronized void closeActiveSocketOnly() {
        try { if (activeWriter != null) activeWriter.close(); } catch (Throwable ignored) {}
        activeWriter = null;
        try { if (activeSocket != null) activeSocket.close(); } catch (Throwable ignored) {}
        activeSocket = null;
    }

    private synchronized void stopClientOnly() {
        clientRunning = false;
        closeActiveSocketOnly();
    }

    public synchronized void stopAll() {
        hostRunning = false;
        clientRunning = false;
        try { if (serverSocket != null) serverSocket.close(); } catch (Throwable ignored) {}
        serverSocket = null;
        closeActiveSocketOnly();
        emitState("disconnected", "", "Stopped");
    }

    public boolean isConnected() {
        return activeSocket != null && activeSocket.isConnected();
    }

    public String getConnectedDeviceName() {
        return connectedDeviceName;
    }
}
