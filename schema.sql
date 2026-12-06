-- Cinema Plus | سينما بلس — Cloudflare D1 Schema
CREATE TABLE IF NOT EXISTS catalog (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'movie',
  genre TEXT NOT NULL DEFAULT 'أكشن',
  year TEXT NOT NULL DEFAULT '2026',
  quality TEXT NOT NULL DEFAULT '4K UHD',
  rating TEXT NOT NULL DEFAULT '9.0',
  duration TEXT NOT NULL DEFAULT 'فيلم كامل',
  synopsis TEXT NOT NULL DEFAULT '',
  poster TEXT NOT NULL DEFAULT '',
  backdrop TEXT NOT NULL DEFAULT '',
  video_url TEXT NOT NULL,
  file_size INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_catalog_created_at ON catalog (created_at DESC);

CREATE TABLE IF NOT EXISTS dev_auth (
  id TEXT PRIMARY KEY,
  token_secret TEXT NOT NULL,
  pin_hash TEXT,
  pin_salt TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS media_images (
  id TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  data_base64 TEXT NOT NULL,
  created_at TEXT NOT NULL
);
