package com.toonk.pos

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import androidx.activity.result.ActivityResult
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import org.json.JSONObject

@InvokeArg
class NoticeArgs {
  var title: String = ""
  var text: String = ""
}

@InvokeArg
class LocationArgs {
  var url: String = ""
  var key: String = ""
  var workerId: String = ""
}

@InvokeArg
class FolderArgs {
  lateinit var uri: String
  var path: Array<String> = emptyArray()
  var name: String = ""
  var content: String = ""
  var replace: Boolean = false
}

/**
 * Carpeta de sincronización (CashFlow-Sync) por el selector de documentos de Android.
 * El permiso queda guardado (takePersistableUriPermission): no hay OAuth ni servidor.
 * Todo lo que la app escribe termina primero en `<nombre>.part` y se renombra al final.
 */
@TauriPlugin
class SyncFolderPlugin(private val activity: Activity) : Plugin(activity) {
  private companion object {
    val DRIVE_AUTHORITIES = arrayOf("com.google.android.apps.docs.storage", "com.google.android.apps.docs.storage.legacy")
  }

  private val resolver: ContentResolver get() = activity.contentResolver
  private val rwFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION

  @Command
  fun pickFolder(invoke: Invoke) {
    val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
      addFlags(rwFlags or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
      // Abre directo en Google Drive (no en «Archivos del teléfono») si está instalado.
      driveRootUri()?.let { putExtra(DocumentsContract.EXTRA_INITIAL_URI, it) }
    }
    startActivityForResult(invoke, intent, "folderPicked")
  }

  private fun driveAuthority(): String? = DRIVE_AUTHORITIES.firstOrNull {
    runCatching { activity.packageManager.resolveContentProvider(it, 0) != null }.getOrDefault(false)
  }

  /** Documento raíz de Drive; si Android no lo reconoce, el selector simplemente abre donde siempre. */
  private fun driveRootUri(): Uri? = driveAuthority()?.let {
    runCatching { DocumentsContract.buildDocumentUri(it, "root") }.getOrNull()
  }

  @ActivityCallback
  fun folderPicked(invoke: Invoke, result: ActivityResult) {
    val tree = result.data?.data
    if (result.resultCode != Activity.RESULT_OK || tree == null) {
      invoke.resolve(JSObject()) // cancelado: sin "uri"
      return
    }
    try {
      resolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
      val rootId = DocumentsContract.getTreeDocumentId(tree)
      val name = displayName(tree, rootId)
      invoke.resolve(JSObject().apply { put("uri", tree.toString()); put("name", name) })
    } catch (error: Exception) {
      invoke.reject("No se pudo guardar el permiso de la carpeta: ${error.message}")
    }
  }

  @Command
  fun releaseFolder(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(FolderArgs::class.java)
      resolver.releasePersistableUriPermission(Uri.parse(args.uri), Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
      invoke.resolve()
    } catch (error: Exception) {
      invoke.reject(error.message)
    }
  }

