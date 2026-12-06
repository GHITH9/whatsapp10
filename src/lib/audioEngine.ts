import type { AudioSettings, OriginalAudioLanguage } from '../types/opus';

export function applyVideoAudioTrackLanguage(
  video: HTMLVideoElement | null,
  language: OriginalAudioLanguage
) {
  if (!video || language === 'auto') return;
  const tracks = (
    video as unknown as {
      audioTracks?: ArrayLike<{ language?: string; label?: string; enabled: boolean }>;
    }
  ).audioTracks;
  if (!tracks || tracks.length <= 1) return;

  const target = language.toLowerCase();
  let matchedIndex = -1;
  for (let i = 0; i < tracks.length; i++) {
    const lang = String(tracks[i].language || '').toLowerCase();
    const label = String(tracks[i].label || '').toLowerCase();
    if (
      lang === target ||
      lang.startsWith(`${target}-`) ||
      (target === 'en' && (label.includes('english') || label.includes('orig'))) ||
      (target === 'ar' && (label.includes('arabic') || label.includes('عرب'))) ||
      (target === 'es' && (label.includes('spanish') || label.includes('español'))) ||
      (target === 'fr' && (label.includes('french') || label.includes('français')))
    ) {
      matchedIndex = i;
      break;
    }
  }

  if (matchedIndex >= 0) {
    for (let i = 0; i < tracks.length; i++) {
      tracks[i].enabled = i === matchedIndex;
    }
  }
}

export interface StudioAudioGraph {
  context: AudioContext;
  humFilter: BiquadFilterNode;
  bassFilter: BiquadFilterNode;
  vocalFilter: BiquadFilterNode;
  trebleFilter: BiquadFilterNode;
  gainNode: GainNode;
  compressor: DynamicsCompressorNode;
  analyser: AnalyserNode;
  applySettings: (settings: AudioSettings, videoElement?: HTMLVideoElement | null) => void;
  getLevel: () => number;
  connectExtraDestination: (dest: AudioNode) => void;
  disconnectExtraDestination: (dest: AudioNode) => void;
  resume: () => Promise<void>;
  dispose: () => void;
}

const elementGraphCache = new WeakMap<HTMLMediaElement, StudioAudioGraph>();

function setParamSmooth(param: AudioParam, value: number, context: AudioContext) {
  const now = context.currentTime;
  if (context.state === 'running') {
    param.setTargetAtTime(value, now, 0.02);
  } else {
    param.setValueAtTime(value, now);
  }
}

function createStudioReverbImpulse(context: AudioContext): AudioBuffer {
  const rate = context.sampleRate;
  const durationSec = 0.42;
  const length = Math.floor(rate * durationSec);
  const impulse = context.createBuffer(2, length, rate);
  for (let ch = 0; ch < 2; ch++) {
    const data = impulse.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const decay = Math.pow(1 - i / length, 2.8);
      data[i] = (Math.random() * 2 - 1) * decay;
    }
  }
  return impulse;
}

