package app.goodstretch

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.app.PendingIntent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import java.security.KeyFactory
import java.security.Signature
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.DigestOutputStream
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipInputStream
import kotlin.concurrent.thread

internal class AppUpdater(private val context: Context) {

    companion object {
        const val INSTALL_PERMISSION_REQUEST = 1003
        private const val MAX_MANIFEST_BYTES = 256 * 1024L
        private const val MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024L
        private const val MAX_EXTRACTED_BYTES = 40 * 1024 * 1024L
        private const val MAX_ZIP_ENTRIES = 500
        private const val MAX_REDIRECTS = 6
        private const val CONNECT_TIMEOUT_MS = 15_000
        private const val READ_TIMEOUT_MS = 60_000
        private val SHA256_REGEX = Regex("^[0-9a-f]{64}$")
        private val REPO_REGEX = Regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
        private val BUNDLE_HASH_REGEX = Regex("^[0-9a-f]{32}$")
    }

    private data class OtaState(
        var activeHash: String? = null,
        var activeVersion: String? = null,
        var activeVersionCode: Int? = null,
        var pendingHash: String? = null,
        var pendingVersion: String? = null,
        var pendingVersionCode: Int? = null,
        var pendingBootAttempts: Int = 0,
        var bundledVersionCode: Int = BuildConfig.VERSION_CODE,
        var bundledBundleHash: String = BuildConfig.BUNDLED_WEB_HASH
    ) {
        fun clearActive() {
            activeHash = null
            activeVersion = null
            activeVersionCode = null
        }

        fun clearPending() {
            pendingHash = null
            pendingVersion = null
            pendingVersionCode = null
            pendingBootAttempts = 0
        }
    }

    private object StateKey {
        const val UPDATE_KEY = "updateKey"
        const val ACTIVE_HASH = "activeHash"
        const val ACTIVE_VERSION = "activeVersion"
        const val ACTIVE_VERSION_CODE = "activeVersionCode"
        const val PENDING_HASH = "pendingHash"
        const val PENDING_VERSION = "pendingVersion"
        const val PENDING_VERSION_CODE = "pendingVersionCode"
        const val PENDING_BOOT_ATTEMPTS = "pendingBootAttempts"
        const val BUNDLED_VERSION_CODE = "bundledVersionCode"
        const val BUNDLED_BUNDLE_HASH = "bundledBundleHash"
    }

    private data class CheckedUpdate(
        val kind: String, // "none", "ota", "apk"
        val version: String,
        val versionCode: Int,
        val minNativeVersionCode: Int,
        val bundleHash: String,
        val publishedAt: String,
        val notes: String,
        val otaUrl: String?,
        val otaSha256: String?,
        val otaSizeBytes: Long,
        val otaFiles: Map<String, String>,
        val apkUrl: String?,
        val apkSha256: String?,
        val apkSizeBytes: Long
    )

    private val lock = Any()
    private val busy = AtomicBoolean(false)
    private val otaRoot = File(context.filesDir, "ota")
    private val bundlesDir = File(otaRoot, "bundles")
    private val stagingDir = File(otaRoot, "staging")
    private val stateFile = File(otaRoot, "state.json")

    @Volatile
    private var state: OtaState = OtaState()

    @Volatile
    private var lastChecked: CheckedUpdate? = null


    val repo: String = BuildConfig.GITHUB_REPO.takeIf { REPO_REGEX.matches(it) } ?: "kennethhfcheng/GoodStretch"

    fun onAppStart() {
        synchronized(lock) {
            state = readState()
            stagingDir.deleteRecursively()
            pruneUnusedBundlesLocked()
            val apkUpgraded = state.bundledVersionCode != BuildConfig.VERSION_CODE ||
                (BuildConfig.BUNDLED_WEB_HASH.isNotEmpty() && state.bundledBundleHash != BuildConfig.BUNDLED_WEB_HASH)
            if (apkUpgraded) {
                val activeCode = state.activeVersionCode ?: 0
                val pendingCode = state.pendingVersionCode ?: 0
                if (activeCode <= BuildConfig.VERSION_CODE) {
                    state.clearActive()
                }
                if (pendingCode <= BuildConfig.VERSION_CODE) {
                    state.clearPending()
                }
                state.bundledVersionCode = BuildConfig.VERSION_CODE
                state.bundledBundleHash = BuildConfig.BUNDLED_WEB_HASH
                writeState(state)
                pruneUnusedBundlesLocked()
            }

            val pending = state.pendingHash
            if (pending != null) {
                state.pendingBootAttempts += 1
                if (state.pendingBootAttempts > 2) {
                    // Roll back an OTA bundle that failed to confirm boot twice.
                    File(bundlesDir, pending).deleteRecursively()
                    state.clearPending()
                }
                writeState(state)
            }
        }
    }

