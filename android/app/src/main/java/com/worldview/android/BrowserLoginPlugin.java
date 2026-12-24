package com.worldview.android;

import android.app.Activity;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.text.TextUtils;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Runs one sign-in in the phone's own browser and catches its answer.
 *
 * The provider sends the browser back to an address on this phone (127.0.0.1), so no outside server
 * sees the one-time code. This class only listens, opens the page and hands back the answer's query;
 * every sign-in rule lives in src/mobile/chatgptLogin.js.
 */
@CapacitorPlugin(name = "BrowserLogin")
public class BrowserLoginPlugin extends Plugin {

    private static final int SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;
    private static final int CLIENT_TIMEOUT_MS = 5000;
    private static final int REQUEST_HEAD_LIMIT = 32 * 1024;
    private static final int STAY_AWAKE_JOB = 1;

    private ServerSocket listener;

    /**
     * Android freezes an app some ten seconds after another one covers it, here the login page, and a
     * frozen app cannot answer the browser. A running job keeps this process awake, without a
     * notification, until the sign-in ends or Android's own limit of several minutes.
     */
    public static class StayAwake extends JobService {

        @Override
        public boolean onStartJob(JobParameters job) {
            return true;
        }

        @Override
        public boolean onStopJob(JobParameters job) {
            // Samsung stops every job when another app opens, here the browser: ask to run again.
            return true;
        }
    }

    /** Start listening and answer with the port. A new attempt ends the one before it. */
    @PluginMethod
    public void listen(PluginCall call) {
        try {
            ServerSocket socket = new ServerSocket(0, 8, InetAddress.getByAddress(new byte[] { 127, 0, 0, 1 }));
            replaceListener(socket);
            call.resolve(new JSObject().put("port", socket.getLocalPort()));
        } catch (IOException error) {
            call.reject("The sign-in listener could not start", "FAILED");
        }
    }

    /** Open `url` in the browser and resolve with the query of the answer that carries `state`. */
    @PluginMethod
    public void authorize(PluginCall call) {
        ServerSocket socket = listener;
        String url = call.getString("url");
        String path = call.getString("path");
        String state = call.getString("state");
        if (socket == null || url == null || path == null || state == null || state.isEmpty()) {
            call.reject("Call listen() first, then pass url, path and state", "FAILED");
            return;
        }
        String page = pageFor(call.getString("message", ""));
        AtomicBoolean done = new AtomicBoolean();
        jobs().schedule(
            new JobInfo.Builder(STAY_AWAKE_JOB, new ComponentName(getContext(), StayAwake.class)).setOverrideDeadline(0).build()
        );
        new Thread(() -> waitForAnswer(socket, call, path, state, page, done), "browser-login").start();
        try {
            openBrowser(url);
        } catch (ActivityNotFoundException error) {
            if (done.compareAndSet(false, true)) call.reject("This phone has no browser", "NO_BROWSER");
            finish(socket);
        }
    }

    @Override
    protected void handleOnDestroy() {
        finish(listener);
    }

    private JobScheduler jobs() {
        return getContext().getSystemService(JobScheduler.class);
    }

    private synchronized void replaceListener(ServerSocket next) {
        close(listener);
        listener = next;
    }

    /** End one attempt. A newer one keeps its own listener and stays awake. */
    private synchronized void finish(ServerSocket socket) {
        close(socket);
        if (socket == null || socket != listener) return;
        listener = null;
        jobs().cancel(STAY_AWAKE_JOB);
    }

    private void waitForAnswer(ServerSocket socket, PluginCall call, String path, String state, String page, AtomicBoolean done) {
        long end = SystemClock.elapsedRealtime() + SIGN_IN_TIMEOUT_MS;
        try {
            while (true) {
                socket.setSoTimeout((int) Math.max(1, end - SystemClock.elapsedRealtime()));
                Socket client = socket.accept();
                // Browsers open spare connections that stay silent; one must not hold up the real one.
                new Thread(() -> answer(client, socket, call, path, state, page, done), "browser-login-client").start();
            }
        } catch (IOException closedOrTimedOut) {
            if (done.compareAndSet(false, true)) call.reject("Sign-in was not finished", "UNFINISHED");
            finish(socket);
        }
    }

    private void answer(Socket client, ServerSocket socket, PluginCall call, String path, String state, String page, AtomicBoolean done) {
        String query = null;
        try (Socket open = client) {
            query = callbackQuery(readRequestLine(open), path, state);
            // Anything else on this phone may knock here; only the browser's answer knows `state`.
            open.getOutputStream().write(query == null ? response("404 Not Found", "") : response("200 OK", page));
            open.getOutputStream().flush();
        } catch (IOException ignored) {
            // A browser that hangs up early has still delivered the answer.
        }
        if (query == null || !done.compareAndSet(false, true)) return;
        returnToApp();
        call.resolve(new JSObject().put("query", query));
        finish(socket);
    }

    /** The request's first line. The whole head is read: closing on unread bytes resets the browser's connection. */
    private static String readRequestLine(Socket client) throws IOException {
        client.setSoTimeout(CLIENT_TIMEOUT_MS);
        InputStream in = new BufferedInputStream(client.getInputStream());
        StringBuilder head = new StringBuilder();
        while (head.length() < REQUEST_HEAD_LIMIT) {
            int next = in.read();
            if (next == -1) break;
            head.append((char) next);
            int length = head.length();
            if (next == '\n' && length >= 4 && head.charAt(length - 3) == '\n') break;
        }
        int lineEnd = head.indexOf("\r\n");
        return lineEnd < 0 ? "" : head.substring(0, lineEnd);
    }

    private static String callbackQuery(String requestLine, String path, String state) {
        String[] parts = requestLine.split(" ");
        if (parts.length != 3 || !"GET".equals(parts[0]) || !parts[1].startsWith("/")) return null;
        Uri target = Uri.parse("http://127.0.0.1" + parts[1]);
        return path.equals(target.getPath()) && state.equals(target.getQueryParameter("state")) ? target.getEncodedQuery() : null;
    }

    private static byte[] response(String status, String body) {
        byte[] content = body.getBytes(StandardCharsets.UTF_8);
        String head =
            "HTTP/1.1 " +
            status +
            "\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: " +
            content.length +
            "\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer" +
            "\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'\r\nConnection: close\r\n\r\n";
        byte[] start = head.getBytes(StandardCharsets.US_ASCII);
        byte[] all = new byte[start.length + content.length];
        System.arraycopy(start, 0, all, 0, start.length);
        System.arraycopy(content, 0, all, start.length, content.length);
        return all;
    }

    private static String pageFor(String message) {
        return (
            "<!doctype html><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\">" +
            "<title>Gods Eye View</title><p style=\"font:18px system-ui;margin:25vh 24px;text-align:center\">" +
            TextUtils.htmlEncode(message)
        );
    }

    /** A Custom Tab stays in this app's task, so the app may come back to the front when the answer arrives. */
    private void openBrowser(String url) {
        Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        Bundle customTab = new Bundle();
        customTab.putBinder("android.support.customtabs.extra.SESSION", null);
        view.putExtras(customTab);
        getActivity().startActivity(view);
    }

    private void returnToApp() {
        Activity activity = getActivity();
        if (activity == null) return;
        Intent app = new Intent(activity, activity.getClass());
        app.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        activity.startActivity(app);
    }

    private static void close(ServerSocket socket) {
        if (socket == null) return;
        try {
            socket.close();
        } catch (IOException ignored) {
            // Already closed.
        }
    }
}
