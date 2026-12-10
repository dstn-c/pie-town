// Pie Town Karoo project: open this folder (karoo/) in Android Studio.
//   :core  pure Kotlin logic (route model, ETA, open/closed), no Android
//   :app   the Karoo extension
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // karoo-ext is public, but GitHub Packages always requires a token.
        // Put gpr.user / gpr.key in ~/.gradle/gradle.properties (same as Effort Fields).
        maven {
            url = uri("https://maven.pkg.github.com/hammerheadnav/karoo-ext")
            credentials {
                username = providers.gradleProperty("gpr.user").orNull ?: System.getenv("GPR_USER")
                password = providers.gradleProperty("gpr.key").orNull ?: System.getenv("GPR_KEY")
            }
        }
    }
}

rootProject.name = "pie-town"
include(":core", ":app")
