import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { getR2Config } from './store.ts';

export type StorageProvider = 'r2' | 'b2' | 's3' | 'external' | 'local';

function getEnvConfig() {
  const saved = getR2Config();
  const savedEndpoint =
    saved?.endpoint ||
    (saved?.accountId ? `https://${saved.accountId}.r2.cloudflarestorage.com` : '');
  const endpoint = (savedEndpoint || process.env.S3_ENDPOINT || '').trim();
  const region = (saved?.endpoint || saved?.accountId ? 'auto' : process.env.S3_REGION || 'auto').trim();
  const bucket = (saved?.bucketName || process.env.S3_BUCKET || '').trim();
  const accessKeyId = (saved?.accessKeyId || process.env.S3_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (saved?.secretAccessKey || process.env.S3_SECRET_ACCESS_KEY || '').trim();
  const publicUrl = (saved?.publicUrl || process.env.S3_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return { endpoint, region, bucket, accessKeyId, secretAccessKey, publicUrl };
}

export function isS3Configured(): boolean {
  const cfg = getEnvConfig();
  return Boolean(cfg.bucket && cfg.accessKeyId && cfg.secretAccessKey && (cfg.endpoint || cfg.region));
}

export function getStorageProviderName(): StorageProvider {
  if (!isS3Configured()) return 'local';
  const ep = getEnvConfig().endpoint.toLowerCase();
  if (ep.includes('r2.cloudflarestorage.com')) return 'r2';
  if (ep.includes('backblazeb2.com')) return 'b2';
  return 's3';
}

export function getS3PublicBaseUrl(): string {
  return getEnvConfig().publicUrl;
}

export function getConfiguredBucketName(): string {
  return getEnvConfig().bucket;
}

let cachedClient: S3Client | null = null;
let cachedKey = '';

export function resetS3ClientCache() {
  cachedClient = null;
  cachedKey = '';
}

function getS3Client(): S3Client {
  const cfg = getEnvConfig();
  const cacheKey = `${cfg.endpoint}|${cfg.region}|${cfg.bucket}|${cfg.accessKeyId}|${cfg.secretAccessKey.length}`;
  if (cachedClient && cachedKey === cacheKey) {
    return cachedClient;
  }
  cachedClient = new S3Client({
    region: cfg.region || 'auto',
    ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
    // Required for Cloudflare R2 & S3-compatible providers so presigned URLs do not
    // inject unsupported x-amz-checksum-* query params that trigger 401/403 SignatureDoesNotMatch
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    forcePathStyle: Boolean(cfg.endpoint),
  });
  cachedKey = cacheKey;
  return cachedClient;
}

export async function createPresignedPutUrl(
  storageKey: string,
  _contentType: string,
  expiresInSeconds = 3600
): Promise<string> {
  const cfg = getEnvConfig();
  const client = getS3Client();
  const command = new PutObjectCommand({
    Bucket: cfg.bucket,
    Key: storageKey,
  });
  return getSignedUrl(client, command, { expiresIn: expiresInSeconds });
}

export async function createMultipartUpload(
  storageKey: string,
  contentType: string
): Promise<string> {
  const cfg = getEnvConfig();
  const client = getS3Client();
  const response = await client.send(
    new CreateMultipartUploadCommand({
      Bucket: cfg.bucket,
      Key: storageKey,
      ContentType: contentType || 'video/mp4',
    })
  );
  if (!response.UploadId) {
    throw new Error('Failed to obtain S3/R2 multipart UploadId');
  }
  return response.UploadId;
}

export async function createPresignedPartUrls(
  storageKey: string,
  uploadId: string,
  partNumbers: number[],
  expiresInSeconds = 3600
): Promise<Array<{ partNumber: number; url: string }>> {
  const cfg = getEnvConfig();
  const client = getS3Client();
  return Promise.all(
    partNumbers.map(async (partNumber) => {
      const command = new UploadPartCommand({
        Bucket: cfg.bucket,
        Key: storageKey,
        UploadId: uploadId,
        PartNumber: partNumber,
      });
      const url = await getSignedUrl(client, command, { expiresIn: expiresInSeconds });
      return { partNumber, url };
    })
  );
}

export async function completeMultipartUpload(
  storageKey: string,
  uploadId: string,
  parts: Array<{ PartNumber: number; ETag: string }>
): Promise<void> {
  const cfg = getEnvConfig();
  const client = getS3Client();
  const sortedParts = [...parts].sort((a, b) => a.PartNumber - b.PartNumber);
  await client.send(
    new CompleteMultipartUploadCommand({
      Bucket: cfg.bucket,
      Key: storageKey,
      UploadId: uploadId,
      MultipartUpload: {
        Parts: sortedParts,
      },
    })
  );
}

export async function abortMultipartUpload(storageKey: string, uploadId: string): Promise<void> {
  const cfg = getEnvConfig();
  const client = getS3Client();
  await client.send(
    new AbortMultipartUploadCommand({
      Bucket: cfg.bucket,
      Key: storageKey,
      UploadId: uploadId,
    })
  );
}

export async function createPresignedGetUrl(
  storageKey: string,
  expiresInSeconds = 120
): Promise<string> {
  const cfg = getEnvConfig();
  const client = getS3Client();
  const command = new GetObjectCommand({
    Bucket: cfg.bucket,
    Key: storageKey,
  });
  return getSignedUrl(client, command, { expiresIn: expiresInSeconds });
}

export async function deleteS3Object(storageKey: string): Promise<void> {
  if (!isS3Configured() || !storageKey) return;
  const cfg = getEnvConfig();
  const client = getS3Client();
  await client.send(
    new DeleteObjectCommand({
      Bucket: cfg.bucket,
      Key: storageKey,
    })
  );
}
