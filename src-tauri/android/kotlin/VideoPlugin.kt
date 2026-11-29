package com.tauri_app.reader

import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Matrix
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.util.Log
import android.view.Gravity
import android.view.TextureView
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.exoplayer.ExoPlayer
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.min

@InvokeArg
class PlayArgs {
  var id: Int = 0
  lateinit var path: String
  var x: Int = 0
  var y: Int = 0
  var width: Int = 0
  var height: Int = 0
}

@InvokeArg
class BoundsArgs {
  var id: Int = 0
  var x: Int = 0
  var y: Int = 0
  var width: Int = 0
  var height: Int = 0
}

@InvokeArg
class PauseArgs {
  var id: Int = 0
  var paused: Boolean = false
}

@InvokeArg
class IdArgs {
  var id: Int = 0
}

@InvokeArg
class SeekArgs {
  var id: Int = 0
  var seconds: Double = 0.0
}

@InvokeArg
class VolumeArgs {
  var id: Int = 0
  var volume: Double = 100.0
}

@InvokeArg
class SpeedArgs {
  var id: Int = 0
  var speed: Double = 1.0
}

@InvokeArg
class BrightnessArgs {
  var brightness: Double = 100.0
}

@InvokeArg
class GrabFrameArgs {
  lateinit var path: String
  var seek: Double? = null
}

/** `video_get_state` 的返回体；字段名与 Rust `VideoStateValue` 逐字对应。 */
data class VideoStateResult(
  val playing: Boolean,
  val paused: Boolean,
  val position: Double,
  val duration: Double,
  val speed: Double,
  val path: String,
  val codec: String?
)

private class VideoHolder(val container: FrameLayout, val view: TextureView) {
  var player: ExoPlayer? = null
  var path: String = ""
  var paused: Boolean = false
  var speed: Float = 1f
  var videoWidth: Int = 0
  var videoHeight: Int = 0
}

/**
 * Android 原生视频后端（ExoPlayer + TextureView 叠加）。
 *
 * 前端把 `<video>` 舞台的矩形按 CSS 像素 × dpr 传进来，这里在 Activity 的
 * content view 上叠一层 TextureView 当作「洞」，WebView 上的控制栏照常绘在它上面。
 * 命令名与语义镜像桌面端 mpv_*，前端只按平台换前缀。
 */
@TauriPlugin
class VideoPlugin(private var activity: Activity) : Plugin(activity) {
  private companion object {
    const val TAG = "reader-video"
  }

  private val holders = HashMap<Int, VideoHolder>()
  private var volumePct = 100.0
  private var brightnessOverridden = false

  private fun ensureHolder(id: Int): VideoHolder {
    holders[id]?.let { return it }
    // TextureView 不支持背景 drawable（设了会抛 "doesn't support displaying a
    // background drawable"），所以黑底放在外层 FrameLayout 上：
    // 等比适配后画面外的黑边必须是黑的，透明会透出桌面。
    val container = FrameLayout(activity)
    container.setBackgroundColor(Color.BLACK)
    container.visibility = View.INVISIBLE
    val view = TextureView(activity)
    view.isOpaque = true
    container.addView(
      view,
      FrameLayout.LayoutParams(
        FrameLayout.LayoutParams.MATCH_PARENT,
        FrameLayout.LayoutParams.MATCH_PARENT
      )
    )
    val params = FrameLayout.LayoutParams(1, 1, Gravity.TOP or Gravity.START)
    // 必须垫在 WebView 之下：前端把舞台做成透明的“洞”，控制栏、HUD 都画在
    // WebView 上；放到 WebView 之上会把整场控制栏一起盖掉。
    val root = activity.window.decorView as? ViewGroup
    if (root != null) {
      root.addView(container, 0, params)
    } else {
      activity.addContentView(container, params)
    }
    val holder = VideoHolder(container, view)
    holders[id] = holder
    return holder
  }

  private fun applyBounds(holder: VideoHolder, x: Int, y: Int, width: Int, height: Int) {
    val lp = (holder.container.layoutParams as? FrameLayout.LayoutParams) ?: return
    lp.width = maxOf(1, width)
    lp.height = maxOf(1, height)
    lp.leftMargin = x
    lp.topMargin = y
    lp.gravity = Gravity.TOP or Gravity.START
    holder.container.layoutParams = lp
    Log.i(TAG, "bounds x=$x y=$y w=$width h=$height")
    fitVideo(holder)
  }

