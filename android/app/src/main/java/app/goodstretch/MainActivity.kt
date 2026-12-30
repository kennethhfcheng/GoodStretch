package app.goodstretch

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.view.HapticFeedbackConstants
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.Toast
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import kotlin.concurrent.thread

class MainActivity : Activity() {

    private lateinit var rootLayout: FrameLayout
    private lateinit var webView: WebView
    private var fullscreenView: View? = null
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null
    private val timers by lazy { TimerScheduler(this) }
    private val updater by lazy { AppUpdater(applicationContext) }
    private var backCallback: OnBackInvokedCallback? = null

    companion object {
        private const val ASSET_HOST = "appassets.androidplatform.net"
        private const val ORIGIN = "https://$ASSET_HOST"
        private const val START_URL = "$ORIGIN/assets/index.html"
    }

    private fun trusted() = !isFinishing && !isDestroyed && webView.url?.startsWith("$ORIGIN/") == true

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        updater.onAppStart()
        pruneExports()

        rootLayout = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#F4F6F9"))
        }
        webView = WebView(this)
        webView.setBackgroundColor(Color.parseColor("#F4F6F9"))
        rootLayout.addView(
            webView,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        setContentView(rootLayout)

        // Apply Android 15 (targetSdk 35) edge-to-edge system bar, cutout, and IME insets cleanly
        ViewCompat.setOnApplyWindowInsetsListener(rootLayout) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime()
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(rootLayout)

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.setSupportZoom(false)

        // Legacy addJavascriptInterface exposes native methods to every embedded frame.
        // Fail closed on old WebViews. The JS adapter provides ordinary browser fallbacks.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            val bridge = NativeBridge()
            WebViewCompat.addWebMessageListener(webView, "GoodStretchPort", setOf(ORIGIN)) {
                _, message, source, mainFrame, reply ->
                if (mainFrame && source.toString().trimEnd('/') == ORIGIN && trusted()) {
                    try {
                        val input = JSONObject(message.data ?: return@addWebMessageListener)
                        val args = input.getJSONArray("args")
                        val method = input.getString("method")
                        // The receiver runs on this thread too. Check and cancel in one turn.
                        val expired = if (method == "cancelTimer" && args.optBoolean(2)) timers.status() else null
                        when (method) {
                            "scheduleTimer" -> bridge.scheduleTimer(args.getString(0), args.getLong(1),
                                args.getLong(2), args.optBoolean(3))
                            "cancelTimer" -> bridge.cancelTimer(args.getString(0), args.getLong(1))
                            "timerStatus" -> Unit
                            "shareText" -> bridge.shareText(args.getString(0), args.getString(1))
                            "haptic" -> bridge.haptic(args.getString(0))
                            "setKeepScreenOn" -> bridge.setKeepScreenOn(args.getBoolean(0))
                            "setTheme" -> bridge.setTheme(args.getString(0))
                            "confirmAppReady" -> {
                                reply.postMessage(updater.confirmAppReady().toString())
                                return@addWebMessageListener
                            }
                            "updateInfo" -> {
                                reply.postMessage(updater.currentInfo().toString())
                                return@addWebMessageListener
                            }
                            "checkForUpdates" -> {
                                updater.checkForUpdates { event -> emitUpdateEvent(event) }
                                return@addWebMessageListener
                            }
                            "installUpdate" -> {
                                updater.installUpdate(this, { event -> emitUpdateEvent(event) }) {
                                    runOnUiThread {
                                        if (trusted()) {
                                            webView.clearCache(true)
                                            webView.loadUrl(START_URL)
                                        }
                                    }
                                }
                                return@addWebMessageListener
                            }
                            "resetOta" -> {
                                val info = updater.resetOta()
                                emitUpdateEvent(info)
                                webView.clearCache(true)
                                webView.loadUrl(START_URL)
                                return@addWebMessageListener
                            }
                            else -> return@addWebMessageListener
                        }
                        if (method.endsWith("Timer") || method == "timerStatus") {
                            val status = timers.status()
                            if (expired != null) status.put("expiry", expired.put("key", args.getString(0) + args.getLong(1)))
                            reply.postMessage(status.toString())
                        }
                    } catch (_: Exception) {
                        Toast.makeText(this, "Native action unavailable", Toast.LENGTH_SHORT).show()
                    }
                }
            }
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val uri = request?.url ?: return null
                if (request.isForMainFrame && !uri.toString().startsWith("$ORIGIN/")) return notFoundResponse()
                if (uri.scheme != "https") return notFoundResponse()
                if (uri.host == ASSET_HOST) {
                    if (uri.scheme != "https" || uri.port !in listOf(-1, 443) || uri.userInfo != null)
                        return notFoundResponse()
                    val rawPath = (uri.path ?: "/assets/index.html").removePrefix("/")
                    val assetPath = rawPath.removePrefix("assets/").ifEmpty { "index.html" }
                    if (assetPath.contains("..")) return notFoundResponse()
                    return try {
                        val stream = if (updater.isOtaActive()) {
                            updater.openAsset(assetPath) ?: return notFoundResponse()
                        } else assets.open(assetPath)
                        val mime = guessMime(assetPath)
                        val headers = mapOf(
                            "X-Content-Type-Options" to "nosniff",
                            "X-Frame-Options" to "DENY",
                            "Cache-Control" to "no-store",
                            "Referrer-Policy" to "strict-origin-when-cross-origin"
                        )
                        val encoding = when (mime) {
                            "image/webp", "image/jpeg", "image/png", "image/gif", "video/mp4", "audio/mpeg" -> null
                            else -> "UTF-8"
                        }
                        WebResourceResponse(mime, encoding, 200, "OK", headers, stream)
                    } catch (_: Exception) {
                        // Return local 404 instead of leaking missing asset requests to public DNS
                        notFoundResponse()
                    }
                }
                return null
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                if (uri.toString().startsWith("$ORIGIN/")) return false
                // Open top-level external links in native apps; never fall through to untrusted main-frame navigation
                if (request.isForMainFrame) {
                    if (!request.hasGesture() || uri.scheme != "https") return true
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, uri))
                    } catch (_: Exception) {
                        Toast.makeText(this@MainActivity, "No app available to open link", Toast.LENGTH_SHORT).show()
                    }
                    return true
                }
                return false
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                if (url?.startsWith("$ORIGIN/") != true) {
                    view.stopLoading()
                    view.loadUrl(START_URL)
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowCustomView(view: View?, callback: CustomViewCallback?) {
                if (view == null) return
                fullscreenView?.let { rootLayout.removeView(it) }
                fullscreenView = view
                fullscreenCallback = callback
                rootLayout.addView(
                    view,
                    FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                )
            }

            override fun onHideCustomView() {
                fullscreenView?.let { rootLayout.removeView(it) }
                fullscreenView = null
                fullscreenCallback?.onCustomViewHidden()
                fullscreenCallback = null
            }
        }

        if (Build.VERSION.SDK_INT >= 33) {
            backCallback = OnBackInvokedCallback { handleBackNavigation() }
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                backCallback!!
            )
        }

        webView.loadUrl(START_URL)
    }

    override fun onPause() {
        super.onPause()
        if (trusted()) {
            webView.evaluateJavascript("window.__goodstretchPauseMedia && window.__goodstretchPauseMedia();", null)
        }
        webView.onPause()
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        if (trusted()) webView.evaluateJavascript("window.__goodstretchResumeMedia?.()", null)
    }

    override fun onDestroy() {
        if (Build.VERSION.SDK_INT >= 33 && backCallback != null) {
            onBackInvokedDispatcher.unregisterOnBackInvokedCallback(backCallback!!)
        }
        webView.destroy()
        super.onDestroy()
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == AppUpdater.INSTALL_PERMISSION_REQUEST) {
            updater.onInstallPermissionResult(this) { event -> emitUpdateEvent(event) }
            return
        }
    }

    private fun emitUpdateEvent(payload: JSONObject) {
        val encoded = JSONObject.quote(payload.toString())
        runOnUiThread {
            if (!trusted()) return@runOnUiThread
            webView.evaluateJavascript(
                "window.__goodstretchUpdateEvent && window.__goodstretchUpdateEvent($encoded);", null)
        }
    }

    private fun handleBackNavigation() {
        if (fullscreenView != null) {
            webView.webChromeClient?.onHideCustomView()
            return
        }
        if (webView.url != START_URL) {
            if (webView.canGoBack()) webView.goBack() else webView.loadUrl(START_URL)
            return
        }
        // Check app-level dialog/tab navigation BEFORE WebView history (iframe replays pollute history)
        webView.evaluateJavascript(
            "(function(){ return window.__goodstretchHandleBack ? window.__goodstretchHandleBack() : false; })()"
        ) { handled ->
            if (handled != "true") {
                runOnUiThread { finish() }
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        handleBackNavigation()
    }

    private fun pruneExports() {
        val cutoff = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
        File(cacheDir, "exports").listFiles()?.filter { it.isFile && it.lastModified() < cutoff }?.forEach { it.delete() }
    }

    private fun notFoundResponse(): WebResourceResponse =
        WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", mapOf("X-Content-Type-Options" to "nosniff"), ByteArrayInputStream(ByteArray(0)))

    private fun guessMime(path: String): String = when {
        path.endsWith(".mp3") -> "audio/mpeg"
        path.endsWith(".mp4") -> "video/mp4"
        path.endsWith(".txt") -> "text/plain"
        path.endsWith(".html") -> "text/html"
        path.endsWith(".js") || path.endsWith(".mjs") -> "application/javascript"
        path.endsWith(".css") -> "text/css"
        path.endsWith(".json") -> "application/json"
        path.endsWith(".svg") -> "image/svg+xml"
        path.endsWith(".webp") -> "image/webp"
        path.endsWith(".jpg") || path.endsWith(".jpeg") -> "image/jpeg"
        path.endsWith(".png") -> "image/png"
        path.endsWith(".gif") -> "image/gif"
        else -> "application/octet-stream"
    }

    private inner class NativeBridge {
        fun scheduleTimer(kind: String, generation: Long, endsAtMs: Long, useAlarmClock: Boolean) {
            if (timers.schedule(kind, generation, endsAtMs, useAlarmClock))
                timers.requestPermissionOnce(this@MainActivity)
        }

        fun cancelTimer(kind: String, generation: Long) = timers.cancel(kind, generation)

        @Suppress("DEPRECATION")
        fun haptic(type: String) {
            val vibrator = getSystemService(Vibrator::class.java)
            when (type) {
                "tick" -> webView.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                "save" -> webView.performHapticFeedback(if (Build.VERSION.SDK_INT >= 30)
                    HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY)
                "delete" -> if (Build.VERSION.SDK_INT >= 30) webView.performHapticFeedback(HapticFeedbackConstants.REJECT)
                    else vibrator.vibrate(VibrationEffect.createOneShot(20, VibrationEffect.DEFAULT_AMPLITUDE))
                "pr", "done" -> vibrator.vibrate(VibrationEffect.createWaveform(
                    if (type == "pr") longArrayOf(0, 18, 50, 28) else longArrayOf(0, 10, 70, 10), -1))
            }
        }

        private fun shareFile(filename: String, mime: String, content: String) {
            val safeName = filename.take(180).replace(Regex("[^a-zA-Z0-9._-]"), "_").trim('.').ifBlank { "export.txt" }
            val safeMime = mime.substringBefore(";").trim().ifBlank { "application/octet-stream" }
            thread(name = "goodstretch-file-export") {
                try {
                    pruneExports()
                    val dir = File(cacheDir, "exports").apply { mkdirs() }
                    val outFile = File(dir, safeName)
                    outFile.writeText(content, Charsets.UTF_8)
                    val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", outFile)
                    runOnUiThread {
                        if (!trusted()) return@runOnUiThread
                        val sendIntent = Intent(Intent.ACTION_SEND).apply {
                            type = safeMime
                            putExtra(Intent.EXTRA_SUBJECT, safeName)
                            putExtra(Intent.EXTRA_STREAM, uri)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        startActivity(Intent.createChooser(sendIntent, "Export $safeName"))
                    }
                } catch (e: Exception) {
                    runOnUiThread {
                        Toast.makeText(this@MainActivity, "Export failed", Toast.LENGTH_LONG).show()
                    }
                }
            }
        }

        fun shareText(title: String, text: String) {
            // Route large text (>120 KB) through FileProvider to avoid Binder TransactionTooLargeException
            if (text.length > 120_000) {
                shareFile("goodstretch-share.txt", "text/plain", text)
                return
            }
            runOnUiThread {
                val sendIntent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_SUBJECT, title)
                    putExtra(Intent.EXTRA_TEXT, text)
                }
                startActivity(Intent.createChooser(sendIntent, title))
            }
        }

        fun setKeepScreenOn(on: Boolean) {
            runOnUiThread {
                if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
        }

        fun setTheme(mode: String) {
            runOnUiThread {
                val isLight = mode == "light"
                val bg = if (isLight) Color.parseColor("#F4F6F9") else Color.parseColor("#0E1116")
                webView.setBackgroundColor(bg)
                rootLayout.setBackgroundColor(bg)
                window.decorView.setBackgroundColor(bg)
                @Suppress("DEPRECATION")
                if (Build.VERSION.SDK_INT < 35) {
                    window.statusBarColor = bg
                    window.navigationBarColor = bg
                }
                val controller = WindowInsetsControllerCompat(window, window.decorView)
                controller.isAppearanceLightStatusBars = isLight
                controller.isAppearanceLightNavigationBars = isLight
            }
        }

    }
}