    fun confirmAppReady(): JSONObject {
        synchronized(lock) {
            val pending = state.pendingHash
            if (pending != null) {
                val bundleDir = File(bundlesDir, pending)
                if (File(bundleDir, "index.html").isFile) {
                    state.activeHash = pending
                    state.activeVersion = state.pendingVersion
                    state.activeVersionCode = state.pendingVersionCode
                }
                state.clearPending()
                writeState(state)
                pruneUnusedBundlesLocked()
            }
            return currentInfoLocked()
        }
    }

    fun currentInfo(): JSONObject = synchronized(lock) { currentInfoLocked() }

    private fun currentInfoLocked(): JSONObject {
        val activeHash = effectiveBundleHashLocked()
        val isOta = activeHash != null && File(bundlesDir, "$activeHash/index.html").isFile
        val activeVersion = if (isOta) (state.pendingVersion ?: state.activeVersion ?: BuildConfig.VERSION_NAME) else BuildConfig.VERSION_NAME
        val activeCode = if (isOta) (state.pendingVersionCode ?: state.activeVersionCode ?: BuildConfig.VERSION_CODE) else BuildConfig.VERSION_CODE
        return JSONObject()
            .put("type", "update")
            .put("event", "info")
            .put("repo", repo)
            .put("nativeVersionName", BuildConfig.VERSION_NAME)
            .put("nativeVersionCode", BuildConfig.VERSION_CODE)
            .put(StateKey.ACTIVE_VERSION, activeVersion)
            .put(StateKey.ACTIVE_VERSION_CODE, activeCode)
            .put("activeBundleHash", if (isOta) activeHash else BuildConfig.BUNDLED_WEB_HASH)
            .put("isOtaActive", isOta)
    }

    private fun effectiveBundleHashLocked(): String? = state.pendingHash ?: state.activeHash

    fun isOtaActive(): Boolean = synchronized(lock) { effectiveBundleHashLocked() != null }

    fun openAsset(assetPath: String): InputStream? {
        if (assetPath.isEmpty() || assetPath.startsWith("/") || assetPath.contains("..") || assetPath.contains("\\")) {
            return null
        }
        val hash = synchronized(lock) { effectiveBundleHashLocked() } ?: return null
        if (!BUNDLE_HASH_REGEX.matches(hash)) return null
        val root = File(bundlesDir, hash)
        val rootCanon = runCatching { root.canonicalFile }.getOrNull() ?: return null
        val target = File(rootCanon, assetPath)
        val targetCanon = runCatching { target.canonicalFile }.getOrNull() ?: return null
        if (!targetCanon.path.startsWith(rootCanon.path + File.separator) || !targetCanon.isFile) {
            return null
        }
        return runCatching { FileInputStream(targetCanon) }.getOrNull()
    }

    fun resetOta(): JSONObject {
        synchronized(lock) {
            state.clearActive()
            state.clearPending()
            writeState(state)
            bundlesDir.deleteRecursively()
            stagingDir.deleteRecursively()
            return currentInfoLocked()
        }
    }

