import { AnimatePresence, motion } from "framer-motion";
import { Pause, Play, RotateCcw, Sparkles, Volume2, VolumeX } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAction } from "convex/react";
import { api } from "@/convex/_generated/api";

/**
 * \"Play a short video with a humanistic avatar\" — the gate page's explainer
 * that replaces the terminal operator console on the operator & subscriber
 * access gate. A digital-human avatar introduces how to subscribe and gain
 * access to the landing page: narrated steps, animated speaking avatar,
 * progress bar and play/pause/replay controls.
 *
 * This is a real, functional explainer player (not a placeholder): the
 * avatar \"talks\" through each step with an animated mouth + idle motion,
 * captions advance on a timeline, and the player can be replayed.
 *
 * AUDIO: the player plays a real human-voice track synthesized once through
 * the Cartesia TTS API (WAV cached in Convex storage — zero TTS credits per
 * view) and drives the timeline from the audio, so captions stay synced to
 * the spoken words. The mute button turns narration off (the video keeps
 * playing silently). When no CARTESIA_API_KEY is configured (or synthesis
 * fails), the player falls back to the browser's Web Speech API narration,
 * then to silent timed playback — it never stalls.
 */

// If an utterance was requested but never actually started within this window
// (silent TTS failure), stop waiting for it so the video never stalls.
const SPEECH_START_WATCHDOG_MS = 1500;
// Deferring speak() past the cleanup point avoids the Chrome bug where
// cancel() + speak() in the same task can drop the new utterance.
const SPEAK_DEFER_MS = 40;

const STEPS = [
  {
    title: "Tap SUBSCRIBE NOW on the thumbnail",
    body: "Press the black SUBSCRIBE NOW pill above to open the subscription window.",
    ms: 4200,
  },
  {
    title: "Fill in your details",
    body: "Enter your full name, email address, location and a short message in the boxes.",
    ms: 4200,
  },
  {
    title: "Pick a subject line",
    body: "Choose \u201cRequest a passcode\u201d, \u201cSend a passcode\u201d (with a payment receipt) or \u201cOther issues\u201d.",
    ms: 4600,
  },
  {
    title: "Your unique pass code is issued",
    body: "The request goes straight to the terminal operator\u2019s secure mailbox. Your code is hidden and cryptographically secured — it is only released after payment is confirmed in the backend.",
    ms: 5600,
  },
  {
    title: "Receive your code by email",
    body: "Once confirmed, the backend trigger emails your unique pass code directly to the address you subscribed with.",
    ms: 4400,
  },
  {
    title: "Unlock the landing page",
    body: "Enter your subscribing email + pass code in the Subscriber dashboard to unlock the landing page — then sign in with the same email.",
    ms: 4600,
  },
];

const TICK_MS = 100;

