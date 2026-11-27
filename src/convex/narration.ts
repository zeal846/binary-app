import { v } from "convex/values";
import { action } from "./_generated/server";
import { internal } from "./_generated/api";

/**
 * Cartesia how-to narration — the human-voice track for the gate explainer
 * video ("play a short video with a humanistic avatar").
 *
 * Cache-first: the ~45s script is synthesized ONCE through the Cartesia TTS
 * SSE stream and the audio (16-bit 44.1 kHz mono WAV) is stored in Convex
 * storage; every subsequent viewer gets the cached URL, so the Cartesia
 * credit quota only ever burns on an actual script/voice change — never per
 * view. Word-level timestamps returned by the synthesis stream map each step
 * to its [start, end] seconds inside the track so captions stay in sync.
 *
 * Requires CARTESIA_API_KEY (server-side env var — paste your `sk_car_...`
 * key from play.cartesia.ai/keys in the Keys/API keys tab). Without the key
 * the action answers { available: false } and the gate video falls back to
 * the browser's built-in speech synthesis.
 */

const CACHE_KEY = "howto";
const MAX_STEPS = 12;
const MAX_TOTAL_CHARS = 8000;
const REGEN_COOLDOWN_MS = 60_000; // one synthesis per minute max
// Cartesia Sonic 3.5 default voice. Swap for any voice ID from
// play.cartesia.ai/voices (the action accepts a `voiceId` override).
const DEFAULT_VOICE = "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4";
const MODEL_ID = "sonic-3.5";
const CARTESIA_VERSION = "2026-03-01";
const SAMPLE_RATE = 44100; // pcm_s16le mono
const VOICE_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;

export interface NarrationStepTime {
  start: number;
  end: number;
}

type NarrationResult =
  | { available: false; reason: "no-key" }
  | { available: true; url: string; steps: NarrationStepTime[] };

/** Word-level timing from the Cartesia SSE `timestamps` event. */
interface WordTimestamps {
  words: string[];
  start: number[];
  end: number[];
}

export const getHowToNarration = action({
  args: {
    steps: v.array(v.string()),
    voiceId: v.optional(v.string()),
  },
  handler: async (ctx, { steps, voiceId }): Promise<NarrationResult> => {
    const voice = voiceId?.trim() || DEFAULT_VOICE;
    if (!VOICE_PATTERN.test(voice)) throw new Error("Invalid voice id.");

    const cleanSteps = steps.map((s) => s.trim()).filter((s) => s.length > 0);
    if (cleanSteps.length === 0 || cleanSteps.length > MAX_STEPS) {
      throw new Error("Expected between 1 and 12 narration steps.");
    }
    const totalChars = cleanSteps.reduce((n, s) => n + s.length, 0);
    if (totalChars > MAX_TOTAL_CHARS) {
      throw new Error("Narration script too long.");
    }

    if (!process.env.CARTESIA_API_KEY) {
      return { available: false, reason: "no-key" };
    }

    const script = cleanSteps.join(" ");
    const scriptHash = await sha256Hex(`${voice}\u0000${script}`);

    // 1) Cache hit — the same script + voice was synthesized before.
    const existing = await ctx.runQuery(internal.narrationCache.getCached, {
      key: CACHE_KEY,
      scriptHash,
    });
    if (existing) {
      const url = await ctx.storage.getUrl(existing.storageId);
      if (url) return { available: true, url, steps: existing.steps };
      // Storage file lost — fall through to regenerate (replace() cleans up
      // the stale row below).
    } else {
      // Burst guard: the gate video's script never changes, so a synthesis
      // request with a NEW hash is almost certainly abuse trying to burn the
      // credit quota. Allow at most one regeneration per minute.
      const any = await ctx.runQuery(internal.narrationCache.getLatest, {
        key: CACHE_KEY,
      });
      if (any && Date.now() - any.updatedAt < REGEN_COOLDOWN_MS) {
        throw new Error("Narration was just generated — try again in a minute.");
      }
    }

    // 2) Synthesize via Cartesia (POST /tts/sse — Bearer key, JSON body).
    //    The stream carries base64 PCM audio chunks (pcm_s16le mono 44.1 kHz)
    //    plus a word-level `timestamps` event. We assemble the PCM into a WAV
    //    file and map the word times back to the narration steps.
    const { wav, words } = await synthesizeCartesia(script, voice);
    const storageId = await ctx.storage.store(
      new Blob([wav.buffer as ArrayBuffer], { type: "audio/wav" }),
    );
    const stepTimes = computeStepTimes(cleanSteps, script, words);

    // 3) Replace any previous version of this key (old files + rows).
    await ctx.runMutation(internal.narrationCache.replace, {
      key: CACHE_KEY,
      scriptHash,
      voiceId: voice,
      storageId,
      steps: stepTimes,
    });

    const url = await ctx.storage.getUrl(storageId);
    if (!url) throw new Error("Could not build a URL for the narration audio.");
    return { available: true, url, steps: stepTimes };
  },
});