    fun checkForUpdates(emit: (JSONObject) -> Unit) {
        if (!busy.compareAndSet(false, true)) {
            emit(statusEvent("busy", "Update check already in progress"))
            return
        }
        emit(statusEvent("checking", "Checking GitHub Releases..."))
        thread(name = "goodstretch-update-check") {
            try {
                lastChecked = null
                check(BuildConfig.UPDATE_PUBLIC_KEY.isNotEmpty()) { "Updates disabled for this build" }
                val manifestUrl = "https://github.com/$repo/releases/latest/download/update-manifest.json"
                val raw = downloadBytes(manifestUrl, MAX_MANIFEST_BYTES)
                verifyManifest(raw, downloadBytes("$manifestUrl.sig", 1024L))
                val checked = parseManifest(raw.toString(Charsets.UTF_8))
                lastChecked = checked
                if (checked.kind == "none") {
                    emit(statusEvent("up_to_date", "You are on the latest version (v${checked.version})")
                        .put("version", checked.version)
                        .put("versionCode", checked.versionCode)
                        .put("info", currentInfo()))
                } else {
                    val sizeBytes = if (checked.kind == "ota") checked.otaSizeBytes else checked.apkSizeBytes
                    emit(statusEvent("available", if (checked.kind == "ota")
                        "Quick in-app update v${checked.version} ready"
                    else
                        "App update v${checked.version} available (APK install required)")
                        .put("kind", checked.kind)
                        .put("version", checked.version)
                        .put("versionCode", checked.versionCode)
                        .put("minNativeVersionCode", checked.minNativeVersionCode)
                        .put("publishedAt", checked.publishedAt)
                        .put("notes", checked.notes)
                        .put("sizeBytes", sizeBytes)
                        .put("info", currentInfo()))
                }
            } catch (e: HttpNotFoundException) {
                emit(statusEvent("error", "No published release found yet for $repo"))
            } catch (e: Exception) {
                emit(statusEvent("error", e.message ?: "Could not check for updates"))
            } finally {
                busy.set(false)
            }
        }
    }