  /** Arranca (o actualiza) el envío de ubicación. Sin permiso lo pide y responde started=false. */
  @Command
  fun startLocation(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(LocationArgs::class.java)
      if (!args.url.startsWith("https://script.google.com/") || args.key.isEmpty() || args.workerId.isEmpty()) {
        invoke.reject("Datos de ubicación no válidos.")
        return
      }
      activity.getSharedPreferences(LocationService.PREFS, Context.MODE_PRIVATE).edit()
        .putString("url", args.url).putString("key", args.key).putString("worker", args.workerId).apply()
      if (!LocationService.hasPermission(activity)) {
        val wanted = mutableListOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
        if (Build.VERSION.SDK_INT >= 33) wanted.add("android.permission.POST_NOTIFICATIONS")
        activity.requestPermissions(wanted.toTypedArray(), 41)
        invoke.resolve(JSObject().apply { put("started", false) })
        return
      }
      if (Build.VERSION.SDK_INT >= 33 &&
        activity.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
        activity.requestPermissions(arrayOf("android.permission.POST_NOTIFICATIONS"), 42)
      }
      val intent = Intent(activity, LocationService::class.java)
      if (Build.VERSION.SDK_INT >= 26) activity.startForegroundService(intent) else activity.startService(intent)
      invoke.resolve(JSObject().apply { put("started", true) })
    } catch (error: Exception) {
      invoke.reject(error.message)
    }
  }

  /** Aviso en la barra de notificaciones de Android. La vibración la hace la app. */
  @Command
  fun showNotification(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(NoticeArgs::class.java)
      if (Build.VERSION.SDK_INT >= 33 &&
        activity.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
        activity.requestPermissions(arrayOf("android.permission.POST_NOTIFICATIONS"), 42)
        invoke.resolve(JSObject().apply { put("shown", false) })
        return
      }
      val manager = activity.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= 26) {
        manager.createNotificationChannel(
          NotificationChannel("ventas", "Ventas y avisos", NotificationManager.IMPORTANCE_HIGH).apply { enableVibration(false) }
        )
      }
      val open = PendingIntent.getActivity(activity, 0, Intent(activity, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
      @Suppress("DEPRECATION")
      val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(activity, "ventas") else Notification.Builder(activity)
      manager.notify(
        (System.currentTimeMillis() % Int.MAX_VALUE).toInt(),
        builder.setContentTitle(args.title).setContentText(args.text)
          .setSmallIcon(android.R.drawable.ic_dialog_info).setContentIntent(open).setAutoCancel(true).build()
      )
      invoke.resolve(JSObject().apply { put("shown", manager.areNotificationsEnabled()) })
    } catch (error: Exception) {
      invoke.reject(error.message)
    }
  }

  @Command
  fun stopLocation(invoke: Invoke) {
    activity.stopService(Intent(activity, LocationService::class.java))
    activity.getSharedPreferences(LocationService.PREFS, Context.MODE_PRIVATE).edit().clear().apply()
    invoke.resolve()
  }

  @Command
  fun list(invoke: Invoke) = guarded(invoke) { args, tree ->
    val dir = find(tree, args.path.toList(), create = false)
    val entries = JSArray()
    if (dir != null) {
      for (child in query(tree, dir)) entries.put(JSObject().apply {
        put("name", child.name); put("isDir", child.isDir); put("lastModified", child.modified); put("size", child.size)
      })
    }
    JSObject().apply { put("entries", entries) }
  }

  @Command
  fun read(invoke: Invoke) = guarded(invoke) { args, tree ->
    val dir = find(tree, args.path.toList(), create = false) ?: throw IllegalStateException("No existe la carpeta.")
    val file = query(tree, dir).firstOrNull { it.name == args.name && !it.isDir }
      ?: throw IllegalStateException("No existe ${args.name}.")
    val uri = DocumentsContract.buildDocumentUriUsingTree(tree, file.id)
    val bytes = resolver.openInputStream(uri)?.use { it.readBytes() } ?: throw IllegalStateException("No se pudo abrir ${args.name}.")
    JSObject().apply { put("content", String(bytes, Charsets.UTF_8)) }
  }

  @Command
  fun write(invoke: Invoke) = guarded(invoke) { args, tree ->
    require(args.name.endsWith(".json") && !args.name.contains('/') && args.content.isNotEmpty()) { "Archivo no válido." }
    val dir = find(tree, args.path.toList(), create = true)!!
    val existing = query(tree, dir)
    // Mismo nombre = mismo export_id: ya está subido, no se pisa. Pero solo si
    // está completo: un intento cortado puede dejar el archivo a medias.
    val same = existing.filter { it.name == args.name && !it.isDir }
    // Los avances se sobrescriben; quien lee descarta un archivo a medias.
    if (args.replace && same.isNotEmpty()) {
      val uri = DocumentsContract.buildDocumentUriUsingTree(tree, same.first().id)
      resolver.openOutputStream(uri, "wt")?.use { it.write(args.content.toByteArray(Charsets.UTF_8)); it.flush() }
        ?: throw IllegalStateException("No se pudo escribir en la carpeta.")
      return@guarded JSObject().apply { put("result", "created") }
    }
    if (same.any { it.size > 0 && isCompleteJson(tree, it.id) }) {
      return@guarded JSObject().apply { put("result", "exists") }
    }
    val parent = DocumentsContract.buildDocumentUriUsingTree(tree, dir)
    val partName = args.name + ".part"
    // Un temporal viejo de un intento cortado se descarta.
    (existing.filter { it.name == partName } + same).forEach {
      runCatching { DocumentsContract.deleteDocument(resolver, DocumentsContract.buildDocumentUriUsingTree(tree, it.id)) }
    }
    // octet-stream: así el proveedor no le agrega otra extensión al nombre.
    val part = DocumentsContract.createDocument(resolver, parent, "application/octet-stream", partName)
      ?: throw IllegalStateException("No se pudo crear el archivo en la carpeta.")
    val bytes = args.content.toByteArray(Charsets.UTF_8)
    resolver.openOutputStream(part, "wt")?.use { it.write(bytes); it.flush() }
      ?: throw IllegalStateException("No se pudo escribir en la carpeta.")
    val renamed = runCatching { DocumentsContract.renameDocument(resolver, part, args.name) }.getOrNull()
    if (renamed == null) {
      // Algunos proveedores no renombran: se escribe el nombre final y se quita el temporal.
      val finalDoc = DocumentsContract.createDocument(resolver, parent, "application/octet-stream", args.name)
        ?: throw IllegalStateException("No se pudo terminar el archivo.")
      try {
        resolver.openOutputStream(finalDoc, "wt")?.use { it.write(bytes); it.flush() }
          ?: throw IllegalStateException("No se pudo escribir en la carpeta.")
      } catch (error: Exception) {
        runCatching { DocumentsContract.deleteDocument(resolver, finalDoc) }
        throw error
      }
      runCatching { DocumentsContract.deleteDocument(resolver, part) }
    }
    JSObject().apply { put("result", "created") }
  }

  // ---- utilidades ----

  /** Si no se puede leer se lanza el error (se reintenta): no se borra a ciegas. */
  private fun isCompleteJson(tree: Uri, docId: String): Boolean {
    val uri = DocumentsContract.buildDocumentUriUsingTree(tree, docId)
    val bytes = resolver.openInputStream(uri)?.use { it.readBytes() }
      ?: throw IllegalStateException("No se pudo revisar el archivo que ya existe.")
    return runCatching { JSONObject(String(bytes, Charsets.UTF_8)) }.isSuccess
  }

  private fun guarded(invoke: Invoke, body: (FolderArgs, Uri) -> JSObject) {
    try {
      val args = invoke.parseArgs(FolderArgs::class.java)
      val tree = Uri.parse(args.uri)
      if (resolver.persistedUriPermissions.none { it.uri == tree && it.isWritePermission }) {
        invoke.reject("La carpeta ya no está autorizada. Vuelve a elegirla.")
        return
      }
      invoke.resolve(body(args, tree))
    } catch (error: Exception) {
      invoke.reject(error.message ?: error.toString())
    }
  }

  private class Child(val id: String, val name: String, val isDir: Boolean, val modified: Long, val size: Long)

  private fun query(tree: Uri, parentId: String): List<Child> {
    val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parentId)
    val columns = arrayOf(
      DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_LAST_MODIFIED,
      DocumentsContract.Document.COLUMN_SIZE,
    )
    val found = ArrayList<Child>()
    resolver.query(children, columns, null, null, null)?.use { cursor ->
      while (cursor.moveToNext()) {
        found.add(Child(
          cursor.getString(0), cursor.getString(1) ?: "",
          cursor.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR,
          if (cursor.isNull(3)) 0 else cursor.getLong(3), if (cursor.isNull(4)) 0 else cursor.getLong(4),
        ))
      }
    } ?: throw IllegalStateException("No se pudo leer la carpeta (¿sin conexión?).")
    return found
  }

  private fun displayName(tree: Uri, docId: String): String {
    val uri = DocumentsContract.buildDocumentUriUsingTree(tree, docId)
    return resolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME), null, null, null)?.use {
      if (it.moveToFirst()) it.getString(0) else null
    } ?: "Carpeta"
  }

  /** Quita el sufijo " (N)" que Drive agrega a una carpeta repetida. */
  private fun normalized(name: String) = name.replace(Regex(" \\(\\d+\\)$"), "")

  /** Entre carpetas del mismo nombre normalizado: la de nombre exacto y, si no, la más antigua. */
  private fun pick(tree: Uri, parentId: String, segment: String): Child? =
    query(tree, parentId).filter { it.isDir && normalized(it.name) == segment }
      .sortedWith(compareBy<Child>({ it.name != segment }, { if (it.modified > 0) it.modified else Long.MAX_VALUE }, { it.name }))
      .firstOrNull()

  /**
   * Id del documento al final de la ruta; con `create` va creando las carpetas que falten.
   * Antes de crear vuelve a listar tras una breve espera: Drive puede devolver una lista en caché
   * y crear una carpeta que ya existe la duplica ("nombre (1)").
   */
  private fun find(tree: Uri, path: List<String>, create: Boolean): String? {
    var current = DocumentsContract.getTreeDocumentId(tree)
    for (segment in path) {
      var next = pick(tree, current, segment)
      if (next == null && create) {
        Thread.sleep(1500)
        next = pick(tree, current, segment)
      }
      current = when {
        next != null -> next.id
        create -> {
          val parent = DocumentsContract.buildDocumentUriUsingTree(tree, current)
          val made = DocumentsContract.createDocument(resolver, parent, DocumentsContract.Document.MIME_TYPE_DIR, segment)
            ?: throw IllegalStateException("No se pudo crear la carpeta $segment.")
          DocumentsContract.getDocumentId(made)
        }
        else -> return null
      }
    }
    return current
  }
}
