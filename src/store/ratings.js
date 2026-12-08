import { invoke } from "@tauri-apps/api/core";

// 评分状态：全量 pathKey -> 档位整数（1..10，见 utils/rating 的刻度说明）。
//
// 和进度一样一次拉全量放内存：几千条评分只有几十 KB，比分页/增量省事得多，
// 而过滤要按分数做客户端比较，本地全量正好。写入先改本地再落库，失败回滚，
// 让右键点下去的反馈不等 IPC。
export const useRatings = defineStore("ratings", {
  state: () => ({
    scores: {}, // pathKey -> 1..10
    loaded: false,
  }),
  actions: {
    async load() {
      try {
        const rows = await invoke("list_ratings");
        const map = {};
        for (const r of rows || []) {
          if (r?.pathKey && typeof r.score === "number" && r.score > 0) {
            map[r.pathKey] = r.score;
          }
        }
        this.scores = map;
      } catch (error) {
        console.error("RATINGS-LIST-FAIL", error);
        this.scores = {};
      } finally {
        this.loaded = true;
      }
    },
    /** 条目当前档位；未评分返回 0。 */
    scoreOf(key) {
      if (!key) return 0;
      return this.scores[key] || 0;
    },
    /** 星值（可能是 x.5），供菜单文案与过滤器使用。 */
    starsOf(key) {
      return this.scoreOf(key) / 2;
    },
    /**
     * 写入评分。score = 0 表示清除。
     *
     * 乐观更新：先改内存让菜单/过滤立刻反映，IPC 失败再回滚到旧值——
     * 失败静默会把界面留在错误状态，所以用 throw 让调用方决定怎么提示。
     */
    async setScore(key, score) {
      if (!key) return;
      const prev = this.scores[key] || 0;
      const next = Number(score) || 0;
      if (next === prev) return;

      if (next > 0) this.scores = { ...this.scores, [key]: next };
      else {
        const rest = { ...this.scores };
        delete rest[key];
        this.scores = rest;
      }

      try {
        await invoke("set_rating", { pathKey: key, score: next });
      } catch (error) {
        console.error("RATINGS-SET-FAIL", error);
        // 回滚到写入前：不留一个界面有星、库里没星的条目
        if (prev > 0) this.scores = { ...this.scores, [key]: prev };
        else {
          const rest = { ...this.scores };
          delete rest[key];
          this.scores = rest;
        }
        throw error;
      }
    },
  },
});
