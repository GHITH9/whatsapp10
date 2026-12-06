import type { IncomingMessage, ServerResponse } from 'http';
import dotenv from 'dotenv';
import { GoogleGenAI, Type } from '@google/genai';

try {
  dotenv.config();
} catch {
  // Ignore if .env file is absent
}

const DIRECTOR_MODEL = 'gemini-3.5-flash-lite' as const;
const DIRECTOR_MODELS = [DIRECTOR_MODEL] as const;
const AUDIO_MODELS = [
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
] as const;
const MAX_BODY_BYTES = 128 * 1024;
const REQUEST_TIMEOUT_MS = 30000;
const ASSET_TIMEOUT_MS = 50000;

export interface DirectorGenerateRequest {
  idea: string;
  targetModel?: string;
  dialect?: string;
  visualMood?: string;
  cameraStyle?: string;
}

export interface DirectorOutputPayload {
  masterVideoPrompt: string;
  voiceoverScript: string;
  vocalDirection: string;
  foleyAndSfx: string;
  cameraAndLightingSpecs: string;
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown) {
  if (!res.headersSent) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = statusCode;
  }
  res.end(JSON.stringify(data));
}

async function parseJsonBody(req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        reject(new Error('Invalid JSON request body'));
      }
    });
    req.on('error', reject);
  });
}

function cleanAndParseModelJson<T>(rawText: string): T {
  let cleaned = String(rawText || '').trim();
  cleaned = cleaned
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  if (!cleaned.startsWith('{')) {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      cleaned = cleaned.slice(firstBrace, lastBrace + 1);
    }
  }

  return JSON.parse(cleaned) as T;
}

const BANNED_AI_BUZZWORDS_REGEX =
  /\b(hyper[- ]?realistic|photorealistic|photo[- ]?realistic|8k|4k|unreal engine|octane render|masterpiece|ultra[- ]?detailed|cgi|3d render)\b/gi;

function scrubBuzzwords(text: string): string {
  return text
    .replace(BANNED_AI_BUZZWORDS_REGEX, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([,.;:])/g, '$1')
    .trim();
}

const SYSTEM_INSTRUCTION = `You are an Elite Film Director, Cinematographer, and Sound Designer. Transform the user's scene description into authentic, cinema-grade video and realistic audio prompts indistinguishable from live-action cinema footage and studio sound design.

STRICT STORY FIDELITY (ZERO ALTERATION MODE):
- Treat the user's SCENE IDEA as a locked director's script. Execute EVERY SINGLE detail, event, character action, setting, prop, sequence beat, and spoken line faithfully and literally without omitting, replacing, summarizing away, or altering the plot.
- NEVER invent unrelated plot twists, extra characters, or contradictory actions that change what the user wrote.
- Translate EVERY exact visual action and story beat from the user's prompt into masterVideoPrompt in chronological order.
- If the user included specific spoken lines or dialogue in SCENE IDEA, preserve EVERY spoken line and its exact meaning inside voiceoverScript (adapting only surface phrasing/pronunciation to fit the requested dialect if needed, while keeping the exact meaning, message, and story intact).

STRICT DIALECT ENFORCEMENT:
- voiceoverScript MUST be written strictly in the exact requested VOICEOVER DIALECT / LANGUAGE using authentic, natural everyday vocabulary, idioms, and conversational rhythm native to that dialect (never mix Egyptian, Levantine, Gulf, or MSA unless that exact dialect was selected).
- Include organic breathing pauses ('...') and brief inline delivery cues (e.g., [soft exhale], [quiet chuckle]). If "Silent / SFX Only" is selected, return "[Silent scene — no spoken dialogue; rely on breathing and ambient foley]".
- vocalDirection MUST explicitly specify the exact dialect/regional accent, vocal tone, pacing, breathiness, emotional restraint, and studio microphone choice (e.g., Neumann U87 or Sennheiser MKH 416) for AI voice generators (e.g., ElevenLabs / Gemini Audio).

STRICT CINEMA & AUDIO RULES:
1. NO AI BUZZWORDS: NEVER use words like "8k", "4k", "photorealistic", "hyperrealistic", "masterpiece", "unreal engine", "octane render", "ultra-detailed", or "CGI".
2. REAL CINEMA OPTICS & PHYSICS: Specify real cinema cameras (e.g., ARRI Alexa 35, ARRI Alexa Mini LF, RED V-Raptor, Sony Venice 2), specific cinema lenses (e.g., 35mm Anamorphic, 50mm Panavision Primo, 85mm prime at f/1.4, Cooke S7/i), optical shallow depth of field, organic 35mm film grain, 180-degree shutter motion blur, and grounded physical camera movement.
3. NATURAL TEXTURES & IMPERFECTIONS: Describe visible skin pores, sweat sheen, fine stray hairs catching backlight, fabric weave creases, floating dust motes in light beams, subtle chest breathing motion, and authentic micro-expressions.
4. LAYERED AUDIO & SPECS:
   - foleyAndSfx: Combine spatial ambient background atmosphere (room tone, distant wind/traffic, acoustic reverb) with crisp foreground foley textures matching every physical action in the user's scene.
   - cameraAndLightingSpecs: Provide a concise technical production summary covering camera body, lens focal length & aperture, motivated lighting setup, and camera motion/pacing.
5. FORMAT: Return ONLY valid JSON matching the exact responseSchema.`;

