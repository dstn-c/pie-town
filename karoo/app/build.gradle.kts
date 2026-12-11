plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "dev.pietown"
    compileSdk = 35

    defaultConfig {
        applicationId = "dev.pietown"
        // java.time (used by :core) needs API 26. Karoo 2 is Android 8.1 (API 27).
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "0.1.0"
    }

    val releaseStoreFile = providers.gradleProperty("pietown.storeFile")
        .orElse(providers.environmentVariable("PIETOWN_STORE_FILE"))
        .orNull
    val releaseStorePassword = providers.gradleProperty("pietown.storePassword")
        .orElse(providers.environmentVariable("PIETOWN_STORE_PASSWORD"))
        .orNull
    val releaseKeyAlias = providers.gradleProperty("pietown.keyAlias")
        .orElse(providers.environmentVariable("PIETOWN_KEY_ALIAS"))
        .orNull
    val releaseKeyPassword = providers.gradleProperty("pietown.keyPassword")
        .orElse(providers.environmentVariable("PIETOWN_KEY_PASSWORD"))
        .orNull
    val hasReleaseSigning = !releaseStoreFile.isNullOrBlank() &&
        !releaseStorePassword.isNullOrBlank() &&
        !releaseKeyAlias.isNullOrBlank() &&
        !releaseKeyPassword.isNullOrBlank()

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = file(releaseStoreFile!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            signingConfig = if (hasReleaseSigning) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
            isMinifyEnabled = false
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
    }
}

dependencies {
    implementation(project(":core"))
    implementation("io.hammerhead:karoo-ext:1.1.9")

    implementation("androidx.core:core-ktx:1.13.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.0")
    implementation("com.jakewharton.timber:timber:5.0.1")

    // Glance renders the in-ride data field as RemoteViews (same as Effort Fields).
    implementation("androidx.glance:glance-appwidget:1.1.1")
}
