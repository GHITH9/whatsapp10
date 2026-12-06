import React from 'react';
import {
  AudioLines,
  FlipHorizontal2,
  Gauge,
  Headphones,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Volume2,
  VolumeX,
  ZoomIn,
} from 'lucide-react';
import { AUDIO_PRESETS, DEFAULT_AUDIO_SETTINGS } from '../lib/smartSplitFallback';
import type { AudioPresetId, AudioSettings, VisualShieldSettings } from '../types/opus';

interface AudioShieldControlsProps {
  audioSettings: AudioSettings;
  onChangeAudio: (next: AudioSettings) => void;
  visualShield: VisualShieldSettings;
  onChangeVisualShield: (next: VisualShieldSettings) => void;
  compact?: boolean;
  liveVuLevel?: number;
}

function gainPercentToDb(gainPercent: number): string {
  const db = 20 * Math.log10(Math.max(0.5, gainPercent / 100));
  const clamped = Math.max(-6, Math.min(18, db));
  return `${clamped >= 0 ? '+' : ''}${clamped.toFixed(1)} dB`;
}

export default function AudioShieldControls({
  audioSettings,
  onChangeAudio,
  visualShield,
  onChangeVisualShield,
  compact = false,
  liveVuLevel = 0,
}: AudioShieldControlsProps) {
  const applyPreset = (presetId: Exclude<AudioPresetId, 'none'>) => {
    const preset = AUDIO_PRESETS[presetId];
    onChangeAudio({
      ...preset.settings,
      activePreset: presetId,
    });
  };

  const resetAudio = () => {
    onChangeAudio({ ...DEFAULT_AUDIO_SETTINGS });
  };

  const updateField = <K extends keyof AudioSettings>(key: K, value: AudioSettings[K]) => {
    onChangeAudio({
      ...audioSettings,
      [key]: value,
      activePreset: 'none',
    });
  };

  const boostDbNumber = Math.max(0, Math.min(18, 20 * Math.log10(Math.max(1, audioSettings.gainPercent / 100))));
  const liveDbFill = Math.min(100, Math.round((liveVuLevel > 0.02 ? liveVuLevel : boostDbNumber / 18) * 100));

  return (
    <div dir="rtl" className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Volume2 className="w-4 h-4 text-[#C8FA32] shrink-0" />
          <h3 className="text-sm font-bold text-white">استوديو التحكم بالصوت والتضخيم الاحترافي</h3>
        </div>
        <button
          type="button"
          onClick={resetAudio}
          className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <RotateCcw className="w-3 h-3" />
          <span>إعادة ضبط</span>
        </button>
      </div>

      {/* Pro Audio Effects & Presets */}
      <div className={compact ? 'grid grid-cols-1 gap-2' : 'grid grid-cols-1 md:grid-cols-3 gap-2.5'}>
        {(Object.keys(AUDIO_PRESETS) as Array<Exclude<AudioPresetId, 'none'>>).map((key) => {
          const preset = AUDIO_PRESETS[key];
          const active = audioSettings.activePreset === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => applyPreset(key)}
              className={`text-right rounded-lg border px-3 py-2.5 transition-colors cursor-pointer ${
                active
                  ? 'bg-[#C8FA32]/12 border-[#C8FA32] text-white'
                  : 'bg-[#0E0F12] border-[#262932] text-zinc-300 hover:border-zinc-500 hover:text-white'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold truncate">
                  {preset.emoji} {preset.labelAr}
                </span>
                {active && (
                  <span className="text-[10px] font-bold text-[#C8FA32] shrink-0">مفعّل</span>
                )}
              </div>
              <p className="mt-1 text-[11px] text-zinc-400 truncate" dir="ltr">
                {preset.subtitleAr}
              </p>
            </button>
          );
        })}
      </div>

      {/* Studio Ambience & Noise Gate Toggles */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => updateField('reverbEnabled', !audioSettings.reverbEnabled)}
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs transition-colors cursor-pointer ${
            audioSettings.reverbEnabled
              ? 'bg-[#C8FA32]/12 border-[#C8FA32] text-[#C8FA32]'
              : 'bg-[#0E0F12] border-[#262932] text-zinc-300 hover:border-zinc-500'
          }`}
        >
          <span className="flex items-center gap-1.5 font-medium truncate">
            <Headphones className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">🎧 صدى استوديو خفيف</span>
          </span>
          <span className="text-[11px] font-bold shrink-0">
            {audioSettings.reverbEnabled ? 'مفعّل' : 'معطّل'}
          </span>
        </button>

        <button
          type="button"
          onClick={() => updateField('humFilterEnabled', !audioSettings.humFilterEnabled)}
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs transition-colors cursor-pointer ${
            audioSettings.humFilterEnabled
              ? 'bg-[#C8FA32]/12 border-[#C8FA32] text-[#C8FA32]'
              : 'bg-[#0E0F12] border-[#262932] text-zinc-300 hover:border-zinc-500'
          }`}
        >
          <span className="flex items-center gap-1.5 font-medium truncate">
            <VolumeX className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">🔇 عزل الضوضاء (80Hz)</span>
          </span>
          <span className="text-[11px] font-bold shrink-0">
            {audioSettings.humFilterEnabled ? 'مفعّل' : 'معطّل'}
          </span>
        </button>
      </div>

      {/* Master Gain + 3-Band EQ + Pitch & Speed Sliders */}
      <div className="space-y-3 rounded-lg bg-[#0E0F12] border border-[#262932] p-3.5">
        {/* Custom Master Volume Amplifier (50% - 400%) + Live dB Meter */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs gap-2">
            <span className="font-medium text-zinc-200 flex items-center gap-1.5">
              <Volume2 className="w-3.5 h-3.5 text-[#C8FA32]" />
              تضخيم الصوت اليدوي
            </span>
            <div className="flex items-center gap-2 shrink-0" dir="ltr">
              <span className="font-mono tabular-nums text-[11px] text-emerald-400 font-semibold">
                {gainPercentToDb(audioSettings.gainPercent)}
              </span>
              <span className="font-mono tabular-nums font-bold text-[#C8FA32]">
                {audioSettings.gainPercent}%
              </span>
            </div>
          </div>
          <input
            type="range"
            min={50}
            max={400}
            step={5}
            value={audioSettings.gainPercent}
            onChange={(e) => updateField('gainPercent', Number(e.target.value))}
            className="w-full studio-slider"
          />
          <div className="flex items-center gap-2 pt-0.5">
            <span className="text-[10px] text-zinc-500 shrink-0" dir="ltr">+0 dB</span>
            <div className="flex-1 h-1.5 rounded-full bg-zinc-800 overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-sky-400 via-emerald-400 to-[#C8FA32] transition-all duration-100"
                style={{ width: `${liveDbFill}%` }}
              />
            </div>
            <span className="text-[10px] text-zinc-500 shrink-0" dir="ltr">+18 dB</span>
          </div>
          <div className="flex items-center justify-between text-[10px] text-zinc-500">
            <span>مانع تشويش تلقائي (Limiter)</span>
            <span dir="ltr" className="tabular-nums">50% — 400%</span>
          </div>
        </div>

        {/* 3-Band Manual Equalizer (-12dB to +15dB) */}
        <div className="space-y-2.5 pt-2.5 border-t border-[#262932]">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-200">
            <AudioLines className="w-3.5 h-3.5 text-[#C8FA32]" />
            <span>معادل الصوت اليدوي (3-Band EQ)</span>
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-zinc-300">Bass / تضخيم البيس والعمق (100Hz)</span>
              <span dir="ltr" className="font-mono tabular-nums text-[#C8FA32] font-semibold">
                {audioSettings.bassBoostDb > 0 ? `+${audioSettings.bassBoostDb}` : audioSettings.bassBoostDb} dB
              </span>
            </div>
            <input
              type="range"
              min={-12}
              max={15}
              step={1}
              value={audioSettings.bassBoostDb}
              onChange={(e) => updateField('bassBoostDb', Number(e.target.value))}
              className="w-full studio-slider"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-zinc-300">Mid / وضوح الصوت البشري (1.5kHz)</span>
              <span dir="ltr" className="font-mono tabular-nums text-[#C8FA32] font-semibold">
                {audioSettings.vocalClarityDb > 0 ? `+${audioSettings.vocalClarityDb}` : audioSettings.vocalClarityDb} dB
              </span>
            </div>
            <input
              type="range"
              min={-12}
              max={15}
              step={1}
              value={audioSettings.vocalClarityDb}
              onChange={(e) => updateField('vocalClarityDb', Number(e.target.value))}
              className="w-full studio-slider"
            />
          </div>

          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-zinc-300">Treble / حدة ونقاء الصوت (6kHz)</span>
              <span dir="ltr" className="font-mono tabular-nums text-[#C8FA32] font-semibold">
                {(audioSettings.trebleBoostDb ?? 0) > 0
                  ? `+${audioSettings.trebleBoostDb}`
                  : audioSettings.trebleBoostDb ?? 0}{' '}
                dB
              </span>
            </div>
            <input
              type="range"
              min={-12}
              max={15}
              step={1}
              value={audioSettings.trebleBoostDb ?? 0}
              onChange={(e) => updateField('trebleBoostDb', Number(e.target.value))}
              className="w-full studio-slider"
            />
          </div>
        </div>

        {/* Anti-Copyright Pitch Shift (-20% to +20%) */}
        <div className="space-y-1.5 pt-2 border-t border-[#262932]">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-zinc-200 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#C8FA32]" />
              تغيير نبرة الصوت للحقوق
            </span>
            <span dir="ltr" className="font-mono tabular-nums font-bold text-[#C8FA32]">
              {audioSettings.pitchPercent > 0
                ? `+${audioSettings.pitchPercent}%`
                : `${audioSettings.pitchPercent}%`}
            </span>
          </div>
          <input
            type="range"
            min={-20}
            max={20}
            step={1}
            value={audioSettings.pitchPercent}
            onChange={(e) => updateField('pitchPercent', Number(e.target.value))}
            className="w-full studio-slider"
          />
          <div className="flex items-center justify-between text-[10px] text-zinc-500">
            <span>نبرة أعمق (-20%)</span>
            <span>طبيعي (0%)</span>
            <span>نبرة أحد (+20%)</span>
          </div>
        </div>

        {/* Playback Speed (0.85x to 1.25x) */}
        <div className="space-y-1.5 pt-2 border-t border-[#262932]">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-zinc-200 flex items-center gap-1.5">
              <Gauge className="w-3.5 h-3.5 text-zinc-300" />
              سرعة الصوت والفيديو
            </span>
            <span dir="ltr" className="font-mono tabular-nums font-bold text-white">
              {audioSettings.speed.toFixed(2)}x
            </span>
          </div>
          <input
            type="range"
            min={0.85}
            max={1.25}
            step={0.01}
            value={audioSettings.speed}
            onChange={(e) => updateField('speed', Number(e.target.value))}
            className="w-full studio-slider"
          />
          <div className="flex items-center justify-between text-[10px] text-zinc-500" dir="ltr">
            <span>0.85x</span>
            <span>1.00x</span>
            <span>1.25x</span>
          </div>
        </div>

        {/* Dynamics Compressor Mode */}
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#262932]">
          <span className="text-xs text-zinc-300 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-zinc-400" />
            محدد الضغط الصوتي
          </span>
          <div className="flex items-center gap-1 p-0.5 rounded-md bg-[#16181D] border border-[#262932]">
            {([
              { id: 'off', label: 'إيقاف' },
              { id: 'medium', label: 'متوازن' },
              { id: 'heavy', label: 'بث قوي' },
            ] as const).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => updateField('compressorMode', m.id)}
                className={`px-2 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  audioSettings.compressorMode === m.id
                    ? 'bg-[#C8FA32] text-[#0E0F12] font-bold'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Visual Anti-Copyright Toggles */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() =>
            onChangeVisualShield({
              ...visualShield,
              mirrorHorizontal: !visualShield.mirrorHorizontal,
            })
          }
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-xs transition-colors cursor-pointer ${
            visualShield.mirrorHorizontal
              ? 'bg-[#C8FA32]/12 border-[#C8FA32] text-[#C8FA32]'
              : 'bg-[#0E0F12] border-[#262932] text-zinc-300 hover:border-zinc-500'
          }`}
        >
          <span className="flex items-center gap-2 font-medium">
            <FlipHorizontal2 className="w-3.5 h-3.5 shrink-0" />
            <span>عكس الصورة أفقياً</span>
          </span>
          <span className="text-[11px] font-bold">
            {visualShield.mirrorHorizontal ? 'مفعّل' : 'معطّل'}
          </span>
        </button>

        <button
          type="button"
          onClick={() =>
            onChangeVisualShield({
              ...visualShield,
              microZoom: !visualShield.microZoom,
            })
          }
          className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-xs transition-colors cursor-pointer ${
            visualShield.microZoom
              ? 'bg-[#C8FA32]/12 border-[#C8FA32] text-[#C8FA32]'
              : 'bg-[#0E0F12] border-[#262932] text-zinc-300 hover:border-zinc-500'
          }`}
        >
          <span className="flex items-center gap-2 font-medium">
            <ZoomIn className="w-3.5 h-3.5 shrink-0" />
            <span>تكبير ديناميكي 104%</span>
          </span>
          <span className="text-[11px] font-bold">
            {visualShield.microZoom ? 'مفعّل' : 'معطّل'}
          </span>
        </button>
      </div>
    </div>
  );
}