const DIALECT_SPECS: Record<
  string,
  { label: string; promptRule: string; audioAccentInstruction: string }
> = {
  saudi: {
    label: 'Natural Saudi Arabic (لهجة سعودية طبيعية)',
    promptRule:
      'Natural Saudi Arabic (لهجة سعودية طبيعية - نجدي/حجازي أصيل). Use genuine Saudi vocabulary and idioms (e.g., الحين، وش، ترا، أبشر، يا طويل العمر، ما عليه) with zero Egyptian or Levantine words.',
    audioAccentInstruction:
      'Native Saudi Arabian Arabic accent (authentic Najdi/Hijazi cadence, warm natural Saudi pronunciation).',
  },
  gulf: {
    label: 'Authentic Gulf Arabic (لهجة خليجية طبيعية)',
    promptRule:
      'Authentic Gulf Arabic (لهجة خليجية طبيعية). Use genuine Khaleeji vocabulary and cadence (e.g., شلونك، الحين، وايد، زين، ما يهمك) with natural Gulf pronunciation.',
    audioAccentInstruction:
      'Native Gulf Khaleeji Arabic accent (authentic coastal Gulf pronunciation and warm conversational cadence).',
  },
  egyptian: {
    label: 'Natural Egyptian Arabic (لهجة مصرية طبيعية)',
    promptRule:
      'Natural Egyptian Arabic (لهجة مصرية طبيعية). Use genuine Cairene/Egyptian everyday phrasing (e.g., دلوقتي، إيه، علشان، كده، يا عم، مفيش) with zero Gulf or Levantine words.',
    audioAccentInstruction:
      'Native Egyptian Arabic accent (authentic Cairene pronunciation with natural soft jeem and Egyptian rhythm).',
  },
  levantine: {
    label: 'Natural Levantine Arabic (لهجة شامية طبيعية)',
    promptRule:
      'Natural Levantine Arabic (لهجة شامية طبيعية). Use genuine Syrian/Lebanese/Palestinian phrasing (e.g., هلق، شو، منيح، بدي، ليش، كتير) with zero Gulf or Egyptian words.',
    audioAccentInstruction:
      'Native Levantine Arabic accent (authentic Damascene/Beiruti conversational pronunciation and gentle melodic cadence).',
  },
  msa: {
    label: 'Cinematic Modern Standard Arabic (فصحى سينمائية)',
    promptRule:
      'Cinematic Modern Standard Arabic (فصحى سينمائية رصينة وطبيعية). Use eloquent, crisp, deeply expressive Modern Standard Arabic free of colloquialisms.',
    audioAccentInstruction:
      'Classical Cinematic Modern Standard Arabic (الفصحى السليمة) with clear articulation and dramatic gravitas.',
  },
  english: {
    label: 'Natural Conversational English',
    promptRule:
      'Natural Conversational English. Write authentic, grounded spoken English with natural contractions and realistic pauses.',
    audioAccentInstruction:
      'Natural native English cinema narration with realistic breathiness and grounded conversational pacing.',
  },
  silent: {
    label: 'Silent / SFX Only (no spoken dialogue)',
    promptRule:
      'Silent / SFX Only (صامت - مؤثرات فقط). Return "[Silent scene — no spoken dialogue; rely on breathing and ambient foley]" for voiceoverScript.',
    audioAccentInstruction: 'Silent scene — no spoken voiceover.',
  },
};