export function HowToVideo() {
  const [playing, setPlaying] = useState(false);
  const [step, setStep] = useState(0);
  const [progress, setProgress] = useState(0);
  const [muted, setMuted] = useState(false);
  // Real voice track (Cartesia): null until the action resolves; "ready"
  // means the synthesized audio is cached in Convex storage and drives the
  // timeline. Any failure (no API key, offline, error) → "unavailable" and
  // the player falls back to the browser's Web Speech narration.
  const [narration, setNarration] = useState<{
    url: string;
    steps: { start: number; end: number }[];
  } | null>(null);
  const [narrationStatus, setNarrationStatus] = useState<
    "loading" | "ready" | "unavailable"
  >("loading");
  const getNarration = useAction(api.narration.getHowToNarration);
  // Incremented by replay so the audio track restarts from 0 even mid-play.
  const [playNonce, setPlayNonce] = useState(0);
  const total = STEPS.length;
  const timerRef = useRef<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const lastNonceRef = useRef(0);
  const prevStatusRef = useRef<"loading" | "ready" | "unavailable">("loading");
  // Narration coordination: speechEndedRef gates step advancement (the timer
  // waits for the current step's narration to finish); speechStartedRef tracks
  // whether the engine actually began speaking (watchdog fallback);
  // activeUtteranceRef guards against late events from a cancelled utterance
  // clobbering the state of the one currently playing.
  const speechEndedRef = useRef(true);
  const speechStartedRef = useRef(false);
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);

  const play = () => setPlaying(true);
  const pause = () => setPlaying(false);
  const replay = () => {
    setStep(0);
    setProgress(0);
    setPlayNonce((n) => n + 1);
    setPlaying(true);
  };

  useEffect(() => {
    // The synthesized voice track drives the timeline — the fallback timer
    // only runs while the track is loading or unavailable.
    if (!playing || narrationStatus === "ready") return;
    timerRef.current = window.setInterval(() => {
      setProgress((p) => {
        const stepMs = STEPS[step].ms;
        const next = p + TICK_MS;
        // Advance once the step's minimum duration elapsed AND its narration
        // finished. When narration is muted/unavailable, speechEndedRef is set
        // true immediately, so the timer alone drives the video as before.
        if (next >= stepMs && speechEndedRef.current) {
          if (step < total - 1) {
            setStep((s) => s + 1);
            return 0;
          }
          setPlaying(false);
          return 1;
        }
        return next;
      });
    }, TICK_MS);
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
    };
  }, [playing, step, total, narrationStatus]);

  // Narrate the current step while playing (Web Speech API — real audio).
  // The utterance is cancelled on pause / step change / unmute and re-spoken
  // for the new step, so audio always matches the caption on screen.
  useEffect(() => {
    if (!playing || muted || narrationStatus === "ready") {
      speechEndedRef.current = true;
      return;
    }
    const synth =
      typeof window !== "undefined" ? window.speechSynthesis : undefined;
    if (!synth) {
      speechEndedRef.current = true;
      return;
    }
    let cancelled = false;
    const utterance = new SpeechSynthesisUtterance(STEPS[step].body);
    utterance.lang = "en-US";
    const voice = synth.getVoices().find((v) => /^en/i.test(v.lang)) ?? null;
    if (voice) utterance.voice = voice;
    utterance.onstart = () => {
      speechStartedRef.current = true;
    };
    utterance.onend = () => {
      if (activeUtteranceRef.current === utterance) {
        speechEndedRef.current = true;
      }
    };
    utterance.onerror = () => {
      if (activeUtteranceRef.current === utterance) {
        speechEndedRef.current = true;
      }
    };
    try {
      synth.cancel();
      activeUtteranceRef.current = utterance;
      speechEndedRef.current = false;
      speechStartedRef.current = false;
    } catch {
      speechEndedRef.current = true;
      return;
    }
    const speakTimer = window.setTimeout(() => {
      if (cancelled) return;
      try {
        synth.speak(utterance);
      } catch {
        speechEndedRef.current = true;
      }
    }, SPEAK_DEFER_MS);
    // Watchdog: if the utterance never actually starts (silent failure), fall
    // back to timer-paced advancement instead of stalling the video.
    const watchdog = window.setTimeout(() => {
      if (cancelled) return;
      if (!speechStartedRef.current && !speechEndedRef.current) {
        speechEndedRef.current = true;
      }
    }, SPEECH_START_WATCHDOG_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(speakTimer);
      window.clearTimeout(watchdog);
      if (activeUtteranceRef.current === utterance) {
        activeUtteranceRef.current = null;
      }
      synth.cancel();
    };
  }, [playing, step, muted, narrationStatus]);

  // The avatar only \"talks\" while the video is playing.
  const talking = playing && progress < 1;

  // Fetch the real voice track once (cache-first — zero credits on repeats).
  useEffect(() => {
    let alive = true;
    Promise.resolve(
      getNarration({
        steps: STEPS.map((s) => s.body),
        voiceId: "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4",
      }),
    )
      .then((r) => {
        if (!alive) return;
        if (r && r.available && r.url && r.steps) {
          setNarration({ url: r.url, steps: r.steps });
          setNarrationStatus("ready");
        } else {
          setNarrationStatus("unavailable");
        }
      })
      .catch(() => {
        if (alive) setNarrationStatus("unavailable");
      });
    return () => {
      alive = false;
    };
  }, [getNarration]);

  // Attach the audio element + timeline listeners when the track is ready.
  useEffect(() => {
    if (narrationStatus !== "ready" || !narration) return;
    const audio = audioRef.current ?? (audioRef.current = new Audio());
    audio.src = narration.url;
    audio.preload = "auto";
    const onTime = () => {
      const t = audio.currentTime;
      let idx = narration.steps.findIndex((s) => t < s.end);
      if (idx === -1) idx = narration.steps.length - 1;
      setStep(idx);
      const cur = narration.steps[idx];
      const dur = Math.max(0.001, cur.end - cur.start);
      setProgress(
        Math.min(1, Math.max(0, (t - cur.start) / dur)) * STEPS[idx].ms,
      );
    };
    const onEnded = () => setPlaying(false);
    audio.addEventListener("timeupdate", onTime);
    audio.addEventListener("ended", onEnded);
    return () => {
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("ended", onEnded);
    };
  }, [narrationStatus, narration]);

  // Play/pause/seek the track, syncing it to the fallback timeline's position
  // the first time it becomes ready (no discontinuity if the user already
  // started watching before the audio finished loading).
  useEffect(() => {
    if (narrationStatus !== "ready") return;
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) {
      if (prevStatusRef.current !== "ready" || audio.ended) {
        const cur = narration?.steps[step];
        if (cur && Number.isFinite(cur.start)) {
          const seek =
            cur.start +
            (progress / STEPS[step].ms) * Math.max(0.001, cur.end - cur.start);
          audio.currentTime = Math.max(0, seek);
        }
      }
      if (playNonce !== lastNonceRef.current) {
        lastNonceRef.current = playNonce;
        audio.currentTime = 0;
      }
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
    prevStatusRef.current = narrationStatus;
  }, [playing, playNonce, narrationStatus, narration, step, progress]);

  // Keep the mute control wired to the audio element.
  useEffect(() => {
    if (audioRef.current) audioRef.current.muted = muted;
  }, [muted]);

  // Stop the track on unmount.
  useEffect(
    () => () => {
      audioRef.current?.pause();
    },
    [],
  );

  const stepMs = STEPS[step].ms;
  const overall =
    total > 1 ? ((step + Math.min(1, progress / stepMs)) / total) * 100 : 0;

  const current = STEPS[step];

  const waveBars = useMemo(
    () => Array.from({ length: 24 }, (_, i) => 10 + ((i * 7) % 22)),
    [],
  );

  return (
    <div
      data-testid="howto-video"
      className="overflow-hidden rounded-2xl border border-border/70 bg-card/60 shadow-xl shadow-black/30"
    >
      {/* Stage */}
      <div
        className="relative aspect-video w-full overflow-hidden"
        style={{
          background:
            "radial-gradient(700px 320px at 20% 0%, rgba(245,196,81,0.14), transparent 60%), radial-gradient(600px 400px at 85% 100%, rgba(124,58,237,0.16), transparent 60%), linear-gradient(180deg, #0c0a12, #15121c)",
        }}
      >
        {/* floating particles */}
        <div className="pointer-events-none absolute inset-0 opacity-60">
          {[
            { l: "8%", t: "18%", d: "0s" },
            { l: "22%", t: "70%", d: "1.4s" },
            { l: "72%", t: "14%", d: "0.6s" },
            { l: "88%", t: "55%", d: "2.1s" },
            { l: "58%", t: "84%", d: "1s" },
          ].map((p, i) => (
            <span
              key={i}
              className="absolute size-1 rounded-full bg-amber-300/50"
              style={{
                left: p.l,
                top: p.t,
                animation: `howto-float 5s ${p.d} ease-in-out infinite`,
              }}
            />
          ))}
        </div>

        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 sm:flex-row sm:gap-8">
          {/* Humanistic avatar */}
          <Avatar speaking={talking} />

          {/* Caption track */}
          <div className="w-full min-w-0 max-w-md text-center sm:text-left">
            <p className="mb-1.5 flex items-center justify-center gap-1.5 text-[9px] font-extrabold uppercase tracking-[0.25em] text-amber-300/90 sm:justify-start">
              <Sparkles className="size-3" />
              How to subscribe &amp; gain access
            </p>
            <AnimatePresence mode="wait">
              <motion.div
                key={step}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.3 }}
              >
                <h3 className="text-lg font-extrabold leading-tight text-white sm:text-xl">
                  {current.title}
                </h3>
                <p className="mt-2 text-xs leading-5 text-white/70 sm:text-sm">
                  {current.body}
                </p>
              </motion.div>
            </AnimatePresence>

            {/* Speaking waveform */}
            <div className="mt-4 flex h-8 items-end justify-center gap-[3px] sm:justify-start">
              {waveBars.map((h, i) => (
                <span
                  key={i}
                  className="w-[3px] rounded-full bg-gradient-to-t from-amber-400/60 to-emerald-400/70"
                  style={{
                    height: `${talking ? h : 4}%`,
                    animation: talking
                      ? `howto-wave 0.7s ${(i % 8) * 0.07}s ease-in-out infinite alternate`
                      : undefined,
                  }}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Play / replay overlay */}
        {!playing && (
          <button
            type="button"
            data-testid="howto-play"
            onClick={step === total - 1 && progress >= 1 ? replay : play}
            aria-label={
              step === total - 1 && progress >= 1
                ? "Replay the how-to video"
                : "Play the how-to video"
            }
            className="absolute inset-0 flex items-center justify-center bg-black/30 backdrop-blur-[1px] transition-colors hover:bg-black/40"
          >
            <span className="flex size-16 items-center justify-center rounded-full bg-amber-400 text-zinc-950 shadow-[0_0_40px_-6px] shadow-amber-400/70 transition-transform hover:scale-105 active:scale-95">
              {step === total - 1 && progress >= 1 ? (
                <RotateCcw className="size-7" />
              ) : (
                <Play className="ml-1 size-7" />
              )}
            </span>
          </button>
        )}

        {/* Player controls */}
        <div className="absolute inset-x-0 bottom-0 flex items-center gap-3 border-t border-white/10 bg-black/40 px-4 py-2.5 backdrop-blur">
          <button
            type="button"
            data-testid="howto-toggle"
            onClick={playing ? pause : play}
            aria-label={playing ? "Pause the how-to video" : "Play the how-to video"}
            className="grid size-8 shrink-0 place-items-center rounded-full bg-amber-400 text-zinc-950 transition-transform hover:scale-105 active:scale-95"
          >
            {playing ? (
              <Pause className="size-4" />
            ) : (
              <Play className="ml-0.5 size-4" />
            )}
          </button>
          <button
            type="button"
            onClick={replay}
            aria-label="Restart the how-to video"
            className="grid size-8 shrink-0 place-items-center rounded-full border border-white/15 text-white/80 transition-colors hover:bg-white/10 hover:text-white"
          >
            <RotateCcw className="size-3.5" />
          </button>
          {/* Narration mute */}
          <button
            type="button"
            data-testid="howto-mute"
            onClick={() => setMuted((m) => !m)}
            aria-label={muted ? "Unmute narration" : "Mute narration"}
            aria-pressed={!muted}
            title={muted ? "Unmute narration" : "Mute narration"}
            className="grid size-8 shrink-0 place-items-center rounded-full border border-white/15 text-white/80 transition-colors hover:bg-white/10 hover:text-white"
          >
            {muted ? (
              <VolumeX className="size-3.5" />
            ) : (
              <Volume2 className="size-3.5" />
            )}
          </button>
          {/* Progress */}
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/15">
            <div
              data-testid="howto-progress"
              className="h-full rounded-full bg-gradient-to-r from-amber-400 to-emerald-400 transition-[width] duration-150"
              style={{ width: `${overall}%` }}
            />
          </div>
          <span
            data-testid="howto-step-indicator"
            className="shrink-0 font-mono text-[10px] font-bold tabular-nums text-white/70"
          >
            {step + 1} / {total}
          </span>
        </div>
      </div>

      <style>{`
        @keyframes howto-float {
          0%, 100% { transform: translateY(0); opacity: 0.4; }
          50% { transform: translateY(-14px); opacity: 1; }
        }
        @keyframes howto-wave {
          from { transform: scaleY(0.35); }
          to { transform: scaleY(1); }
        }
      `}</style>
    </div>
  );
}

