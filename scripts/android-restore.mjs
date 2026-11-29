#!/usr/bin/env node
// 把版本库内的 Android 原生层片段合入 `src-tauri/gen/android`。
//
// 背景：`src-tauri/gen/` 被 `.gitignore` 忽略，`tauri android init` 生成的
// 是原版 Tauri 工程，没有我们的 Kotlin 插件、清单权限和 ExoPlayer 依赖。
// 这些片段的唯一真源在 `src-tauri/android/`，这个脚本负责把它们落回生成目录。
//
// 用法：`pnpm tauri android init` 之后执行 `pnpm android:restore`。
// 幂等：已经就位的部分不重复写入，只报告实际改动。
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcKotlin = join(root, "src-tauri/android/kotlin");
const androidRoot = join(root, "src-tauri/gen/android");
const pkgDir = join(androidRoot, "app/src/main/java/com/tauri_app/reader");
const gradlePath = join(androidRoot, "app/build.gradle.kts");
const manifestPath = join(androidRoot, "app/src/main/AndroidManifest.xml");

const GRADLE_DEPS = [
  'implementation("androidx.core:core-ktx:1.13.1")',
  'implementation("androidx.media3:media3-exoplayer:1.5.1")',
];

// 全文件访问：收藏根是真实路径，Rust 直接 std::fs 读取，缺权限就扫不到文件。
const MANIFEST_PERMS = [
  {
    key: "MANAGE_EXTERNAL_STORAGE",
    text: '    <uses-permission android:name="android.permission.MANAGE_EXTERNAL_STORAGE" />',
  },
  {
    key: "READ_EXTERNAL_STORAGE",
    text: '    <uses-permission\n        android:name="android.permission.READ_EXTERNAL_STORAGE"\n        android:maxSdkVersion="32" />',
  },
  {
    key: "WRITE_EXTERNAL_STORAGE",
    text: '    <uses-permission\n        android:name="android.permission.WRITE_EXTERNAL_STORAGE"\n        android:maxSdkVersion="29" />',
  },
];

if (!existsSync(androidRoot)) {
  console.error("找不到 src-tauri/gen/android：先执行 `pnpm tauri android init`。");
  process.exit(1);
}

const changes = [];
// 生成目录里的文件可能是 CRLF，插入内容跟着用同一种换行，避免混排
const eolOf = (text) => (text.includes("\r\n") ? "\r\n" : "\n");
const indent = (text, eol) => text.replace(/\n/g, eol);

// 1) Kotlin 插件源码
mkdirSync(pkgDir, { recursive: true });
const plugins = readdirSync(srcKotlin).filter((f) => f.endsWith(".kt")).sort();
const copied = plugins.filter((file) => {
  const target = join(pkgDir, file);
  if (existsSync(target) && readFileSync(target, "utf8") === readFileSync(join(srcKotlin, file), "utf8")) {
    return false;
  }
  copyFileSync(join(srcKotlin, file), target);
  return true;
});
if (copied.length) changes.push(`插件源码：${copied.join(", ")}`);

// 2) Gradle 依赖
let gradle = readFileSync(gradlePath, "utf8");
const missingDeps = GRADLE_DEPS.filter((line) => !gradle.includes(line));
if (missingDeps.length) {
  const start = gradle.indexOf("dependencies {");
  if (start < 0) throw new Error("app/build.gradle.kts 里找不到 dependencies 块");
  const eol = eolOf(gradle);
  const insertAt = gradle.indexOf("\n", start) + 1;
  gradle =
    gradle.slice(0, insertAt) +
    missingDeps.map((line) => `    ${line}${eol}`).join("") +
    gradle.slice(insertAt);
  writeFileSync(gradlePath, gradle);
  changes.push(`Gradle 依赖：${missingDeps.length} 条`);
}

// 3) 清单权限
let manifest = readFileSync(manifestPath, "utf8");
const missingPerms = MANIFEST_PERMS.filter((p) => !manifest.includes(`android.permission.${p.key}"`));
if (missingPerms.length) {
  const anchor = manifest.indexOf("android.permission.INTERNET");
  const lineEnd = anchor < 0 ? -1 : manifest.indexOf("\n", anchor);
  if (lineEnd < 0) throw new Error("AndroidManifest.xml 里找不到 INTERNET 权限行");
  const eol = eolOf(manifest);
  manifest =
    manifest.slice(0, lineEnd + 1) +
    missingPerms.map((p) => `${indent(p.text, eol)}${eol}`).join("") +
    manifest.slice(lineEnd + 1);
}
// API 29 需要 requestLegacyExternalStorage 才能按路径直接读共享存储；
// enableOnBackInvokedCallback 让 Android 13+ 的预测性返回手势也进 onBackPressedDispatcher。
const APPLICATION_ATTRS = [
  { key: "requestLegacyExternalStorage", value: '"true"' },
  { key: "enableOnBackInvokedCallback", value: '"true"' },
];
const missingAttrs = APPLICATION_ATTRS.filter((a) => !manifest.includes(`${a.key}=`));
if (missingAttrs.length) {
  const eol = eolOf(manifest);
  // 每条属性自带“换行 + 8 空格”尾巴，替换锚点后不会打乱下一行的缩进
  const block = missingAttrs.map((a) => `android:${a.key}=${a.value}${eol}        `).join("");
  manifest = manifest.replace(
    'android:usesCleartextTraffic="${usesCleartextTraffic}"',
    `${block}android:usesCleartextTraffic="\${usesCleartextTraffic}"`
  );
}
writeFileSync(manifestPath, manifest);
if (missingPerms.length) changes.push(`清单权限：${missingPerms.map((p) => p.key).join(", ")}`);
if (missingAttrs.length) changes.push(`清单属性：${missingAttrs.map((a) => a.key).join(", ")}`);

console.log(changes.length ? `已恢复：\n- ${changes.join("\n- ")}` : "已是恢复后的状态，无需改动。");
