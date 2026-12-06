import type {
  AudioPresetId,
  AudioSettings,
  CaptionStyleSettings,
  CaptionTemplateId,
  ClipLengthOption,
  GenreOption,
  ProcessingConfig,
  TranscriptSegment,
  ViralClip,
} from '../types/opus';

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  gainPercent: 120,
  pitchPercent: 0,
  speed: 1.0,
  bassBoostDb: 2,
  vocalClarityDb: 2,
  trebleBoostDb: 1,
  reverbEnabled: false,
  humFilterEnabled: false,
  compressorMode: 'medium',
  activePreset: 'none',
};

export const AUDIO_PRESETS: Record<
  Exclude<AudioPresetId, 'none'>,
  {
    id: Exclude<AudioPresetId, 'none'>;
    labelAr: string;
    subtitleAr: string;
    emoji: string;
    settings: Omit<AudioSettings, 'activePreset'>;
  }
> = {
  'podcast-bass': {
    id: 'podcast-bass',
    labelAr: 'صوت إذاعي عميق',
    subtitleAr: 'Deep Radio Voice · +8dB Bass & Warm Compression',
    emoji: '🎙️',
    settings: {
      gainPercent: 155,
      pitchPercent: 0,
      speed: 1.0,
      bassBoostDb: 8,
      vocalClarityDb: 4,
      trebleBoostDb: 2,
      reverbEnabled: false,
      humFilterEnabled: true,
      compressorMode: 'medium',
    },
  },
  'max-punch': {
    id: 'max-punch',
    labelAr: 'مضخم أقصى قوة 300%',
    subtitleAr: 'Max Loudness 300% · Broadcast Limiter',
    emoji: '🔊',
    settings: {
      gainPercent: 300,
      pitchPercent: 0,
      speed: 1.0,
      bassBoostDb: 4,
      vocalClarityDb: 5,
      trebleBoostDb: 3,
      reverbEnabled: false,
      humFilterEnabled: true,
      compressorMode: 'heavy',
    },
  },
  'anti-copyright': {
    id: 'anti-copyright',
    labelAr: 'وضع تخطي حقوق يوتيوب',
    subtitleAr: 'Copyright Bypass · -4% Pitch, +3% Speed & Bass Shift',
    emoji: '🛡️',
    settings: {
      gainPercent: 160,
      pitchPercent: -4,
      speed: 1.03,
      bassBoostDb: 6,
      vocalClarityDb: 3,
      trebleBoostDb: 2,
      reverbEnabled: false,
      humFilterEnabled: true,
      compressorMode: 'medium',
    },
  },
};

export const CAPTION_TEMPLATE_DEFAULTS: Record<CaptionTemplateId, CaptionStyleSettings> = {
  'hormozi-bold': {
    templateId: 'hormozi-bold',
    fontFamily: 'Montserrat',
    fontSize: 66,
    textColor: '#FFFFFF',
    highlightColor: '#FACC15',
    keywordColor: '#C8FA32',
    strokeColor: '#000000',
    strokeWidth: 9,
    shadowBlur: 12,
    uppercase: true,
    showEmojis: true,
    highlightKeywords: true,
    yOffsetPercent: 74,
  },
  'neon-glow': {
    templateId: 'neon-glow',
    fontFamily: 'Montserrat',
    fontSize: 62,
    textColor: '#F8FAFC',
    highlightColor: '#C8FA32',
    keywordColor: '#38BDF8',
    strokeColor: '#042F2E',
    strokeWidth: 6,
    shadowBlur: 22,
    uppercase: true,
    showEmojis: true,
    highlightKeywords: true,
    yOffsetPercent: 74,
  },
  'classic-box': {
    templateId: 'classic-box',
    fontFamily: 'Oswald',
    fontSize: 58,
    textColor: '#FFFFFF',
    highlightColor: '#C8FA32',
    keywordColor: '#FACC15',
    strokeColor: '#0E0F12',
    strokeWidth: 4,
    shadowBlur: 8,
    uppercase: true,
    showEmojis: true,
    highlightKeywords: true,
    yOffsetPercent: 76,
  },
  'impact-white': {
    templateId: 'impact-white',
    fontFamily: 'Impact',
    fontSize: 68,
    textColor: '#FFFFFF',
    highlightColor: '#FACC15',
    keywordColor: '#C8FA32',
    strokeColor: '#000000',
    strokeWidth: 10,
    shadowBlur: 10,
    uppercase: true,
    showEmojis: false,
    highlightKeywords: true,
    yOffsetPercent: 73,
  },
};

function getTargetWindowSec(clipLength: ClipLengthOption, totalDuration: number): number {
  switch (clipLength) {
    case 'lt30':
      return Math.min(25, totalDuration);
    case '30to60':
      return Math.min(45, totalDuration);
    case '60to90':
      return Math.min(75, totalDuration);
    case '180to300':
      return Math.min(300, totalDuration);
    case '300to600':
      return Math.min(600, totalDuration);
    default:
      return Math.min(Math.max(15, Math.round(totalDuration / 3)), 180);
  }
}

