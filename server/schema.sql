-- ランキング (引退した馬の成績)
CREATE TABLE IF NOT EXISTS scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  jockey TEXT NOT NULL,
  horse TEXT NOT NULL,
  races INTEGER NOT NULL,
  wins INTEGER NOT NULL,
  money INTEGER NOT NULL,
  triple INTEGER NOT NULL DEFAULT 0,
  gi TEXT NOT NULL DEFAULT '[]',
  ip_hash TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS scores_money ON scores (money DESC);
CREATE INDEX IF NOT EXISTS scores_ip ON scores (ip_hash, created_at);
