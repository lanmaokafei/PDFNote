-- 手写本页数：0.80 之前页数只由前端推导，无法持久化删页 / 插页。
ALTER TABLE notebooks ADD COLUMN page_count INTEGER NOT NULL DEFAULT 4;

UPDATE notebooks
SET page_count = MAX(
  4,
  COALESCE((SELECT MAX(page) FROM notebook_inks WHERE notebook_id = notebooks.id), 0)
);
