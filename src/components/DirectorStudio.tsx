import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  Film,
  History,
  Loader2,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { assembleCinematicVideoInBrowser } from '../lib/cinematicVideoAssembler';

export interface DirectorOutputPackage {
  masterVideoPrompt: string;
  voiceoverScript: string;
  vocalDirection: string;
  foleyAndSfx: string;
  cameraAndLightingSpecs: string;
}

interface SavedDirectorEntry {
  id: string;
  idea: string;
  targetModel: string;
  dialect: string;
  createdAt: string;
  pkg: DirectorOutputPackage;
}

const STORAGE_KEY = 'cinema_prompt_studio_history_v2';

const TARGET_MODELS = [
  { id: 'veo-2', label: 'Google Veo 2' },
  { id: 'sora', label: 'Sora' },
  { id: 'runway-gen3', label: 'Runway Gen-3' },
  { id: 'universal', label: 'Universal' },
] as const;

const DIALECT_OPTIONS = [
  { id: 'saudi', label: 'سعودي طبيعي' },
  { id: 'gulf', label: 'خليجي' },
  { id: 'egyptian', label: 'مصري' },
  { id: 'levantine', label: 'شامي' },
  { id: 'msa', label: 'فصحى سينمائية' },
  { id: 'english', label: 'إنجليزي' },
  { id: 'silent', label: 'صامت (SFX فقط)' },
] as const;

const MOOD_OPTIONS = [
  { id: 'auto', label: 'تلقائي حسب المشهد' },
  { id: 'golden-hour', label: 'ساعة ذهبية طبيعية' },
  { id: 'dramatic-cinema', label: 'إضاءة سينمائية درامية' },
  { id: 'night-neon', label: 'نيون ليلي واقعي' },
  { id: 'soft-window', label: 'ضوء نافذة ناعم' },
] as const;

const CAMERA_OPTIONS = [
  { id: 'auto', label: 'تلقائي حسب المشهد' },
  { id: 'handheld', label: 'كاميرا محمولة بواقعية (Handheld)' },
  { id: 'slow-dolly-in', label: 'تتبع سينمائي بطيء (Slow Dolly-In)' },
  { id: 'static-shallow-dof', label: 'لقطة ثابتة بعمق ميدان ضيق' },
  { id: 'drone', label: 'تصوير جوي سينمائي (Drone)' },
] as const;

const PRESET_SCENES = [
  {
    id: 'desert-coffee',
    title: 'قهوة في صحراء العلا وقت الغروب',
    idea: 'رجل بدوي مسن يصب القهوة العربية في دلة نحاسية داخل خيمة وسط صحراء العلا وقت الغروب، مع هبوب نسيم خفيف يحرك أطراف الشماغ وصوت حطب النار.',
  },
  {
    id: 'rainy-cafe',
    title: 'لقاء صامت في مقهى ليلي ممطر',
    idea: 'شاب يجلس بجانب زجاج مقهى دافئ ليلاً بينما تنهمر قطرات المطر على النافذة وتنعكس أضواء الشارع الرطب على وجهه المتعب وهو يتنهد قبل أن يتحدث.',
  },
  {
    id: 'watchmaker-bench',
    title: 'صانع ساعات في ورشة قديمة',
    idea: 'حرفي صانع ساعات ينحني فوق طاولة خشبية قديمة تحت ضوء نافذة صباحي ناعم، يثبت ترساً صغيراً بملقط دقيق مع صوت تكتكة الساعات في الغرفة.',
  },
] as const;

function copyTextWithFallback(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).catch(() => legacyCopy(text));
  }
  return legacyCopy(text);
}

function legacyCopy(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      if (ok) resolve();
      else reject(new Error('Copy command failed'));
    } catch (err) {
      reject(err);
    }
  });
}

interface DirectorStudioProps {
  resetSignal?: number;
}

