import React, { useCallback, useRef, useState } from 'react';
import {
  Cloud,
  FileVideo,
  FolderOpen,
  Globe,
  HardDrive,
  Link2,
  Settings,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  X,
} from 'lucide-react';
import {
  apiRequest,
  extractRemoteVideoMeta,
  extractVideoMetaAndThumbnail,
  formatBytes,
  formatDuration,
  formatEta,
  formatSpeed,
  normalizeVideoUrls,
  sanitizeCleanFilenamePreview,
  sanitizeVideoUrl,
  uploadBinaryWithProgress,
} from '../lib/api';
import type { StorageStatus, VideoItem } from '../types';
import LulustreamShareCard from './LulustreamShareCard';

interface VideoUploaderProps {
  storageStatus: StorageStatus | null;
  onOpenSettings: () => void;
  onUploadComplete: (video: VideoItem) => void;
  onOpenWatch: (videoId: string) => void;
}

interface PresignResponse {
  mode: 's3-single' | 's3-multipart' | 'local-chunked';
  provider: string;
  shortId: string;
  storageKey: string;
  mimeType: string;
  presignedUrl?: string;
  uploadId?: string;
  partSize?: number;
  totalParts?: number;
  parts?: Array<{ partNumber: number; url: string }>;
}

type UploadMode = 'file' | 'url';

const SAMPLE_VIDEO_TITLE = 'Big Buck Bunny — فيديو تجريبي مباشر (1080p MP4)';
const SAMPLE_VIDEO_URL =
  'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4';

