import React, { useEffect, useState } from 'react';
import { ArrowRight, ExternalLink } from 'lucide-react';
import { formatBytes, formatDuration, formatRelativeTime } from '../lib/api';
import type { VideoItem } from '../types';
import EmbedPlayer from './EmbedPlayer';
import LulustreamShareCard from './LulustreamShareCard';

interface WatchPageProps {
  videoId: string;
  onBackDashboard: () => void;
}

export default function WatchPage({ videoId, onBackDashboard }: WatchPageProps) {
  const [video, setVideo] = useState<VideoItem | null>(null);

  useEffect(() => {
    setVideo(null);
  }, [videoId]);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBackDashboard}
          className="inline-flex items-center gap-2 text-sm text-zinc-400 hover:text-white transition-colors cursor-pointer"
        >
          <ArrowRight className="w-4 h-4" />
          <span>العودة إلى لوحة التحكم</span>
        </button>

        <a
          href={video?.portableToken ? video.portableEmbedUrl : `/e/${videoId}`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-400 hover:text-sky-300"
        >
          <ExternalLink className="w-3.5 h-3.5" />
          <span>المشغل المستقل (<span dir="ltr">/e/{videoId}</span>)</span>
        </a>
      </div>

      <EmbedPlayer videoId={videoId} standalone={false} onVideoLoaded={setVideo} />

      {video && (
        <>
          <div className="rounded-xl bg-[#11141B] border border-white/10 p-5 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-bold text-white">{video.title}</h1>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-400 font-mono tabular-nums">
                <span dir="ltr">ID: {video.id}</span>
                <span aria-hidden="true">·</span>
                <span dir="ltr">{video.resolution}</span>
                {video.fileSize > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span dir="ltr">{formatBytes(video.fileSize)}</span>
                  </>
                )}
                {video.durationSeconds > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span dir="ltr">{formatDuration(video.durationSeconds)}</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span>{video.views.toLocaleString()} مشاهدة</span>
                <span aria-hidden="true">·</span>
                <span>{formatRelativeTime(video.createdAt)}</span>
              </div>
            </div>
          </div>

          <LulustreamShareCard video={video} compact={true} />
        </>
      )}
    </div>
  );
}
