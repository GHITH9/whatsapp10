import React from 'react';
import { AudioLines } from 'lucide-react';
import type { OriginalAudioLanguage } from '../types/opus';

export const ORIGINAL_AUDIO_LANGUAGES: Array<{
  id: OriginalAudioLanguage;
  labelAr: string;
}> = [
  { id: 'en', labelAr: 'الإنجليزية الأصلية (English - Original)' },
  { id: 'ar', labelAr: 'العربية (Arabic Audio Track)' },
  { id: 'es', labelAr: 'الإسبانية (Spanish Audio Track)' },
  { id: 'fr', labelAr: 'الفرنسية (French Audio Track)' },
  { id: 'auto', labelAr: 'تلقائي (Auto)' },
];

interface OriginalAudioTrackSelectorProps {
  value: OriginalAudioLanguage;
  onChange: (next: OriginalAudioLanguage) => void;
}

export default function OriginalAudioTrackSelector({
  value,
  onChange,
}: OriginalAudioTrackSelectorProps) {
  return (
    <div dir="rtl" className="space-y-2.5">
      <div className="flex items-center gap-2">
        <AudioLines className="w-4 h-4 text-[#C8FA32] shrink-0" />
        <label className="text-xs sm:text-sm font-bold text-white">
          لغة المسار الصوتي الأصلي (Original Video Audio Language)
        </label>
      </div>

      <select
        value={value}
        onChange={(e) => onChange(e.target.value as OriginalAudioLanguage)}
        className="w-full rounded-lg bg-[#0E0F12] border border-[#262932] px-3 py-2.5 text-xs font-semibold text-white focus:outline-none focus:border-[#C8FA32] cursor-pointer"
      >
        {ORIGINAL_AUDIO_LANGUAGES.map((opt) => (
          <option key={opt.id} value={opt.id}>
            {opt.labelAr}
          </option>
        ))}
      </select>

      <p className="text-[11px] text-zinc-400 leading-relaxed">
        يجلب المسار الصوتي الحقيقي من الفيديو (يدعم فيديوهات يوتيوب متعددة اللغات ومسارات الملفات المحلية) مع توليد الترجمة الإنجليزية المتزامنة.
      </p>
    </div>
  );
}