export default function VideoUploader({
  storageStatus,
  onOpenSettings,
  onUploadComplete,
  onOpenWatch,
}: VideoUploaderProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [uploadMode, setUploadMode] = useState<UploadMode>('file');
  const [dragActive, setDragActive] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [hlsManifestUrl, setHlsManifestUrl] = useState('');
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [resolution, setResolution] = useState('1080p');
  const [thumbnailBlob, setThumbnailBlob] = useState<Blob | null>(null);
  const [thumbnailPreview, setThumbnailPreview] = useState('');

  // Direct URL import state
  const [importTitle, setImportTitle] = useState('');
  const [importUrl, setImportUrl] = useState('');
  const [importResolution, setImportResolution] = useState('1080p');
  const [importDuration, setImportDuration] = useState(0);
  const [importFileSize, setImportFileSize] = useState(0);
  const [importThumbDataUrl, setImportThumbDataUrl] = useState('');
  const [extractingRemote, setExtractingRemote] = useState(false);
  const [importing, setImporting] = useState(false);
  const lastProbedUrlRef = useRef('');

  const [uploading, setUploading] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [uploadedBytes, setUploadedBytes] = useState(0);
  const [uploadSpeed, setUploadSpeed] = useState(0);
  const [etaSeconds, setEtaSeconds] = useState(0);
  const [phaseLabel, setPhaseLabel] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [completedVideo, setCompletedVideo] = useState<VideoItem | null>(null);

  const handleSelectFile = useCallback(
    async (file: File) => {
      setErrorMsg('');
      setCompletedVideo(null);

      const isVideoMime = file.type.startsWith('video/');
      const isVideoExt = /\.(mp4|mkv|webm|mov|m4v|avi|ts|flv|wmv|3gp|ogv)$/i.test(file.name);
      if (!isVideoMime && !isVideoExt) {
        setErrorMsg('يرجى اختيار ملف فيديو صالح (MP4, MKV, WebM, MOV).');
        return;
      }

      const maxBytes = storageStatus?.maxUploadBytes || 50 * 1024 * 1024 * 1024;
      if (file.size > maxBytes) {
        setErrorMsg(`حجم الملف يتجاوز الحد الأقصى المسموح به (${formatBytes(maxBytes)}).`);
        return;
      }

      const baseTitle = file.name
        .replace(/\.[^/.]+$/, '')
        .replace(/[\[\]]/g, '')
        .replace(/[_-]+/g, ' ')
        .trim();
      setSelectedFile(file);
      setTitle(baseTitle || 'فيديو جديد');

      const meta = await extractVideoMetaAndThumbnail(file);
      setDurationSeconds(meta.durationSeconds);
      setResolution(meta.resolution);
      setThumbnailBlob(meta.thumbnailBlob);
      setThumbnailPreview(meta.previewDataUrl);
    },
    [storageStatus]
  );

  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleSelectFile(file);
  };

  const cancelUpload = () => {
    abortRef.current?.abort();
  };

  const startUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || uploading) return;

    const controller = new AbortController();
    abortRef.current = controller;

    setUploading(true);
    setErrorMsg('');
    setProgressPct(0);
    setUploadedBytes(0);
    setUploadSpeed(0);
    setEtaSeconds(0);
    setPhaseLabel('جاري طلب روابط الرفع الموقّعة (Presigned URLs)...');

    let activePresign: PresignResponse | null = null;

    try {
      const presignRes = await apiRequest<PresignResponse>('/api/upload/presign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: selectedFile.name,
          fileSize: selectedFile.size,
          mimeType: selectedFile.type || 'video/mp4',
        }),
        signal: controller.signal,
      });

      if (!presignRes.ok || !presignRes.data) {
        throw new Error(presignRes.error || 'تعذر تهيئة جلسة الرفع');
      }

      const session = presignRes.data;
      activePresign = session;

      const startTime = Date.now();
      const totalBytes = selectedFile.size;
      const chunkLoadedMap = new Map<number, number>();

      const updateTelemetry = (chunkIdx: number, loadedInChunk: number) => {
        chunkLoadedMap.set(chunkIdx, loadedInChunk);
        let totalLoaded = 0;
        chunkLoadedMap.forEach((v) => {
          totalLoaded += v;
        });
        const clamped = Math.min(totalBytes, totalLoaded);
        const elapsedSec = Math.max(0.25, (Date.now() - startTime) / 1000);
        const speed = clamped / elapsedSec;
        const remainingBytes = Math.max(0, totalBytes - clamped);
        const eta = speed > 0 ? remainingBytes / speed : 0;

        setUploadedBytes(clamped);
        setUploadSpeed(speed);
        setEtaSeconds(eta);
        setProgressPct(Math.min(98, Math.max(1, Math.round((clamped / totalBytes) * 98))));
      };

      let completedParts: Array<{ PartNumber: number; ETag: string }> = [];

      if (session.mode === 's3-single' && session.presignedUrl) {
        setPhaseLabel(`جاري الرفع المباشر إلى ${session.provider.toUpperCase()}...`);
        await uploadBinaryWithProgress(
          session.presignedUrl,
          'PUT',
          selectedFile,
          {},
          (loaded) => updateTelemetry(0, loaded),
          controller.signal,
          { includeAuth: false }
        );
      } else if (session.mode === 's3-multipart' && session.uploadId && session.partSize && session.totalParts) {
        setPhaseLabel(`جاري الرفع المجزأ (${session.totalParts} جزء) مباشرة إلى ${session.provider.toUpperCase()}...`);
        const partUrlMap = new Map<number, string>();
        (session.parts || []).forEach((p) => partUrlMap.set(p.partNumber, p.url));

        const totalParts = session.totalParts;
        const partSize = session.partSize;
        let nextPart = 1;
        const results: Array<{ PartNumber: number; ETag: string }> = [];

        const fetchMissingUrls = async (fromPart: number) => {
          const needed: number[] = [];
          for (let p = fromPart; p <= Math.min(totalParts, fromPart + 19); p++) {
            if (!partUrlMap.has(p)) needed.push(p);
          }
          if (needed.length > 0) {
            const batchRes = await apiRequest<{ parts: Array<{ partNumber: number; url: string }> }>(
              '/api/upload/presign-parts',
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  storageKey: session.storageKey,
                  uploadId: session.uploadId,
                  partNumbers: needed,
                }),
                signal: controller.signal,
              }
            );
            if (!batchRes.ok || !batchRes.data?.parts) {
              throw new Error(batchRes.error || 'فشل توقيع أجزاء الرفع');
            }
            batchRes.data.parts.forEach((p) => partUrlMap.set(p.partNumber, p.url));
          }
        };

        const runWorker = async () => {
          while (nextPart <= totalParts) {
            const partNum = nextPart++;
            if (!partUrlMap.has(partNum)) {
              await fetchMissingUrls(partNum);
            }
            const signedUrl = partUrlMap.get(partNum);
            if (!signedUrl) throw new Error(`رابط الجزء رقم ${partNum} مفقود`);

            const start = (partNum - 1) * partSize;
            const end = Math.min(totalBytes, start + partSize);
            const slice = selectedFile.slice(start, end);

            let lastErr: Error | null = null;
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                const res = await uploadBinaryWithProgress(
                  signedUrl,
                  'PUT',
                  slice,
                  {},
                  (loaded) => updateTelemetry(partNum, loaded),
                  controller.signal,
                  { includeAuth: false }
                );
                if (!res.etag) {
                  throw new Error('لم يتم إرجاع ETag من حاوية R2 (تأكد من إضافة ETag في ExposeHeaders)');
                }
                results.push({ PartNumber: partNum, ETag: res.etag });
                lastErr = null;
                break;
              } catch (err) {
                lastErr = err instanceof Error ? err : new Error('فشل رفع الجزء');
                if (controller.signal.aborted) throw lastErr;
                await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
              }
            }
            if (lastErr) throw lastErr;
          }
        };

        const concurrency = Math.min(4, totalParts);
        await Promise.all(Array.from({ length: concurrency }, () => runWorker()));
        completedParts = results;
      } else if (session.mode === 'local-chunked' && session.uploadId && session.partSize && session.totalParts) {
        setPhaseLabel(`جاري رفع ${session.totalParts} أجزاء إلى الخادم...`);
        const totalChunks = session.totalParts;
        const chunkSize = session.partSize;
        let nextChunk = 0;

        const runLocalWorker = async () => {
          while (nextChunk < totalChunks) {
            const idx = nextChunk++;
            const start = idx * chunkSize;
            const end = Math.min(totalBytes, start + chunkSize);
            const slice = selectedFile.slice(start, end);

            let lastErr: Error | null = null;
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                await uploadBinaryWithProgress(
                  '/api/upload/chunk',
                  'POST',
                  slice,
                  {
                    'x-upload-id': session.uploadId!,
                    'x-chunk-index': String(idx),
                  },
                  (loaded) => updateTelemetry(idx, loaded),
                  controller.signal,
                  { includeAuth: true }
                );
                lastErr = null;
                break;
              } catch (err) {
                lastErr = err instanceof Error ? err : new Error('فشل رفع الجزء');
                if (controller.signal.aborted) throw lastErr;
                await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
              }
            }
            if (lastErr) throw lastErr;
          }
        };

        const concurrency = Math.min(3, totalChunks);
        await Promise.all(Array.from({ length: concurrency }, () => runLocalWorker()));
      }

      let thumbnailUrl = '';
      if (thumbnailBlob) {
        setPhaseLabel('جاري حفظ الصورة المصغرة...');
        try {
          const thumbRes = await uploadBinaryWithProgress(
            '/api/upload/thumbnail',
            'POST',
            thumbnailBlob,
            { 'x-video-id': session.shortId },
            () => {},
            controller.signal,
            { includeAuth: true }
          );
          const parsed = JSON.parse(thumbRes.responseText || '{}');
          if (parsed.thumbnailUrl) thumbnailUrl = parsed.thumbnailUrl;
        } catch {}
      }

      setPhaseLabel('جاري دمج الأجزاء وحفظ الفيديو في قاعدة البيانات...');
      const completeRes = await apiRequest<{ video: VideoItem }>('/api/upload/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: session.mode,
          shortId: session.shortId,
          storageKey: session.storageKey,
          uploadId: session.uploadId,
          totalParts: session.totalParts,
          parts: completedParts,
          title: title.trim() || selectedFile.name,
          fileName: selectedFile.name,
          mimeType: session.mimeType,
          fileSize: selectedFile.size,
          durationSeconds,
          resolution,
          thumbnailUrl,
          hlsManifestUrl: hlsManifestUrl.trim(),
        }),
        signal: controller.signal,
      });

      if (!completeRes.ok || !completeRes.data?.video) {
        throw new Error(completeRes.error || 'فشل إتمام عملية الرفع');
      }

      const normalized = normalizeVideoUrls(completeRes.data.video);
      setProgressPct(100);
      setUploadedBytes(totalBytes);
      setCompletedVideo(normalized);
      onUploadComplete(normalized);
      setSelectedFile(null);
      setThumbnailBlob(null);
      setThumbnailPreview('');
      setTitle('');
      setHlsManifestUrl('');
    } catch (err: any) {
      if (activePresign) {
        apiRequest('/api/upload/abort', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: activePresign.mode,
            storageKey: activePresign.storageKey,
            uploadId: activePresign.uploadId,
          }),
        }).catch(() => {});
      }
      setErrorMsg(err?.message === 'Upload cancelled' ? 'تم إلغاء الرفع' : err?.message || 'فشل الرفع');
    } finally {
      setUploading(false);
      setPhaseLabel('');
      abortRef.current = null;
    }
  };

  const runRemoteExtract = useCallback(
    async (rawUrl: string) => {
      const clean = sanitizeVideoUrl(rawUrl);
      if (!/^https?:\/\/.+/i.test(clean)) return;
      if (lastProbedUrlRef.current === clean) return;
      lastProbedUrlRef.current = clean;

      if (!importTitle.trim()) {
        try {
          const base = decodeURIComponent(new URL(clean).pathname.split('/').pop() || '');
          const cleanName = base.replace(/\.[^/.]+$/, '').replace(/[\[\]]/g, '').replace(/[_-]+/g, ' ').trim();
          if (cleanName) setImportTitle(cleanName);
        } catch {}
      }

      setExtractingRemote(true);
      try {
        const meta = await extractRemoteVideoMeta(clean);
        if (meta.durationSeconds > 0) setImportDuration(meta.durationSeconds);
        if (meta.resolution) setImportResolution(meta.resolution);
        if (meta.fileSize > 0) setImportFileSize(meta.fileSize);
        if (meta.thumbnailDataUrl) setImportThumbDataUrl(meta.thumbnailDataUrl);
      } finally {
        setExtractingRemote(false);
      }
    },
    [importTitle]
  );

  const importDirectLink = async (rawTitle: string, rawUrl: string) => {
    const cleanUrl = sanitizeVideoUrl(rawUrl);
    if (!cleanUrl || !/^https?:\/\/.+/i.test(cleanUrl)) {
      setErrorMsg('يرجى لصق رابط فيديو مباشر صالح (.mp4 أو .m3u8).');
      return;
    }

    setErrorMsg('');
    setCompletedVideo(null);
    setImporting(true);
    try {
      let finalRes = importResolution;
      let finalDur = importDuration;
      let finalSize = importFileSize;
      let finalThumbData = importThumbDataUrl;

      if (lastProbedUrlRef.current !== cleanUrl) {
        try {
          const meta = await extractRemoteVideoMeta(cleanUrl);
          if (meta.durationSeconds > 0) finalDur = meta.durationSeconds;
          if (meta.resolution) finalRes = meta.resolution;
          if (meta.fileSize > 0) finalSize = meta.fileSize;
          if (meta.thumbnailDataUrl) finalThumbData = meta.thumbnailDataUrl;
        } catch {}
      }

      const res = await apiRequest<{ video: VideoItem }>('/api/videos/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: rawTitle.trim(),
          videoUrl: cleanUrl,
          resolution: finalRes,
          durationSeconds: finalDur,
          fileSize: finalSize,
          thumbnailDataUrl: finalThumbData,
        }),
      });
      if (!res.ok || !res.data?.video) {
        setErrorMsg(res.error || 'تعذر استيراد رابط الفيديو');
        return;
      }
      const normalized = normalizeVideoUrls(res.data.video);
      setCompletedVideo(normalized);
      onUploadComplete(normalized);
      setImportTitle('');
      setImportUrl('');
      setImportDuration(0);
      setImportFileSize(0);
      setImportThumbDataUrl('');
      lastProbedUrlRef.current = '';
    } catch (err: any) {
      setErrorMsg(err?.message || 'حدث خطأ أثناء الاستيراد');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-white/10 pb-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">
            رفع الفيديو إلى Cloudflare R2 وتوليد الروابط
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            رفع مجزأ مباشر من المتصفح إلى Cloudflare R2 للملفات الضخمة (1GB – 10GB+) مع تعقيم تلقائي لأسماء الملفات وحفظ دائم في قاعدة البيانات.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onOpenSettings}
            className="inline-flex items-center gap-2 rounded-lg bg-[#11141B] hover:bg-white/10 border border-white/15 px-3.5 py-2 text-xs font-medium text-zinc-200 cursor-pointer"
          >
            <Settings className="w-3.5 h-3.5 text-sky-400" />
            <span>
              {storageStatus?.s3Configured
                ? `متصل بـ ${storageStatus.provider.toUpperCase()} (${storageStatus.bucket})`
                : 'إعداد مفاتيح Cloudflare R2'}
            </span>
          </button>
          <div className="hidden sm:flex items-center gap-2 text-xs text-zinc-400 font-mono tabular-nums">
            <HardDrive className="w-4 h-4 text-sky-400" />
            <span dir="ltr">{formatBytes(storageStatus?.maxUploadBytes || 50 * 1024 ** 3)}</span>
          </div>
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="inline-flex items-center rounded-lg bg-[#11141B] border border-white/10 p-1 gap-1">
        <button
          type="button"
          onClick={() => {
            setUploadMode('file');
            setErrorMsg('');
          }}
          className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
            uploadMode === 'file' ? 'bg-sky-500 text-slate-950' : 'text-zinc-400 hover:text-white'
          }`}
        >
          <UploadCloud className="w-4 h-4" />
          <span>رفع ملف فيديو إلى R2 (Multipart)</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setUploadMode('url');
            setErrorMsg('');
          }}
          className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
            uploadMode === 'url' ? 'bg-sky-500 text-slate-950' : 'text-zinc-400 hover:text-white'
          }`}
        >
          <Globe className="w-4 h-4" />
          <span>إضافة رابط R2 / MP4 / M3U8 مباشر</span>
        </button>
      </div>

      {uploadMode === 'file' ? (
        <div className="space-y-5">
          {!storageStatus?.s3Configured && (
            <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <Cloud className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div className="text-xs space-y-1">
                  <p className="font-semibold text-amber-200">
                    مفاتيح Cloudflare R2 غير مُعدّة بعد (يعمل حالياً بالتخزين المحلي المؤقت)
                  </p>
                  <p className="text-amber-300/80">
                    للرفع المباشر لملفات 1GB – 10GB+ والحصول على روابط <span dir="ltr" className="font-mono">r2.dev</span> الدائمة، أدخل بيانات R2 في نافذة الإعدادات.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenSettings}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 px-3.5 py-2 text-xs font-bold text-slate-950 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Settings className="w-3.5 h-3.5" />
                <span>إدخال مفاتيح R2 الآن</span>
              </button>
            </div>
          )}

          <form onSubmit={startUpload} className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 space-y-5">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={onDrop}
                className={`relative rounded-xl border border-dashed p-8 transition-colors ${
                  dragActive
                    ? 'border-sky-400 bg-sky-500/10'
                    : 'border-white/15 bg-[#11141B] hover:border-white/30'
                }`}
              >
                <input
                  id="device-file-manager-input"
                  ref={fileInputRef}
                  type="file"
                  disabled={uploading}
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleSelectFile(file);
                    e.target.value = '';
                  }}
                />

                {!selectedFile ? (
                  <label
                    htmlFor="device-file-manager-input"
                    className="flex flex-col items-center justify-center text-center py-8 space-y-4 cursor-pointer"
                  >
                    <div className="w-12 h-12 rounded-lg bg-[#181C26] border border-white/10 flex items-center justify-center text-sky-400">
                      <UploadCloud className="w-6 h-6" />
                    </div>
                    <div className="space-y-1.5">
                      <p className="text-base font-semibold text-white">
                        اسحب وأفلت ملف الفيديو هنا، أو اختر من جهازك
                      </p>
                      <p className="text-xs text-zinc-400">
                        MP4 · MKV · WebM · MOV — تقسيم تلقائي إلى أجزاء 16MB مع تعقيم اسم الملف قبل الرفع إلى R2
                      </p>
                    </div>
                    <span className="inline-flex items-center gap-2 rounded-lg bg-[#181C26] hover:bg-white/10 border border-white/15 px-4 py-2 text-xs font-semibold text-sky-400 transition-colors">
                      <FolderOpen className="w-4 h-4" />
                      <span>فتح مدير الملفات للجهاز</span>
                    </span>
                  </label>
                ) : (
                  <div className="flex items-start gap-4">
                    <div className="w-36 aspect-video rounded-lg bg-black border border-white/10 overflow-hidden shrink-0 flex items-center justify-center">
                      {thumbnailPreview ? (
                        <img
                          src={thumbnailPreview}
                          alt="معاينة الفيديو"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <FileVideo className="w-6 h-6 text-zinc-500" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p dir="ltr" className="text-sm font-semibold text-white truncate text-right">
                            {selectedFile.name}
                          </p>
                          <p dir="ltr" className="text-[11px] font-mono text-sky-400 truncate text-right mt-0.5">
                            R2 Key: {sanitizeCleanFilenamePreview(selectedFile.name)}
                          </p>
                        </div>
                        {!uploading && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedFile(null);
                              setThumbnailBlob(null);
                              setThumbnailPreview('');
                            }}
                            className="text-zinc-400 hover:text-white p-1 cursor-pointer"
                            aria-label="إزالة الملف المختار"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                      <div
                        dir="ltr"
                        className="flex flex-wrap items-center justify-end gap-2 text-xs text-zinc-400 font-mono tabular-nums"
                      >
                        <span>{formatBytes(selectedFile.size)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{resolution}</span>
                        {durationSeconds > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{formatDuration(durationSeconds)}</span>
                          </>
                        )}
                      </div>
                      {!uploading && (
                        <label
                          htmlFor="device-file-manager-input"
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-400 hover:text-sky-300 cursor-pointer"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          <span>اختيار ملف آخر</span>
                        </label>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {uploading && (
                <div className="rounded-xl bg-[#11141B] border border-white/10 p-5 space-y-3">
                  <div className="flex items-center justify-between gap-4 text-sm">
                    <span className="font-medium text-zinc-200 truncate">{phaseLabel}</span>
                    <span dir="ltr" className="font-mono tabular-nums font-semibold text-sky-400 shrink-0">
                      {progressPct}%
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full bg-sky-500 transition-[width] duration-150"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400 font-mono tabular-nums">
                    <span dir="ltr">
                      {formatBytes(uploadedBytes)} / {formatBytes(selectedFile?.size || 0)}
                    </span>
                    <div className="flex items-center gap-3">
                      <span dir="ltr">{formatSpeed(uploadSpeed)}</span>
                      <span aria-hidden="true">·</span>
                      <span>المتبقي {formatEta(etaSeconds)}</span>
                    </div>
                  </div>
                </div>
              )}

              {errorMsg && (
                <div className="rounded-lg bg-red-500/10 border border-red-500/30 px-4 py-3 text-sm text-red-300">
                  {errorMsg}
                </div>
              )}
            </div>

            <div className="lg:col-span-5 rounded-xl bg-[#11141B] border border-white/10 p-6 space-y-5">
              <div className="space-y-1.5">
                <label htmlFor="video-title" className="block text-xs font-medium text-zinc-300">
                  اسم الفيلم أو الحلقة
                </label>
                <input
                  id="video-title"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="مثال: قيامة أرطغرل — الحلقة 1"
                  disabled={uploading}
                  className="w-full rounded-lg bg-[#090B0F] border border-white/10 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-sky-500"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="hls-manifest" className="block text-xs font-medium text-zinc-300">
                  رابط بث HLS إضافي (اختياري)
                </label>
                <input
                  id="hls-manifest"
                  type="url"
                  dir="ltr"
                  value={hlsManifestUrl}
                  onChange={(e) => setHlsManifestUrl(e.target.value)}
                  placeholder="https://pub-xxxx.r2.dev/streams/master.m3u8"
                  disabled={uploading}
                  className="w-full rounded-lg bg-[#090B0F] border border-white/10 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-sky-500 font-mono"
                />
              </div>

              <div className="pt-2 flex items-center gap-3">
                <button
                  type="submit"
                  disabled={!selectedFile || uploading}
                  className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:bg-zinc-800 disabled:text-zinc-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
                >
                  <UploadCloud className="w-4 h-4" />
                  <span>{uploading ? 'جاري الرفع إلى السحابة...' : 'بدء الرفع المباشر'}</span>
                </button>
                {uploading && (
                  <button
                    type="button"
                    onClick={cancelUpload}
                    className="rounded-lg border border-white/15 bg-[#181C26] hover:bg-white/10 px-4 py-2.5 text-sm font-medium text-zinc-200 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    إلغاء
                  </button>
                )}
              </div>

              <div className="border-t border-white/10 pt-4 flex items-start gap-2.5 text-xs text-zinc-400">
                <ShieldCheck className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                <span>
                  يُزال أي فراغ أو أقواس مثل <span dir="ltr" className="font-mono">[TukTukCima]</span> تلقائياً من اسم الملف قبل الحفظ في R2 لضمان عمل الرابط دائماً.
                </span>
              </div>
            </div>
          </form>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!importing) importDirectLink(importTitle, importUrl);
          }}
          className="rounded-xl bg-[#11141B] border border-white/10 p-6 space-y-5"
        >
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-5 space-y-1.5">
              <label htmlFor="import-title" className="block text-xs font-medium text-zinc-300">
                اسم الفيلم أو الحلقة
              </label>
              <input
                id="import-title"
                type="text"
                required
                value={importTitle}
                onChange={(e) => setImportTitle(e.target.value)}
                placeholder="مثال: فيلم وثائقي 1080p"
                className="w-full rounded-lg bg-[#090B0F] border border-white/10 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-sky-500"
              />
            </div>

            <div className="lg:col-span-7 space-y-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="import-url" className="block text-xs font-medium text-zinc-300">
                  رابط الفيديو المباشر (.mp4 أو .m3u8)
                </label>
                {extractingRemote && (
                  <span className="text-[11px] text-sky-400">جاري فحص الرابط...</span>
                )}
              </div>
              <input
                id="import-url"
                type="url"
                dir="ltr"
                required
                value={importUrl}
                onChange={(e) => {
                  const val = e.target.value;
                  setImportUrl(val);
                  if (/^https?:\/\/.+\.(mp4|mkv|webm|mov|m3u8)(\?.*)?$/i.test(val.trim())) {
                    runRemoteExtract(val);
                  }
                }}
                onBlur={() => runRemoteExtract(importUrl)}
                placeholder="https://pub-xxxx.r2.dev/videos/movie.mp4"
                className="w-full rounded-lg bg-[#090B0F] border border-white/10 px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-sky-500 font-mono"
              />
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-lg bg-red-500/10 border border-red-500/30 px-4 py-3 text-sm text-red-300">
              {errorMsg}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={importing}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:bg-zinc-800 px-5 py-2.5 text-sm font-bold text-slate-950 transition-colors cursor-pointer"
            >
              <Link2 className="w-4 h-4" />
              <span>{importing ? 'جاري التوليد...' : 'توليد رابط المشاهدة القصير'}</span>
            </button>

            <button
              type="button"
              disabled={importing}
              onClick={() => {
                setImportTitle(SAMPLE_VIDEO_TITLE);
                setImportUrl(SAMPLE_VIDEO_URL);
                importDirectLink(SAMPLE_VIDEO_TITLE, SAMPLE_VIDEO_URL);
              }}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#181C26] hover:bg-white/10 border border-white/15 px-4 py-2.5 text-sm font-medium text-zinc-200 transition-colors cursor-pointer"
            >
              <Sparkles className="w-4 h-4 text-sky-400" />
              <span>تجربة بفيديو تجريبي شغال</span>
            </button>
          </div>
        </form>
      )}

      {completedVideo && (
        <LulustreamShareCard video={completedVideo} onOpenWatch={onOpenWatch} />
      )}
    </div>
  );
}
