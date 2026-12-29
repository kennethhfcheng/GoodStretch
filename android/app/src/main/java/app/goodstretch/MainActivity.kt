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
import android.webkit.ValueCallback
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
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URLEncoder
import kotlin.concurrent.thread

class MainActivity : Activity() {

    private lateinit var rootLayout: FrameLayout
    private lateinit var webView: WebView
    private var fullscreenView: View? = null
    private var fullscreenCallback: WebChromeClient.CustomViewCallback? = null
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private class PendingShare(var text: String? = null, var ready: Boolean = false)
    private val pendingShares = ArrayDeque<PendingShare>()
    private val shareReader = java.util.concurrent.Executors.newSingleThreadExecutor()
    private var deliveringSharedText = false
    private var pageGeneration = 0L
    private var pageReady = false
    private var importPending = false
    private val timers by lazy { TimerScheduler(this) }
    private val updater by lazy { AppUpdater(applicationContext) }
    private var backCallback: OnBackInvokedCallback? = null

    companion object {
        private const val FILE_CHOOSER_REQUEST = 1001
        private const val FITNOTES_REQUEST = 1002
        private const val MAX_SHARED_BYTES = 10 * 1024 * 1024 // 10 MB cap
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
            setBackgroundColor(Color.parseColor("#09090B"))
        }
        webView = WebView(this)
        webView.setBackgroundColor(Color.parseColor("#09090B"))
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
                            "pickFitNotesBackup" -> bridge.pickFitNotesBackup()
                            "shareFile" -> bridge.shareFile(args.getString(0), args.getString(1), args.getString(2))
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
                            "image/webp", "image/jpeg", "image/png", "image/gif", "video/mp4" -> null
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
                pageGeneration++
                pageReady = false
                deliveringSharedText = false
                if (url?.startsWith("$ORIGIN/") != true) {
                    view.stopLoading()
                    view.loadUrl(START_URL)
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                pageReady = trusted() && url == START_URL && webView.url == START_URL
                deliverPendingSharedText()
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

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                // Use */* so Android DocumentsUI never greys out .csv or .json files with varying MIME types
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }
                return try {
                    startActivityForResult(Intent.createChooser(intent, "Select CSV or JSON file"), FILE_CHOOSER_REQUEST)
                    true
                } catch (_: Exception) {
                    this@MainActivity.filePathCallback?.onReceiveValue(null)
                    this@MainActivity.filePathCallback = null
                    false
                }
            }
        }

        if (Build.VERSION.SDK_INT >= 33) {
            backCallback = OnBackInvokedCallback { handleBackNavigation() }
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                OnBackInvokedDispatcher.PRIORITY_DEFAULT,
                backCallback!!
            )
        }

        handleShareIntent(intent)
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
        shareReader.shutdownNow()
        webView.destroy()
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleShareIntent(intent)
    }

    private fun handleShareIntent(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND) return
        if (pendingShares.size >= 5) {
            Toast.makeText(this, "Too many pending shares", Toast.LENGTH_SHORT).show()
            return
        }
        val streamUri: Uri? = if (Build.VERSION.SDK_INT >= 33) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_STREAM)
        }
        if (streamUri != null) {
            val authority = streamUri.authority ?: return
            @Suppress("DEPRECATION")
            if (streamUri.scheme != "content" || '@' in authority ||
                authority == "$packageName.fileprovider" ||
                packageManager.resolveContentProvider(authority, 0)?.packageName == packageName) {
                Toast.makeText(this, "Unsupported shared file", Toast.LENGTH_SHORT).show()
                return
            }
            val entry = PendingShare()
            pendingShares.addLast(entry)
            shareReader.execute {
                try {
                    val bytes = contentResolver.openInputStream(streamUri)?.use { input ->
                        val out = ByteArrayOutputStream()
                        val buf = ByteArray(16384)
                        var total = 0
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            total += n
                            if (total > MAX_SHARED_BYTES) throw IllegalStateException("Shared file exceeds 10 MB limit")
                            out.write(buf, 0, n)
                        }
                        out.toByteArray()
                    }
                    val text = bytes?.toString(Charsets.UTF_8) ?: ""
                    runOnUiThread {
                        if (text.isNotBlank()) {
                            entry.text = text
                            entry.ready = true
                        } else {
                            pendingShares.remove(entry)
                        }
                        deliverPendingSharedText()
                    }
                } catch (e: Exception) {
                    runOnUiThread {
                        pendingShares.remove(entry)
                        Toast.makeText(this, "Could not read shared file", Toast.LENGTH_LONG).show()
                        deliverPendingSharedText()
                    }
                }
            }
        } else {
            val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)
            if (!sharedText.isNullOrBlank()) {
                pendingShares.addLast(PendingShare(sharedText, true))
                deliverPendingSharedText()
            }
        }
    }

    private fun deliverPendingSharedText() {
        if (deliveringSharedText) return
        val head = pendingShares.firstOrNull() ?: return
        if (!head.ready) return
        val text = head.text ?: run {
            pendingShares.removeFirst()
            deliverPendingSharedText()
            return
        }
        // Keep shares queued in arrival order while a local document (e.g. licenses) is open.
        if (!pageReady || !trusted() || webView.url != START_URL) return
        deliveringSharedText = true
        val gen = pageGeneration
        val encoded = URLEncoder.encode(text, "UTF-8").replace("+", "%20")
        webView.evaluateJavascript(
            "typeof window.__goodstretchReceiveSharedText === 'function' && " +
                "(window.__goodstretchReceiveSharedText(decodeURIComponent('$encoded')), true)"
        ) { delivered ->
            if (gen != pageGeneration) return@evaluateJavascript
            deliveringSharedText = false
            if (delivered == "true" && pendingShares.firstOrNull() === head) {
                pendingShares.removeFirst()
                deliverPendingSharedText()
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == AppUpdater.INSTALL_PERMISSION_REQUEST) {
            updater.onInstallPermissionResult(this) { event -> emitUpdateEvent(event) }
            return
        }
        if (requestCode == FITNOTES_REQUEST) {
            val uri = data?.data
            if (resultCode != RESULT_OK || uri?.scheme != "content") {
                deliverBackup(FitNotesImporter.failure("Import cancelled"))
                return
            }
            thread(name = "goodstretch-fitnotes") {
                val result = FitNotesImporter.read(applicationContext, uri)
                runOnUiThread { deliverBackup(result) }
            }
            return
        }
        if (requestCode == FILE_CHOOSER_REQUEST) {
            val result = WebChromeClient.FileChooserParams.parseResult(resultCode, data)
            filePathCallback?.onReceiveValue(result)
            filePathCallback = null
        }
    }

    private fun deliverBackup(payload: String) {
        importPending = false
        if (!trusted()) return
        val encoded = JSONObject.quote(payload).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
        webView.evaluateJavascript(
            "window.__goodstretchReceiveFitNotesBackup && window.__goodstretchReceiveFitNotesBackup(JSON.parse($encoded));", null)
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

        fun pickFitNotesBackup() {
            if (importPending) return
            importPending = true
            try {
                startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }, FITNOTES_REQUEST)
            } catch (_: Exception) {
                deliverBackup(FitNotesImporter.failure("No document picker available"))
            }
        }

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

        fun shareFile(filename: String, mime: String, content: String) {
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
                val bg = if (isLight) Color.parseColor("#FFFFFF") else Color.parseColor("#09090B")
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
