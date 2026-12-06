export interface ExtractedFrame {
  timeSec: number;
  dataUrl: string;
}

export interface LightweightMediaPayload {
  durationSec: number;
  width: number;
  height: number;
  thumbnailDataUrl: string;
  frames: ExtractedFrame[];
  audioBase64?: string;
  audioMimeType?: string;
}

function encodeWavMono16(samples: Float32Array, sampleRate: number): Uint8Array {
  const numSamples = samples.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function extractCompressedMonoAudio(file: File): Promise<{ base64: string; mimeType: string } | null> {
  // Keep decoding safe in browser RAM: skip full decode on huge files (> 40MB)
  if (file.size > 40 * 1024 * 1024) return null;

  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) return null;

  const ctx = new AudioCtx();
  try {
    const arrayBuffer = await file.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuffer);
    const targetSampleRate = 10000;
    const maxSec = Math.min(decoded.duration, 45);
    const targetLength = Math.max(1, Math.floor(maxSec * targetSampleRate));

    const offline = new OfflineAudioContext(1, targetLength, targetSampleRate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);

    const rendered = await offline.startRendering();
    const pcm = rendered.getChannelData(0);
    const wavBytes = encodeWavMono16(pcm, targetSampleRate);
    // Keep base64 under ~6 MB
    if (wavBytes.length > 4.5 * 1024 * 1024) return null;
    return {
      base64: uint8ToBase64(wavBytes),
      mimeType: 'audio/wav',
    };
  } catch {
    return null;
  } finally {
    try {
      await ctx.close();
    } catch {}
  }
}

export async function readVideoMetadata(objectUrl: string): Promise<{
  durationSec: number;
  width: number;
  height: number;
  thumbnailDataUrl: string;
}> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.src = objectUrl;

    const timeout = window.setTimeout(() => {
      reject(new Error('تعذر قراءة بيانات ملف الفيديو.'));
    }, 12000);

    video.onloadedmetadata = () => {
      const targetSeek = Math.min(1, Math.max(0.1, (video.duration || 2) * 0.1));
      video.currentTime = targetSeek;
    };

    video.onseeked = () => {
      window.clearTimeout(timeout);
      const w = video.videoWidth || 1280;
      const h = video.videoHeight || 720;
      const canvas = document.createElement('canvas');
      const thumbW = 480;
      const thumbH = Math.max(240, Math.round((h / w) * thumbW));
      canvas.width = thumbW;
      canvas.height = thumbH;
      const ctx = canvas.getContext('2d');
      let thumb = '';
      if (ctx) {
        ctx.drawImage(video, 0, 0, thumbW, thumbH);
        thumb = canvas.toDataURL('image/jpeg', 0.72);
      }
      resolve({
        durationSec: Math.max(1, video.duration || 10),
        width: w,
        height: h,
        thumbnailDataUrl: thumb,
      });
    };

    video.onerror = () => {
      window.clearTimeout(timeout);
      reject(new Error('صيغة الفيديو غير مدعومة في هذا المتصفح.'));
    };
  });
}

export async function extractLightweightMediaPayload(
  file: File,
  objectUrl: string,
  onProgress?: (label: string, percent: number) => void
): Promise<LightweightMediaPayload> {
  onProgress?.('قراءة أبعاد الفيديو والمدة الزمنية...', 15);
  const meta = await readVideoMetadata(objectUrl);

  onProgress?.('استخراج إطارات سريعة من الفيديو...', 35);
  const frames: ExtractedFrame[] = [];
  const maxFrames = 6;
  const stepSec = Math.max(10, Math.floor(meta.durationSec / maxFrames));
  const timestamps: number[] = [];
  for (let t = 0.5; t < meta.durationSec && timestamps.length < maxFrames; t += stepSec) {
    timestamps.push(Number(t.toFixed(1)));
  }
  if (timestamps.length === 0) timestamps.push(0.2);

  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;

  await new Promise<void>((resolve) => {
    video.onloadeddata = () => resolve();
    video.onerror = () => resolve();
    window.setTimeout(resolve, 1800);
  });

  const canvas = document.createElement('canvas');
  const targetW = 280;
  const targetH = Math.max(158, Math.round((meta.height / Math.max(1, meta.width)) * targetW));
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');

  for (let i = 0; i < timestamps.length; i++) {
    const t = timestamps[i];
    await new Promise<void>((resolve) => {
      let done = false;
      const timer = window.setTimeout(() => {
        if (!done) {
          done = true;
          resolve();
        }
      }, 650);
      video.onseeked = () => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        if (ctx) {
          ctx.drawImage(video, 0, 0, targetW, targetH);
          frames.push({
            timeSec: t,
            dataUrl: canvas.toDataURL('image/jpeg', 0.5),
          });
        }
        resolve();
      };
      try {
        video.currentTime = Math.min(meta.durationSec - 0.1, t);
      } catch {
        window.clearTimeout(timer);
        resolve();
      }
    });
    onProgress?.(`معالجة الإطار ${i + 1} من ${timestamps.length}...`, 35 + Math.round(((i + 1) / timestamps.length) * 30));
  }

  onProgress?.('ضغط المسار الصوتي للتحليل السريع...', 72);
  const audio = await extractCompressedMonoAudio(file);

  onProgress?.('إرسال الحزمة الخفيفة للذكاء الاصطناعي...', 88);
  return {
    durationSec: meta.durationSec,
    width: meta.width,
    height: meta.height,
    thumbnailDataUrl: meta.thumbnailDataUrl,
    frames,
    audioBase64: audio?.base64,
    audioMimeType: audio?.mimeType,
  };
}