function resolveDialectSpec(rawDialect: unknown) {
  const key = String(rawDialect || 'saudi').trim();
  return DIALECT_SPECS[key] || DIALECT_SPECS.saudi;
}

export async function handleDirectorApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string
): Promise<boolean> {
  try {
    if (pathname === '/api/director/render-video') {
      return await handleRenderVideoRequest(req, res);
    }

    if (pathname !== '/api/director/generate') {
      sendJson(res, 404, { error: 'API route not found' });
      return true;
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return true;
    }

    const apiKey = (process.env.GEMINI_API_KEY || process.env.API_KEY || '').trim();
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      sendJson(res, 400, {
        error: 'GEMINI_API_KEY is missing. Please add it in Settings > Secrets.',
      });
      return true;
    }

    let body: Record<string, unknown>;
    try {
      body = await parseJsonBody(req, MAX_BODY_BYTES);
    } catch (err: any) {
      sendJson(res, 400, { error: err?.message || 'Invalid JSON request body' });
      return true;
    }

    const idea = String(body.idea || '').trim().slice(0, 2000);
    if (!idea) {
      sendJson(res, 400, { error: 'Scene idea is required.' });
      return true;
    }

    const targetModelMap: Record<string, string> = {
      'veo-2': 'Google Veo 2 (real-world physics, natural human cadence, temporal stability)',
      sora: 'OpenAI Sora (continuous atmospheric take, physical light transport, environment depth)',
      'runway-gen3': 'Runway Gen-3 Alpha (tactile surface textures, controlled camera motion, close-up fidelity)',
      universal: 'Universal AI Cinema Video Models (Veo 2 / Sora / Runway Gen-3)',
    };

    const moodMap: Record<string, string> = {
      auto: 'Automatic based on the scene context (motivated natural or practical lighting)',
      'golden-hour': 'Natural Golden Hour sunlight with warm low-angle rays, atmospheric dust haze, and long shadows',
      'dramatic-cinema': 'Dramatic cinematic chiaroscuro lighting with motivated key light, controlled contrast, and rich shadow falloff',
      'night-neon': 'Realistic nighttime practical neon and sodium streetlamps reflecting off wet asphalt and skin',
      'soft-window': 'Soft diffused natural window light wrapping gently across the subject with subtle interior shadows',
    };

    const cameraMap: Record<string, string> = {
      auto: 'Automatic based on the scene emotion and blocking',
      handheld: 'Realistic Handheld camera with organic human micro-shake and 50mm prime lens',
      'slow-dolly-in': 'Slow, deliberate Dolly-In push toward the subject on a 35mm Anamorphic lens',
      'static-shallow-dof': 'Locked-off static frame on tripod with 85mm f/1.4 shallow depth of field',
      drone: 'Smooth cinematic aerial Drone tracking shot revealing scale and environment',
    };

    const targetModel =
      targetModelMap[String(body.targetModel || 'veo-2')] || targetModelMap['veo-2'];
    const dialectSpec = resolveDialectSpec(body.dialect);
    const visualMood = moodMap[String(body.visualMood || 'auto')] || moodMap['auto'];
    const cameraStyle = cameraMap[String(body.cameraStyle || 'auto')] || cameraMap['auto'];

    const userPrompt = [
      `Execute EVERY detail, action, setting, and spoken line of the following scene faithfully without altering or omitting the story:`,
      `SCENE IDEA / LOCKED STORY: "${idea}"`,
      `TARGET VIDEO MODEL: ${targetModel}`,
      `MANDATORY VOICEOVER DIALECT / LANGUAGE: ${dialectSpec.promptRule}`,
      `LIGHTING & MOOD: ${visualMood}`,
      `CAMERA & MOTION: ${cameraStyle}`,
    ].join('\n');

    const responseSchema = {
      type: Type.OBJECT,
      properties: {
        masterVideoPrompt: {
          type: Type.STRING,
          description:
            'Detailed, single-paragraph English cinematic prompt with NO AI buzzwords (no 8k, photorealistic, hyperrealistic, masterpiece). Focus on real cinema cameras like ARRI Alexa 35, 35mm Anamorphic lenses, natural lighting, skin pores, film grain, and camera physics.',
        },
        voiceoverScript: {
          type: Type.STRING,
          description:
            'Natural, realistic spoken dialogue in the selected dialect with natural pauses (...) and brief vocal direction notes.',
        },
        vocalDirection: {
          type: Type.STRING,
          description:
            'Instructions for AI voice generators (e.g., ElevenLabs) describing tone, pacing, breathiness, and microphone type (e.g., Neumann U87).',
        },
        foleyAndSfx: {
          type: Type.STRING,
          description:
            'Layered ambient background sounds and foreground foley effects.',
        },
        cameraAndLightingSpecs: {
          type: Type.STRING,
          description:
            'Technical summary of camera, lens, lighting setup, and motion.',
        },
      },
      required: [
        'masterVideoPrompt',
        'voiceoverScript',
        'vocalDirection',
        'foleyAndSfx',
        'cameraAndLightingSpecs',
      ],
    };

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    let lastError: any = null;

    for (const modelName of DIRECTOR_MODELS) {
      for (let attempt = 0; attempt < 2; attempt++) {
        let timerId: ReturnType<typeof setTimeout> | undefined;
        try {
          const timeoutPromise = new Promise<never>((_resolve, reject) => {
            timerId = setTimeout(
              () => reject(new Error('Gemini API request timed out. Please try again.')),
              REQUEST_TIMEOUT_MS
            );
          });

          const result = await Promise.race([
            ai.models.generateContent({
              model: modelName,
              contents: userPrompt,
              config: {
                systemInstruction: SYSTEM_INSTRUCTION,
                responseMimeType: 'application/json',
                responseSchema,
              },
            }),
            timeoutPromise,
          ]);

          const rawText = (result.text ?? '').trim();
          if (!rawText) {
            throw new Error('Model returned an empty response.');
          }

          const parsed = cleanAndParseModelJson<DirectorOutputPayload>(rawText);

          const payload: DirectorOutputPayload = {
            masterVideoPrompt: scrubBuzzwords(String(parsed.masterVideoPrompt || '')),
            voiceoverScript: String(parsed.voiceoverScript || '').trim(),
            vocalDirection: scrubBuzzwords(String(parsed.vocalDirection || '')),
            foleyAndSfx: scrubBuzzwords(String(parsed.foleyAndSfx || '')),
            cameraAndLightingSpecs: scrubBuzzwords(String(parsed.cameraAndLightingSpecs || '')),
          };

          if (!payload.masterVideoPrompt) {
            throw new Error('Model response missed required masterVideoPrompt field.');
          }

          sendJson(res, 200, payload);
          return true;
        } catch (err: any) {
          lastError = err;
          const msg = String(err?.message || '').toLowerCase();
          const code = Number(err?.status || err?.code || 0);
          const isRateLimitOrFallback =
            code === 429 ||
            code === 404 ||
            msg.includes('429') ||
            msg.includes('quota') ||
            msg.includes('rate limit') ||
            msg.includes('404') ||
            msg.includes('not_found');
          if (isRateLimitOrFallback) {
            break;
          }
          const isTransient =
            code === 503 ||
            msg.includes('503') ||
            msg.includes('unavailable') ||
            msg.includes('overloaded');
          if (isTransient && attempt === 0) {
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          break;
        } finally {
          if (timerId !== undefined) clearTimeout(timerId);
        }
      }
    }

    const rawMsg = String(lastError?.message || 'Failed to generate production package.');
    let parsedStatus = Number(lastError?.status || lastError?.code || 500);
    let parsedDetail = rawMsg;

    try {
      const inner = JSON.parse(rawMsg);
      if (inner?.error?.code) parsedStatus = Number(inner.error.code);
      if (inner?.error?.message) parsedDetail = String(inner.error.message);
    } catch {
      // Keep original error message
    }

    const safeStatus = parsedStatus >= 400 && parsedStatus < 600 ? parsedStatus : 500;
    sendJson(res, safeStatus, { error: parsedDetail });
    return true;
  } catch (err: any) {
    sendJson(res, 500, {
      error: err?.message || 'Unexpected server error while generating prompt package.',
    });
    return true;
  }
}

