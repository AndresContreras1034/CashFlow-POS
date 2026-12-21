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
import android.content.Intent
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin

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

/**
 * Servicios nativos de Android para la app del celular: ubicación (también con la app cerrada)
 * y avisos en la barra de notificaciones. La sincronización con Drive ya no pasa por aquí:
 * la app habla directo con el script de Drive por HTTPS.
 */
@TauriPlugin
class SyncFolderPlugin(private val activity: Activity) : Plugin(activity) {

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
}
