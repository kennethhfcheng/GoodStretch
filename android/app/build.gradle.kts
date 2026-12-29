import java.io.File
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val keystoreProps = Properties().apply {
    val file = rootProject.file("keystore.properties")
    if (file.isFile) file.inputStream().use { load(it) }
}

fun signingProp(envKey: String, propKey: String): String? =
    System.getenv(envKey)?.takeIf { it.isNotBlank() }
        ?: keystoreProps.getProperty(propKey)?.takeIf { it.isNotBlank() }

val releaseStorePath = signingProp("GOODSTRETCH_KEYSTORE_PATH", "storeFile")
val releaseStorePassword = signingProp("GOODSTRETCH_KEYSTORE_PASSWORD", "storePassword")
val releaseKeyAlias = signingProp("GOODSTRETCH_KEY_ALIAS", "keyAlias")
val releaseKeyPassword = signingProp("GOODSTRETCH_KEY_PASSWORD", "keyPassword")
val hasReleaseSigning = !releaseStorePath.isNullOrBlank() &&
    !releaseStorePassword.isNullOrBlank() &&
    !releaseKeyAlias.isNullOrBlank() &&
    !releaseKeyPassword.isNullOrBlank()

val githubRepo = (findProperty("goodstretchGithubRepo") as String?)?.takeIf { it.isNotBlank() }
    ?: System.getenv("GOODSTRETCH_GITHUB_REPO")?.takeIf { it.isNotBlank() }
    ?: "kennethhfcheng/GoodStretch"

val bundledWebHash = (findProperty("bundledWebHash") as String?)?.takeIf { it.isNotBlank() }
    ?: System.getenv("GOODSTRETCH_BUNDLED_WEB_HASH")?.takeIf { it.isNotBlank() }
    ?: ""

val updatePublicKey = (findProperty("updatePublicKey") as String?)
    ?: System.getenv("GOODSTRETCH_UPDATE_PUBLIC_KEY").orEmpty()
require(Regex("[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_][A-Za-z0-9_.-]*").matches(githubRepo) && ".." !in githubRepo)
require(updatePublicKey.isEmpty() || Regex("[A-Za-z0-9+/]+={0,2}").matches(updatePublicKey))

fun quoteConfig(value: String): String {
    require('\n' !in value && '\r' !in value)
    return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
}

android {
    namespace = "app.goodstretch"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.goodstretch"
        minSdk = 26
        targetSdk = 35
        versionCode = 500
        versionName = "5.0.0"
        buildConfigField("String", "UPDATE_PUBLIC_KEY", quoteConfig(updatePublicKey))
        buildConfigField("String", "GITHUB_REPO", quoteConfig(githubRepo))
        buildConfigField("String", "BUNDLED_WEB_HASH", quoteConfig(bundledWebHash))
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                val resolved = File(releaseStorePath!!)
                storeFile = if (resolved.isAbsolute) resolved else rootProject.file(releaseStorePath)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            // Use external release keystore when configured (local keystore.properties or CI env);
            // fall back to debug keystore for unconfigured local personal builds.
            signingConfig = if (hasReleaseSigning) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.webkit:webkit:1.12.1")
}