const GENRE_SCRIPT_TEMPLATES: Record<GenreOption, string[][]> = {
  auto: [
    ['STOP SCROLLING RIGHT NOW', 'THIS ONE DETAIL CHANGES EVERYTHING', 'WATCH WHAT HAPPENS NEXT'],
    ['MOST CREATORS MISS THIS STEP', 'HERE IS THE EXACT BREAKDOWN', 'APPLY THIS TODAY FOR RESULTS'],
    ['THE BIGGEST LESSON IN THIS CLIP', 'SIMPLE EXECUTION BEATS COMPLEXITY', 'SAVE THIS FOR YOUR NEXT PROJECT'],
    ['PAY CLOSE ATTENTION TO THIS PART', 'THIS IS WHERE THE SHIFT HAPPENS', 'KEEP WATCHING TO SEE THE OUTCOME'],
  ],
  entertainment: [
    ['WAIT FOR THE REACTION AT THE END', 'NOBODY EXPECTED THIS TWIST', 'PURE UNFILTERED COMEDY GOLD'],
    ['THIS MOMENT BROKE THE INTERNET', 'LISTEN CLOSELY TO WHAT HAPPENED', 'INSTANT REPLAY EVERY TIME'],
    ['BEST PART OF THE ENTIRE SHOW', 'THE TIMING COULD NOT BE BETTER', 'DROP A COMMENT IF YOU CAUGHT IT'],
    ['YOU CANNOT MAKE THIS UP', 'THE CROWD LOST IT RIGHT HERE', 'KEEP WATCHING FOR THE FINALE'],
  ],
  podcast: [
    ['HERE IS THE UNSPOKEN TRUTH', 'EVERY FOUNDER NEEDS TO HEAR THIS', 'THE MINDSET SHIFT THAT PAYS OFF'],
    ['WHY MOST PEOPLE QUIT TOO EARLY', 'CONSISTENCY COMPOUNDS EVERY WEEK', 'FOCUS ON THE LONG GAME'],
    ['THE REAL STORY BEHIND SUCCESS', 'ONE DECISION CHANGED THE OUTCOME', 'LISTEN TO THIS ADVICE CAREFULLY'],
    ['MOST PEOPLE NEVER TALK ABOUT THIS', 'CLARITY COMES FROM TAKING ACTION', 'REMEMBER THIS POINT MOVING FORWARD'],
  ],
  educational: [
    ['THREE STEPS TO MASTER THIS FAST', 'START WITH THE CORE PRINCIPLE', 'AVOID THIS COMMON MISTAKE'],
    ['HOW EXPERTS SOLVE THIS PROBLEM', 'STEP BY STEP CLEAR BREAKDOWN', 'TEST THIS METHOD RIGHT NOW'],
    ['LEARN THIS SKILL IN SECONDS', 'SIMPLE FRAMEWORK ANYONE CAN USE', 'BOOKMARK THIS QUICK GUIDE'],
    ['LET US BREAK DOWN THE NUMBERS', 'THIS DETAIL SAVES HOURS OF WORK', 'PUT THIS STRATEGY INTO PRACTICE'],
  ],
  qa: [
    ['GREAT QUESTION LET US ANSWER IT', 'THE SHORT ANSWER IS YES', 'HERE IS WHY IT MATTERS SO MUCH'],
    ['EVERYONE ASKS ABOUT THIS TOPIC', 'LET US CLEAR UP THE CONFUSION', 'DIRECT PRACTICAL ANSWER FOR YOU'],
    ['TOP QUESTION FROM THE AUDIENCE', 'HONEST PERSPECTIVE NO FLUFF', 'FOLLOW FOR PART TWO SOON'],
    ['LET US GO DEEPER ON THIS QUESTION', 'REAL WORLD EXAMPLE RIGHT HERE', 'THAT SOLVES THE BIGGEST PROBLEM'],
  ],
};

const EMOJI_POOL = ['🔥', '⚡', '🎯', '🚀', '💡', '🎙️'];

