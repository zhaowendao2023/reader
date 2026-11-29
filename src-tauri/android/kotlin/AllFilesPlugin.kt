package com.tauri_app.reader

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.Settings
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.Plugin

/**
 * “所有文件访问权限”（MANAGE_EXTERNAL_STORAGE）桥接。
 *
 * 收藏根是真实路径 `/storage/emulated/0/...`，Rust 侧直接 std::fs 读取，
 * 因此必须先拿到该权限，否则扫描与文件浏览全部读不到内容。
 */
@TauriPlugin
class AllFilesPlugin(private var activity: Activity) : Plugin(activity) {

  private fun hasAccess(): Boolean =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) Environment.isExternalStorageManager() else true

  @Command
  fun checkAllFilesAccess(invoke: Invoke) {
    try {
      invoke.resolveObject(mapOf("value" to hasAccess()))
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  @Command
  fun openAllFilesAccessSettings(invoke: Invoke) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val appIntent = Intent(
          Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
          Uri.parse("package:${activity.packageName}")
        )
        try {
          activity.startActivity(appIntent)
        } catch (e: Exception) {
          // 部分定制 ROM 没有应用级页面，退回列表页
          activity.startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
        }
      }
      invoke.resolve()
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }

  @Command
  fun getPrimaryStoragePath(invoke: Invoke) {
    try {
      @Suppress("DEPRECATION")
      val path = Environment.getExternalStorageDirectory().absolutePath
      invoke.resolveObject(mapOf("value" to path))
    } catch (e: Exception) {
      invoke.reject(e.message)
    }
  }
}
