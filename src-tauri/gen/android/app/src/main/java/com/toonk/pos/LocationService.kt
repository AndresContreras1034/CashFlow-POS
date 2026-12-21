package com.toonk.pos

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.IBinder
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.Executors

/**
 * Envía la ubicación del vendedor al Drive del negocio cada pocos minutos, también con la app
 * cerrada o la pantalla apagada. Android obliga a mostrar una notificación fija mientras corre.
 */
class LocationService : Service(), LocationListener {
  companion object {
    private const val CHANNEL = "ubicacion"
    private const val NOTIFICATION = 41
    private const val EVERY_MS = 5 * 60_000L
    const val PREFS = "cashflow-location"

    fun hasPermission(context: Context): Boolean =
      context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
        context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
  }

  private val sender = Executors.newSingleThreadExecutor()
  private var lastSentAt = 0L

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (!hasPermission(this)) {
      stopSelf()
      return START_NOT_STICKY
    }
    try {
      if (Build.VERSION.SDK_INT >= 29) {
        startForeground(NOTIFICATION, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION)
      } else {
        startForeground(NOTIFICATION, notification())
      }
      listen()
    } catch (error: Exception) {
      // Android no deja arrancarlo en este momento: se intentará al abrir la app.
      stopSelf()
      return START_NOT_STICKY
    }
    return START_STICKY
  }

  @Suppress("MissingPermission")
  private fun listen() {
    val manager = getSystemService(Context.LOCATION_SERVICE) as LocationManager
    manager.removeUpdates(this)
    for (provider in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) {
      runCatching {
        manager.requestLocationUpdates(provider, EVERY_MS, 0f, this, Looper.getMainLooper())
        manager.getLastKnownLocation(provider)?.let { onLocationChanged(it) }
      }
    }
  }

  override fun onLocationChanged(location: Location) {
    val now = System.currentTimeMillis()
    // Dos proveedores entregan posiciones: se manda una por intervalo.
    if (now - lastSentAt < EVERY_MS - 30_000L || now - location.time > EVERY_MS) return
    lastSentAt = now
    sender.execute { send(location) }
  }

  private fun send(location: Location) {
    val prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val url = prefs.getString("url", null) ?: return
    val key = prefs.getString("key", null) ?: return
    val worker = prefs.getString("worker", null) ?: return
    val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
    val content = JSONObject()
      .put("format", "cashflow-location")
      .put("worker_id", worker)
      .put("latitude", location.latitude)
      .put("longitude", location.longitude)
      .put("accuracy_m", Math.round(location.accuracy))
      .put("captured_at", format.format(Date(location.time)))
    val body = JSONObject()
      .put("key", key)
      .put("command", "write")
      .put("path", JSONArray().put("jornadas").put(worker))
      .put("name", "Ubicacion_$worker.json")
      .put("content", content.toString())
      .put("replace", true)
    try {
      val connection = URL(url).openConnection() as HttpURLConnection
      connection.requestMethod = "POST"
      connection.doOutput = true
      connection.connectTimeout = 30_000
      connection.readTimeout = 45_000
      connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
      connection.responseCode
      connection.disconnect()
    } catch (error: Exception) {
      // Sin señal: se vuelve a intentar con la siguiente posición.
      lastSentAt = 0L
    }
  }

  private fun notification(): Notification {
    if (Build.VERSION.SDK_INT >= 26) {
      (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(
        NotificationChannel(CHANNEL, "Ubicación de ruta", NotificationManager.IMPORTANCE_LOW)
      )
    }
    val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
    @Suppress("DEPRECATION")
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
    return builder
      .setContentTitle("CashFlow comparte tu ubicación")
      .setContentText("El administrador ve dónde estás mientras este aviso esté activo.")
      .setSmallIcon(android.R.drawable.ic_menu_mylocation)
      .setContentIntent(open)
      .setOngoing(true)
      .build()
  }

  override fun onDestroy() {
    (getSystemService(Context.LOCATION_SERVICE) as LocationManager).removeUpdates(this)
    sender.shutdown()
    super.onDestroy()
  }

  @Deprecated("Deprecated in Java")
  override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
  override fun onProviderEnabled(provider: String) = Unit
  override fun onProviderDisabled(provider: String) = Unit
}