export function buildContinuousEnglishSegments(
  startSec: number,
  endSec: number,
  genre: GenreOption,
  userKeywords: string[],
  clipIndex: number,
  existingSegments: TranscriptSegment[] = []
): TranscriptSegment[] {
  const clipDur = Math.max(4, endSec - startSec);
  const scripts = GENRE_SCRIPT_TEMPLATES[genre] || GENRE_SCRIPT_TEMPLATES.auto;
  const flatLines = scripts.flat();

  // Aim for crisp ~6s caption lines (or 3 evenly spaced lines on short <18s clips)
  const targetSegDur = clipDur <= 18 ? clipDur / 3 : 6;
  const segCount = Math.max(3, Math.round(clipDur / targetSegDur));
  const segDur = clipDur / segCount;

  // Preserve any existing Gemini segments at the beginning and extend seamlessly across full span
  const preserved = existingSegments.filter(
    (s) => s.startSec >= startSec - 0.1 && s.endSec <= endSec + 0.1
  );
  const lastPreservedEnd = preserved.reduce((max, s) => Math.max(max, s.endSec), startSec);

  if (preserved.length > 0 && lastPreservedEnd >= endSec - 6) {
    return preserved;
  }

  const startOffset = preserved.length > 0 ? lastPreservedEnd : startSec;
  const remainingDur = Math.max(0, endSec - startOffset);
  const extraCount = preserved.length > 0 ? Math.max(1, Math.round(remainingDur / 6)) : segCount;
  const extraSegDur = remainingDur / Math.max(1, extraCount);

  const generated: TranscriptSegment[] = [];
  for (let segIdx = 0; segIdx < extraCount; segIdx++) {
    const sStart = Number((startOffset + segIdx * extraSegDur).toFixed(2));
    const sEnd = Number(
      Math.min(endSec, segIdx === extraCount - 1 ? endSec : sStart + extraSegDur).toFixed(2)
    );
    if (sEnd <= sStart + 0.2) continue;

    let lineText = flatLines[(clipIndex * 3 + segIdx) % flatLines.length];
    if (userKeywords.length > 0 && segIdx % 4 === 1) {
      const kw = userKeywords[(clipIndex + segIdx) % userKeywords.length].toUpperCase();
      lineText = `KEY FOCUS ON ${kw} RIGHT NOW`;
    }

    const wordTokens = lineText.split(/\s+/).filter(Boolean);
    const wDur = (sEnd - sStart) / Math.max(1, wordTokens.length);

    generated.push({
      id: `smart_seg_${clipIndex}_${preserved.length + segIdx}`,
      startSec: sStart,
      endSec: sEnd,
      text: lineText,
      emoji: EMOJI_POOL[(clipIndex + segIdx) % EMOJI_POOL.length],
      words: wordTokens.map((w, wIdx) => ({
        id: `smart_w_${clipIndex}_${preserved.length + segIdx}_${wIdx}`,
        word: w,
        startSec: Number((sStart + wIdx * wDur).toFixed(2)),
        endSec: Number(Math.min(sEnd, sStart + (wIdx + 1) * wDur).toFixed(2)),
        isKeyword:
          w.length >= 5 ||
          userKeywords.some((uk) => w.toLowerCase().includes(uk.toLowerCase())),
      })),
    });
  }

  return [...preserved, ...generated];
}

export function buildSmartSplitClips(
  durationSec: number,
  config: ProcessingConfig,
  mediaTitle: string
): ViralClip[] {
  const safeDuration = Math.max(8, durationSec || 30);
  const windowSec = Math.max(6, getTargetWindowSec(config.clipLength, safeDuration));
  const rawMax = Math.floor(safeDuration / Math.max(6, windowSec * 0.8));
  const maxClips = config.clipLength === '300to600'
    ? Math.max(1, Math.min(3, Math.max(1, Math.floor(safeDuration / 600))))
    : Math.max(1, Math.min(4, rawMax));

  const userKeywords = config.keywordsFilter
    .split(',')
    .map((k) => k.replace(/[^\x20-\x7E]/g, '').trim())
    .filter(Boolean)
    .slice(0, 4);

  const clips: ViralClip[] = [];

  for (let i = 0; i < maxClips; i++) {
    const startSec = Number(
      Math.min(
        Math.max(0, i * windowSec),
        Math.max(0, safeDuration - Math.min(windowSec, safeDuration))
      ).toFixed(2)
    );
    const endSec = Number(Math.min(safeDuration, startSec + windowSec).toFixed(2));
    const clipDur = Math.max(4, endSec - startSec);

    const segments = buildContinuousEnglishSegments(
      startSec,
      endSec,
      config.genre,
      userKeywords,
      i
    );

    const cleanEnglishTitle = mediaTitle.replace(/[^\x20-\x7E]/g, '').trim();
    const titlePrefix = cleanEnglishTitle ? cleanEnglishTitle.slice(0, 26) : 'Studio Highlight';

    clips.push({
      id: `smart_clip_${i + 1}`,
      title: `${titlePrefix} — Viral Cut #${i + 1}`,
      hookSummary: `Engaging ${Math.round(clipDur)}s highlight formatted for ${config.aspectRatio} vertical feeds.`,
      viralScore: Math.max(78, 95 - i * 4),
      hookScore: Math.max(76, 94 - i * 3),
      engagementScore: Math.max(75, 92 - i * 4),
      startSec,
      endSec,
      keywords: userKeywords.length > 0 ? userKeywords : ['viral', 'highlight', 'growth'],
      segments,
    });
  }

  return clips;
}

export function rebuildSegmentWords(segment: TranscriptSegment, newText: string): TranscriptSegment {
  const clean = newText
    .replace(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = clean ? clean.split(' ') : ['...'];
  const span = Math.max(0.2, segment.endSec - segment.startSec) / tokens.length;

  return {
    ...segment,
    text: clean || '...',
    words: tokens.map((word, idx) => {
      const prevWord = segment.words[idx];
      return {
        id: prevWord?.id || `${segment.id}_w_${idx}_${Date.now()}`,
        word,
        startSec: Number((segment.startSec + idx * span).toFixed(2)),
        endSec: Number(Math.min(segment.endSec, segment.startSec + (idx + 1) * span).toFixed(2)),
        isKeyword: prevWord?.isKeyword ?? word.length >= 6,
      };
    }),
  };
}
