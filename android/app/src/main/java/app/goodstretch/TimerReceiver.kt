package app.goodstretch

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class TimerReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != TIMER_ACTION) return
        TimerScheduler(context).fire(intent.getStringExtra("kind") ?: return,
            intent.getLongExtra("generation", -1), intent.getLongExtra("endsAtMs", 0))
    }
}
