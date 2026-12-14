package com.toonk.pos

import android.app.Activity
import android.content.ClipData
import android.content.Intent
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File

@InvokeArg
class ShareArgs {
  lateinit var path: String
  lateinit var subject: String
  var email: String? = null
}

/** Abre el menú «Compartir» de Android con un archivo adjunto. La app no envía nada por sí sola. */
@TauriPlugin
class SharePlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun share(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(ShareArgs::class.java)
      val file = File(args.path)
      val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
      // Se lee igual que lo leerá la otra app: un adjunto vacío no se comparte.
      val size = activity.contentResolver.openInputStream(uri)?.use { it.readBytes().size } ?: 0
      if (size == 0) {
        invoke.reject("El archivo quedó vacío; no se compartió.")
        return
      }
      val send = Intent(Intent.ACTION_SEND).apply {
        type = "application/json"
        putExtra(Intent.EXTRA_STREAM, uri)
        putExtra(Intent.EXTRA_SUBJECT, args.subject)
        args.email?.let { putExtra(Intent.EXTRA_EMAIL, arrayOf(it)) }
        clipData = ClipData.newRawUri(file.name, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      activity.startActivity(Intent.createChooser(send, args.subject))
      invoke.resolve(JSObject().apply { put("bytes", size) })
    } catch (error: Exception) {
      invoke.reject("No se pudo compartir: ${error.message}")
    }
  }
}