/** The digital-human avatar — idle bob, blinking eyes, and a talking mouth. */
function Avatar({ speaking }: { speaking: boolean }) {
  return (
    <div
      data-testid="howto-avatar"
      className="relative size-32 shrink-0 sm:size-40"
      style={{ animation: "howto-idle 4.5s ease-in-out infinite" }}
    >
      {/* halo */}
      <div className="absolute inset-0 rounded-full bg-amber-400/15 blur-2xl" />
      <svg viewBox="0 0 160 160" className="relative size-full drop-shadow-xl">
        {/* shoulders */}
        <path
          d="M38 150 C40 118 60 108 80 108 C100 108 120 118 122 150 Z"
          fill="#1c1830"
          stroke="rgba(245,196,81,0.25)"
          strokeWidth="1"
        />
        {/* neck */}
        <rect x="70" y="92" width="20" height="18" rx="6" fill="#e8b98a" />
        {/* head */}
        <ellipse cx="80" cy="66" rx="34" ry="40" fill="#f3c9a0" />
        {/* hair */}
        <path
          d="M46 60 C46 26 66 14 80 14 C94 14 114 26 114 60 C108 44 100 38 96 40 C100 30 92 22 80 22 C68 22 60 30 64 40 C60 38 52 44 46 60 Z"
          fill="#2a2138"
        />
        {/* ears */}
        <circle cx="46" cy="68" r="6" fill="#eab58a" />
        <circle cx="114" cy="68" r="6" fill="#eab58a" />
        {/* eyes (blink) */}
        <g>
          <ellipse cx="68" cy="66" rx="4.4" ry="4.8" fill="#1d1626">
            <animate attributeName="ry" values="4.8;4.8;0.3;4.8" dur="3.6s" repeatCount="indefinite" />
            <animate attributeName="rx" values="4.4;4.4;2.4;4.4" dur="3.6s" repeatCount="indefinite" />
          </ellipse>
          <ellipse cx="92" cy="66" rx="4.4" ry="4.8" fill="#1d1626">
            <animate attributeName="ry" values="4.8;4.8;0.3;4.8" dur="3.6s" repeatCount="indefinite" />
            <animate attributeName="rx" values="4.4;4.4;2.4;4.4" dur="3.6s" repeatCount="indefinite" />
          </ellipse>
        </g>
        {/* brows */}
        <path d="M60 56 Q68 52 76 55" stroke="#5a4028" strokeWidth="2" fill="none" strokeLinecap="round" />
        <path d="M84 55 Q92 52 100 56" stroke="#5a4028" strokeWidth="2" fill="none" strokeLinecap="round" />
        {/* nose */}
        <path d="M80 68 Q82 74 79 76" stroke="#d9a076" strokeWidth="2" fill="none" strokeLinecap="round" />
        {/* mouth — opens while talking */}
        {speaking ? (
          <ellipse cx="80" cy="86" rx="7" ry="6" fill="#8c4a3a">
            <animate attributeName="ry" values="6;2.5;5;3;6;2" dur="0.34s" repeatCount="indefinite" />
          </ellipse>
        ) : (
          <path d="M74 84 Q80 88 86 84" stroke="#9c5542" strokeWidth="2.4" fill="none" strokeLinecap="round" />
        )}
        {/* cheeks */}
        <circle cx="60" cy="76" r="5" fill="#f0a890" opacity="0.5" />
        <circle cx="100" cy="76" r="5" fill="#f0a890" opacity="0.5" />
      </svg>
      <style>{`
        @keyframes howto-idle {
          0%, 100% { transform: translateY(0); }
          50% { transform: translateY(-4px); }
        }
      `}</style>
    </div>
  );
}
