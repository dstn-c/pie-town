import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// Versions picked from memory, not checked against a registry (no network when written).
// Bump to the latest stable Kotlin / JUnit if Gradle cannot resolve them.
plugins {
    kotlin("jvm") version "2.2.20"
}

group = "pietown"
version = "0.1.0"

// No toolchain block on purpose: it builds with whatever JDK (17+) runs Gradle, e.g. the
// JetBrains Runtime bundled with Android Studio, and emits Java 17 bytecode for Android.
java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    // Pure logic: Kotlin stdlib + java.time only. No Android, no JSON library yet.
    testImplementation(kotlin("test")) // resolves to kotlin-test-junit5 with useJUnitPlatform()
    testImplementation(platform("org.junit:junit-bom:5.11.4"))
    testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

tasks.test {
    useJUnitPlatform()
}