function extractGeminiError(err: any, apiKeyToRedact?: string): { status: number; message: string } {
  const rawMsg = String(err?.message || 'Unexpected video generation error.');
  let status = Number(err?.status || err?.code || 500);
  let detail = rawMsg;

  try {
    const inner = JSON.parse(rawMsg);
    if (inner?.error?.code) status = Number(inner.error.code);
    if (inner?.error?.message) detail = String(inner.error.message);
  } catch {
    // Keep original message
  }

  if (apiKeyToRedact) {
    detail = detail.split(apiKeyToRedact).join('[REDACTED]');
  }

  const safeStatus = status >= 400 && status < 600 ? status : 500;
  return { status: safeStatus, message: detail };
}

function createWavHeader(dataLength: number, sampleRate = 24000, channels = 1, bitsPerSample = 16): Buffer {
  const header = Buffer.alloc(44);
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataLength, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // Subchunk1Size (16 for PCM)
  header.writeUInt16LE(1, 20); // AudioFormat (1 for PCM)
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataLength, 40);
  return header;
}

function ensurePlayableAudioDataUrl(base64Data: string, rawMimeType?: string): {
  audioUrl: string;
  audioMimeType: string;
} {
  const buf = Buffer.from(base64Data, 'base64');
  const isRiffWav =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE';

  if (isRiffWav) {
    return {
      audioUrl: `data:audio/wav;base64,${base64Data}`,
      audioMimeType: 'audio/wav',
    };
  }

  const lowerMime = String(rawMimeType || '').toLowerCase();
  if (
    lowerMime.includes('mpeg') ||
    lowerMime.includes('mp3') ||
    lowerMime.includes('ogg') ||
    lowerMime.includes('aac')
  ) {
    const cleanMime = lowerMime.split(';')[0].trim();
    return {
      audioUrl: `data:${cleanMime};base64,${base64Data}`,
      audioMimeType: cleanMime,
    };
  }

  // Raw PCM (L16) -> wrap in 44-byte RIFF WAV header
  const rateMatch = lowerMime.match(/rate=(\d+)/);
  const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
  const wavBuffer = Buffer.concat([createWavHeader(buf.length, sampleRate, 1, 16), buf]);
  return {
    audioUrl: `data:audio/wav;base64,${wavBuffer.toString('base64')}`,
    audioMimeType: 'audio/wav',
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timerId: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_resolve, reject) => {
      timerId = setTimeout(() => reject(new Error(`${label} timed out.`)), timeoutMs);
    }),
  ]).finally(() => {
    if (timerId !== undefined) clearTimeout(timerId);
  });
}