  /** 等比缩放到舞台矩形内（黑边由前端背景承担），避免画面被拉伸。 */
  private fun fitVideo(holder: VideoHolder) {
    val vw = holder.view.width.toFloat()
    val vh = holder.view.height.toFloat()
    if (vw <= 0f || vh <= 0f || holder.videoWidth <= 0 || holder.videoHeight <= 0) return
    // TextureView 的 SurfaceTexture 默认按 view 尺寸铺满（画面已被横向拉满），
    // 所以这里要乘上“铺满”的逆比例，才能得到等比居中 + 上下黑边。
    val fitScale = min(vw / holder.videoWidth, vh / holder.videoHeight)
    val sx = (holder.videoWidth * fitScale) / vw
    val sy = (holder.videoHeight * fitScale) / vh
    val matrix = Matrix()
    matrix.setScale(sx, sy, vw / 2f, vh / 2f)
    holder.view.setTransform(matrix)
    Log.i(TAG, "fit view=${vw.toInt()}x${vh.toInt()} video=${holder.videoWidth}x${holder.videoHeight} sx=$sx sy=$sy")
  }

  private fun releaseHolder(id: Int) {
    val holder = holders.remove(id) ?: return
    holder.player?.release()
    holder.player = null
    (holder.container.parent as? ViewGroup)?.removeView(holder.container)
  }