    fun installUpdate(activity: Activity, emit: (JSONObject) -> Unit, onReloadWebView: () -> Unit) {
        if (!busy.compareAndSet(false, true)) {
            emit(statusEvent("busy", "An update is already running"))
            return
        }
        val checked = lastChecked
        if (checked == null || checked.kind == "none") {
            busy.set(false)
            emit(statusEvent("error", "Check for updates first"))
            return
        }
        if (checked.kind == "apk" && !activity.packageManager.canRequestPackageInstalls()) {
            try {
                emit(statusEvent("permission_required", "Allow GoodStretch to install updates, then return here."))
                @Suppress("DEPRECATION")
                activity.startActivityForResult(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${activity.packageName}")), INSTALL_PERMISSION_REQUEST)
            } catch (_: Exception) {
                lastChecked = null
                busy.set(false)
                emit(statusEvent("error", "Could not open install settings"))
            }
            return
        }
        thread(name = "goodstretch-update-install") {
            try {
                if (checked.kind == "ota") {
                    applyOtaUpdate(checked, emit, onReloadWebView)
                } else {
                    applyApkUpdate(checked, emit)
                }
            } catch (e: Exception) {
                emit(statusEvent("error", e.message ?: "Update failed"))
            } finally {
                lastChecked = null
                if (checked.kind == "ota") stagingDir.deleteRecursively()
                busy.set(false)
            }
        }
    }

    fun onInstallPermissionResult(activity: Activity, emit: (JSONObject) -> Unit) {
        if (lastChecked?.kind != "apk") return
        busy.set(false)
        if (!activity.packageManager.canRequestPackageInstalls()) {
            lastChecked = null
            emit(statusEvent("error", "Install permission denied"))
            return
        }
        installUpdate(activity, emit) {}
    }

    private fun applyOtaUpdate(checked: CheckedUpdate, emit: (JSONObject) -> Unit, onReloadWebView: () -> Unit) {
        val url = checked.otaUrl ?: throw IllegalStateException("Missing OTA bundle URL")
        val expectedSha = checked.otaSha256 ?: throw IllegalStateException("Missing OTA bundle checksum")
        val bundleHash = checked.bundleHash.takeIf { BUNDLE_HASH_REGEX.matches(it) }
            ?: throw IllegalStateException("Invalid OTA bundle hash")

        stagingDir.deleteRecursively()
        stagingDir.mkdirs()
        val zipFile = File(stagingDir, "bundle.zip")
        emit(statusEvent("downloading", "Downloading v${checked.version}...").put("kind", "ota").put("progress", 0))
        val actualSha = downloadFile(url, zipFile, MAX_DOWNLOAD_BYTES) { pct ->
            emit(statusEvent("downloading", "Downloading v${checked.version}... $pct%").put("kind", "ota").put("progress", pct))
        }
        if (!actualSha.equals(expectedSha, ignoreCase = true)) {
            throw SecurityException("OTA bundle checksum mismatch")
        }

        emit(statusEvent("verifying", "Verifying update files...").put("kind", "ota"))
        val extractDir = File(stagingDir, bundleHash).apply { mkdirs() }
        val extractedHashes = extractAndHashZip(zipFile, extractDir)
        zipFile.delete()

        if (!extractedHashes.containsKey("index.html")) {
            throw IllegalStateException("OTA bundle missing index.html")
        }
        require(checked.otaFiles.isNotEmpty() && checked.otaFiles == extractedHashes) {
            "OTA bundle file inventory mismatch"
        }
        val digest = MessageDigest.getInstance("SHA-256")
        for ((path, hash) in extractedHashes.toSortedMap()) {
            digest.update("$path\u0000$hash\n".toByteArray(Charsets.UTF_8))
        }
        val computedHash = digest.digest().joinToString("") { "%02x".format(it) }.take(32)
        require(computedHash == checked.bundleHash) { "OTA bundle hash mismatch" }

        synchronized(lock) {
            bundlesDir.mkdirs()
            val targetDir = File(bundlesDir, bundleHash)
            if (targetDir.exists()) targetDir.deleteRecursively()
            if (!extractDir.renameTo(targetDir)) {
                extractDir.copyRecursively(targetDir, overwrite = true)
                extractDir.deleteRecursively()
            }
            state.pendingHash = bundleHash
            state.pendingVersion = checked.version
            state.pendingVersionCode = checked.versionCode
            state.pendingBootAttempts = 0
            writeState(state)
        }

        emit(statusEvent("applied", "Updated to v${checked.version}. Reloading...")
            .put("kind", "ota")
            .put("version", checked.version)
            .put("info", currentInfo()))
        onReloadWebView()
    }

    private fun applyApkUpdate(checked: CheckedUpdate, emit: (JSONObject) -> Unit) {
        val url = checked.apkUrl ?: throw IllegalStateException("Missing APK URL in release manifest")
        val expectedSha = checked.apkSha256 ?: throw IllegalStateException("Missing APK checksum in release manifest")

        val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
        updatesDir.listFiles()?.forEach { it.delete() }
        val apkFile = File.createTempFile("update-", ".apk", updatesDir)
        try {
            emit(statusEvent("downloading", "Downloading APK...").put("kind", "apk").put("progress", 0))
            val actualSha = downloadFile(url, apkFile, MAX_DOWNLOAD_BYTES) { pct ->
                emit(statusEvent("downloading", "Downloading APK... $pct%").put("kind", "apk").put("progress", pct))
            }
            require(actualSha == expectedSha) { "APK checksum mismatch" }
            verifyApk(apkFile, checked.versionCode)
            launchApkInstaller(apkFile)
            emit(statusEvent("installer_launched", "Opening Android installer...").put("kind", "apk"))
        } finally {
            apkFile.delete()
        }
    }

    @Suppress("DEPRECATION")
    private fun verifyApk(apkFile: File, expectedCode: Int) {
        val pm = context.packageManager
        val flags = if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES
            else PackageManager.GET_SIGNATURES
        val archiveInfo = requireNotNull(pm.getPackageArchiveInfo(apkFile.path, flags))
        val installed = pm.getPackageInfo(context.packageName, flags)
        require(archiveInfo.packageName == context.packageName) { "Wrong APK package" }
        fun code(info: PackageInfo) = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()
        require(code(archiveInfo) >= code(installed) && code(archiveInfo) == expectedCode.toLong()) { "Wrong APK version" }
        fun certificates(info: PackageInfo): Set<String> {
            val signers = if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners else info.signatures
            return signers.orEmpty().map {
                Base64.getEncoder().encodeToString(MessageDigest.getInstance("SHA-256").digest(it.toByteArray()))
            }.toSet()
        }
        val trusted = certificates(installed)
        require(trusted.isNotEmpty() && certificates(archiveInfo) == trusted) { "APK signer mismatch" }
    }

    private fun launchApkInstaller(apkFile: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
        }
        val id = installer.createSession(params)
        try {
            installer.openSession(id).use { session ->
                session.openWrite("base.apk", 0, apkFile.length()).use { output ->
                    apkFile.inputStream().use { it.copyTo(output) }
                    session.fsync(output)
                }
                // PackageInstaller fills in status and the system confirmation intent.
                val flags = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                val callback = PendingIntent.getBroadcast(context, id,
                    Intent(context, InstallResultReceiver::class.java), flags)
                session.commit(callback.intentSender)
            }
        } catch (e: Exception) {
            runCatching { installer.abandonSession(id) }
            throw e
        }
    }

