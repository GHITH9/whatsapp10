import type {
  AspectRatio,
  CaptionStyleSettings,
  OutputQuality,
  TranscriptSegment,
  TranscriptWord,
  ViralClip,
  VisualShieldSettings,
} from '../types/opus';

export function getCanvasDimensions(aspectRatio: AspectRatio, quality: OutputQuality): { width: number; height: number } {
  // Keep preview crisp and export fast/stable in browser MediaRecorder
  const base = quality === '720p' ? 720 : quality === '4k' ? 1440 : 1080;
  if (aspectRatio === '9:16') {
    return { width: Math.round((base * 9) / 16), height: base };
  }
  if (aspectRatio === '1:1') {
    return { width: base, height: base };
  }
  return { width: Math.round((base * 16) / 9), height: base };
}

export function getPreviewDimensions(aspectRatio: AspectRatio): { width: number; height: number } {
  if (aspectRatio === '9:16') return { width: 540, height: 960 };
  if (aspectRatio === '1:1') return { width: 720, height: 720 };
  return { width: 960, height: 540 };
}

function getActiveSegment(clip: ViralClip, currentTimeSec: number): TranscriptSegment | null {
  for (const seg of clip.segments) {
    if (currentTimeSec >= seg.startSec - 0.08 && currentTimeSec <= seg.endSec + 0.08) {
      return seg;
    }
  }
  return null;
}

function chunkWordsForLine(words: TranscriptWord[], maxPerLine: number): TranscriptWord[][] {
  const chunks: TranscriptWord[][] = [];
  for (let i = 0; i < words.length; i += maxPerLine) {
    chunks.push(words.slice(i, i + maxPerLine));
  }
  return chunks;
}