export default function DirectorStudio({ resetSignal = 0 }: DirectorStudioProps) {
  const [idea, setIdea] = useState('');
  const [targetModel, setTargetModel] = useState<string>('veo-2');
  const [dialect, setDialect] = useState<string>('saudi');
  const [visualMood, setVisualMood] = useState<string>('auto');
  const [cameraStyle, setCameraStyle] = useState<string>('auto');

  const [isGenerating, setIsGenerating] = useState(false);
  const [errorBanner, setErrorBanner] = useState<{
    headline: string;
    jsonMessage: string;
  } | null>(null);
  const [output, setOutput] = useState<DirectorOutputPackage | null>(null);
  const [isRenderingVideo, setIsRenderingVideo] = useState(false);
  const [renderPhaseText, setRenderPhaseText] = useState('');
  const [renderProgress, setRenderProgress] = useState(0);
  const [renderedFrames, setRenderedFrames] = useState<string[]>([]);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [videoFileExt, setVideoFileExt] = useState<'mp4' | 'webm'>('webm');
  const [videoModelUsed, setVideoModelUsed] = useState<string | null>(null);
  const [videoErrorBanner, setVideoErrorBanner] = useState<{
    headline: string;
    jsonMessage: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [history, setHistory] = useState<SavedDirectorEntry[]>([]);
  const copyTimerRef = useRef<number | null>(null);
  const ideaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as SavedDirectorEntry[];
        if (Array.isArray(parsed)) {
          setHistory(parsed.slice(0, 8));
        }
      }
    } catch {
      // Ignore storage read failure
    }
  }, []);

  useEffect(() => {
    if (resetSignal > 0) {
      setIdea('');
      setTargetModel('veo-2');
      setDialect('saudi');
      setVisualMood('auto');
      setCameraStyle('auto');
      setErrorBanner(null);
      setOutput(null);
      clearRenderedVideoState();
      ideaRef.current?.focus();
    }
  }, [resetSignal]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      if (videoUrl && videoUrl.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(videoUrl);
        } catch {}
      }
    };
  }, [videoUrl]);

  const clearRenderedVideoState = () => {
    setVideoUrl((prev) => {
      if (prev && prev.startsWith('blob:')) {
        try {
          URL.revokeObjectURL(prev);
        } catch {}
      }
      return null;
    });
    setRenderedFrames([]);
    setVideoModelUsed(null);
    setVideoErrorBanner(null);
    setRenderPhaseText('');
    setRenderProgress(0);
  };

  const persistHistory = (items: SavedDirectorEntry[]) => {
    setHistory(items);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {
      // Ignore storage write failure
    }
  };

  const handleCopy = async (key: string, value: string) => {
    try {
      await copyTextWithFallback(value);
      setCopiedKey(key);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey((curr) => (curr === key ? null : curr));
      }, 2000);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleSelectPreset = (presetIdea: string) => {
    setIdea(presetIdea);
    setErrorBanner(null);
    ideaRef.current?.focus();
  };

  const handleGenerate = async () => {
    const trimmedIdea = idea.trim();
    if (!trimmedIdea) {
      setErrorBanner({
        headline: 'يرجى إدخال وصف المشهد أولاً قبل التوليد.',
        jsonMessage: JSON.stringify({ error: 'Scene idea is required.' }),
      });
      return;
    }

    setIsGenerating(true);
    setErrorBanner(null);
    clearRenderedVideoState();

    try {
      const response = await fetch('/api/director/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idea: trimmedIdea,
          targetModel,
          dialect,
          visualMood,
          cameraStyle,
        }),
      });

      const rawText = await response.text();
      const trimmed = rawText.trim();

      if (trimmed.startsWith('<')) {
        setErrorBanner({
          headline: 'تعذر الاتصال بنقطة الخادم (/api/director/generate).',
          jsonMessage: JSON.stringify({
            error: `Unexpected HTML response (HTTP ${response.status})`,
          }),
        });
        return;
      }

      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = trimmed ? (JSON.parse(trimmed) as Record<string, unknown>) : null;
      } catch {
        setErrorBanner({
          headline: 'تعذر تحليل استجابة الخادم كبيانات JSON صالحة.',
          jsonMessage: trimmed || JSON.stringify({ error: 'Invalid JSON response' }),
        });
        return;
      }

      if (!response.ok) {
        const serverErr =
          typeof parsed?.error === 'string' && parsed.error
            ? parsed.error
            : `HTTP ${response.status}`;
        setErrorBanner({
          headline: `تعذر توليد حزمة الإنتاج السينمائي (رمز الحالة ${response.status}).`,
          jsonMessage: JSON.stringify({ error: serverErr }),
        });
        return;
      }

      if (
        !parsed ||
        typeof parsed.masterVideoPrompt !== 'string' ||
        typeof parsed.voiceoverScript !== 'string' ||
        typeof parsed.vocalDirection !== 'string' ||
        typeof parsed.foleyAndSfx !== 'string' ||
        typeof parsed.cameraAndLightingSpecs !== 'string'
      ) {
        setErrorBanner({
          headline: 'استجابة النموذج غير مكتملة. يرجى إعادة المحاولة.',
          jsonMessage: JSON.stringify({ error: 'Incomplete production package fields.' }),
        });
        return;
      }

      const pkg: DirectorOutputPackage = {
        masterVideoPrompt: parsed.masterVideoPrompt,
        voiceoverScript: parsed.voiceoverScript,
        vocalDirection: parsed.vocalDirection,
        foleyAndSfx: parsed.foleyAndSfx,
        cameraAndLightingSpecs: parsed.cameraAndLightingSpecs,
      };

      setOutput(pkg);

      const modelLabel =
        TARGET_MODELS.find((m) => m.id === targetModel)?.label || targetModel;
      const dialectLabel =
        DIALECT_OPTIONS.find((d) => d.id === dialect)?.label || dialect;

      const entry: SavedDirectorEntry = {
        id: `${Date.now()}`,
        idea: trimmedIdea,
        targetModel: modelLabel,
        dialect: dialectLabel,
        createdAt: new Date().toLocaleTimeString('ar-SA', {
          hour: '2-digit',
          minute: '2-digit',
        }),
        pkg,
      };
      persistHistory([entry, ...history.filter((h) => h.idea !== trimmedIdea)].slice(0, 8));
    } catch (err: any) {
      const msg = err?.message || 'Network connection failed';
      setErrorBanner({
        headline: 'حدث خطأ أثناء الاتصال بالخادم.',
        jsonMessage: JSON.stringify({ error: msg }),
      });
    } finally {
      setIsGenerating(false);
    }
  };

  const handleRenderVideo = async () => {
    if (!output) return;
    setIsRenderingVideo(true);
    clearRenderedVideoState();
    setRenderPhaseText('جاري توليد 3 لقطات سينمائية متتابعة والتعليق الصوتي...');
    setRenderProgress(15);

    try {
      const response = await fetch('/api/director/render-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          masterVideoPrompt: output.masterVideoPrompt,
          voiceoverScript: output.voiceoverScript,
          vocalDirection: output.vocalDirection,
          foleyAndSfx: output.foleyAndSfx,
          cameraAndLightingSpecs: output.cameraAndLightingSpecs,
          dialect,
        }),
      });

      const rawText = await response.text();
      const trimmed = rawText.trim();

      if (trimmed.startsWith('<')) {
        setVideoErrorBanner({
          headline: 'تعذر الاتصال بنقطة الخادم (/api/director/render-video).',
          jsonMessage: JSON.stringify({
            error: `Unexpected HTML response (HTTP ${response.status})`,
          }),
        });
        return;
      }

      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = trimmed ? (JSON.parse(trimmed) as Record<string, unknown>) : null;
      } catch {
        setVideoErrorBanner({
          headline: 'تعذر تحليل استجابة خادم إنتاج الفيديو كبيانات JSON صالحة.',
          jsonMessage: trimmed || JSON.stringify({ error: 'Invalid JSON response' }),
        });
        return;
      }

      if (!response.ok) {
        const serverErr =
          typeof parsed?.error === 'string' && parsed.error
            ? parsed.error
            : `HTTP ${response.status}`;
        setVideoErrorBanner({
          headline: `تعذر توليد مشاهد الفيديو والصوت (رمز الحالة ${response.status}).`,
          jsonMessage: JSON.stringify({ error: serverErr }),
        });
        return;
      }

      const frames = Array.isArray(parsed?.frames)
        ? parsed.frames.filter((f): f is string => typeof f === 'string' && f.length > 0)
        : [];
      const audioUrl =
        typeof parsed?.audioUrl === 'string' && parsed.audioUrl ? parsed.audioUrl : null;
      const isSilent = Boolean(parsed?.isSilent) || dialect === 'silent';

      if (frames.length === 0) {
        setVideoErrorBanner({
          headline: 'لم يتم استلام إطارات مرئية صالحة من الخادم.',
          jsonMessage: JSON.stringify({ error: 'No cinematic keyframes returned.' }),
        });
        return;
      }

      if (!isSilent && !audioUrl) {
        setVideoErrorBanner({
          headline: 'تعذر توليد الصوت الطبيعي للتعليق الصوتي عبر Gemini.',
          jsonMessage: JSON.stringify({ error: 'Missing Gemini audio data URL.' }),
        });
        return;
      }

      setRenderedFrames(frames);
      setRenderPhaseText('جاري تحريك الكاميرا (Ken Burns) ومزامنة مدة الفيديو مع الصوت...');
      setRenderProgress(35);

      const assembled = await assembleCinematicVideoInBrowser({
        frames,
        audioUrl,
        voiceoverScript: output.voiceoverScript,
        foleyAndSfx: output.foleyAndSfx,
        onProgress: (pct) => {
          setRenderProgress(35 + Math.round(pct * 0.65));
        },
      });

      const frameModel =
        typeof parsed?.frameModelUsed === 'string' ? parsed.frameModelUsed : '';
      const audioModel =
        typeof parsed?.audioModelUsed === 'string' ? parsed.audioModelUsed : '';
      const combinedModelLabel = [frameModel, audioModel].filter(Boolean).join(' + ');

      setVideoUrl(assembled.videoUrl);
      setVideoFileExt(assembled.fileExtension);
      setVideoModelUsed(combinedModelLabel || null);
    } catch (err: any) {
      const msg = err?.message || 'Network or browser assembly error';
      setVideoErrorBanner({
        headline: 'حدث خطأ أثناء إنتاج أو تركيب الفيديو.',
        jsonMessage: JSON.stringify({ error: msg }),
      });
    } finally {
      setIsRenderingVideo(false);
    }
  };

  const fullPackageText = output
    ? [
        `🎬 MASTER VIDEO PROMPT:\n${output.masterVideoPrompt}`,
        `🎙️ VOICEOVER SCRIPT:\n${output.voiceoverScript}\n\nVOCAL DIRECTION:\n${output.vocalDirection}`,
        `🔊 FOLEY & AMBIENT SFX:\n${output.foleyAndSfx}`,
        `🎥 CAMERA & LIGHTING SPECS:\n${output.cameraAndLightingSpecs}`,
      ].join('\n\n---\n\n')
    : '';

  const voiceoverCombinedText = output
    ? `Voiceover Script:\n${output.voiceoverScript}\n\nVocal Direction:\n${output.vocalDirection}`
    : '';

  return (
    <div className="space-y-8" dir="rtl">
      {/* Studio Intro */}
      <section className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[#222630] pb-6">
        <div className="space-y-2 max-w-2xl">
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <span>إخراج سينمائي</span>
            <span aria-hidden="true">·</span>
            <span>فيزياء الكاميرا والعدسات</span>
            <span aria-hidden="true">·</span>
            <span>هندسة الصوت الواقعي</span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white tracking-tight text-balance">
            مولد أوامر السينما والصوت الواقعي
          </h1>
          <p className="text-sm text-zinc-400 leading-relaxed">
            اكتب فكرة المشهد بالعربية أو الإنجليزية للحصول على برومبت بصري خالٍ من المصطلحات المصطنعة، مع نص تعليق صوتي بلهجتك وتوجيه دقيق للمؤثرات والكاميرا.
          </p>
        </div>

        {output && (
          <button
            type="button"
            onClick={() => handleCopy('all', fullPackageText)}
            className="inline-flex items-center gap-2 rounded-lg bg-[#161922] hover:bg-[#1E222D] border border-[#282D3A] px-4 py-2.5 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {copiedKey === 'all' ? (
              <Check className="w-4 h-4 text-[#C6FF00]" />
            ) : (
              <Copy className="w-4 h-4 text-[#C6FF00]" />
            )}
            <span>{copiedKey === 'all' ? 'تم النسخ ✓' : 'نسخ الحزمة الكاملة'}</span>
          </button>
        )}
      </section>

      {/* Main 12-Column Studio Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Right Column (RTL start): Input Controls (5 cols) */}
        <div className="lg:col-span-5 space-y-6">
          <section className="rounded-xl bg-[#12151B] border border-[#222630] p-6 space-y-6">
            {/* Idea Input */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="scene-idea-input"
                  className="text-sm font-bold text-white"
                >
                  فكرة المشهد
                </label>
                {idea && (
                  <button
                    type="button"
                    onClick={() => {
                      setIdea('');
                      setErrorBanner(null);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>مسح النص</span>
                  </button>
                )}
              </div>

              <textarea
                ref={ideaRef}
                id="scene-idea-input"
                rows={5}
                value={idea}
                onChange={(e) => setIdea(e.target.value)}
                placeholder="مثال: رجل يقف على شرفة قديمة في الرياض وقت الفجر، يحتسي القهوة بصمت بينما تبدأ المدينة بالاستيقاظ..."
                className="w-full rounded-lg bg-[#0B0D10] border border-[#252A36] focus:border-[#C6FF00] focus:outline-none px-4 py-3 text-sm text-white placeholder:text-zinc-500 leading-relaxed resize-y"
              />
            </div>

            {/* 3 Clickable Preset Scene Examples */}
            <div className="space-y-2.5">
              <span className="block text-xs font-semibold text-zinc-400">
                أمثلة مشاهد جاهزة للتجربة
              </span>
              <div className="flex flex-wrap gap-2">
                {PRESET_SCENES.map((preset) => {
                  const isActive = idea.trim() === preset.idea.trim();
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleSelectPreset(preset.idea)}
                      className={`rounded-lg px-3 py-2 text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        isActive
                          ? 'bg-[#C6FF00]/15 border-[#C6FF00] text-[#C6FF00]'
                          : 'bg-[#0B0D10] border-[#252A36] text-zinc-300 hover:text-white hover:border-zinc-500'
                      }`}
                    >
                      {preset.title}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="border-t border-[#222630]" />

            {/* Target Video Model Selector */}
            <div className="space-y-2.5">
              <span className="block text-xs font-semibold text-zinc-300">
                نموذج الفيديو المستهدف
              </span>
              <div className="grid grid-cols-2 gap-2" dir="ltr">
                {TARGET_MODELS.map((m) => {
                  const active = targetModel === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setTargetModel(m.id)}
                      className={`rounded-lg px-3 py-2.5 text-xs font-bold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-[#C6FF00] border-[#C6FF00] text-[#0B0D10]'
                          : 'bg-[#0B0D10] border-[#252A36] text-zinc-300 hover:text-white hover:border-zinc-500'
                      }`}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Voiceover Dialect Selector */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="block text-xs font-semibold text-zinc-300">
                  لهجة التعليق الصوتي
                </span>
                <span className="text-[11px] font-bold text-[#C6FF00]">
                  {DIALECT_OPTIONS.find((d) => d.id === dialect)?.label}
                </span>
              </div>
              <div className="flex flex-wrap gap-2" role="group" aria-label="لهجة التعليق الصوتي">
                {DIALECT_OPTIONS.map((d) => {
                  const active = dialect === d.id;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setDialect(d.id)}
                      className={`rounded-lg px-3 py-2 text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-[#C6FF00] border-[#C6FF00] text-[#0B0D10]'
                          : 'bg-[#0B0D10] border-[#252A36] text-zinc-300 hover:text-white hover:border-zinc-500'
                      }`}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Lighting & Mood + Camera & Motion Dropdowns */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label
                  htmlFor="lighting-mood-select"
                  className="block text-xs font-semibold text-zinc-300"
                >
                  الإضاءة والمزاج البصري
                </label>
                <select
                  id="lighting-mood-select"
                  value={visualMood}
                  onChange={(e) => setVisualMood(e.target.value)}
                  className="w-full rounded-lg bg-[#0B0D10] border border-[#252A36] focus:border-[#C6FF00] focus:outline-none px-3 py-2.5 text-xs text-white"
                >
                  {MOOD_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-2">
                <label
                  htmlFor="camera-motion-select"
                  className="block text-xs font-semibold text-zinc-300"
                >
                  الكاميرا والحركة
                </label>
                <select
                  id="camera-motion-select"
                  value={cameraStyle}
                  onChange={(e) => setCameraStyle(e.target.value)}
                  className="w-full rounded-lg bg-[#0B0D10] border border-[#252A36] focus:border-[#C6FF00] focus:outline-none px-3 py-2.5 text-xs text-white"
                >
                  {CAMERA_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Error Alert Banner */}
            {errorBanner && (
              <div
                role="alert"
                className="rounded-lg bg-red-950/50 border border-red-700/80 p-4 space-y-2"
              >
                <div className="flex items-start gap-2.5 text-red-200">
                  <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                  <p className="text-xs font-bold leading-relaxed">
                    {errorBanner.headline}
                  </p>
                </div>
                <pre
                  dir="ltr"
                  className="rounded bg-[#0B0D10] border border-red-900/60 px-3 py-2 text-[11px] font-mono text-red-300 overflow-x-auto text-left whitespace-pre-wrap break-all"
                >
                  {errorBanner.jsonMessage}
                </pre>
              </div>
            )}

            {/* Primary Generate Button */}
            <button
              type="button"
              disabled={isGenerating}
              onClick={handleGenerate}
              className="w-full inline-flex items-center justify-center gap-2.5 rounded-lg bg-[#C6FF00] hover:bg-[#d5ff38] disabled:opacity-60 disabled:cursor-not-allowed px-5 py-3.5 text-sm font-extrabold text-[#0B0D10] transition-colors cursor-pointer whitespace-nowrap"
            >
              {isGenerating ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-[#0B0D10]" />
                  <span>جاري توليد حزمة الإنتاج السينمائي...</span>
                </>
              ) : (
                <>
                  <Film className="w-4 h-4 text-[#0B0D10]" />
                  <span>توليد حزمة الإنتاج السينمائي</span>
                </>
              )}
            </button>
          </section>

          {/* Saved History */}
          {history.length > 0 && (
            <section className="rounded-xl bg-[#12151B] border border-[#222630] p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-bold text-zinc-300 flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-zinc-400" />
                  <span>سجل المشاهد السابقة</span>
                </h2>
                <button
                  type="button"
                  onClick={() => persistHistory([])}
                  className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-red-300 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>مسح السجل</span>
                </button>
              </div>

              <div className="divide-y divide-[#222630]">
                {history.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setIdea(item.idea);
                      setOutput(item.pkg);
                      setErrorBanner(null);
                      clearRenderedVideoState();
                    }}
                    className="w-full py-3 text-right flex items-center justify-between gap-3 hover:text-white transition-colors cursor-pointer"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-xs font-medium text-zinc-200 truncate">
                        {item.idea}
                      </p>
                      <p className="text-[11px] text-zinc-500">
                        {item.targetModel} · {item.dialect}
                      </p>
                    </div>
                    <span className="text-[11px] text-zinc-500 tabular-nums shrink-0">
                      {item.createdAt}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* Left Column (RTL end): Output Cards (7 cols) */}
        <div className="lg:col-span-7 space-y-5">
          {isGenerating ? (
            <div className="rounded-xl bg-[#12151B] border border-[#222630] p-8 space-y-6">
              <div className="flex items-center gap-3">
                <Loader2 className="w-5 h-5 text-[#C6FF00] animate-spin shrink-0" />
                <div>
                  <p className="text-sm font-bold text-white">
                    جاري بناء البرومبت السينمائي وهندسة الصوت
                  </p>
                  <p className="text-xs text-zinc-400">
                    ضبط الكاميرا والعدسات، صياغة الحوار باللهجة المطلوبة، وتصميم طبقات الفولي...
                  </p>
                </div>
              </div>
              <div className="space-y-4 animate-pulse">
                <div className="h-28 rounded-lg bg-[#191D26]" />
                <div className="h-24 rounded-lg bg-[#191D26]" />
                <div className="h-20 rounded-lg bg-[#191D26]" />
                <div className="h-20 rounded-lg bg-[#191D26]" />
              </div>
            </div>
          ) : !output ? (
            <div className="rounded-xl bg-[#12151B] border border-[#222630] p-8 space-y-6">
              <div className="space-y-2 max-w-xl">
                <h2 className="font-display text-lg font-bold text-white">
                  مخرجات حزمة الإنتاج السينمائي
                </h2>
                <p className="text-sm text-zinc-400 leading-relaxed">
                  بعد الضغط على «توليد حزمة الإنتاج السينمائي»، ستظهر هنا 4 بطاقات متخصصة جاهزة للنسخ المباشر إلى أدوات الفيديو والصوت.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 pt-5 border-t border-[#222630]">
                <div className="space-y-1">
                  <p className="text-xs font-bold text-white">
                    🎬 البرومبت البصري الاحترافي
                  </p>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    وصف إنجليزي دقيق يعتمد على كاميرات ARRI والعدسات الحقيقية والإضاءة الفيزيائية دون أي كلمات آلية مصطنعة.
                  </p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-bold text-white">
                    🎙️ السيناريو والأداء الصوتي الواقعي
                  </p>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    حوار طبيعي بوقفات تنفس واقعية مع توجيهات هندسية لنبرة الصوت ونوع الميكروفون.
                  </p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-bold text-white">
                    🔊 المؤثرات الصوتية والبيئة المحيطة
                  </p>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    طبقات صوتية للبيئة الخلفية ومؤثرات الحركة القريبة لدمجها في المونتاج.
                  </p>
                </div>
                <div className="space-y-1">
                  <p className="text-xs font-bold text-white">
                    🎥 المواصفات التقنية للكاميرا والإضاءة
                  </p>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    ملخص تقني لإعدادات الكاميرا، البعد البؤري، توزيع الضوء، وحركة اللقطة.
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Card 1: Master Video Prompt */}
              <section className="rounded-xl bg-[#12151B] border border-[#222630] p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="font-display text-sm sm:text-base font-bold text-white">
                    🎬 البرومبت البصري الاحترافي (Master Video Prompt)
                  </h2>
                  <button
                    type="button"
                    onClick={() => handleCopy('masterVideoPrompt', output.masterVideoPrompt)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#C6FF00] hover:bg-[#d5ff38] px-3.5 py-1.5 text-xs font-extrabold text-[#0B0D10] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {copiedKey === 'masterVideoPrompt' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {copiedKey === 'masterVideoPrompt' ? 'تم النسخ ✓' : 'نسخ البرومبت'}
                    </span>
                  </button>
                </div>

                <p
                  dir="ltr"
                  className="rounded-lg bg-[#0B0D10] border border-[#222630] p-4 text-sm text-zinc-100 leading-relaxed text-left select-all"
                >
                  {output.masterVideoPrompt}
                </p>
              </section>

              {/* Card 2: Voiceover & Vocal Direction */}
              <section className="rounded-xl bg-[#12151B] border border-[#222630] p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="font-display text-sm sm:text-base font-bold text-white">
                    🎙️ السيناريو والأداء الصوتي الواقعي (Voiceover &amp; Vocal Direction)
                  </h2>
                  <button
                    type="button"
                    onClick={() => handleCopy('voiceover', voiceoverCombinedText)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B0D10] hover:bg-[#191D26] border border-[#2A303E] px-3.5 py-1.5 text-xs font-semibold text-zinc-100 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {copiedKey === 'voiceover' ? (
                      <Check className="w-3.5 h-3.5 text-[#C6FF00]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-zinc-400" />
                    )}
                    <span>
                      {copiedKey === 'voiceover' ? 'تم النسخ ✓' : 'نسخ الأداء الصوتي'}
                    </span>
                  </button>
                </div>

                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <span className="block text-xs font-semibold text-zinc-400">
                      نص التعليق الصوتي (Voiceover Script)
                    </span>
                    <p
                      dir="auto"
                      className="rounded-lg bg-[#0B0D10] border border-[#222630] p-4 text-sm text-white leading-relaxed"
                    >
                      {output.voiceoverScript}
                    </p>
                  </div>

                  <div className="pt-3 border-t border-[#222630] space-y-1.5">
                    <span className="block text-xs font-semibold text-zinc-400">
                      توجيه الأداء والميكروفون (Vocal Direction)
                    </span>
                    <p
                      dir="ltr"
                      className="text-xs sm:text-sm text-zinc-200 leading-relaxed text-left"
                    >
                      {output.vocalDirection}
                    </p>
                  </div>
                </div>
              </section>

              {/* Card 3: Foley & Ambient SFX */}
              <section className="rounded-xl bg-[#12151B] border border-[#222630] p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="font-display text-sm sm:text-base font-bold text-white">
                    🔊 المؤثرات الصوتية والبيئة المحيطة (Foley &amp; Ambient SFX)
                  </h2>
                  <button
                    type="button"
                    onClick={() => handleCopy('foleyAndSfx', output.foleyAndSfx)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B0D10] hover:bg-[#191D26] border border-[#2A303E] px-3.5 py-1.5 text-xs font-semibold text-zinc-100 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {copiedKey === 'foleyAndSfx' ? (
                      <Check className="w-3.5 h-3.5 text-[#C6FF00]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-zinc-400" />
                    )}
                    <span>
                      {copiedKey === 'foleyAndSfx' ? 'تم النسخ ✓' : 'نسخ المؤثرات'}
                    </span>
                  </button>
                </div>

                <p
                  dir="ltr"
                  className="rounded-lg bg-[#0B0D10] border border-[#222630] p-4 text-sm text-zinc-100 leading-relaxed text-left"
                >
                  {output.foleyAndSfx}
                </p>
              </section>

              {/* Card 4: Director's Specs */}
              <section className="rounded-xl bg-[#12151B] border border-[#222630] p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="font-display text-sm sm:text-base font-bold text-white">
                    🎥 المواصفات التقنية للكاميرا والإضاءة (Director&apos;s Specs)
                  </h2>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy('cameraAndLightingSpecs', output.cameraAndLightingSpecs)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B0D10] hover:bg-[#191D26] border border-[#2A303E] px-3.5 py-1.5 text-xs font-semibold text-zinc-100 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {copiedKey === 'cameraAndLightingSpecs' ? (
                      <Check className="w-3.5 h-3.5 text-[#C6FF00]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-zinc-400" />
                    )}
                    <span>
                      {copiedKey === 'cameraAndLightingSpecs'
                        ? 'تم النسخ ✓'
                        : 'نسخ المواصفات'}
                    </span>
                  </button>
                </div>

                <p
                  dir="ltr"
                  className="rounded-lg bg-[#0B0D10] border border-[#222630] p-4 text-sm text-zinc-100 leading-relaxed text-left"
                >
                  {output.cameraAndLightingSpecs}
                </p>
              </section>

              {/* Video Rendering CTA & Player Section */}
              <section className="rounded-xl bg-[#12151B] border border-[#222630] p-6 space-y-5">
                <button
                  type="button"
                  disabled={isRenderingVideo}
                  onClick={handleRenderVideo}
                  className="w-full inline-flex items-center justify-center gap-2.5 rounded-xl bg-[#C6FF00] hover:bg-[#d5ff38] disabled:opacity-60 disabled:cursor-not-allowed px-6 py-4 text-sm sm:text-base font-extrabold text-[#0B0D10] transition-colors cursor-pointer whitespace-nowrap"
                >
                  {isRenderingVideo ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin text-[#0B0D10]" />
                      <span>جاري إنتاج الفيديو بالصوت...</span>
                    </>
                  ) : (
                    <span>🎬 إنتاج الفيديو بالصوت الآن (Generate Real Video)</span>
                  )}
                </button>

                {isRenderingVideo && (
                  <div className="rounded-xl bg-[#0B0D10] border border-[#252A36] p-6 flex flex-col items-center justify-center text-center gap-4">
                    <Loader2 className="w-8 h-8 text-[#C6FF00] animate-spin" />
                    <div className="space-y-1.5 max-w-md">
                      <p className="text-sm font-bold text-white leading-relaxed">
                        جاري إخراج وتصوير الفيديو بالذكاء الاصطناعي... قد يستغرق هذا من 30 إلى 60 ثانية
                      </p>
                      {renderPhaseText && (
                        <p className="text-xs text-zinc-400">
                          {renderPhaseText}{' '}
                          <span className="tabular-nums font-mono text-[#C6FF00]">
                            ({renderProgress}%)
                          </span>
                        </p>
                      )}
                    </div>
                  </div>
                )}

                {videoErrorBanner && (
                  <div
                    role="alert"
                    className="rounded-lg bg-red-950/50 border border-red-700/80 p-4 space-y-2"
                  >
                    <div className="flex items-start gap-2.5 text-red-200">
                      <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                      <p className="text-xs font-bold leading-relaxed">
                        {videoErrorBanner.headline}
                      </p>
                    </div>
                    <pre
                      dir="ltr"
                      className="rounded bg-[#0B0D10] border border-red-900/60 px-3 py-2 text-[11px] font-mono text-red-300 overflow-x-auto text-left whitespace-pre-wrap break-all"
                    >
                      {videoErrorBanner.jsonMessage}
                    </pre>
                  </div>
                )}

                {videoUrl && !isRenderingVideo && (
                  <div className="space-y-4 pt-2 border-t border-[#222630]">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2 text-xs text-zinc-400">
                        <span className="font-bold text-white">المعاينة النهائية للفيديو</span>
                        {videoModelUsed && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span dir="ltr" className="font-mono">
                              {videoModelUsed}
                            </span>
                          </>
                        )}
                      </div>
                      <a
                        href={videoUrl}
                        download={`cinema-ghaithan-video.${videoFileExt}`}
                        className="inline-flex items-center gap-2 rounded-lg bg-[#C6FF00] hover:bg-[#d5ff38] px-4 py-2 text-xs font-extrabold text-[#0B0D10] transition-colors whitespace-nowrap shrink-0"
                      >
                        <Download className="w-3.5 h-3.5 text-[#0B0D10]" />
                        <span>
                          ⬇️ تحميل الفيديو ({videoFileExt.toUpperCase()})
                        </span>
                      </a>
                    </div>

                    <video
                      src={videoUrl}
                      controls
                      autoPlay
                      loop
                      playsInline
                      className="w-full rounded-xl bg-black"
                    />

                    {renderedFrames.length > 0 && (
                      <div className="grid grid-cols-3 gap-3 pt-2">
                        {renderedFrames.map((frameSrc, idx) => (
                          <div key={idx} className="space-y-1">
                            <img
                              src={frameSrc}
                              alt={`Keyframe ${idx + 1}`}
                              referrerPolicy="no-referrer"
                              className="w-full aspect-video object-cover rounded-lg border border-[#222630]"
                            />
                            <span className="block text-[11px] text-zinc-400 text-center">
                              {idx === 0
                                ? 'بداية المشهد'
                                : idx === 1
                                  ? 'ذروة اللقطة'
                                  : 'نهاية المشهد'}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
