package com.tongxing.personal;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * 同行读经 · 个人版 Android 原生容器（v7.2.3）。
 * 内置 66 卷《新标点和合本》离线资产，支持四套护眼主题、原生备份分享与手机系统日历动态读经提醒。
 */
public class MainActivity extends Activity {
    private static final int REQ_CHOOSE_FILES = 2001;
    private static final int REQ_CALENDAR_PERMS = 2003;
    private static final int REQ_CAMERA_PERM = 2004;
    private PermissionRequest pendingWebPermRequest = null;
    private static final String VIRTUAL_HOST = "appassets.local";
    private static final String APP_BUILD_TAG = "734";
    private WebView webView;
    private WebView printWebView;
    private ValueCallback<Uri[]> filePathCallback;
    private long lastBackPressMs = 0L;

    private boolean hasPendingCalendarSync = false;
    private boolean pendingCalEnabled = false;
    private int pendingCalHour = 20;
    private int pendingCalMinute = 0;
    private String pendingCalReadDate = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window win = getWindow();
        win.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        applySystemStatusBar(0xFFFBF7EC, true);

        webView = new WebView(this) {
            private ActionMode.Callback wrapSilentCallback(final ActionMode.Callback cb) {
                if (cb == null) return null;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    return new ActionMode.Callback2() {
                        @Override
                        public boolean onCreateActionMode(ActionMode mode, Menu menu) {
                            boolean ok = cb.onCreateActionMode(mode, menu);
                            if (menu != null) menu.clear();
                            return ok;
                        }
                        @Override
                        public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
                            if (menu != null) menu.clear();
                            return false;
                        }
                        @Override
                        public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
                            return false;
                        }
                        @Override
                        public void onDestroyActionMode(ActionMode mode) {
                            cb.onDestroyActionMode(mode);
                        }
                    };
                }
                return new ActionMode.Callback() {
                    @Override
                    public boolean onCreateActionMode(ActionMode mode, Menu menu) {
                        boolean ok = cb.onCreateActionMode(mode, menu);
                        if (menu != null) menu.clear();
                        return ok;
                    }
                    @Override
                    public boolean onPrepareActionMode(ActionMode mode, Menu menu) {
                        if (menu != null) menu.clear();
                        return false;
                    }
                    @Override
                    public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
                        return false;
                    }
                    @Override
                    public void onDestroyActionMode(ActionMode mode) {
                        cb.onDestroyActionMode(mode);
                    }
                };
            }

            @Override
            public boolean performHapticFeedback(int feedbackConstant) {
                return false;
            }

            @Override
            public boolean performHapticFeedback(int feedbackConstant, int flags) {
                return false;
            }

            @Override
            public ActionMode startActionMode(ActionMode.Callback callback) {
                return super.startActionMode(wrapSilentCallback(callback));
            }

            @Override
            public ActionMode startActionMode(ActionMode.Callback callback, int type) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    return super.startActionMode(wrapSilentCallback(callback), type);
                }
                return super.startActionMode(wrapSilentCallback(callback));
            }
        };
        webView.setBackgroundColor(0xFFFBF7EC);
        setContentView(webView);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        // 锁定 WebView 文本缩放为 100%，避免不同手机系统字体档位造成排版与字号割裂
        s.setTextZoom(100);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            s.setSafeBrowsingEnabled(false);
        }

        // 覆盖安装或数据升级时仅清空 WebView HTTP 磁盘缓存（严禁触碰 localStorage/IndexedDB 用户读经记录），防止残留旧版页面
        try {
            SharedPreferences sp = getSharedPreferences("manna_app_meta", MODE_PRIVATE);
            String lastBuild = sp.getString("last_build_tag", "");
            if (!APP_BUILD_TAG.equals(lastBuild)) {
                webView.clearCache(true);
                sp.edit().putString("last_build_tag", APP_BUILD_TAG).apply();
            }
        } catch (Exception ignored) {
        }

        webView.addJavascriptInterface(new HostBridge(), "AndroidHost");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && "https".equals(uri.getScheme()) && VIRTUAL_HOST.equals(uri.getHost())) {
                    String path = uri.getPath();
                    if (path == null || path.isEmpty() || "/".equals(path)) path = "/personal.html";
                    String assetPath = path.startsWith("/") ? path.substring(1) : path;
                    try {
                        InputStream in = getAssets().open(assetPath);
                        String mime = guessMime(assetPath);
                        String encoding = mime.startsWith("text/") || "application/json".equals(mime) ? "UTF-8" : null;
                        Map<String, String> headers = new HashMap<>();
                        headers.put("Access-Control-Allow-Origin", "https://" + VIRTUAL_HOST);
                        headers.put("Cache-Control", "no-store, no-cache, must-revalidate");
                        return new WebResourceResponse(mime, encoding, 200, "OK", headers, in);
                    } catch (Exception e) {
                        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null, null);
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                try {
                    boolean wantImage = false;
                    if (params != null && params.getAcceptTypes() != null) {
                        for (String t : params.getAcceptTypes()) {
                            if (t != null && t.toLowerCase().startsWith("image/")) {
                                wantImage = true;
                                break;
                            }
                        }
                    }
                    Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    if (wantImage) {
                        intent.setType("image/*");
                        startActivityForResult(Intent.createChooser(intent, "选择相册中的计划二维码图片"), REQ_CHOOSE_FILES);
                    } else {
                        intent.setType("*/*");
                        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/json", "text/plain", "*/*"});
                        startActivityForResult(Intent.createChooser(intent, "选择备份文件"), REQ_CHOOSE_FILES);
                    }
                    return true;
                } catch (Exception e) {
                    filePathCallback.onReceiveValue(null);
                    filePathCallback = null;
                    return false;
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        if (request == null) return;
                        boolean wantsVideo = false;
                        for (String r : request.getResources()) {
                            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) {
                                wantsVideo = true;
                                break;
                            }
                        }
                        if (!wantsVideo) {
                            request.deny();
                            return;
                        }
                        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                            request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                        } else {
                            if (pendingWebPermRequest != null) {
                                try {
                                    pendingWebPermRequest.deny();
                                } catch (Exception ignored) {
                                }
                            }
                            pendingWebPermRequest = request;
                            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA_PERM);
                        }
                    }
                });
            }
        });

        webView.loadUrl("https://" + VIRTUAL_HOST + "/personal.html?v=734");
    }

    @Override
    public void onActionModeStarted(ActionMode mode) {
        super.onActionModeStarted(mode);
        if (mode != null) {
            Menu menu = mode.getMenu();
            if (menu != null) {
                menu.clear();
            }
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (webView != null) {
            webView.evaluateJavascript("window.__onAndroidResume && window.__onAndroidResume()", null);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CALENDAR_PERMS) {
            boolean allGranted = grantResults != null && grantResults.length >= 2
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED
                    && grantResults[1] == PackageManager.PERMISSION_GRANTED;
            if (allGranted && hasPendingCalendarSync) {
                String res = CalendarReminderHelper.syncCalendarReminder(
                        this, pendingCalEnabled, pendingCalHour, pendingCalMinute, pendingCalReadDate
                );
                if ("OK".equals(res)) {
                    Toast.makeText(this, "已写入系统日历提醒", Toast.LENGTH_SHORT).show();
                } else if ("NO_CALENDAR".equals(res)) {
                    Toast.makeText(this, "未检测到本地系统日历，请先打开一次手机自带「日历」应用", Toast.LENGTH_LONG).show();
                }
            } else if (!allGranted) {
                Toast.makeText(this, "未授予日历权限，请在系统设置中允许「同行读经」访问日历", Toast.LENGTH_LONG).show();
            }
            hasPendingCalendarSync = false;
            if (webView != null) {
                webView.evaluateJavascript("window.__onAndroidResume && window.__onAndroidResume()", null);
            }
        } else if (requestCode == REQ_CAMERA_PERM) {
            boolean granted = grantResults != null && grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (pendingWebPermRequest != null) {
                try {
                    if (granted) {
                        pendingWebPermRequest.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                    } else {
                        pendingWebPermRequest.deny();
                        Toast.makeText(this, "未授予相机权限，可在系统设置中开启或改用「从相册导入」", Toast.LENGTH_LONG).show();
                    }
                } catch (Exception ignored) {
                }
                pendingWebPermRequest = null;
            }
        }
    }

    private int getStatusBarHeightCssPx() {
        int px = 0;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                View decor = getWindow() != null ? getWindow().getDecorView() : null;
                WindowInsets insets = decor != null ? decor.getRootWindowInsets() : null;
                if (insets != null) {
                    px = insets.getInsetsIgnoringVisibility(WindowInsets.Type.statusBars()).top;
                }
            }
            if (px <= 0) {
                int resId = getResources().getIdentifier("status_bar_height", "dimen", "android");
                if (resId > 0) px = getResources().getDimensionPixelSize(resId);
            }
        } catch (Exception ignored) {
        }
        float density = getResources().getDisplayMetrics().density;
        if (density <= 0f) density = 1f;
        return Math.round(px / density);
    }

    private void applyReaderFullscreen(boolean inReader, boolean hideStatusBar, int color, boolean darkIcons) {
        Window win = getWindow();
        if (win == null) return;
        win.setStatusBarColor(inReader ? Color.TRANSPARENT : color);
        View decor = win.getDecorView();
        if (decor != null) decor.setBackgroundColor(color);
        if (webView != null) webView.setBackgroundColor(color);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = win.getAttributes();
            lp.layoutInDisplayCutoutMode = inReader
                ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
            win.setAttributes(lp);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            win.setDecorFitsSystemWindows(!inReader);
            WindowInsetsController ctrl = win.getInsetsController();
            if (ctrl != null) {
                ctrl.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                if (inReader && hideStatusBar) {
                    ctrl.hide(WindowInsets.Type.statusBars());
                } else {
                    ctrl.show(WindowInsets.Type.statusBars());
                }
                int appearance = darkIcons ? WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS : 0;
                ctrl.setSystemBarsAppearance(appearance, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS);
            }
        } else if (decor != null) {
            int flags = decor.getSystemUiVisibility();
            if (inReader) {
                flags |= View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN;
                if (hideStatusBar) {
                    win.addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                    flags |= View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
                } else {
                    win.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                    flags &= ~(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
                }
            } else {
                win.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                flags &= ~(View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                if (darkIcons) {
                    flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                } else {
                    flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                }
            }
            decor.setSystemUiVisibility(flags);
        }
        if (webView != null) {
            final int sbCssPx = getStatusBarHeightCssPx();
            webView.evaluateJavascript(
                "document.documentElement.style.setProperty('--app-status-bar-height','" + sbCssPx + "px')",
                null
            );
        }
    }

    private void applyImmersiveStatusBar(boolean hideStatusBar, int color, boolean darkIcons) {
        Window win = getWindow();
        if (win == null) return;
        win.setStatusBarColor(color);
        View decor = win.getDecorView();
        if (decor != null) decor.setBackgroundColor(color);
        if (webView != null) webView.setBackgroundColor(color);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = win.getAttributes();
            lp.layoutInDisplayCutoutMode = hideStatusBar
                ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
            win.setAttributes(lp);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            win.setDecorFitsSystemWindows(!hideStatusBar);
            WindowInsetsController ctrl = win.getInsetsController();
            if (ctrl != null) {
                ctrl.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                if (hideStatusBar) {
                    ctrl.hide(WindowInsets.Type.statusBars());
                } else {
                    ctrl.show(WindowInsets.Type.statusBars());
                }
                int appearance = darkIcons ? WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS : 0;
                ctrl.setSystemBarsAppearance(appearance, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS);
            }
        } else if (decor != null) {
            int flags = decor.getSystemUiVisibility();
            if (hideStatusBar) {
                win.addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                flags |= View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
            } else {
                win.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
                flags &= ~(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                if (darkIcons) {
                    flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                } else {
                    flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
                }
            }
            decor.setSystemUiVisibility(flags);
        }
        if (webView != null) {
            final int sbCssPx = getStatusBarHeightCssPx();
            webView.evaluateJavascript(
                "document.documentElement.style.setProperty('--app-status-bar-height','" + sbCssPx + "px')",
                null
            );
        }
    }

    private void applySystemStatusBar(int color, boolean darkIcons) {
        Window win = getWindow();
        if (win == null) return;
        win.setStatusBarColor(color);
        View decor = win.getDecorView();
        if (decor != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            int flags = decor.getSystemUiVisibility();
            if (darkIcons) {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            } else {
                flags &= ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            }
            decor.setSystemUiVisibility(flags);
        }
    }

    private static String guessMime(String p) {
        String lower = p.toLowerCase();
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".js")) return "text/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".txt")) return "text/plain";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        return "application/octet-stream";
    }

    public class HostBridge {
        @JavascriptInterface
        public int getStatusBarHeightPx() {
            return getStatusBarHeightCssPx();
        }

        @JavascriptInterface
        public void setReaderFullscreen(final boolean inReader, final boolean hideStatusBar, final String hexColor, final boolean darkIcons) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        int c = Color.parseColor(hexColor);
                        applyReaderFullscreen(inReader, hideStatusBar, c, darkIcons);
                    } catch (Exception ignored) {
                    }
                }
            });
        }

        /** 仅在属灵书籍阅读态动态关闭 Android 原生 WebView 滚动条滑杆，退出阅读立刻恢复 */
        @JavascriptInterface
        public void setWebViewScrollBarsVisible(final boolean visible) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (webView != null) {
                        webView.setVerticalScrollBarEnabled(visible);
                        webView.setHorizontalScrollBarEnabled(visible);
                    }
                }
            });
        }

        @JavascriptInterface
        public void setImmersiveStatusBar(final boolean hidden, final String hexColor, final boolean darkIcons) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        int c = Color.parseColor(hexColor);
                        applyImmersiveStatusBar(hidden, c, darkIcons);
                    } catch (Exception ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void setStatusBar(final String hexColor, final boolean darkIcons) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        int c = Color.parseColor(hexColor);
                        applySystemStatusBar(c, darkIcons);
                    } catch (Exception ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public void syncCalendarReminder(final boolean enabled, final int hour, final int minute, final String lastReadDate, final boolean requestPermIfMissing) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    String safeReadDate = lastReadDate != null ? lastReadDate : "";
                    if (!enabled) {
                        CalendarReminderHelper.syncCalendarReminder(MainActivity.this, false, hour, minute, safeReadDate);
                        if (webView != null) {
                            webView.evaluateJavascript("window.__onCalendarSyncUpdated && window.__onCalendarSyncUpdated()", null);
                        }
                        return;
                    }
                    if (!CalendarReminderHelper.hasCalendarPermission(MainActivity.this)) {
                        if (requestPermIfMissing) {
                            hasPendingCalendarSync = true;
                            pendingCalEnabled = true;
                            pendingCalHour = hour;
                            pendingCalMinute = minute;
                            pendingCalReadDate = safeReadDate;
                            requestPermissions(new String[]{
                                    Manifest.permission.READ_CALENDAR,
                                    Manifest.permission.WRITE_CALENDAR
                            }, REQ_CALENDAR_PERMS);
                        }
                        return;
                    }
                    CalendarReminderHelper.syncCalendarReminder(MainActivity.this, true, hour, minute, safeReadDate);
                    if (webView != null) {
                        webView.evaluateJavascript("window.__onCalendarSyncUpdated && window.__onCalendarSyncUpdated()", null);
                    }
                }
            });
        }

        @JavascriptInterface
        public boolean hasCalendarPermission() {
            return CalendarReminderHelper.hasCalendarPermission(MainActivity.this);
        }

        @JavascriptInterface
        public String getCalendarReminderStatus() {
            return CalendarReminderHelper.getLastSyncStatus(MainActivity.this);
        }

        @JavascriptInterface
        public void openSystemCalendar() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    boolean ok = CalendarReminderHelper.openSystemCalendar(MainActivity.this);
                    if (!ok) {
                        Toast.makeText(MainActivity.this, "未能打开系统日历，请手动前往手机自带「日历」查看", Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public void openAppSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                        intent.setData(Uri.parse("package:" + getPackageName()));
                        startActivity(intent);
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "请在手机系统设置中授予「同行读经」日历权限", Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public void copyText(final String text) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                        if (cm != null) {
                            cm.setPrimaryClip(ClipData.newPlainText("同行读经", text != null ? text : ""));
                        }
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "复制失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        private void shareWrittenBytes(String fileName, byte[] rawBytes, String mimeType) {
            try {
                String safeName = fileName.replaceAll("[\\\\/:*?\"<>|]", "_");
                File dir = new File(getCacheDir(), "exports");
                if (!dir.exists()) dir.mkdirs();
                File out = new File(dir, safeName);
                try (FileOutputStream fos = new FileOutputStream(out)) {
                    fos.write(rawBytes);
                }
                Uri uri = Uri.parse("content://" + ExportProvider.AUTHORITY + "/" + Uri.encode(safeName));
                Intent share = new Intent(Intent.ACTION_SEND);
                String cleanMime = mimeType != null && mimeType.contains(";") ? mimeType.split(";")[0] : (mimeType != null ? mimeType : "application/octet-stream");
                share.setType(cleanMime);
                share.putExtra(Intent.EXTRA_STREAM, uri);
                share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(Intent.createChooser(share, "导出或发送：" + safeName));
            } catch (Exception e) {
                Toast.makeText(MainActivity.this, "导出失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
            }
        }

        @JavascriptInterface
        public void exportFile(final String fileName, final String content, final String mimeType) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    byte[] bytes = (content != null ? content : "").getBytes(StandardCharsets.UTF_8);
                    shareWrittenBytes(fileName, bytes, mimeType);
                }
            });
        }

        @JavascriptInterface
        public void printHtmlToPdf(final String jobName, final String htmlContent) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        final String safeJob = (jobName != null && !jobName.trim().isEmpty())
                                ? jobName.trim().replaceAll("[\\\\/:*?\"<>|]", "_")
                                : "Manna_读经报告";
                        WebView pw = new WebView(MainActivity.this);
                        pw.getSettings().setJavaScriptEnabled(false);
                        pw.setWebViewClient(new WebViewClient() {
                            @Override
                            public void onPageFinished(WebView view, String url) {
                                try {
                                    PrintManager pm = (PrintManager) getSystemService(PRINT_SERVICE);
                                    if (pm == null) {
                                        Toast.makeText(MainActivity.this, "当前设备不支持系统打印导出 PDF", Toast.LENGTH_LONG).show();
                                        return;
                                    }
                                    PrintDocumentAdapter adapter = view.createPrintDocumentAdapter(safeJob);
                                    PrintAttributes attrs = new PrintAttributes.Builder()
                                            .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                                            .setMinMargins(PrintAttributes.Margins.NO_MARGINS)
                                            .build();
                                    pm.print(safeJob, adapter, attrs);
                                } catch (Exception ex) {
                                    Toast.makeText(MainActivity.this, "调起 PDF 导出失败：" + ex.getMessage(), Toast.LENGTH_LONG).show();
                                } finally {
                                    printWebView = null;
                                }
                            }
                        });
                        printWebView = pw;
                        pw.loadDataWithBaseURL("https://" + VIRTUAL_HOST + "/", htmlContent != null ? htmlContent : "", "text/html", "UTF-8", null);
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "PDF 导出失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public void exportBase64(final String fileName, final String base64Data, final String mimeType) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        byte[] bytes = Base64.decode(base64Data != null ? base64Data : "", Base64.DEFAULT);
                        shareWrittenBytes(fileName, bytes, mimeType);
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "文件解码失败：" + e.getMessage(), Toast.LENGTH_LONG).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public void saveImageToGallery(final String fileName, final String base64Data, final String mimeType) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        byte[] bytes = Base64.decode(base64Data != null ? base64Data : "", Base64.DEFAULT);
                        String safeName = (fileName != null ? fileName : "plan_qr.png").replaceAll("[\\\\/:*?\"<>|]", "_");
                        String cleanMime = (mimeType != null && !mimeType.isEmpty()) ? mimeType : "image/png";
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            ContentValues values = new ContentValues();
                            values.put(MediaStore.Images.Media.DISPLAY_NAME, safeName);
                            values.put(MediaStore.Images.Media.MIME_TYPE, cleanMime);
                            values.put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Manna");
                            values.put(MediaStore.Images.Media.IS_PENDING, 1);
                            Uri itemUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                            if (itemUri != null) {
                                try (OutputStream os = getContentResolver().openOutputStream(itemUri)) {
                                    if (os != null) {
                                        os.write(bytes);
                                        os.flush();
                                    }
                                }
                                values.clear();
                                values.put(MediaStore.Images.Media.IS_PENDING, 0);
                                getContentResolver().update(itemUri, values, null, null);
                                Toast.makeText(MainActivity.this, "已保存图片到相册（Pictures/Manna）", Toast.LENGTH_SHORT).show();
                                return;
                            }
                        }
                        shareWrittenBytes(safeName, bytes, cleanMime);
                    } catch (Exception e) {
                        Toast.makeText(MainActivity.this, "保存相册失败，已改为系统分享：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                        try {
                            byte[] fallbackBytes = Base64.decode(base64Data != null ? base64Data : "", Base64.DEFAULT);
                            shareWrittenBytes(fileName != null ? fileName : "plan_qr.png", fallbackBytes, mimeType != null ? mimeType : "image/png");
                        } catch (Exception ignored) {
                        }
                    }
                }
            });
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQ_CHOOSE_FILES || filePathCallback == null) return;
        Uri[] results = null;
        if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null) {
            results = new Uri[]{data.getData()};
        }
        filePathCallback.onReceiveValue(results);
        filePathCallback = null;
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript("window.__handleAndroidBack ? window.__handleAndroidBack() : 'none'", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String value) {
                if (value != null && value.contains("handled")) {
                    return;
                }
                long now = System.currentTimeMillis();
                if (now - lastBackPressMs < 2000L) {
                    finish();
                } else {
                    lastBackPressMs = now;
                    Toast.makeText(MainActivity.this, "再按一次返回退出同行读经", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }
}