/**
 * One Cartesia synthesis: POST /tts/sse, consume every `data:` frame, keep
 * the base64 PCM chunks and the word-level timestamps, and wrap the raw PCM
 * in a standard WAV container (the <audio> element plays WAV natively).
 */
async function synthesizeCartesia(
  script: string,
  voice: string,
): Promise<{ wav: Uint8Array; words: WordTimestamps | null }> {
  const response = await fetch("https://api.cartesia.ai/tts/sse", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.CARTESIA_API_KEY}`,
      "Cartesia-Version": CARTESIA_VERSION,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model_id: MODEL_ID,
      transcript: script,
      voice: { mode: "id", id: voice },
      output_format: {
        container: "raw",
        encoding: "pcm_s16le",
        sample_rate: SAMPLE_RATE,
      },
      language: "en",
      add_timestamps: true,
      use_normalized_timestamps: true,
    }),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Cartesia synthesis failed (${response.status}): ${detail.slice(0, 200)}`,
    );
  }
  const body = await response.text();

  const pcmChunks: Uint8Array[] = [];
  let words: WordTimestamps | null = null;
  for (const frame of parseSseFrames(body)) {
    if (frame.type === "chunk" && typeof frame.data === "string") {
      pcmChunks.push(base64ToBytes(frame.data));
    } else if (frame.type === "timestamps") {
      words = normalizeWordTimestamps(frame.word_timestamps);
    } else if (frame.type === "error") {
      const message =
        typeof frame.message === "string"
          ? frame.message
          : `Cartesia error (${String(frame.error_code ?? "unknown")})`;
      throw new Error(`Cartesia synthesis failed: ${message}`);
    }
  }
  if (pcmChunks.length === 0) {
    throw new Error("Cartesia returned no audio.");
  }
  return { wav: buildWav(concatBytes(pcmChunks)), words };
}

/** Parse `data: <json>\n\n` frames out of the SSE response body. */
function parseSseFrames(body: string): Array<Record<string, unknown>> {
  const frames: Array<Record<string, unknown>> = [];
  for (const block of body.split("\n\n")) {
    const line = block
      .split("\n")
      .find((l) => l.startsWith("data:"));
    if (!line) continue;
    const payload = line.slice("data:".length).trim();
    if (!payload) continue;
    try {
      const parsed = JSON.parse(payload) as unknown;
      if (parsed && typeof parsed === "object") {
        frames.push(parsed as Record<string, unknown>);
      }
    } catch {
      // Ignore malformed frames — keep whatever audio/timestamps arrived.
    }
  }
  return frames;
}

/** Validate + normalize the `word_timestamps` payload of a timestamps event. */
function normalizeWordTimestamps(raw: unknown): WordTimestamps | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const words = r.words;
  const start = r.start;
  const end = r.end;
  if (
    Array.isArray(words) &&
    Array.isArray(start) &&
    Array.isArray(end) &&
    words.length === start.length &&
    start.length === end.length &&
    words.every((w) => typeof w === "string") &&
    start.every((t) => typeof t === "number") &&
    end.every((t) => typeof t === "number")
  ) {
    return {
      words: words as string[],
      start: start as number[],
      end: end as number[],
    };
  }
  return null;
}

