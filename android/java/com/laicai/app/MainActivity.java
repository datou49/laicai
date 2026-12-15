package com.laicai.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * 「来财」Android 外壳：全屏 WebView 加载在线 PWA（https://datou49.github.io/laicai/）。
 * 内容随线上自动更新，无需重新安装 APK。
 */
public class MainActivity extends Activity {
    private static final String START_URL = "https://datou49.github.io/laicai/";
    private static final int FILE_CHOOSER_REQUEST = 1001;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;

    /** 把网页里导出的备份 JSON 保存到系统“下载”目录 */
    private class WebBridge {
        @JavascriptInterface
        public void saveTextFile(final String filename, final String content) {
            final String safeName = (filename == null || filename.isEmpty())
                    ? "laicai-backup.json" : filename.replaceAll("[\\\\/:*?\"<>|]", "_");
            new Thread(new Runnable() {
                @Override
                public void run() {
                    String result = "ok";
                    try {
                        byte[] bytes = (content == null ? "" : content).getBytes(StandardCharsets.UTF_8);
                        if (Build.VERSION.SDK_INT >= 29) {
                            ContentValues values = new ContentValues();
                            values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                            values.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
                            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                            Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                            if (uri == null) throw new IOException("无法创建下载文件");
                            OutputStream os = getContentResolver().openOutputStream(uri);
                            if (os == null) throw new IOException("无法写入下载文件");
                            try {
                                os.write(bytes);
                            } finally {
                                os.close();
                            }
                        } else {
                            File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                            if (!dir.exists()) dir.mkdirs();
                            File out = new File(dir, safeName);
                            FileOutputStream fos = new FileOutputStream(out);
                            try {
                                fos.write(bytes);
                            } finally {
                                fos.close();
                            }
                        }
                    } catch (Exception e) {
                        result = "error:" + e.getMessage();
                    }
                    final String msg = result;
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if ("ok".equals(msg)) {
                                Toast.makeText(MainActivity.this, "备份已保存到「下载」目录：" + safeName, Toast.LENGTH_LONG).show();
                            } else {
                                Toast.makeText(MainActivity.this, "导出失败：" + msg, Toast.LENGTH_LONG).show();
                            }
                        }
                    });
                }
            }).start();
        }
    }

    /** 让网页里“导出数据”的 Blob 下载走原生桥接 */
    private static final String INJECT_JS =
            "(function(){" +
            "if(!window.LaicaiAndroid||window.__laicaiBridgeReady)return;" +
            "window.__laicaiBridgeReady=true;" +
            "var origCreate=URL.createObjectURL.bind(URL);" +
            "var origRevoke=URL.revokeObjectURL?URL.revokeObjectURL.bind(URL):function(){};" +
            "window.__laicaiBlobText=null;" +
            "URL.createObjectURL=function(obj){" +
            "  if(typeof Blob!=='undefined'&&obj instanceof Blob){" +
            "    try{" +
            "      if(typeof obj.text==='function'){window.__laicaiBlobText=obj.text();}" +
            "      else{var r=new FileReader();window.__laicaiBlobText=new Promise(function(res){r.onload=function(){res(String(r.result||''));};r.readAsText(obj);});}" +
            "    }catch(e){}" +
            "    return 'laicai-blob:'+Date.now();" +
            "  }" +
            "  return origCreate(obj);" +
            "};" +
            "URL.revokeObjectURL=function(u){if(typeof u==='string'&&u.indexOf('laicai-blob:')===0)return;origRevoke(u);};" +
            "var origClick=HTMLAnchorElement.prototype.click;" +
            "HTMLAnchorElement.prototype.click=function(){" +
            "  var href=this.getAttribute('href')||'';" +
            "  if(this.hasAttribute('download')&&href.indexOf('laicai-blob:')===0){" +
            "    var name=this.getAttribute('download')||'laicai-backup.json';" +
            "    var p=window.__laicaiBlobText||Promise.resolve('');" +
            "    Promise.resolve(p).then(function(text){try{window.LaicaiAndroid.saveTextFile(name,text);}catch(e){}});" +
            "    return;" +
            "  }" +
            "  return origClick.apply(this,arguments);" +
            "};" +
            "})();";

    private static String errorPage(String detail) {
        String safe = detail == null ? "" : detail.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;");
        return "<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'>" +
                "<meta name='viewport' content='width=device-width,initial-scale=1'>" +
                "<style>body{margin:0;background:#F6F4F0;font-family:sans-serif;color:#1F2329;display:flex;align-items:center;justify-content:center;min-height:100vh}" +
                ".box{text-align:center;padding:32px;max-width:360px}.t{font-size:20px;font-weight:700;margin:12px 0 6px}" +
                ".d{color:#7A8088;font-size:13px;line-height:1.6}.b{display:inline-block;margin-top:18px;padding:12px 28px;border-radius:12px;background:#D9363E;color:#fff;text-decoration:none;font-weight:600}</style></head>" +
                "<body><div class='box'><div style='font-size:44px'>📡</div><div class='t'>网络连接不上</div>" +
                "<div class='d'>首次打开「来财」需要联网加载课程与程序。<br>请检查网络后再试一次。" + (safe.isEmpty() ? "" : "<br><span style='font-size:11px'>" + safe + "</span>") + "</div>" +
                "<a class='b' href='" + START_URL + "'>重新加载</a></div></body></html>";
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.setStatusBarColor(Color.parseColor("#F6F4F0"));
        window.setNavigationBarColor(Color.parseColor("#FFFFFF"));
        int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= 26) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        window.getDecorView().setSystemUiVisibility(flags);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#F6F4F0"));
        root.setFitsSystemWindows(true);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#F6F4F0"));
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUserAgentString(s.getUserAgentString() + " LaicaiApp/1.0");

        CookieManager.getInstance().setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= 21) {
            CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);
        }

        webView.addJavascriptInterface(new WebBridge(), "LaicaiAndroid");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme() == null ? "" : uri.getScheme();
                String host = uri.getHost() == null ? "" : uri.getHost();
                if (("http".equals(scheme) || "https".equals(scheme))
                        && (host.endsWith("datou49.github.io") || host.endsWith("eastmoney.com") || host.endsWith("1234567.com.cn"))) {
                    return false; // 站内与数据源留在 WebView
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                view.evaluateJavascript(INJECT_JS, null);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request != null && request.isForMainFrame()) {
                    String detail = error == null ? "" : String.valueOf(error.getDescription());
                    view.loadDataWithBaseURL(START_URL, errorPage(detail), "text/html", "utf-8", null);
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = callback;
                try {
                    Intent intent = params.createIntent();
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    Toast.makeText(MainActivity.this, "无法打开文件选择器", Toast.LENGTH_SHORT).show();
                    return false;
                }
            }
        });

        if (Build.VERSION.SDK_INT >= 19) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        }
        if (webView.getUrl() == null) {
            webView.loadUrl(START_URL);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback != null) {
                Uri[] results = null;
                if (resultCode == Activity.RESULT_OK && data != null) {
                    if (data.getClipData() != null) {
                        int count = data.getClipData().getItemCount();
                        results = new Uri[count];
                        for (int i = 0; i < count; i++) {
                            results[i] = data.getClipData().getItemAt(i).getUri();
                        }
                    } else if (data.getData() != null) {
                        results = new Uri[]{data.getData()};
                    }
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) webView.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            finish();
            return;
        }
        if (webView.canGoBack()) {
            webView.goBack();
            return;
        }
        // 先让网页处理：关闭弹层/关卡或回到学习页；网页不处理时退出应用
        webView.evaluateJavascript(
                "(function(){try{return !!(window.__laicaiBack&&window.__laicaiBack());}catch(e){return false;}})()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (!"true".equals(value)) {
                            finish();
                        }
                    }
                });
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.removeJavascriptInterface("LaicaiAndroid");
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