    private fun parseManifest(raw: String): CheckedUpdate {
        val json = JSONObject(raw)
        if (json.optString("schema") != "goodstretch.update.v1") {
            throw IllegalArgumentException("Unsupported update manifest schema")
        }
        val version = json.getString("version").trim().take(32)
        val versionCode = json.getInt("versionCode")
        val minNative = json.optInt("minNativeVersionCode", BuildConfig.VERSION_CODE)
        val bundleHash = json.optString("bundleHash", "").lowercase()
        val publishedAt = json.optString("publishedAt", "")
        val notes = json.optString("notes", "").take(2000)

        val otaObj = json.optJSONObject("ota")
        val otaUrl = otaObj?.optString("url", "")?.takeIf { isTrustedGithubUrl(it) && it.endsWith("/goodstretch-ota.zip") }
        val otaSha = otaObj?.optString("sha256", "")?.lowercase()?.takeIf { SHA256_REGEX.matches(it) }
        val otaSize = otaObj?.optLong("sizeBytes", 0L) ?: 0L
        val otaFiles = linkedMapOf<String, String>()
        val filesObj = otaObj?.optJSONObject("files")
        if (filesObj != null) {
            val keys = filesObj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                val v = filesObj.optString(k, "").lowercase()
                if (!SHA256_REGEX.matches(v) || k.startsWith("/") || k.contains("..") || k.contains("\\")) {
                    throw IllegalArgumentException("Invalid file entry in manifest: $k")
                }
                otaFiles[k] = v
            }
        }

        val apkObj = json.optJSONObject("apk")
        val apkUrl = apkObj?.optString("url", "")?.takeIf { isTrustedGithubUrl(it) && it.endsWith("/GoodStretch.apk") }
        val apkSha = apkObj?.optString("sha256", "")?.lowercase()?.takeIf { SHA256_REGEX.matches(it) }
        val apkSize = apkObj?.optLong("sizeBytes", 0L) ?: 0L

        val currentCode = synchronized(lock) {
            maxOf(BuildConfig.VERSION_CODE, state.pendingVersionCode ?: 0, state.activeVersionCode ?: 0)
        }

        val kind = when {
            versionCode <= currentCode -> "none"
            minNative > BuildConfig.VERSION_CODE -> {
                if (apkUrl != null && apkSha != null) "apk"
                else throw IllegalStateException("Native update required, but release has no verified APK")
            }
            otaUrl != null && otaSha != null && BUNDLE_HASH_REGEX.matches(bundleHash) && otaFiles.isNotEmpty() -> "ota"
            apkUrl != null && apkSha != null -> "apk"
            else -> "none"
        }

