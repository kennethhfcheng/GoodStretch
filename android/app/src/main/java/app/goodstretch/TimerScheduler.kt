package app.goodstretch

import android.Manifest
import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import org.json.JSONObject

// Scheduling and receiving both run on the application's main thread.
internal const val TIMER_ACTION = "app.goodstretch.action.TIMER"

internal class TimerScheduler(private val context: Context) {
    private val alarms = context.getSystemService(AlarmManager::class.java)
    private val notifications = context.getSystemService(NotificationManager::class.java)
    private val prefs = context.getSharedPreferences("app.goodstretch.timers", Context.MODE_PRIVATE)
    private val channelId = "app.goodstretch.timers"
    private val slots = mapOf("rest" to 410, "hold" to 411)

    private fun canUseExact() = Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms()

    private fun openApp() = PendingIntent.getActivity(context, 0,
        Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP),
        PendingIntent.FLAG_IMMUTABLE)

    private fun alarm(kind: String, gen: Long, end: Long) = PendingIntent.getBroadcast(
        context, slots.getValue(kind), Intent(context, TimerReceiver::class.java).setAction(TIMER_ACTION)
            .putExtra("kind", kind).putExtra("generation", gen).putExtra("endsAtMs", end),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_CANCEL_CURRENT)

    private fun ensureChannel() {
        if (notifications.getNotificationChannel(channelId) != null) return
        notifications.createNotificationChannel(NotificationChannel(
            channelId, "Rest and hold timers", NotificationManager.IMPORTANCE_HIGH
        ).apply {
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 120, 90, 180)
            setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION),
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build())
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        })
    }

    fun schedule(kind: String, generation: Long, endsAtMs: Long, useAlarmClock: Boolean): Boolean {
        if (kind !in slots || generation < 0 || endsAtMs <= System.currentTimeMillis()) return false
        ensureChannel()
        val operation = alarm(kind, generation, endsAtMs)
        notifications.cancel(slots.getValue(kind))
        var exact = false
        try {
            if (canUseExact()) {
                if (useAlarmClock) alarms.setAlarmClock(AlarmManager.AlarmClockInfo(endsAtMs, openApp()), operation)
                else alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endsAtMs, operation)
                exact = true
            }
        } catch (_: SecurityException) {
            // Exact access can change between the capability check and the binder call.
        }
        if (!exact) alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, endsAtMs, operation)
        prefs.edit().putLong("$kind.generation", generation).putLong("$kind.end", endsAtMs)
            .putBoolean("$kind.exact", exact).apply()
        return true
    }

    fun requestPermissionOnce(activity: Activity) {
        if (Build.VERSION.SDK_INT >= 33 &&
            activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
            !prefs.getBoolean("requested", false)) {
            prefs.edit().putBoolean("requested", true).apply()
            activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1003)
        }
    }

    fun cancel(kind: String, generation: Long) {
        if (kind !in slots || (generation > 0 && prefs.getLong("$kind.generation", -1) != generation)) return
        prefs.edit().remove("$kind.end").remove("$kind.generation").remove("$kind.exact").apply()
        val operation = alarm(kind, generation, 0)
        alarms.cancel(operation)
        operation.cancel()
        notifications.cancel(slots.getValue(kind))
    }

    fun fire(kind: String, generation: Long, endsAtMs: Long) {
        if (kind !in slots || generation < 0 || endsAtMs <= 0 ||
            generation != prefs.getLong("$kind.generation", -1) || endsAtMs != prefs.getLong("$kind.end", 0)) return
        prefs.edit().remove("$kind.end").remove("$kind.exact").apply()
        if (!notifications.areNotificationsEnabled()) return
        val message = Notification.Builder(context, channelId)
            .setSmallIcon(R.drawable.ic_timer).setContentTitle("Timer complete")
            .setContentText("Tap to return to GoodStretch.").setContentIntent(openApp())
            .setCategory(Notification.CATEGORY_ALARM).setVisibility(Notification.VISIBILITY_PUBLIC)
            .setAutoCancel(true).build()
        try { notifications.notify(slots.getValue(kind), message) } catch (_: SecurityException) { /* revoked */ }
    }

    fun status() = JSONObject().apply {
        put("available", true)
        put("notifications", notifications.areNotificationsEnabled() &&
            notifications.getNotificationChannel(channelId)?.importance != NotificationManager.IMPORTANCE_NONE)
        put("exact", canUseExact())
        for (kind in slots.keys) {
            val end = prefs.getLong("$kind.end", 0)
            put(kind, if (end == 0L) JSONObject.NULL else JSONObject()
                .put("generation", prefs.getLong("$kind.generation", -1)).put("endsAtMs", end)
                .put("exact", prefs.getBoolean("$kind.exact", false)))
        }
    }
}