type AnyCanvas2DContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function roundRectPath(
  ctx: AnyCanvas2DContext,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

export interface RenderFrameParams {
  ctx: AnyCanvas2DContext;
  width: number;
  height: number;
  videoEl: HTMLVideoElement;
  clip: ViralClip;
  currentTimeSec: number;
  style: CaptionStyleSettings;
  aspectRatio: AspectRatio;
  visualShield: VisualShieldSettings;
}

export function renderStudioFrame({
  ctx,
  width,
  height,
  videoEl,
  clip,
  currentTimeSec,
  style,
  aspectRatio,
  visualShield,
}: RenderFrameParams) {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = '#090B0F';
  ctx.fillRect(0, 0, width, height);

  // 1. Draw live moving Video Frame only (never a static thumbnail image)
  const hasVideoFrame = videoEl.readyState >= 2 && videoEl.videoWidth > 0;
  if (!hasVideoFrame) {
    return;
  }

  const sourceW = videoEl.videoWidth;
  const sourceH = videoEl.videoHeight;

  const targetScale = Math.max(width / Math.max(1, sourceW), height / Math.max(1, sourceH));
  const zoomFactor = visualShield.microZoom
    ? 1.04 + Math.sin(currentTimeSec * 1.4) * 0.012
    : 1.0;

  const drawW = sourceW * targetScale * zoomFactor;
  const drawH = sourceH * targetScale * zoomFactor;

  ctx.save();
  ctx.translate(width / 2, height / 2);
  if (visualShield.mirrorHorizontal) {
    ctx.scale(-1, 1);
  }
  ctx.drawImage(videoEl, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();

  // Subtle bottom gradient scrim for guaranteed 4.5:1 caption contrast
  const scrimGrad = ctx.createLinearGradient(0, height * 0.52, 0, height);
  scrimGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
  scrimGrad.addColorStop(0.65, 'rgba(0, 0, 0, 0.45)');
  scrimGrad.addColorStop(1, 'rgba(0, 0, 0, 0.78)');
  ctx.fillStyle = scrimGrad;
  ctx.fillRect(0, height * 0.52, width, height * 0.48);

  // 2. Render English-Only Animated Captions
  const activeSeg = getActiveSegment(clip, currentTimeSec);
  if (!activeSeg || activeSeg.words.length === 0) return;

  const scaleRef = width / (aspectRatio === '16:9' ? 1280 : 1080);
  const baseFontPx = Math.max(22, Math.round(style.fontSize * scaleRef));
  const maxWordsPerChunk = aspectRatio === '9:16' ? 3 : 5;
  const wordGroups = chunkWordsForLine(activeSeg.words, maxWordsPerChunk);

  // Pick the group containing the currently spoken word so captions stay crisp & readable
  let activeGroupIndex = wordGroups.findIndex((group) =>
    group.some((w) => currentTimeSec >= w.startSec - 0.05 && currentTimeSec <= w.endSec + 0.05)
  );
  if (activeGroupIndex < 0) {
    activeGroupIndex = currentTimeSec <= activeSeg.startSec ? 0 : wordGroups.length - 1;
  }

  const visibleWords = wordGroups[activeGroupIndex] || activeSeg.words.slice(0, maxWordsPerChunk);
  const centerY = (style.yOffsetPercent / 100) * height;

  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const fontName =
    style.fontFamily === 'Impact'
      ? 'Impact, Montserrat, sans-serif'
      : `"${style.fontFamily}", Montserrat, sans-serif`;
  ctx.font = `900 ${baseFontPx}px ${fontName}`;

  const renderedTokens = visibleWords.map((w) => {
    const raw = w.word.replace(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+/g, '');
    const text = style.uppercase ? raw.toUpperCase() : raw;
    const isActive = currentTimeSec >= w.startSec - 0.04 && currentTimeSec <= w.endSec + 0.04;
    const metrics = ctx.measureText(text);
    return {
      ...w,
      display: text,
      isActive,
      width: metrics.width,
    };
  });

  const spaceWidth = baseFontPx * 0.32;
  const totalWidth =
    renderedTokens.reduce((acc, t) => acc + t.width, 0) +
    Math.max(0, renderedTokens.length - 1) * spaceWidth;

  // Classic Box backdrop around active line
  if (style.templateId === 'classic-box') {
    const padX = baseFontPx * 0.45;
    const padY = baseFontPx * 0.32;
    ctx.fillStyle = 'rgba(9, 11, 15, 0.84)';
    roundRectPath(
      ctx,
      width / 2 - totalWidth / 2 - padX,
      centerY - baseFontPx * 0.55 - padY * 0.45,
      totalWidth + padX * 2,
      baseFontPx * 1.15 + padY * 0.9,
      Math.round(baseFontPx * 0.28)
    );
    ctx.fill();
  }

  // Optional Emoji badge above caption line
  if (style.showEmojis && activeSeg.emoji) {
    ctx.save();
    ctx.font = `${Math.round(baseFontPx * 0.9)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(activeSeg.emoji, width / 2, centerY - baseFontPx * 1.12);
    ctx.restore();
  }

  let cursorX = width / 2 - totalWidth / 2;

  for (const token of renderedTokens) {
    const wordCenterX = cursorX + token.width / 2;
    ctx.save();
    ctx.translate(wordCenterX, centerY);

    if (token.isActive) {
      const pop = style.templateId === 'hormozi-bold' || style.templateId === 'impact-white' ? 1.12 : 1.07;
      ctx.scale(pop, pop);
    }

    ctx.font = `900 ${baseFontPx}px ${fontName}`;
    ctx.textAlign = 'center';

    if (style.templateId === 'hormozi-bold' && token.isActive) {
      // Subtle pill highlight behind spoken word in Hormozi style
      const padX = baseFontPx * 0.16;
      const padY = baseFontPx * 0.14;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      roundRectPath(
        ctx,
        -token.width / 2 - padX,
        -baseFontPx * 0.52 - padY * 0.2,
        token.width + padX * 2,
        baseFontPx * 1.04 + padY * 0.4,
        Math.round(baseFontPx * 0.18)
      );
      ctx.fill();
    }

    // Shadow / Neon Glow
    if (style.shadowBlur > 0) {
      ctx.shadowColor =
        style.templateId === 'neon-glow' && token.isActive
          ? style.highlightColor
          : 'rgba(0, 0, 0, 0.85)';
      ctx.shadowBlur = style.templateId === 'neon-glow' ? Math.max(16, style.shadowBlur) : style.shadowBlur;
      ctx.shadowOffsetY = style.templateId === 'neon-glow' ? 0 : 4;
    }

    // Stroke
    if (style.strokeWidth > 0) {
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.strokeStyle = style.strokeColor;
      ctx.lineWidth = Math.max(1, style.strokeWidth * scaleRef);
      ctx.strokeText(token.display, 0, 0);
    }

    // Fill color
    if (token.isActive) {
      ctx.fillStyle = style.highlightColor;
    } else if (token.isKeyword && style.highlightKeywords) {
      ctx.fillStyle = style.keywordColor;
    } else {
      ctx.fillStyle = style.textColor;
    }

    ctx.fillText(token.display, 0, 0);
    ctx.restore();

    cursorX += token.width + spaceWidth;
  }

  ctx.restore();
}
