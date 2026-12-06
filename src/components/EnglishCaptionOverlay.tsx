import React from 'react';
import type { AspectRatio, CaptionStyleSettings, TranscriptWord, ViralClip } from '../types/opus';

interface EnglishCaptionOverlayProps {
  clip: ViralClip;
  currentTimeSec: number;
  style: CaptionStyleSettings;
  aspectRatio: AspectRatio;
}

function chunkWords(words: TranscriptWord[], maxPerLine: number): TranscriptWord[][] {
  const chunks: TranscriptWord[][] = [];
  for (let i = 0; i < words.length; i += maxPerLine) {
    chunks.push(words.slice(i, i + maxPerLine));
  }
  return chunks;
}

export default function EnglishCaptionOverlay({
  clip,
  currentTimeSec,
  style,
  aspectRatio,
}: EnglishCaptionOverlayProps) {
  const activeSeg = clip.segments.find(
    (seg) => currentTimeSec >= seg.startSec - 0.12 && currentTimeSec <= seg.endSec + 0.12
  );

  if (!activeSeg || activeSeg.words.length === 0) return null;

  const maxPerLine = aspectRatio === '9:16' ? 3 : 5;
  const wordGroups = chunkWords(activeSeg.words, maxPerLine);
  let activeGroupIndex = wordGroups.findIndex((group) =>
    group.some((w) => currentTimeSec >= w.startSec - 0.05 && currentTimeSec <= w.endSec + 0.05)
  );
  if (activeGroupIndex < 0) {
    activeGroupIndex = currentTimeSec <= activeSeg.startSec ? 0 : wordGroups.length - 1;
  }

  const visibleWords = wordGroups[activeGroupIndex] || activeSeg.words.slice(0, maxPerLine);
  const previewFontPx = Math.max(
    16,
    Math.min(36, Math.round(style.fontSize * (aspectRatio === '9:16' ? 0.36 : 0.42)))
  );

  const fontFamilyCss =
    style.fontFamily === 'Impact'
      ? 'Impact, Montserrat, sans-serif'
      : `"${style.fontFamily}", Montserrat, sans-serif`;

  const containerBoxClass =
    style.templateId === 'classic-box'
      ? 'bg-[#090B0F]/85 px-3 py-1.5 rounded-lg border border-white/15'
      : '';

  return (
    <div
      dir="ltr"
      className="pointer-events-none absolute inset-x-0 z-20 flex flex-col items-center px-3 text-center select-none"
      style={{
        top: `${style.yOffsetPercent}%`,
        transform: 'translateY(-50%)',
      }}
    >
      {style.showEmojis && activeSeg.emoji && (
        <div
          className="mb-1 leading-none drop-shadow-[0_2px_4px_rgba(0,0,0,0.85)]"
          style={{ fontSize: `${Math.round(previewFontPx * 0.9)}px` }}
        >
          {activeSeg.emoji}
        </div>
      )}

      <div
        className={`flex flex-wrap items-center justify-center gap-x-2 gap-y-1 font-black leading-tight ${containerBoxClass}`}
        style={{
          fontFamily: fontFamilyCss,
          fontSize: `${previewFontPx}px`,
        }}
      >
        {visibleWords.map((w) => {
          const clean = w.word.replace(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+/g, '');
          const text = style.uppercase ? clean.toUpperCase() : clean;
          const isActive = currentTimeSec >= w.startSec - 0.04 && currentTimeSec <= w.endSec + 0.04;

          const fillColor = isActive
            ? style.highlightColor
            : w.isKeyword && style.highlightKeywords
              ? style.keywordColor
              : style.textColor;

          const shadowStr =
            style.templateId === 'neon-glow' && isActive
              ? `0 0 ${Math.max(12, style.shadowBlur)}px ${style.highlightColor}, 0 2px 4px #000`
              : `0 2px ${Math.max(2, Math.round(style.shadowBlur * 0.5))}px rgba(0,0,0,0.9)`;

          const isHormoziActive = style.templateId === 'hormozi-bold' && isActive;

          return (
            <span
              key={w.id}
              className={`inline-block transition-transform duration-75 ${
                isHormoziActive ? 'bg-black/60 px-1.5 py-0.5 rounded' : ''
              }`}
              style={{
                color: fillColor,
                transform: isActive ? 'scale(1.09)' : 'scale(1)',
                textShadow: shadowStr,
                WebkitTextStroke:
                  style.strokeWidth > 0
                    ? `${Math.max(0.8, style.strokeWidth * 0.18)}px ${style.strokeColor}`
                    : undefined,
                paintOrder: 'stroke fill',
              }}
            >
              {text}
            </span>
          );
        })}
      </div>
    </div>
  );
}
