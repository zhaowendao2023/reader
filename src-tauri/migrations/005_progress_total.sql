-- v5: 阅读总页数，供封面进度条判断比例与是否读完。
ALTER TABLE progress ADD COLUMN total INTEGER;
