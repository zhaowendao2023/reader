// 主界面的库视图装配：扫描收藏夹 → 写回索引 → 从索引行重建「漫画 / 影视 / 分组」三层列表。
//
// 从 Home.vue 抽出：冷路径（空库、索引未初始化、读取失败）与热路径（直接读 SQLite）
// 是同一份视图模型的两种来源，和 hub 卡片、右键菜单、滚动快照混在一个 SFC 里时，
// 改任何一步展开语义都要先在模板噪音里找回它。本模块不碰 DOM，也不管封面与滚动。
import { ref, watch } from "vue";
import { invoke } from "@tauri-apps/api/core";
import { canonKey, libraryVersion } from "../store/browserCache";
import { byName, kindOfRow, nodeShape } from "./libraryView";
import { scanAndSyncFavorite } from "./mediaScan";

/**
 * @param favoriteDirs  getter，收藏夹数组（path / name）
 * @param freezeScroll  切换前冻结滚动快照，返回快照对象
 * @param restoreScroll 数据就绪后恢复滚动位置
 * @param observeCovers 重建列表后重启封面懒加载
 */
export const useHomeLibrary = ({ favoriteDirs, freezeScroll, restoreScroll, observeCovers }) => {
  const comics = ref([]);
  const media = ref([]);
  const mediaGroups = ref([]);
  const scanning = ref(false);

  // 冷路径（空库/索引未初始化/读取失败）：重扫全部收藏夹写回索引，再统一从
  // 索引行重建视图。视图模型只保留 applyLibrary 一份，扫描结果不再单独拼一遍，
  // 避免两条路径的展开语义（收藏根为媒体包时展开子目录 + 直接媒体）各写一遍。
  const scanAll = async () => {
    const dirs = favoriteDirs();
    let rows = null;
    try {
      rows = await invoke("list_items");
    } catch (error) {
      console.error("list_items failed:", error);
    }
    await Promise.all(
      dirs.map((dir) =>
        scanAndSyncFavorite(dir, rows).catch((error) => {
          console.error("scan failed:", dir.path, error);
        })
      )
    );
    // 这里只重建视图，不向上抛：scanAll 也是 load 失败后的兜底路径，
    // 再抛会让兜底本身变成未捕获的 rejection。
    try {
      applyLibrary(await invoke("list_items"));
    } catch (error) {
      console.error("reload library rows failed:", error);
    }
  };

  // Rebuild the in-memory view model (comics / media / mediaGroups) from DB rows.
  const applyLibrary = (rows) => {
    const comicMap = new Map();
    const groups = [];
    const dirs = favoriteDirs();
    const favRows = rows.filter((r) => r.kind === "favorite");
    for (const dir of dirs) {
      const favKey = canonKey(dir.path);
      const favRow = favRows.find((r) => r.pathKey === favKey);
      if (!favRow) continue;
      if (favRow.mediaType) {
        // 收藏根自身直接含媒体（pack）：展开为 子目录 + 直接媒体文件 条目，
        // 与 scanAll 的展开语义一致（聚合内容而非收藏夹本身）
        const items = rows
          .filter(
            (r) =>
              r.parentPath === favKey &&
              (r.kind === "pack" || r.kind === "group" || r.kind === "video" || r.kind === "image")
          )
          .map((r) => {
            if (r.kind === "video" || r.kind === "image") {
              return nodeShape(r, dir.name, r.kind, r.ext || "video");
            }
            const k = kindOfRow(r);
            return nodeShape(r, dir.name, k.kind, k.ext);
          });
        if (!items.length) continue;
        groups.push({ path: dir.path, name: dir.name, items, compact: true });
        continue;
      }
      const items = rows
        .filter((r) => r.parentPath === favKey && (r.kind === "pack" || r.kind === "group"))
        .map((r) => {
          const k = kindOfRow(r);
          return nodeShape(r, dir.name, k.kind, k.ext);
        });
      if (!items.length) continue;
      groups.push({ path: dir.path, name: dir.name, items, compact: false });
    }
    for (const r of rows) {
      if (r.kind !== "comic" || !r.folder) continue;
      comicMap.set(r.pathKey, {
        name: r.name,
        key: r.pathKey,
        path: r.pathKey,
        ext: r.ext || "",
        kind: "comic",
        folder: r.folder,
        dir: r.parentPath || r.pathKey,
      });
    }
    comics.value = Array.from(comicMap.values()).sort(byName);
    mediaGroups.value = groups.sort(byName);
    media.value = groups.flatMap((g) => g.items).sort(byName);
  };

  // Startup: read the library from SQLite. Only scan + sync when the DB is
  // empty or a favorite is not in it yet (e.g. right after adding one).
  const load = async () => {
    // 骨架屏/异步扫描会让 scrollHeight 暂时塌缩；快照必须在切换前冻结，不能事后回读。
    const restorePoint = freezeScroll();
    scanning.value = true;
    try {
      const [rows, meta] = await Promise.all([invoke("list_items"), invoke("library_meta")]);
      // Empty DB, or a DB that only has the legacy import (never scanned yet):
      // do a full scan + sync. Otherwise restore straight from SQLite.
      if (!rows.length || !meta.synced) {
        await scanAll();
      } else {
        applyLibrary(rows);
        const favRows = rows.filter((r) => r.kind === "favorite");
        const stale = favoriteDirs().filter((d) => {
          const row = favRows.find((r) => r.pathKey === canonKey(d.path));
          // 收藏夹行不存在，或从未被扫描过（created_at == updated_at，比如刚
          // add_favorite 只建了行、还没扫内容）→ 需要补扫。
          return !row || row.updatedAt === row.createdAt;
        });
        if (stale.length) {
          // 只补扫新增的收藏夹，不要全库重扫：其余收藏夹 mtime 未变时
          // scanFavoriteTree 直接走 DB 快路径，不做深层 readDir。
          for (const dir of stale) {
            try {
              await scanAndSyncFavorite(dir);
            } catch (error) {
              console.error("scan failed:", dir.path, error);
            }
          }
          const freshRows = await invoke("list_items");
          applyLibrary(freshRows);
        }
      }
    } catch (error) {
      console.error("load library failed:", error);
      await scanAll();
    } finally {
      scanning.value = false;
    }
    observeCovers();
    await restoreScroll(restorePoint);
  };

  watch(
    () => favoriteDirs().map((d) => d.path).join("\u0000"),
    () => load(),
    { immediate: true }
  );

  let lastLibraryVersion = libraryVersion.value;
  watch(
    () => libraryVersion.value,
    (v) => {
      if (v === lastLibraryVersion) return;
      lastLibraryVersion = v;
      load();
    }
  );

  return { comics, media, mediaGroups, scanning };
};
