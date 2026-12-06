export interface AssembledVideoResult {
  videoUrl: string;
  mimeType: string;
  fileExtension: 'mp4' | 'webm';
  durationSec: number;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('تعذر تحميل أحد إطارات المشهد السينمائي.'));
    img.src = src;
  });
}

function pickRecorderMimeType(): { mimeType: string; fileExtension: 'mp4' | 'webm' } {
  const candidates: Array<{ mime: string; ext: 'mp4' | 'webm' }> = [
    { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' },
    { mime: 'video/mp4', ext: 'mp4' },
    { mime: 'video/webm;codecs=vp9,opus', ext: 'webm' },
    { mime: 'video/webm;codecs=vp8,opus', ext: 'webm' },
    { mime: 'video/webm', ext: 'webm' },
  ];

  if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported(c.mime)) {
        return { mimeType: c.mime, fileExtension: c.ext };
      }
    }
  }

  return { mimeType: 'video/webm', fileExtension: 'webm' };
}

function easeInOutSine(t: number): number {
  return -(Math.cos(Math.PI * Math.min(1, Math.max(0, t))) - 1) / 2;
}

export function cleanVoiceoverForDisplay(script: string): string {
  const raw = String(script || '').trim();
  if (!raw || /silent scene|no spoken dialogue|صامت|بدون حوار/i.test(raw)) {
    return '';
  }
  return raw
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function buildSubtitleSegments(
  cleanedScript: string,
  totalDurationSec: number,
  leadInSec: number
): Array<{ startSec: number; endSec: number; text: string }> {
  if (!cleanedScript) return [];

  // Split by sentence/pause boundaries while keeping chunks readable (max ~10 words per chunk)
  const rawChunks = cleanedScript
    .split(/(?<=[.!؟،…])|\.{3}/g)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  for (const part of rawChunks) {
    const words = part.split(/\s+/).filter(Boolean);
    if (words.length <= 10) {
      chunks.push(words.join(' '));
    } else {
      for (let i = 0; i < words.length; i += 9) {
        chunks.push(words.slice(i, i + 9).join(' '));
      }
    }
  }

  if (chunks.length === 0) return [];

  const usableSpan = Math.max(3, totalDurationSec - leadInSec - 0.8);
  const totalWeight = chunks.reduce((acc, c) => acc + Math.max(4, c.length), 0);

  const segments: Array<{ startSec: number; endSec: number; text: string }> = [];
  let cursor = leadInSec;

  for (let i = 0; i < chunks.length; i++) {
    const weight = Math.max(4, chunks[i].length);
    const dur = (weight / totalWeight) * usableSpan;
    const end = i === chunks.length - 1 ? leadInSec + usableSpan : cursor + dur;
    segments.push({
      startSec: cursor,
      endSec: end,
      text: chunks[i],
    });
    cursor = end;
  }

  return segments;
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const testLine = current ? `${current} ${word}` : word;
    if (ctx.measureText(testLine).width <= maxWidth) {
      current = testLine;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 2);
}

function drawCinematicSubtitle(
  ctx: CanvasRenderingContext2D,
  text: string,
  canvasWidth: number,
  canvasHeight: number,
  alpha: number
) {
  if (!text || alpha <= 0.01) return;

  const isArabic = /[\u0600-\u06FF]/.test(text);
  ctx.save();
  ctx.globalAlpha = Math.min(1, Math.max(0, alpha));
  ctx.font = isArabic
    ? '600 30px "Cairo", "Segoe UI", Tahoma, sans-serif'
    : '600 28px "Inter", "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  (ctx as CanvasRenderingContext2D & { direction?: CanvasDirection }).direction = isArabic
    ? 'rtl'
    : 'ltr';

  const maxLineWidth = canvasWidth * 0.78;
  const lines = wrapTextLines(ctx, text, maxLineWidth);
  const lineHeight = 40;
  const blockHeight = lines.length * lineHeight + 22;
  const centerY = canvasHeight - 76;

  // Soft cinematic gradient scrim behind subtitles
  const scrimGrad = ctx.createLinearGradient(0, canvasHeight - 175, 0, canvasHeight);
  scrimGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
  scrimGrad.addColorStop(0.55, 'rgba(0, 0, 0, 0.55)');
  scrimGrad.addColorStop(1, 'rgba(0, 0, 0, 0.85)');
  ctx.fillStyle = scrimGrad;
  ctx.fillRect(0, canvasHeight - 175, canvasWidth, 175);

  const startY = centerY - ((lines.length - 1) * lineHeight) / 2;
  for (let i = 0; i < lines.length; i++) {
    const y = startY + i * lineHeight;
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
    ctx.strokeText(lines[i], canvasWidth / 2, y);
    ctx.fillStyle = '#F8FAFC';
    ctx.fillText(lines[i], canvasWidth / 2, y);
  }

  // Keep reference to blockHeight cleanly unused without lint complaints
  void blockHeight;
  ctx.restore();
}

function drawKenBurnsFrame(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  canvasWidth: number,
  canvasHeight: number,
  localProgress: number,
  shotIndex: number,
  alpha: number
) {
  if (alpha <= 0.001) return;

  const p = easeInOutSine(localProgress);
  const imgWidth = img.naturalWidth || 1280;
  const imgHeight = img.naturalHeight || 720;
  const imgRatio = imgWidth / Math.max(1, imgHeight);
  const canvasRatio = canvasWidth / canvasHeight;

  let baseW = canvasWidth;
  let baseH = canvasHeight;
  if (imgRatio > canvasRatio) {
    baseH = canvasHeight;
    baseW = baseH * imgRatio;
  } else {
    baseW = canvasWidth;
    baseH = baseW / imgRatio;
  }

  let scale = 1.0;
  let panX = 0;
  let panY = 0;

  if (shotIndex === 0) {
    // Beginning: gentle push-in with slow rightward pan
    scale = 1.03 + 0.1 * p;
    panX = (-0.025 + 0.05 * p) * canvasWidth;
    panY = (-0.01 + 0.015 * p) * canvasHeight;
  } else if (shotIndex === 1) {
    // Middle: slow pull-back with subtle vertical drift
    scale = 1.14 - 0.1 * p;
    panX = (0.02 - 0.04 * p) * canvasWidth;
    panY = (0.018 - 0.032 * p) * canvasHeight;
  } else {
    // End: steady cinematic push-in to lingering settle
    scale = 1.03 + 0.11 * p;
    panX = (0.015 - 0.03 * p) * canvasWidth;
    panY = (0.01 - 0.02 * p) * canvasHeight;
  }

  const drawW = baseW * scale;
  const drawH = baseH * scale;
  const x = (canvasWidth - drawW) / 2 + panX;
  const y = (canvasHeight - drawH) / 2 + panY;

  ctx.save();
  ctx.globalAlpha = Math.min(1, Math.max(0, alpha));
  ctx.drawImage(img, x, y, drawW, drawH);
  ctx.restore();
}

function createAmbientNoiseBuffer(audioCtx: AudioContext, durationSec: number): AudioBuffer {
  const sampleRate = audioCtx.sampleRate;
  const frameCount = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = audioCtx.createBuffer(2, frameCount, sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const channelData = buffer.getChannelData(ch);
    let lastOut = 0;
    for (let i = 0; i < frameCount; i++) {
      const white = Math.random() * 2 - 1;
      lastOut = (lastOut + 0.02 * white) / 1.02;
      channelData[i] = lastOut * 0.2;
    }
  }
  return buffer;
}

function createCinemaPadNodes(
  audioCtx: AudioContext,
  destination: AudioNode,
  startTime: number,
  durationSec: number,
  isDarkOrNight: boolean
): OscillatorNode[] {
  const freqs = isDarkOrNight ? [110, 164.81, 220] : [130.81, 196.0, 261.63];
  const oscs: OscillatorNode[] = [];

  const padFilter = audioCtx.createBiquadFilter();
  padFilter.type = 'lowpass';
  padFilter.frequency.value = 420;

  const padGain = audioCtx.createGain();
  padGain.gain.setValueAtTime(0.0001, startTime);
  padGain.gain.linearRampToValueAtTime(0.035, startTime + 1.4);
  padGain.gain.setValueAtTime(0.035, Math.max(startTime + 1.5, startTime + durationSec - 1.5));
  padGain.gain.linearRampToValueAtTime(0.0001, startTime + durationSec);

  padFilter.connect(padGain);
  padGain.connect(destination);

  for (const freq of freqs) {
    const osc = audioCtx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq;
    osc.connect(padFilter);
    osc.start(startTime);
    osc.stop(startTime + durationSec + 0.1);
    oscs.push(osc);
  }

  return oscs;
}

async function readAudioElementDuration(audioUrl: string): Promise<number | null> {
  return new Promise((resolve) => {
    try {
      const audio = new Audio();
      audio.preload = 'metadata';
      const cleanup = () => {
        audio.onloadedmetadata = null;
        audio.onerror = null;
      };
      audio.onloadedmetadata = () => {
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null;
        cleanup();
        resolve(dur);
      };
      audio.onerror = () => {
        cleanup();
        resolve(null);
      };
      audio.src = audioUrl;
    } catch {
      resolve(null);
    }
  });
}

export async function assembleCinematicVideoInBrowser(params: {
  frames: string[];
  audioUrl: string | null;
  voiceoverScript?: string;
  foleyAndSfx?: string;
  onProgress?: (percent: number) => void;
}): Promise<AssembledVideoResult> {
  const { frames, audioUrl, voiceoverScript = '', foleyAndSfx = '', onProgress } = params;
  if (!Array.isArray(frames) || frames.length === 0) {
    throw new Error('لم يتم استلام إطارات مرئية لتجميع الفيديو.');
  }

  if (typeof MediaRecorder === 'undefined') {
    throw new Error('المتصفح الحالي لا يدعم واجهة MediaRecorder لتجميع الفيديو.');
  }

  const images = await Promise.all(frames.map((src) => loadImageElement(src)));
  while (images.length < 3) {
    images.push(images[images.length - 1]);
  }

  const width = 1280;
  const height = 720;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('تعذر تهيئة Canvas لتركيب الفيديو.');
  }

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  let decodedVoiceover: AudioBuffer | null = null;
  let exactAudioDuration = 0;
  if (audioUrl) {
    const [elementDuration, arrBuf] = await Promise.all([
      readAudioElementDuration(audioUrl),
      fetch(audioUrl).then((resp) => {
        if (!resp.ok) {
          throw new Error('تعذر تحميل ملف التعليق الصوتي من الخادم.');
        }
        return resp.arrayBuffer();
      }),
    ]);
    decodedVoiceover = await audioCtx.decodeAudioData(arrBuf);
    exactAudioDuration =
      elementDuration && Number.isFinite(elementDuration) && elementDuration > 0
        ? elementDuration
        : decodedVoiceover.duration;
  }

  const cleanedSubtitleText = cleanVoiceoverForDisplay(voiceoverScript);
  const leadInSec = 0.05;
  const endBufferSec = 0.5;
  const totalDurationSec = decodedVoiceover
    ? Math.max(1.5, exactAudioDuration + endBufferSec)
    : 7.5;

  const subtitleSegments = buildSubtitleSegments(
    cleanedSubtitleText,
    decodedVoiceover ? exactAudioDuration + leadInSec : totalDurationSec - 0.4,
    leadInSec
  );

  const destination = audioCtx.createMediaStreamDestination();
  const startAudioTime = audioCtx.currentTime + 0.05;

  // Continuous room-tone & wind bed
  const ambientSource = audioCtx.createBufferSource();
  ambientSource.buffer = createAmbientNoiseBuffer(audioCtx, totalDurationSec + 0.5);
  const ambientFilter = audioCtx.createBiquadFilter();
  ambientFilter.type = 'lowpass';
  ambientFilter.frequency.value = 360;
  const ambientGain = audioCtx.createGain();
  ambientGain.gain.setValueAtTime(0.001, startAudioTime);
  ambientGain.gain.linearRampToValueAtTime(0.055, startAudioTime + 0.6);
  ambientGain.gain.setValueAtTime(0.055, startAudioTime + totalDurationSec - 0.8);
  ambientGain.gain.linearRampToValueAtTime(0.001, startAudioTime + totalDurationSec);
  ambientSource.connect(ambientFilter);
  ambientFilter.connect(ambientGain);
  ambientGain.connect(destination);

  // Warm ambient cinema pad underneath
  const isDarkOrNight = /night|neon|rain|dark|shadow|ليل|مطر|ظلام/i.test(foleyAndSfx);
  const padOscs = createCinemaPadNodes(
    audioCtx,
    destination,
    startAudioTime,
    totalDurationSec,
    isDarkOrNight
  );

  let voiceSource: AudioBufferSourceNode | null = null;
  if (decodedVoiceover) {
    voiceSource = audioCtx.createBufferSource();
    voiceSource.buffer = decodedVoiceover;
    const compressor = audioCtx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.ratio.value = 3;
    const voiceGain = audioCtx.createGain();
    voiceGain.gain.value = 1.08;
    voiceSource.connect(compressor);
    compressor.connect(voiceGain);
    voiceGain.connect(destination);
  }

  const canvasStream = canvas.captureStream(30);
  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...destination.stream.getAudioTracks(),
  ]);

  const { mimeType, fileExtension } = pickRecorderMimeType();
  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: 4_000_000,
    audioBitsPerSecond: 128_000,
  });

  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) {
      chunks.push(ev.data);
    }
  };

  return new Promise<AssembledVideoResult>((resolve, reject) => {
    let rafId = 0;
    let finished = false;

    const cleanup = () => {
      if (rafId) cancelAnimationFrame(rafId);
      try {
        ambientSource.stop();
      } catch {}
      try {
        voiceSource?.stop();
      } catch {}
      for (const osc of padOscs) {
        try {
          osc.stop();
        } catch {}
      }
      combinedStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      audioCtx.close().catch(() => {});
    };

    recorder.onerror = () => {
      if (finished) return;
      finished = true;
      cleanup();
      reject(new Error('فشل تسجيل وتصدير الفيديو في المتصفح.'));
    };

    recorder.onstop = () => {
      if (finished) return;
      finished = true;
      cleanup();
      const blob = new Blob(chunks, { type: mimeType });
      if (blob.size === 0) {
        reject(new Error('ملف الفيديو المُنتَج فارغ. يرجى المحاولة مرة أخرى.'));
        return;
      }
      const videoUrl = URL.createObjectURL(blob);
      onProgress?.(100);
      resolve({
        videoUrl,
        mimeType,
        fileExtension,
        durationSec: totalDurationSec,
      });
    };

    // Draw initial frame before starting recorder
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);
    drawKenBurnsFrame(ctx, images[0], width, height, 0, 0, 1);

    recorder.start(250);
    ambientSource.start(startAudioTime);
    if (voiceSource) {
      voiceSource.start(startAudioTime + leadInSec);
    }

    const startMs = performance.now();
    const totalMs = totalDurationSec * 1000;
    const shotDuration = totalDurationSec / 3;
    const crossfadeSec = Math.min(0.85, shotDuration * 0.25);

    const renderTick = (nowMs: number) => {
      if (finished) return;
      const elapsedSec = Math.min(totalDurationSec, (nowMs - startMs) / 1000);
      const pct = Math.min(99, Math.round((elapsedSec / totalDurationSec) * 100));
      onProgress?.(pct);

      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);

      const t1End = shotDuration;
      const t2End = shotDuration * 2;

      if (elapsedSec < t1End - crossfadeSec / 2) {
        drawKenBurnsFrame(ctx, images[0], width, height, elapsedSec / shotDuration, 0, 1);
      } else if (elapsedSec < t1End + crossfadeSec / 2) {
        const blend = (elapsedSec - (t1End - crossfadeSec / 2)) / crossfadeSec;
        drawKenBurnsFrame(ctx, images[0], width, height, elapsedSec / shotDuration, 0, 1);
        drawKenBurnsFrame(
          ctx,
          images[1],
          width,
          height,
          Math.max(0, (elapsedSec - t1End + crossfadeSec / 2) / shotDuration),
          1,
          easeInOutSine(blend)
        );
      } else if (elapsedSec < t2End - crossfadeSec / 2) {
        drawKenBurnsFrame(
          ctx,
          images[1],
          width,
          height,
          (elapsedSec - t1End + crossfadeSec / 2) / shotDuration,
          1,
          1
        );
      } else if (elapsedSec < t2End + crossfadeSec / 2) {
        const blend = (elapsedSec - (t2End - crossfadeSec / 2)) / crossfadeSec;
        drawKenBurnsFrame(
          ctx,
          images[1],
          width,
          height,
          (elapsedSec - t1End + crossfadeSec / 2) / shotDuration,
          1,
          1
        );
        drawKenBurnsFrame(
          ctx,
          images[2],
          width,
          height,
          Math.max(0, (elapsedSec - t2End + crossfadeSec / 2) / shotDuration),
          2,
          easeInOutSine(blend)
        );
      } else {
        drawKenBurnsFrame(
          ctx,
          images[2],
          width,
          height,
          Math.min(1, (elapsedSec - t2End + crossfadeSec / 2) / shotDuration),
          2,
          1
        );
      }

      // Subtle cinema vignette
      const grad = ctx.createRadialGradient(
        width / 2,
        height / 2,
        width * 0.3,
        width / 2,
        height / 2,
        width * 0.72
      );
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(0,0,0,0.28)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      // Subtle widescreen cinema letterbox bars
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, 24);
      ctx.fillRect(0, height - 24, width, 24);

      // Timed cinematic subtitles
      const activeSub = subtitleSegments.find(
        (seg) => elapsedSec >= seg.startSec && elapsedSec <= seg.endSec
      );
      if (activeSub) {
        const fadeIn = Math.min(1, (elapsedSec - activeSub.startSec) / 0.25);
        const fadeOut = Math.min(1, (activeSub.endSec - elapsedSec) / 0.25);
        drawCinematicSubtitle(
          ctx,
          activeSub.text,
          width,
          height - 20,
          Math.min(fadeIn, fadeOut)
        );
      }

      // Gentle fade-in (0.4s) & fade-out (0.55s)
      if (elapsedSec < 0.4) {
        ctx.fillStyle = `rgba(0,0,0,${1 - elapsedSec / 0.4})`;
        ctx.fillRect(0, 0, width, height);
      } else if (elapsedSec > totalDurationSec - 0.55) {
        const fadeOut = (elapsedSec - (totalDurationSec - 0.55)) / 0.55;
        ctx.fillStyle = `rgba(0,0,0,${Math.min(1, fadeOut)})`;
        ctx.fillRect(0, 0, width, height);
      }

      if (nowMs - startMs >= totalMs) {
        try {
          recorder.stop();
        } catch {
          cleanup();
        }
        return;
      }

      rafId = requestAnimationFrame(renderTick);
    };

    rafId = requestAnimationFrame(renderTick);
  });
}
