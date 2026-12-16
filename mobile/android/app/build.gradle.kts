import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

/**
 * Firma de release: la misma clave que la Excubia móvil anterior (dev.excubia.app), para que sea la
 * misma app en el teléfono y MaxAppsHub pueda actualizarla. La ruta y las contraseñas viven en
 * `keystore.properties` en la raíz del repo (fuera de git). La contraseña no se guarda en disco: llega en
 * EXCUBIA_KEYSTORE_PASSWORD (ver tooling/firmar-apk.ps1). Sin clave o sin contraseña, el APK sale firmado con debug.
 */
val keystoreProperties = Properties().apply {
    rootProject.file("../../keystore.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
}
val keystorePassword: String? = keystoreProperties.getProperty("storePassword") ?: System.getenv("EXCUBIA_KEYSTORE_PASSWORD")
val hasReleaseKey = keystoreProperties.getProperty("storeFile") != null && keystorePassword != null

android {
    namespace = "dev.excubia.excubia_movil"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        // flutter_local_notifications (avisos de Alfred) lo necesita.
        isCoreLibraryDesugaringEnabled = true
    }

    defaultConfig {
        // El mismo id que la Excubia móvil anterior: la sustituye y MaxAppsHub la gestiona.
        applicationId = "dev.excubia.app"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (hasReleaseKey) {
            create("release") {
                storeFile = file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystorePassword
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword") ?: keystorePassword
            }
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.getByName(if (hasReleaseKey) "release" else "debug")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
}