export function buildAudioGraphForElement(mediaElement: HTMLMediaElement): StudioAudioGraph {
  const existing = elementGraphCache.get(mediaElement);
  if (existing && existing.context.state !== 'closed') {
    mediaElement.muted = false;
    mediaElement.volume = 1;
    return existing;
  }

  // Ensure full unmuted signal enters MediaElementAudioSourceNode
  mediaElement.muted = false;
  mediaElement.volume = 1;

  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const context = new AudioCtx();
  const source = context.createMediaElementSource(mediaElement);

  const humFilter = context.createBiquadFilter();
  humFilter.type = 'highpass';
  humFilter.frequency.value = 10;
  humFilter.Q.value = 0.7;

  const bassFilter = context.createBiquadFilter();
  bassFilter.type = 'lowshelf';
  bassFilter.frequency.value = 100;

  const vocalFilter = context.createBiquadFilter();
  vocalFilter.type = 'peaking';
  vocalFilter.frequency.value = 1500;
  vocalFilter.Q.value = 1.0;

  const trebleFilter = context.createBiquadFilter();
  trebleFilter.type = 'highshelf';
  trebleFilter.frequency.value = 6000;

  const gainNode = context.createGain();

  const dryGain = context.createGain();
  dryGain.gain.value = 1.0;

  const convolver = context.createConvolver();
  convolver.buffer = createStudioReverbImpulse(context);
  const reverbWetGain = context.createGain();
  reverbWetGain.gain.value = 0;

  const mixBus = context.createGain();
  mixBus.gain.value = 1.0;

  const compressor = context.createDynamicsCompressor();
  const limiter = context.createDynamicsCompressor();
  limiter.threshold.value = -1.2;
  limiter.knee.value = 2;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.08;

  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  analyser.smoothingTimeConstant = 0.72;

  // Chain: source -> humFilter(80Hz) -> 3-Band EQ (100Hz / 1.5kHz / 6kHz) -> GainNode(50%-400%) -> Dry/Reverb Mix -> Compressor -> Limiter -> Analyser -> Destination
  source.connect(humFilter);
  humFilter.connect(bassFilter);
  bassFilter.connect(vocalFilter);
  vocalFilter.connect(trebleFilter);
  trebleFilter.connect(gainNode);

  gainNode.connect(dryGain);
  dryGain.connect(mixBus);

  gainNode.connect(convolver);
  convolver.connect(reverbWetGain);
  reverbWetGain.connect(mixBus);

  mixBus.connect(compressor);
  compressor.connect(limiter);
  limiter.connect(analyser);
  analyser.connect(context.destination);

  const meterData = new Uint8Array(analyser.frequencyBinCount);

  const graph: StudioAudioGraph = {
    context,
    humFilter,
    bassFilter,
    vocalFilter,
    trebleFilter,
    gainNode,
    compressor,
    analyser,
    applySettings: (settings: AudioSettings, videoEl?: HTMLVideoElement | null) => {
      if (context.state === 'suspended') {
        context.resume().catch(() => {});
      }

      setParamSmooth(humFilter.frequency, settings.humFilterEnabled ? 80 : 10, context);
      setParamSmooth(bassFilter.gain, settings.bassBoostDb, context);
      setParamSmooth(vocalFilter.gain, settings.vocalClarityDb, context);
      setParamSmooth(trebleFilter.gain, settings.trebleBoostDb ?? 0, context);

      const linearGain = Math.max(0.5, Math.min(4.0, settings.gainPercent / 100));
      setParamSmooth(gainNode.gain, linearGain, context);

      setParamSmooth(reverbWetGain.gain, settings.reverbEnabled ? 0.18 : 0, context);

      if (settings.compressorMode === 'heavy') {
        setParamSmooth(compressor.threshold, -24, context);
        setParamSmooth(compressor.knee, 10, context);
        setParamSmooth(compressor.ratio, 10, context);
        setParamSmooth(compressor.attack, 0.002, context);
        setParamSmooth(compressor.release, 0.14, context);
      } else if (settings.compressorMode === 'medium') {
        setParamSmooth(compressor.threshold, -18, context);
        setParamSmooth(compressor.knee, 12, context);
        setParamSmooth(compressor.ratio, 8, context);
        setParamSmooth(compressor.attack, 0.003, context);
        setParamSmooth(compressor.release, 0.16, context);
      } else {
        setParamSmooth(compressor.threshold, -2, context);
        setParamSmooth(compressor.knee, 4, context);
        setParamSmooth(compressor.ratio, 1.5, context);
      }

      const targetVideo = videoEl ?? (mediaElement instanceof HTMLVideoElement ? mediaElement : null);
      if (targetVideo) {
        targetVideo.muted = false;
        targetVideo.volume = 1;

        const hasPitchShift = Math.abs(settings.pitchPercent) > 0;
        const preserve = !hasPitchShift;

        const mediaWithPitch = targetVideo as HTMLVideoElement & {
          mozPreservesPitch?: boolean;
          webkitPreservesPitch?: boolean;
        };
        mediaWithPitch.preservesPitch = preserve;
        mediaWithPitch.mozPreservesPitch = preserve;
        mediaWithPitch.webkitPreservesPitch = preserve;

        const pitchMultiplier = 1 + settings.pitchPercent / 100;
        const effectiveRate = hasPitchShift
          ? pitchMultiplier * settings.speed
          : settings.speed;
        targetVideo.playbackRate = Math.max(0.7, Math.min(1.45, effectiveRate));
      }
    },
    getLevel: () => {
      analyser.getByteTimeDomainData(meterData);
      let maxDev = 0;
      for (let i = 0; i < meterData.length; i++) {
        const dev = Math.abs(meterData[i] - 128) / 128;
        if (dev > maxDev) maxDev = dev;
      }
      return Math.min(1, maxDev * 1.6);
    },
    connectExtraDestination: (dest: AudioNode) => {
      try {
        analyser.connect(dest);
      } catch {}
    },
    disconnectExtraDestination: (dest: AudioNode) => {
      try {
        analyser.disconnect(dest);
      } catch {}
    },
    resume: async () => {
      if (context.state === 'suspended') {
        await context.resume();
      }
    },
    dispose: () => {
      elementGraphCache.delete(mediaElement);
      try {
        if (context.state !== 'closed') {
          context.close().catch(() => {});
        }
      } catch {}
    },
  };

  elementGraphCache.set(mediaElement, graph);
  return graph;
}
