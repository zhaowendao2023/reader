package com.tauri_app.reader

import android.app.Activity
import android.graphics.Color
import android.os.Build
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

@InvokeArg
class SetImmersiveArgs {
  var immersive: Boolean = false
  var isDark: Boolean = true
}

/**
 * 系统栏桥接：把系统栏固定为透明并 edge-to-edge，只切换显隐与图标明暗。
 *
 * 显隐状态在本插件内保存，`getInsets` 据此返回 0——沉浸态下 WindowInsets 仍会
 * 报出稳定值，直接透传会让前端以为系统栏还占着位置。
 */
@TauriPlugin
class SystemUiPlugin(private var activity: Activity) : Plugin(activity) {
  private var immersive = false
  private var dark = true

  @Command
  fun setImmersive(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(SetImmersiveArgs::class.java)
      activity.runOnUiThread {
        try {
          immersive = args.immersive
          dark = args.isDark
          val window = activity.window
          WindowCompat.setDecorFitsSystemWindows(window, false)
          @Suppress("DEPRECATION")
          window.statusBarColor = Color.TRANSPARENT
          @Suppress("DEPRECATION")
          window.navigationBarColor = Color.TRANSPARENT
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.isNavigationBarContrastEnforced = false
          }
          val controller = WindowCompat.getInsetsController(window, window.decorView)
          controller.isAppearanceLightStatusBars = !dark
          controller.isAppearanceLightNavigationBars = !dark
          if (immersive) {
            controller.systemBarsBehavior =
              WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
          } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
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
  fun getInsets(invoke: Invoke) {
    activity.runOnUiThread {
      try {
        val density = activity.resources.displayMetrics.density.toDouble()
        var top = 0.0
        var bottom = 0.0
        if (!immersive && density > 0) {
          val insets = ViewCompat.getRootWindowInsets(activity.window.decorView)
          if (insets != null) {
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            top = bars.top / density
            bottom = bars.bottom / density
          }
        }
        invoke.resolveObject(mapOf("top" to top, "bottom" to bottom))
      } catch (e: Exception) {
        invoke.reject(e.message)
      }
    }
  }
}