/**
 * Generates a real playable 18-second sample studio video in browser memory
 * with animated visuals and harmonic voice-range audio so users can test
 * Web Audio Boost, Pitch Shift, Captions, and Export without uploading first.
 */
export async function createDemoVideoFile(): Promise<File> {
  const width = 1280;
  const height = 720;
  const durationMs = 14000;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');

  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  const audioCtx = new AudioCtx();
  const dest = audioCtx.createMediaStreamDestination();

  // Warm studio podcast harmonic speech-cadence synth
  const master = audioCtx.createGain();
  master.gain.value = 0.25;
  master.connect(dest);

  const osc1 = audioCtx.createOscillator();
  const osc2 = audioCtx.createOscillator();
  const filter = audioCtx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 420;
  filter.Q.value = 1.8;

  osc1.type = 'sawtooth';
  osc2.type = 'triangle';
  osc1.frequency.value = 135;
  osc2.frequency.value = 270;

  osc1.connect(filter);
  osc2.connect(filter);
  filter.connect(master);

  const canvasStream = canvas.captureStream(30);
  const combined = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
    ? 'video/webm;codecs=vp8,opus'
    : 'video/webm';

  const recorder = new MediaRecorder(combined, { mimeType, videoBitsPerSecond: 2_500_000 });
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  osc1.start();
  osc2.start();
  recorder.start(200);

  const start = performance.now();
  await new Promise<void>((resolve) => {
    const draw = () => {
      const elapsed = performance.now() - start;
      const t = elapsed / 1000;

      // Dynamic rhythmic pitch & amplitude modulation to make Booster & Pitch Shifter clearly audible
      const beat = Math.sin(t * 4.5);
      const syllable = Math.max(0.15, Math.abs(Math.sin(t * 3.1)));
      master.gain.setTargetAtTime(0.18 * syllable, audioCtx.currentTime, 0.03);
      osc1.frequency.setTargetAtTime(125 + beat * 24 + Math.sin(t * 1.4) * 18, audioCtx.currentTime, 0.04);
      osc2.frequency.setTargetAtTime(250 + beat * 48, audioCtx.currentTime, 0.04);

      const grad = ctx.createLinearGradient(0, 0, width, height);
      grad.addColorStop(0, '#0B1120');
      grad.addColorStop(0.5, '#172554');
      grad.addColorStop(1, '#090B0F');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      // Animated studio waveform rings & speaker silhouette
      const cx = width / 2;
      const cy = height / 2 - 20;
      for (let r = 0; r < 4; r++) {
        ctx.beginPath();
        ctx.arc(cx, cy, 90 + r * 38 + syllable * 22, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(250, 204, 21, ${0.32 - r * 0.07})`;
        ctx.lineWidth = 3;
        ctx.stroke();
      }

      // Studio speaker card
      ctx.fillStyle = '#0F172A';
      ctx.beginPath();
      ctx.arc(cx, cy, 78, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 4;
      ctx.stroke();

      // Equalizer bars
      for (let b = -10; b <= 10; b++) {
        const barH = 18 + Math.abs(Math.sin(t * 6 + b * 0.55)) * 72 * syllable;
        ctx.fillStyle = Math.abs(b) % 2 === 0 ? '#FACC15' : '#38BDF8';
        ctx.fillRect(cx + b * 22 - 6, cy + 165 - barH / 2, 12, barH);
      }

      ctx.fillStyle = '#E2E8F0';
      ctx.font = 'bold 34px Montserrat, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('PODCAST STUDIO SESSION', cx, cy + 255);
      ctx.fillStyle = '#94A3B8';
      ctx.font = '600 22px JetBrains Mono, monospace';
      ctx.fillText(`00:${String(Math.floor(t)).padStart(2, '0')} / 00:14`, cx, cy + 295);

      if (elapsed >= durationMs) {
        resolve();
        return;
      }
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
  });

  await new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
    recorder.stop();
  });

  try {
    osc1.stop();
    osc2.stop();
    await audioCtx.close();
  } catch {}

  const blob = new Blob(chunks, { type: 'video/webm' });
  return new File([blob], 'OpusClip_Podcast_Sample.webm', { type: 'video/webm' });
}