  @Command
  fun play(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(PlayArgs::class.java)
      activity.runOnUiThread {
        try {
          val holder = ensureHolder(args.id)
          holder.path = args.path
          holder.paused = false
          applyBounds(holder, args.x, args.y, args.width, args.height)
          holder.container.visibility = View.VISIBLE

          holder.player?.release()
          val player = ExoPlayer.Builder(activity).build()
          holder.player = player
          player.addListener(object : Player.Listener {
            override fun onVideoSizeChanged(videoSize: VideoSize) {
              holder.videoWidth = videoSize.width
              holder.videoHeight = videoSize.height
              fitVideo(holder)
            }
          })
          player.setVideoTextureView(holder.view)
          player.volume = (volumePct / 100.0).toFloat()
          player.setPlaybackSpeed(holder.speed)
          player.setMediaItem(MediaItem.fromUri(Uri.fromFile(File(args.path))))
          player.prepare()
          player.playWhenReady = true
          activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
          invoke.resolve()
        } catch (e: Exception) {
          invoke.reject(e.message)
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  @Command
  fun setBounds(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(BoundsArgs::class.java)
      activity.runOnUiThread {
        try {
          val holder = holders[args.id]
          if (holder != null) applyBounds(holder, args.x, args.y, args.width, args.height)
          invoke.resolve()
        } catch (e: Exception) {
          invoke.reject(e.message)
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  @Command
  fun pause(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(PauseArgs::class.java)
      activity.runOnUiThread {
        try {
          val holder = holders[args.id]
          holder?.paused = args.paused
          holder?.player?.playWhenReady = !args.paused
          invoke.resolve()
        } catch (e: Exception) {
          invoke.reject(e.message)
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  @Command
  fun seek(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(SeekArgs::class.java)
      activity.runOnUiThread {
        try {
          holders[args.id]?.player?.seekTo((args.seconds * 1000.0).toLong())
          invoke.resolve()
        } catch (e: Exception) {
          invoke.reject(e.message)
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  @Command
  fun getVolume(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(IdArgs::class.java)
      activity.runOnUiThread {
        try {
          val volume = holders[args.id]?.player?.volume
          if (volume != null) volumePct = volume * 100.0
          invoke.resolveObject(mapOf("value" to volumePct))
        } catch (e: Exception) {
          invoke.reject(e.message)
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  @Command
  fun setVolume(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(VolumeArgs::class.java)
      activity.runOnUiThread {
        try {
          volumePct = args.volume.coerceIn(0.0, 100.0)
          holders[args.id]?.player?.volume = (volumePct / 100.0).toFloat()
          invoke.resolveObject(mapOf("value" to volumePct))
        } catch (e: Exception) {
          invoke.reject(e.message)
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  @Command
  fun setSpeed(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(SpeedArgs::class.java)
      activity.runOnUiThread {
        try {
          val speed = args.speed.coerceIn(0.5, 3.0).toFloat()
          val holder = holders[args.id]
          holder?.speed = speed
          holder?.player?.setPlaybackSpeed(speed)
          invoke.resolveObject(mapOf("value" to speed.toDouble()))
        } catch (e: Exception) {
          invoke.reject(e.message)
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  @Command
  fun stop(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(IdArgs::class.java)
      activity.runOnUiThread {
        try {
          holders[args.id]?.player?.stop()
          invoke.resolve()
        } catch (e: Exception) {
          invoke.reject(e.message)
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  @Command
  fun stopAll(invoke: Invoke) {
    try {
      activity.runOnUiThread {
        try {
          holders.keys.toList().forEach { releaseHolder(it) }
          activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
          invoke.resolve()
        } catch (e: Exception) {
          invoke.reject(e.message)
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  @Command
  fun release(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(IdArgs::class.java)
      activity.runOnUiThread {
        try {
          releaseHolder(args.id)
          if (holders.isEmpty()) {
            activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
          }
          invoke.resolve()
        } catch (e: Exception) {
          invoke.reject(e.message)
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  /** 窗口级亮度（0-100）。窗口销毁时系统自动恢复，这里只在内存里记着是否下过手。 */
  @Command
  fun setScreenBrightness(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(BrightnessArgs::class.java)
      activity.runOnUiThread {
        try {
          val pct = args.brightness.coerceIn(0.0, 100.0)
          val lp = activity.window.attributes
          // 0 会直接黑屏，抬高到 1% 作为下限
          lp.screenBrightness = maxOf(0.01f, (pct / 100.0).toFloat())
          activity.window.attributes = lp
          brightnessOverridden = true
          invoke.resolveObject(mapOf("value" to pct))
        } catch (e: Exception) {
          invoke.reject(e.message)
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  @Command
  fun resetScreenBrightness(invoke: Invoke) {
    try {
      activity.runOnUiThread {
        try {
          if (brightnessOverridden) {
            val lp = activity.window.attributes
            lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
            activity.window.attributes = lp
            brightnessOverridden = false
          }
          invoke.resolve()
        } catch (e: Exception) {
          invoke.reject(e.message)
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  @Command
  fun getState(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(IdArgs::class.java)
      activity.runOnUiThread {
        try {
          val holder = holders[args.id]
          val player = holder?.player
          val state = player?.playbackState ?: Player.STATE_IDLE
          val ended = state == Player.STATE_ENDED
          // 缓冲中 playWhenReady 仍为 true，不能算“停了”，否则前端的自动续集
          // 会在每次 seek 引起的短暂缓冲里误触发。
          val playing = player != null && !holder.paused && !ended && player.playWhenReady
          val durationMs = player?.duration ?: C.TIME_UNSET
          val duration = if (durationMs == C.TIME_UNSET || durationMs < 0) 0.0 else durationMs / 1000.0
          val position = (player?.currentPosition?.coerceAtLeast(0L) ?: 0L) / 1000.0
          val speed = player?.playbackParameters?.speed?.toDouble() ?: (holder?.speed?.toDouble() ?: 1.0)
          val codec = player?.currentTracks?.groups
            ?.firstOrNull { it.type == C.TRACK_TYPE_VIDEO && it.length > 0 }
            ?.let { group ->
              val format = group.getTrackFormat(0)
              format.codecs ?: format.sampleMimeType
            }
          invoke.resolveObject(
            VideoStateResult(
              playing = playing,
              paused = holder?.paused == true,
              position = position,
              duration = duration,
              speed = speed,
              path = holder?.path ?: "",
              codec = codec
            )
          )
        } catch (e: Exception) {
          invoke.reject(e.message)
        }
      }
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  /** 抓帧取封面：缺省 10% 位置并 clamp [1s, 120s]，与桌面 mpv 侧同一策略。 */
  @Command
  fun grabFrame(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(GrabFrameArgs::class.java)
      Thread {
        val retriever = MediaMetadataRetriever()
        try {
          retriever.setDataSource(args.path)
          val seek = args.seek ?: run {
            val durationMs = retriever
              .extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
              ?.toLongOrNull() ?: 0L
            ((durationMs / 1000.0) * 0.10).coerceIn(1.0, 120.0)
          }
          val frame: Bitmap? = retriever.getFrameAtTime(
            (seek * 1_000_000).toLong(),
            MediaMetadataRetriever.OPTION_CLOSEST_SYNC
          )
          if (frame == null) {
            invoke.reject("grab frame failed: no frame at $seek")
            return@Thread
          }
          val out = ByteArrayOutputStream()
          frame.compress(Bitmap.CompressFormat.PNG, 100, out)
          frame.recycle()
          val bytes = out.toByteArray()
          // resolveObject 对 IntArray 序列化为 JSON 数字数组，Rust 侧按 Vec<u8> 收
          val numbers = IntArray(bytes.size) { bytes[it].toInt() and 0xFF }
          invoke.resolveObject(numbers)
        } catch (e: Exception) {
          invoke.reject(e.message)
        } finally {
          retriever.release()
        }
      }.start()
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }
}