        return CheckedUpdate(
            kind = kind,
            version = version,
            versionCode = versionCode,
            minNativeVersionCode = minNative,
            bundleHash = bundleHash,
            publishedAt = publishedAt,
            notes = notes,
            otaUrl = otaUrl,
            otaSha256 = otaSha,
            otaSizeBytes = otaSize,
            otaFiles = otaFiles,
            apkUrl = apkUrl,
            apkSha256 = apkSha,
            apkSizeBytes = apkSize
        )
    }

    private fun extractAndHashZip(zipFile: File, destDir: File): Map<String, String> {
        val destCanon = destDir.canonicalFile
        val seen = mutableSetOf<File>()
        val hashes = linkedMapOf<String, String>()
        var entryCount = 0
        var totalBytes = 0L
        val buffer = ByteArray(16384)

        ZipInputStream(BufferedInputStream(FileInputStream(zipFile))).use { zis ->
            while (true) {
                val entry = zis.nextEntry ?: break
                entryCount++
                if (entryCount > MAX_ZIP_ENTRIES) throw SecurityException("Too many files in OTA bundle")
                val name = entry.name
                if (entry.isDirectory || name.split('/').any { it in setOf("", ".", "..") } ||
                    name.contains('\\') || name.contains(":")) {
                    throw SecurityException("Unsafe path in OTA bundle")
                }
                val outFile = File(destCanon, name)
                val outCanon = outFile.canonicalFile
                if (!outCanon.path.startsWith(destCanon.path + File.separator)) {
                    throw SecurityException("Zip slip blocked: $name")
                }
                require(seen.add(outCanon)) { "Duplicate path in OTA bundle" }
                outCanon.parentFile?.mkdirs()
                val digest = MessageDigest.getInstance("SHA-256")
                FileOutputStream(outCanon).use { fos ->
                    while (true) {
                        val n = zis.read(buffer)
                        if (n <= 0) break
                        totalBytes += n
                        if (totalBytes > MAX_EXTRACTED_BYTES) throw SecurityException("OTA bundle exceeds size cap")
                        digest.update(buffer, 0, n)
                        fos.write(buffer, 0, n)
                    }
                }
                hashes[name] = digest.digest().joinToString("") { "%02x".format(it) }
                zis.closeEntry()
            }
        }
        return hashes
    }

    private fun isTrustedGithubUrl(urlString: String, redirect: Boolean = false): Boolean {
        val parsed = runCatching { URL(urlString).also { it.toURI() } }.getOrNull() ?: return false
        if (parsed.authority != parsed.host && parsed.authority != "${parsed.host}:443") return false
        if (parsed.protocol != "https" || parsed.port !in listOf(-1, 443) || parsed.userInfo != null ||
            parsed.ref != null || parsed.path.split('/').any { it == "." || it == ".." } ||
            '%' in parsed.path || '\\' in parsed.path) return false
        val host = parsed.host.lowercase()
        if (redirect && host in setOf("objects.githubusercontent.com", "release-assets.githubusercontent.com")) return true
        if (host != "github.com" || !parsed.path.startsWith("/$repo/releases/")) return false
        val suffix = parsed.path.removePrefix("/$repo/releases/")
        return parsed.query == null && Regex("(latest/download|download/[A-Za-z0-9._-]+)/[A-Za-z0-9._-]+").matches(suffix)
    }

    private class HttpNotFoundException : Exception("Not found")

    private fun openTrustedConnection(initialUrl: String): HttpURLConnection {
        var current = initialUrl
        for (hop in 0..MAX_REDIRECTS) {
            if (!isTrustedGithubUrl(current, redirect = hop > 0)) {
                throw SecurityException("Blocked untrusted update host")
            }
            val conn = (URL(current).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = CONNECT_TIMEOUT_MS
                readTimeout = READ_TIMEOUT_MS
                setRequestProperty("User-Agent", "GoodStretch-Android/${BuildConfig.VERSION_NAME}")
                setRequestProperty("Accept", "application/json, application/octet-stream, */*")
            }
            val code = conn.responseCode
            if (code in listOf(301, 302, 303, 307, 308)) {
                val location = conn.getHeaderField("Location")
                conn.disconnect()
                if (location.isNullOrBlank()) throw IllegalStateException("Redirect missing Location header")
                current = URL(URL(current), location).toString()
                continue
            }
            if (code == 404) {
                conn.disconnect()
                throw HttpNotFoundException()
            }
            if (code !in 200..299) {
                conn.disconnect()
                throw IllegalStateException("GitHub returned HTTP $code")
            }
            return conn
        }
        throw IllegalStateException("Too many redirects while contacting GitHub")
    }

    private fun verifyManifest(raw: ByteArray, signature: ByteArray) {
        val encoded = Base64.getDecoder().decode(BuildConfig.UPDATE_PUBLIC_KEY)
        // Canonical X.509 SubjectPublicKeyInfo prefix for id-ecPublicKey / prime256v1.
        val prefix = Base64.getDecoder().decode("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE")
        require(encoded.size == 91 && encoded.copyOf(prefix.size).contentEquals(prefix))
        val publicKey = KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(encoded))
        val verifier = Signature.getInstance("SHA256withECDSA")
        verifier.initVerify(publicKey)
        verifier.update(raw)
        if (!verifier.verify(signature)) throw SecurityException("Invalid update manifest signature")
    }

    // Check declared length before touching the destination. The running cap also
    // covers chunked responses and servers that understate the length.
    private fun streamDownload(
        url: String,
        maxBytes: Long,
        limitMessage: String,
        onProgress: ((Int) -> Unit)? = null,
        openOutput: () -> OutputStream
    ) {
        val connection = openTrustedConnection(url)
        try {
            val length = connection.contentLengthLong
            check(length <= maxBytes) { limitMessage }
            connection.inputStream.use { input ->
                openOutput().use { output ->
                    val buffer = ByteArray(16384)
                    var total = 0L
                    var lastPct = -1
                    while (true) {
                        val count = input.read(buffer)
                        if (count <= 0) break
                        total += count
                        check(total <= maxBytes) { limitMessage }
                        output.write(buffer, 0, count)
                        if (onProgress != null && length > 0) {
                            val pct = ((total * 100) / length).toInt().coerceIn(0, 100)
                            if (pct >= lastPct + 5 || pct == 100) {
                                lastPct = pct
                                onProgress(pct)
                            }
                        }
                    }
                }
            }
        } finally {
            connection.disconnect()
        }
    }

    private fun downloadBytes(url: String, maxBytes: Long): ByteArray {
        val bytes = ByteArrayOutputStream()
        streamDownload(url, maxBytes, "Manifest exceeds size limit") { bytes }
        return bytes.toByteArray()
    }

    private fun downloadFile(url: String, dest: File, maxBytes: Long, onProgress: (Int) -> Unit): String {
        val digest = MessageDigest.getInstance("SHA-256")
        streamDownload(url, maxBytes, "Download exceeds size cap", onProgress) {
            DigestOutputStream(FileOutputStream(dest), digest)
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    private fun JSONObject.optionalInt(key: String): Int? =
        if (has(key) && !isNull(key)) getInt(key) else null

    private fun readState(): OtaState {
        if (!stateFile.isFile) return OtaState()
        return runCatching {
            val j = JSONObject(stateFile.readText(Charsets.UTF_8))
            // Discard bundles from the legacy unsigned updater and from other trust roots.
            if (BuildConfig.UPDATE_PUBLIC_KEY.isEmpty() || j.optString(StateKey.UPDATE_KEY) != BuildConfig.UPDATE_PUBLIC_KEY)
                return OtaState()
            OtaState(
                activeHash = j.optString(StateKey.ACTIVE_HASH, "").takeIf { BUNDLE_HASH_REGEX.matches(it) },
                activeVersion = j.optString(StateKey.ACTIVE_VERSION, "").ifEmpty { null },
                activeVersionCode = j.optionalInt(StateKey.ACTIVE_VERSION_CODE),
                pendingHash = j.optString(StateKey.PENDING_HASH, "").takeIf { BUNDLE_HASH_REGEX.matches(it) },
                pendingVersion = j.optString(StateKey.PENDING_VERSION, "").ifEmpty { null },
                pendingVersionCode = j.optionalInt(StateKey.PENDING_VERSION_CODE),
                pendingBootAttempts = j.optInt(StateKey.PENDING_BOOT_ATTEMPTS, 0),
                bundledVersionCode = j.optInt(StateKey.BUNDLED_VERSION_CODE, BuildConfig.VERSION_CODE),
                bundledBundleHash = j.optString(StateKey.BUNDLED_BUNDLE_HASH, BuildConfig.BUNDLED_WEB_HASH)
            )
        }.getOrDefault(OtaState())
    }

    private fun writeState(s: OtaState) {
        otaRoot.mkdirs()
        val j = JSONObject()
            .put(StateKey.UPDATE_KEY, BuildConfig.UPDATE_PUBLIC_KEY)
            .put(StateKey.ACTIVE_HASH, s.activeHash ?: JSONObject.NULL)
            .put(StateKey.ACTIVE_VERSION, s.activeVersion ?: JSONObject.NULL)
            .put(StateKey.ACTIVE_VERSION_CODE, s.activeVersionCode ?: JSONObject.NULL)
            .put(StateKey.PENDING_HASH, s.pendingHash ?: JSONObject.NULL)
            .put(StateKey.PENDING_VERSION, s.pendingVersion ?: JSONObject.NULL)
            .put(StateKey.PENDING_VERSION_CODE, s.pendingVersionCode ?: JSONObject.NULL)
            .put(StateKey.PENDING_BOOT_ATTEMPTS, s.pendingBootAttempts)
            .put(StateKey.BUNDLED_VERSION_CODE, s.bundledVersionCode)
            .put(StateKey.BUNDLED_BUNDLE_HASH, s.bundledBundleHash)
        val tmp = File(otaRoot, "state.json.tmp")
        tmp.writeText(j.toString(), Charsets.UTF_8)
        if (!tmp.renameTo(stateFile)) {
            stateFile.writeText(j.toString(), Charsets.UTF_8)
            tmp.delete()
        }
    }

    private fun pruneUnusedBundlesLocked() {
        val keep = setOfNotNull(state.activeHash, state.pendingHash)
        bundlesDir.listFiles()?.forEach { child ->
            if (child.name !in keep) child.deleteRecursively()
        }
    }

    private fun statusEvent(stateName: String, message: String): JSONObject =
        JSONObject()
            .put("type", "update")
            .put("event", "status")
            .put("state", stateName)
            .put("message", message)
}
