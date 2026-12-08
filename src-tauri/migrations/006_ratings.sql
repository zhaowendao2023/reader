-- v6: 漫画评分。一条作品一行，score 是半星粒度的整数（1 = 半颗，10 = 五颗），
-- 不存浮点：过滤要按 "≥ N 星" 做精确比较，REAL 落库后比较容易在边界上抖。
-- 行挂在 items.id 上，重扫 upsert 不会换主键，所以评分和标签一样能扛住重新索引。
-- 0 表示未评分，由调用方转成删除行，库里不存 0。

CREATE TABLE IF NOT EXISTS ratings (
    item_id    TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
    score      INTEGER NOT NULL CHECK (score BETWEEN 1 AND 10),
    updated_at INTEGER NOT NULL
);
