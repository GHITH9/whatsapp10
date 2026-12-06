-- StreamVault PostgreSQL Schema
-- Tracks hosted videos, multipart uploads, view telemetry, and anti-hotlink rules.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS videos (
  id VARCHAR(16) PRIMARY KEY, -- Short URL-safe ID (e.g., xYz9aB2k)
  title VARCHAR(255) NOT NULL,
  original_filename VARCHAR(255) NOT NULL,
  storage_key TEXT NOT NULL,
  storage_provider VARCHAR(16) NOT NULL DEFAULT 'r2', -- 'r2' | 's3' | 'b2' | 'local'
  mime_type VARCHAR(64) NOT NULL DEFAULT 'video/mp4',
  file_size BIGINT NOT NULL DEFAULT 0,
  duration_seconds INTEGER NOT NULL DEFAULT 0,
  resolution VARCHAR(32) NOT NULL DEFAULT '1080p',
  thumbnail_url TEXT DEFAULT '',
  hls_manifest_url TEXT DEFAULT '',
  views BIGINT NOT NULL DEFAULT 0,
  bandwidth_bytes BIGINT NOT NULL DEFAULT 0,
  status VARCHAR(24) NOT NULL DEFAULT 'ready', -- 'uploading' | 'ready' | 'failed'
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_videos_created_at ON videos (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_videos_views ON videos (views DESC);
CREATE INDEX IF NOT EXISTS idx_videos_status ON videos (status);

CREATE TABLE IF NOT EXISTS upload_sessions (
  upload_id VARCHAR(128) PRIMARY KEY,
  video_id VARCHAR(16) NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL,
  s3_upload_id TEXT,
  total_size BIGINT NOT NULL,
  part_size INTEGER NOT NULL,
  total_parts INTEGER NOT NULL,
  completed_parts JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours')
);

CREATE TABLE IF NOT EXISTS security_settings (
  id SMALLINT PRIMARY KEY DEFAULT 1,
  hotlink_mode VARCHAR(32) NOT NULL DEFAULT 'referer_or_token', -- 'off' | 'referer_or_token' | 'strict_token'
  token_ttl_seconds INTEGER NOT NULL DEFAULT 3600,
  allowed_domains JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT single_row CHECK (id = 1)
);

CREATE TABLE IF NOT EXISTS video_view_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id VARCHAR(16) NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  referer_host VARCHAR(255) DEFAULT '',
  bytes_served BIGINT NOT NULL DEFAULT 0,
  viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_view_events_video_id ON video_view_events (video_id, viewed_at DESC);
