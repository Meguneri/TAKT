package chat.meguneri.takt

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.PersistableBundle
import org.json.JSONObject
import java.net.URL
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.HttpsURLConnection
import kotlin.concurrent.thread

/** Only updates a push token. Registration credentials never authorize messages or calls. */
class PushTokenRefreshJob : JobService() {
  private class Run(val generation: String) {
    val stopped = AtomicBoolean(false)
    @Volatile var connection: HttpsURLConnection? = null
  }
  @Volatile private var running: Run? = null

  override fun onStartJob(params: JobParameters): Boolean {
    val registration = synchronized(NotificationReadState) { snapshot(this) } ?: return false
    if (params.extras.getString(GENERATION) != registration.generation) return false
    val run = Run(registration.generation)
    running = run
    thread(name = "takt-push-registration") {
      var status = 0
      try {
        if (!run.stopped.get()) {
          val connection = URL("https://151.243.181.177/api/push/native/refresh").openConnection() as HttpsURLConnection
          run.connection = connection
          connection.requestMethod = "POST"
          connection.instanceFollowRedirects = false
          connection.connectTimeout = 8_000
          connection.readTimeout = 8_000
          connection.doOutput = true
          connection.setRequestProperty("Content-Type", "application/json; charset=utf-8")
          val body = JSONObject().put("device_id", registration.device).put("token", registration.token)
            .put("registration_key", registration.secret).put("refresh_version", registration.version)
            .toString().toByteArray(Charsets.UTF_8)
          connection.setFixedLengthStreamingMode(body.size)
          if (!run.stopped.get()) {
            connection.outputStream.use { it.write(body) }
            status = connection.responseCode
          }
        }
      } catch (_: Exception) {
        // Network errors retain the scoped job and use OS-managed exponential backoff.
      } finally {
        run.connection?.disconnect()
      }
      synchronized(NotificationReadState) {
        if (run.stopped.get() || running !== run) return@synchronized
        val current = PushTokenRefreshPolicy.current(registration, snapshot(this))
        val result = PushTokenRefreshPolicy.result(status)
        if (current && result != PushTokenRefreshPolicy.Result.RETRY) {
          val edit = TaktFirebaseMessagingService.preferences(this).edit().remove(GENERATION)
          if (result == PushTokenRefreshPolicy.Result.INVALIDATED) {
            edit.remove(TaktFirebaseMessagingService.KEY_DEVICE_ID)
              .remove(TaktFirebaseMessagingService.KEY_REGISTRATION_KEY)
              .remove(TaktFirebaseMessagingService.KEY_REGISTERED_USER_ID)
            NotificationReadState.clearAccountNotifications(this, registration.user)
          }
          edit.commit()
        }
        running = null
        jobFinished(params, current && result == PushTokenRefreshPolicy.Result.RETRY)
      }
    }
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    val run = running
    if (run != null && run.generation == params.extras.getString(GENERATION)) {
      run.stopped.set(true)
      run.connection?.disconnect()
      running = null
    }
    return synchronized(NotificationReadState) { snapshot(this)?.generation == params.extras.getString(GENERATION) }
  }

  companion object {
    private const val JOB_ID = 0x544b5201
    private const val GENERATION = "push_refresh_generation"
    private const val VERSION = "push_refresh_version"

    private fun snapshot(context: Context): PushTokenRefreshPolicy.Registration? {
      val saved = TaktFirebaseMessagingService.preferences(context)
      val user = saved.getLong(TaktFirebaseMessagingService.KEY_REGISTERED_USER_ID, 0).takeIf { it > 0 } ?: return null
      val device = saved.getString(TaktFirebaseMessagingService.KEY_DEVICE_ID, null)?.takeIf { it.isNotEmpty() } ?: return null
      val secret = saved.getString(TaktFirebaseMessagingService.KEY_REGISTRATION_KEY, null)?.takeIf { it.isNotEmpty() } ?: return null
      val token = saved.getString(TaktFirebaseMessagingService.KEY_FCM_TOKEN, null)?.takeIf { it.isNotEmpty() } ?: return null
      val generation = saved.getString(GENERATION, null) ?: return null
      return PushTokenRefreshPolicy.Registration(user, device, secret, token, generation, saved.getLong(VERSION, 0))
    }

    fun enqueue(context: Context) = synchronized(NotificationReadState) {
      val saved = TaktFirebaseMessagingService.preferences(context)
      // Persist credentials/token and generation before giving work to the OS.
      saved.edit().putString(GENERATION, UUID.randomUUID().toString())
        .putLong(VERSION, saved.getLong(VERSION, 0) + 1).commit()
      val registration = snapshot(context)
      if (registration == null) {
        cancel(context)
      } else {
        schedule(context, registration)
      }
    }

    fun resume(context: Context) = synchronized(NotificationReadState) {
      val registration = snapshot(context) ?: return@synchronized
      val scheduler = context.getSystemService(JobScheduler::class.java)
      if (scheduler.getPendingJob(JOB_ID)?.extras?.getString(GENERATION) != registration.generation) {
        schedule(context, registration)
      }
    }

    fun cancel(context: Context) = synchronized(NotificationReadState) {
      TaktFirebaseMessagingService.preferences(context).edit().remove(GENERATION).remove(VERSION).commit()
      context.getSystemService(JobScheduler::class.java).cancel(JOB_ID)
    }

    private fun schedule(context: Context, registration: PushTokenRefreshPolicy.Registration) {
      val extras = PersistableBundle().apply { putString(GENERATION, registration.generation) }
      val job = JobInfo.Builder(JOB_ID, ComponentName(context, PushTokenRefreshJob::class.java))
        .setPersisted(true)
        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        .setBackoffCriteria(30_000, JobInfo.BACKOFF_POLICY_EXPONENTIAL)
        .setExtras(extras)
        .build()
      // A rejected schedule keeps the durable generation; launch can resubmit it.
      context.getSystemService(JobScheduler::class.java).schedule(job)
    }
  }
}
