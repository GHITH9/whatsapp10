export type StorageProvider = 'r2' | 'b2' | 's3' | 'external' | 'local';
export type HotlinkMode = 'off' | 'referer_or_token' | 'strict_token';

export interface VideoItem {
  id: string;
  title: string;
  originalFilename: string;
  storageKey: string;
  storageProvider: StorageProvider;
  mimeType: string;
  fileSize: number;
  durationSeconds: number;
  resolution: string;
  thumbnailUrl: string;
  hlsManifestUrl: string;
  externalUrl?: string;
  views: number;
  bandwidthBytes: number;
  status: 'uploading' | 'ready' | 'failed';
  createdAt: string;
  updatedAt: string;
  watchUrl: string;
  embedUrl: string;
  portableEmbedUrl: string;
  portableToken: string;
  directStreamUrl: string;
  directDownloadUrl: string;
  signedStreamPath: string;
  embedHtml: string;
  bbCode: string;
  tokenExpiresAt: number;
}

export interface StorageStatus {
  s3Configured: boolean;
  provider: StorageProvider;
  bucket: string;
  publicUrlConfigured: boolean;
  maxUploadBytes: number;
  stats: {
    totalVideos: number;
    totalSizeBytes: number;
    totalViews: number;
    totalBandwidthBytes: number;
  };
}

export interface SecuritySettings {
  hotlinkMode: HotlinkMode;
  tokenTtlSeconds: number;
  allowedDomains: string[];
  updatedAt: string;
}

export interface AuthStatus {
  requiresLogin: boolean;
  isClaimed: boolean;
  managedByEnv: boolean;
  authenticated: boolean;
}

export interface R2SettingsStatus {
  configured: boolean;
  provider: StorageProvider;
  accountId: string;
  endpoint: string;
  bucketName: string;
  publicUrl: string;
  hasAccessKey: boolean;
  hasSecretKey: boolean;
  maskedAccessKey: string;
  managedByEnv: boolean;
}

