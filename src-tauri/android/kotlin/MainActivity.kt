package com.tauri_app.reader

import android.os.Bundle
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  private var webView: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // 实体返回键与 Android 13+ 预测性返回都走这里：模板自带的 WryActivity 只看
    // WebView.canGoBack()，而本项目是 hash 路由 SPA，历史不可靠，会直接退出应用。
    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() = dispatchBack()
      }
    )
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
  }

  /** 回退判定交给前端路由栈；只有前端明确返回 "exit"（已在主界面）才真正退出。 */
  private fun dispatchBack() {
    val view = webView
    if (view == null) {
      finish()
      return
    }
    view.evaluateJavascript("window.__handleAndroidBack && window.__handleAndroidBack()") { result ->
      if (result != null && result.contains("exit")) finish()
    }
  }
}
