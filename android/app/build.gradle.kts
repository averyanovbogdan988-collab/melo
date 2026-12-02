plugins {
    id("com.android.application")
}

/**
 * Интерфейс и движок общие с версией для компьютера: берём ../../ui и ../../src-tauri/src/engine.js,
 * в index.html перед app.js подключаем android.js — он заменяет Tauri API мостом в Java.
 */
abstract class CopyMeloAssets : DefaultTask() {
    @get:InputDirectory abstract val ui: DirectoryProperty
    @get:InputFile abstract val engine: RegularFileProperty
    @get:InputFile abstract val bridge: RegularFileProperty
    @get:OutputDirectory abstract val out: DirectoryProperty

    @TaskAction
    fun run() {
        val dir = out.get().asFile
        dir.deleteRecursively()
        val uiOut = File(dir, "ui").apply { mkdirs() }
        ui.get().asFile.listFiles()!!.filter { it.isFile }.forEach { f ->
            val target = File(uiOut, f.name)
            if (f.name == "index.html") {
                target.writeText(f.readText().replace(
                    "<script src=\"app.js\"></script>",
                    "<script src=\"android.js\"></script><script src=\"app.js\"></script>"))
            } else {
                f.copyTo(target, overwrite = true)
            }
        }
        bridge.get().asFile.copyTo(File(uiOut, "android.js"), overwrite = true)
        engine.get().asFile.copyTo(File(dir, "engine.js"), overwrite = true)
    }
}

val copyMeloAssets = tasks.register<CopyMeloAssets>("copyMeloAssets") {
    ui.set(layout.projectDirectory.dir("../../ui"))
    engine.set(layout.projectDirectory.file("../../src-tauri/src/engine.js"))
    bridge.set(layout.projectDirectory.file("src/main/web/android.js"))
}

android {
    namespace = "dev.appolon.melo"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.appolon.melo"
        minSdk = 26
        targetSdk = 34
        // При выпуске версию ставит workflow (как у версии для компьютера)
        versionName = System.getenv("MELO_VERSION") ?: "1.0.0"
        versionCode = (System.getenv("MELO_VERSION_CODE") ?: "1").toInt()
    }

    signingConfigs {
        create("release") {
            System.getenv("MELO_KEYSTORE")?.let {
                storeFile = file(it)
                storePassword = System.getenv("MELO_KEYSTORE_PASSWORD")
                keyAlias = "melo"
                keyPassword = System.getenv("MELO_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName(if (System.getenv("MELO_KEYSTORE") != null) "release" else "debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

androidComponents {
    onVariants { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(copyMeloAssets, CopyMeloAssets::out)
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.18.0")
}