/** Concatenate binary chunks (base64-decoded PCM) into one byte array. */
function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** Wrap raw 16-bit mono PCM in a standard 44-byte-header RIFF/WAVE file. */
function buildWav(pcm: Uint8Array): Uint8Array {
  const dataSize = pcm.length;
  const wav = new Uint8Array(44 + dataSize);
  const view = new DataView(wav.buffer);
  let o = 0;
  const ascii = (s: string) => {
    for (let i = 0; i < s.length; i++) wav[o++] = s.charCodeAt(i);
  };
  ascii("RIFF");
  view.setUint32(o, 36 + dataSize, true);
  o += 4;
  ascii("WAVE");
  ascii("fmt ");
  view.setUint32(o, 16, true);
  o += 4; // fmt chunk size
  view.setUint16(o, 1, true);
  o += 2; // PCM
  view.setUint16(o, 1, true);
  o += 2; // mono
  view.setUint32(o, SAMPLE_RATE, true);
  o += 4;
  view.setUint32(o, SAMPLE_RATE * 2, true);
  o += 4; // byte rate (16-bit mono)
  view.setUint16(o, 2, true);
  o += 2; // block align
  view.setUint16(o, 16, true);
  o += 2; // bits per sample
  ascii("data");
  view.setUint32(o, dataSize, true);
  o += 4;
  wav.set(pcm, o);
  return wav;
}

/**
 * Map each step to its [start, end] seconds inside the track using Cartesia's
 * word-level timestamps: every word is located verbatim (in order) in the
 * joined script, then each step's character range is translated to the first
 * word's start and the last word's end. Falls back to a character-proportional
 * estimate (~15 chars/sec, typical TTS pace) when the marks are missing or
 * cannot be aligned to the script.
 */
function computeStepTimes(
  steps: string[],
  script: string,
  words: WordTimestamps | null,
): NarrationStepTime[] {
  const mapped = mapWordsToScript(steps, script, words);
  if (mapped !== null) return mapped;

  const totalDuration =
    words && words.end.length > 0 ? Math.max(...words.end) : script.length / 15;
  let acc = 0;
  return steps.map((s) => {
    const start = (acc / script.length) * totalDuration;
    acc += s.length + 1;
    const end = (Math.min(acc, script.length) / script.length) * totalDuration;
    return { start, end: Math.max(end, start + 0.3) };
  });
}

/** Word-timestamp → step mapping; null when it cannot be computed exactly. */
function mapWordsToScript(
  steps: string[],
  script: string,
  words: WordTimestamps | null,
): NarrationStepTime[] | null {
  if (
    !words ||
    words.words.length === 0 ||
    words.start.length !== words.words.length ||
    words.end.length !== words.words.length
  ) {
    return null;
  }
  // Sequential search — each Cartesia word must be found verbatim in the
  // script (punctuation included) in order; anything else falls back.
  const ranges: Array<{ s: number; e: number; start: number; end: number }> =
    [];
  let cursor = 0;
  for (let i = 0; i < words.words.length; i++) {
    const idx = script.indexOf(words.words[i], cursor);
    if (idx === -1) return null;
    ranges.push({
      s: idx,
      e: idx + words.words[i].length,
      start: words.start[i],
      end: words.end[i],
    });
    cursor = idx + words.words[i].length;
  }

  const result: NarrationStepTime[] = [];
  let offset = 0;
  for (const s of steps) {
    const startOff = offset;
    const endOff = offset + s.length;
    offset = endOff + 1; // the " " separator
    const first = ranges.find((r) => r.e > startOff);
    const last = [...ranges].reverse().find((r) => r.s < endOff);
    if (first && last) {
      result.push({ start: first.start, end: last.end });
    } else {
      result.push({ start: -1, end: -1 });
    }
  }
  if (result.some((r) => r.start < 0)) return null;

  // Clamp degenerate windows (marks can report zero-length segments).
  return result.map((r) => ({
    start: r.start,
    end: Math.max(r.end, r.start + 0.3),
  }));
}

/** sha-256 hex digest — the cache key for a given script + voice. */
async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** base64 → bytes (Node's atob is available in the Convex action runtime). */
function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
