// Synthesised alert chimes for the trading terminal — generated with the Web
// Audio API so no audio assets are needed. All helpers fail silently when the
// browser blocks audio (e.g. before any user gesture).

type ChimeNote = [frequency: number, startOffset: number, duration: number];

let audioCtx: AudioContext | null = null;

function playChime(notes: ChimeNote[]) {
  try {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctx) return;
    audioCtx ??= new Ctx();
    const ctx = audioCtx;
    if (ctx.state === "suspended") void ctx.resume();
    const t0 = ctx.currentTime;
    for (const [freq, offset, dur] of notes) {
      // Anchor each note to the audio clock so sequencing stays correct even
      // after the context resumes from a suspended state.
      const start = t0 + offset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    }
  } catch {
    // Audio unavailable — alerts degrade to toasts only.
  }
}

/** Payout guard held a would-be trade — attention pair (G5 → G4). */
export function playGuardAlertSound() {
  playChime([
    [520, 0, 0.12],
    [392, 0.14, 0.2],
  ]);
}

/** Trade win — rising triad (C5 → E5 → G5). */
export function playWinSound() {
  playChime([
    [523.25, 0, 0.1],
    [659.25, 0.1, 0.1],
    [783.99, 0.2, 0.22],
  ]);
}

/** Trade loss — descending pair (G4 → E4). */
export function playLossSound() {
  playChime([
    [392, 0, 0.12],
    [329.63, 0.14, 0.24],
  ]);
}
