// Standalone build for the Pie Town pure-logic core.
// Later the Android extension project can pull it in with
//   includeBuild("../core")   (composite build)   or   include(":core") + projectDir.
pluginManagement {
    repositories {
        gradlePluginPortal()
        mavenCentral()
    }
}

dependencyResolutionManagement {
    repositories {
        mavenCentral()
    }
}

rootProject.name = "pietown-core"