interface GeneratedSvgScenesPayload {
  shot1Svg: string;
  shot2Svg: string;
  shot3Svg: string;
}

function sanitizeAndNormalizeCinematicSvg(rawSvg: string): string {
  let svg = String(rawSvg || '').trim();
  svg = svg
    .replace(/^```(?:xml|svg|html)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  const startIdx = svg.search(/<svg\b/i);
  if (startIdx > 0) {
    svg = svg.slice(startIdx);
  }
  const endIdx = svg.toLowerCase().lastIndexOf('</svg>');
  if (endIdx !== -1) {
    svg = svg.slice(0, endIdx + '</svg>'.length);
  } else if (startIdx !== -1) {
    svg = `${svg}</svg>`;
  }

  // Remove unsafe scripts, inline event handlers, foreignObject, and external URLs that could taint HTML5 Canvas
  svg = svg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:href|xlink:href)\s*=\s*(?:"https?:\/\/[^"]*"|'https?:\/\/[^']*')/gi, '')
    .replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;');

  if (!/<svg\b/i.test(svg)) {
    throw new Error('Model response did not contain valid SVG markup.');
  }

  // Guarantee xmlns and 1280x720 dimensions on the root <svg> tag
  svg = svg.replace(/<svg\b([^>]*)>/i, (_match, attrs: string) => {
    let nextAttrs = attrs || '';
    if (!/\bxmlns\s*=/.test(nextAttrs)) {
      nextAttrs += ' xmlns="http://www.w3.org/2000/svg"';
    }
    if (!/\bviewBox\s*=/.test(nextAttrs)) {
      nextAttrs += ' viewBox="0 0 1280 720"';
    }
    if (!/\bwidth\s*=/.test(nextAttrs)) {
      nextAttrs += ' width="1280"';
    }
    if (!/\bheight\s*=/.test(nextAttrs)) {
      nextAttrs += ' height="720"';
    }
    return `<svg${nextAttrs}>`;
  });

  return svg;
}

function svgToDataUrl(svgMarkup: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svgMarkup, 'utf-8').toString('base64')}`;
}

async function generateCinematicSvgFrames(
  ai: GoogleGenAI,
  masterVideoPrompt: string,
  cameraAndLightingSpecs: string,
  foleyAndSfx: string
): Promise<{ frames: string[]; modelUsed: string }> {
  const svgSystemInstruction = `You are an Elite Cinema Concept Artist, Matte Painter, and Cinematographer.
Generate 3 sequential, ultra-detailed, painterly cinematic 16:9 SVG illustrations (1280x720) representing the Beginning (Establishing Shot), Middle (Intimate Close-Up / Core Action), and End (Atmospheric Closing Beat) of the film scene.

STRICT SVG VISUAL DESIGN RULES:
1. Dimensions: Every SVG root tag MUST have xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720".
2. Rich Atmospheric Craft (NOT simple icons or stick figures):
   - Use multi-stop <linearGradient> and <radialGradient> inside <defs> for realistic motivated lighting (golden sunbeams, warm key lights, cool shadows, glowing reflections, volumetric haze).
   - Use SVG <filter> effects inside <defs> such as <feGaussianBlur> for optical shallow depth-of-field bokeh / light bloom, and a subtle <feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="2"> film-grain overlay at very low opacity (0.04-0.07).
   - Build clear 5-layer depth composition in each frame:
     (a) Sky / Distant atmospheric backdrop with soft horizon glow
     (b) Midground architecture, terrain, or room structure with perspective lines & cast shadows
     (c) Detailed expressive silhouettes/figures, hands, fabrics, props, and foreground objects using smooth Bezier <path> curves and layered shading
     (d) Volumetric light shafts, dust motes, steam wisps, rain streaks, or rim-light highlights matching the scene
     (e) Subtle dark edge cinema vignette framing the shot
3. Visual Continuity & Shot Progression:
   - shot1Svg: Wide/medium establishing shot setting the location, atmosphere, and subject posture.
   - shot2Svg: Tighter medium close-up / detail shot focusing on emotion, hands/face/key action, and dramatic light shift.
   - shot3Svg: Lingering wide or over-the-shoulder closing beat showing atmospheric aftermath.
4. ZERO visible text, ZERO watermarks, ZERO labels, ZERO external image URLs (pure inline SVG geometry, gradients, and filters only).
5. Return ONLY valid JSON matching the schema with shot1Svg, shot2Svg, and shot3Svg.`;

  const scenePrompt = [
    `Create 3 sequential 1280x720 cinematic SVG scene illustrations for this film sequence:`,
    `MASTER VISUAL PROMPT: ${masterVideoPrompt}`,
    cameraAndLightingSpecs ? `CAMERA & LIGHTING SPECS: ${cameraAndLightingSpecs}` : '',
    foleyAndSfx ? `ATMOSPHERE CUES: ${foleyAndSfx}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      shot1Svg: {
        type: Type.STRING,
        description:
          'Complete valid <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">...</svg> artwork for Shot 1 (Establishing Beginning).',
      },
      shot2Svg: {
        type: Type.STRING,
        description:
          'Complete valid <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">...</svg> artwork for Shot 2 (Middle Core Action / Close-Up).',
      },
      shot3Svg: {
        type: Type.STRING,
        description:
          'Complete valid <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">...</svg> artwork for Shot 3 (Closing Beat).',
      },
    },
    required: ['shot1Svg', 'shot2Svg', 'shot3Svg'],
  };

  let lastError: any = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model: DIRECTOR_MODEL,
          contents: scenePrompt,
          config: {
            systemInstruction: svgSystemInstruction,
            responseMimeType: 'application/json',
            responseSchema,
          },
        }),
        ASSET_TIMEOUT_MS,
        `Cinematic SVG generation (${DIRECTOR_MODEL})`
      );

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        throw new Error('Model returned an empty SVG scene payload.');
      }

      const parsed = cleanAndParseModelJson<GeneratedSvgScenesPayload>(rawText);
      const svgs = [parsed.shot1Svg, parsed.shot2Svg, parsed.shot3Svg].map((s) =>
        svgToDataUrl(sanitizeAndNormalizeCinematicSvg(s))
      );

      return {
        frames: svgs,
        modelUsed: DIRECTOR_MODEL,
      };
    } catch (err: any) {
      lastError = err;
      const { status, message } = extractGeminiError(err);
      const lower = message.toLowerCase();
      const isTransient =
        status === 503 ||
        lower.includes('503') ||
        lower.includes('unavailable') ||
        lower.includes('overloaded');
      if (isTransient && attempt === 0) {
        await new Promise((r) => setTimeout(r, 450));
        continue;
      }
      throw err;
    }
  }

  throw lastError || new Error('Failed generating cinematic SVG scenes.');
}

async function generateVoiceoverAudio(
  ai: GoogleGenAI,
  voiceoverScript: string,
  vocalDirection: string,
  dialectAccentInstruction: string,
  apiKeyForRedaction: string
): Promise<{
  audioUrl: string | null;
  audioMimeType: string | null;
  modelUsed: string | null;
  isSilent?: boolean;
}> {
  const cleanedScript = voiceoverScript
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (
    !cleanedScript ||
    /silent scene|no spoken dialogue|صامت|بدون حوار/i.test(voiceoverScript) ||
    dialectAccentInstruction.startsWith('Silent scene')
  ) {
    return { audioUrl: null, audioMimeType: null, modelUsed: null, isSilent: true };
  }

  let lastError: any = null;

  for (const audioModel of AUDIO_MODELS) {
    try {
      const styleInstruction = [
        dialectAccentInstruction,
        vocalDirection,
        'Warm, natural human breathing and authentic emotion. Speak the provided script verbatim.',
      ]
        .filter(Boolean)
        .join(' | ')
        .slice(0, 480);

      const response = await withTimeout(
        ai.models.generateContent({
          model: audioModel,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: cleanedScript,
                  speechMetadata: {
                    style: styleInstruction,
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: 'Charon' },
              },
            },
          },
        }),
        30000,
        `Voiceover generation (${audioModel})`
      );

      for (const respPart of response.candidates?.[0]?.content?.parts ?? []) {
        if (respPart.inlineData?.data) {
          const { audioUrl, audioMimeType } = ensurePlayableAudioDataUrl(
            respPart.inlineData.data,
            respPart.inlineData.mimeType
          );
          return {
            audioUrl,
            audioMimeType,
            modelUsed: audioModel,
          };
        }
      }
      throw new Error(`Model ${audioModel} returned no audio data.`);
    } catch (err: any) {
      lastError = err;
      const { status, message } = extractGeminiError(err, apiKeyForRedaction);
      const lower = message.toLowerCase();
      const canFallback =
        status === 404 ||
        status === 400 ||
        status === 429 ||
        status === 503 ||
        lower.includes('not_found') ||
        lower.includes('not found') ||
        lower.includes('no longer available') ||
        lower.includes('not supported') ||
        lower.includes('audio');
      if (canFallback) continue;
      throw err;
    }
  }

  throw lastError || new Error('Failed to generate Gemini native audio voiceover.');
}

async function handleRenderVideoRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  let apiKeyForRedaction = '';
  try {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return true;
    }

    const apiKey = (process.env.GEMINI_API_KEY || process.env.API_KEY || '').trim();
    apiKeyForRedaction = apiKey;
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      sendJson(res, 400, {
        error: 'GEMINI_API_KEY is missing. Please add it in Settings > Secrets.',
      });
      return true;
    }

    let body: Record<string, unknown>;
    try {
      body = await parseJsonBody(req, MAX_BODY_BYTES);
    } catch (err: any) {
      sendJson(res, 400, { error: err?.message || 'Invalid JSON request body' });
      return true;
    }

    const masterVideoPrompt = String(body.masterVideoPrompt || '').trim();
    const voiceoverScript = String(body.voiceoverScript || '').trim();
    const vocalDirection = String(body.vocalDirection || '').trim();
    const foleyAndSfx = String(body.foleyAndSfx || '').trim();
    const cameraAndLightingSpecs = String(body.cameraAndLightingSpecs || '').trim();
    const dialectSpec = resolveDialectSpec(body.dialect);

    if (!masterVideoPrompt) {
      sendJson(res, 400, { error: 'masterVideoPrompt is required to generate video.' });
      return true;
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const aiAudio = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const [svgResult, audioResult] = await Promise.all([
      generateCinematicSvgFrames(
        ai,
        masterVideoPrompt,
        cameraAndLightingSpecs,
        foleyAndSfx
      ),
      generateVoiceoverAudio(
        aiAudio,
        voiceoverScript,
        vocalDirection,
        dialectSpec.audioAccentInstruction,
        apiKey
      ),
    ]);

    if (!audioResult.isSilent && !audioResult.audioUrl) {
      sendJson(res, 502, {
        error: 'Gemini native audio generation returned no playable audio.',
      });
      return true;
    }

    sendJson(res, 200, {
      frames: svgResult.frames,
      frameModelUsed: svgResult.modelUsed,
      audioUrl: audioResult.audioUrl,
      audioMimeType: audioResult.audioMimeType,
      audioModelUsed: audioResult.modelUsed,
      isSilent: Boolean(audioResult.isSilent),
    });
    return true;
  } catch (err: any) {
    const finalErr = extractGeminiError(err, apiKeyForRedaction);
    sendJson(res, finalErr.status, { error: finalErr.message });
    return true;
  }
}
