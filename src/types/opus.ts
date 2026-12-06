export type OutputQuality = '720p' | '1080p' | '4k';

export type GenreOption = 'auto' | 'entertainment' | 'podcast' | 'educational' | 'qa';

export type ClipLengthOption = 'auto' | 'lt30' | '30to60' | '60to90' | '180to300' | '300to600';

export type CaptionTemplateId = 'hormozi-bold' | 'neon-glow' | 'classic-box' | 'impact-white';

export type AspectRatio = '9:16' | '1:1' | '16:9';

export type CaptionFontFamily = 'Montserrat' | 'Impact' | 'Oswald' | 'Anton';

export type AudioPresetId = 'none' | 'podcast-bass' | 'max-punch' | 'anti-copyright';

export interface AudioSettings {
  gainPercent: number; // 50 to 400
  pitchPercent: number; // -20 to +20
  speed: number; // 0.85 to 1.25
  bassBoostDb: number; // -12 to +15 (100Hz)
  vocalClarityDb: number; // -12 to +15 (1.5kHz Mid)
  trebleBoostDb: number; // -12 to +15 (6kHz Treble)
  reverbEnabled: boolean;
  humFilterEnabled: boolean;
  compressorMode: 'off' | 'medium' | 'heavy';
  activePreset: AudioPresetId;
}

export interface VisualShieldSettings {
  mirrorHorizontal: boolean;
  microZoom: boolean;
}

export interface CaptionStyleSettings {
  templateId: CaptionTemplateId;
  fontFamily: CaptionFontFamily;
  fontSize: number; // px relative to 1080px width (e.g. 48 - 96)
  textColor: string;
  highlightColor: string;
  keywordColor: string;
  strokeColor: string;
  strokeWidth: number;
  shadowBlur: number;
  uppercase: boolean;
  showEmojis: boolean;
  highlightKeywords: boolean;
  yOffsetPercent: number; // 15 to 88
}

export interface TranscriptWord {
  id: string;
  word: string;
  startSec: number;
  endSec: number;
  isKeyword?: boolean;
}

export interface TranscriptSegment {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  emoji?: string;
  words: TranscriptWord[];
}

export interface ViralClip {
  id: string;
  title: string;
  hookSummary: string;
  viralScore: number;
  hookScore: number;
  engagementScore: number;
  startSec: number;
  endSec: number;
  keywords: string[];
  segments: TranscriptSegment[];
}

export type OriginalAudioLanguage = 'en' | 'ar' | 'es' | 'fr' | 'auto';

export interface ProcessingConfig {
  quality: OutputQuality;
  genre: GenreOption;
  clipLength: ClipLengthOption;
  keywordsFilter: string;
  keywordsTags: string[];
  customPrompt: string;
  captionTemplate: CaptionTemplateId;
  aspectRatio: AspectRatio;
  originalAudioLanguage: OriginalAudioLanguage;
}

export interface MediaSourceInfo {
  type: 'local' | 'youtube';
  title: string;
  durationSec: number;
  width: number;
  height: number;
  objectUrl?: string;
  proxiedStreamUrl?: string;
  file?: File;
  youtubeUrl?: string;
  youtubeId?: string;
  thumbnailUrl?: string;
}

export interface AnalysisResponse {
  ok: boolean;
  source: 'gemini' | 'smart-split-fallback';
  modelUsed?: string;
  notice?: string;
  clips: ViralClip[];
}
