import { getNotificationPrefs, type SoundId } from "@/store/notificationPrefs";

let ctx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    if (!ctx) {
      const AC =
        (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext })
          .AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    return ctx;
  } catch {
    return null;
  }
}

/** Resolves with a running context, or null if the browser won't allow sound yet. */
async function readyCtx(): Promise<AudioContext | null> {
  const ac = getCtx();
  if (!ac) return null;
  // iOS reports "interrupted" after the app was in the background or a call came in.
  if (ac.state !== "running") {
    try {
      await ac.resume();
    } catch {
      return null;
    }
  }
  return ac.state === "running" ? ac : null;
}

/**
 * Phones only allow sound from a page after the person has touched it. Incoming messages
 * aren't touches, so unlock the audio on the first tap (and again whenever the app returns
 * to the foreground) by starting it inside that tap with a silent sound.
 */
export function installAudioUnlock(): void {
  if (typeof window === "undefined") return;
  const unlock = () => {
    const ac = getCtx();
    if (!ac) return;
    void ac.resume().catch(() => {});
    try {
      const src = ac.createBufferSource();
      src.buffer = ac.createBuffer(1, 1, 22050);
      src.connect(ac.destination);
      src.start(0);
    } catch {
      // Nothing to unlock with.
    }
  };
  for (const ev of ["pointerdown", "touchend", "keydown"]) window.addEventListener(ev, unlock, { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && ctx && ctx.state !== "running") void ctx.resume().catch(() => {});
  });
}

function beep(
  ac: AudioContext,
  freq: number,
  start: number,
  duration: number,
  vol: number,
  type: OscillatorType = "sine",
) {
  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, ac.currentTime + start);
  gain.gain.setValueAtTime(0.0001, ac.currentTime + start);
  gain.gain.exponentialRampToValueAtTime(vol, ac.currentTime + start + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + start + duration);
  osc.connect(gain).connect(ac.destination);
  osc.start(ac.currentTime + start);
  osc.stop(ac.currentTime + start + duration + 0.02);
}

export function playSound(id: SoundId, volume = 0.5): void {
  if (id === "none") return;
  void playWhenReady(id, volume);
}

async function playWhenReady(id: SoundId, volume: number): Promise<void> {
  const ac = await readyCtx();
  if (!ac) return;
  const v = Math.max(0, Math.min(1, volume));
  switch (id) {
    case "chime":
      beep(ac, 880, 0, 0.18, v, "sine");
      beep(ac, 1320, 0.12, 0.22, v * 0.9, "sine");
      break;
    case "pulse":
      beep(ac, 220, 0, 0.12, v, "triangle");
      beep(ac, 220, 0.16, 0.12, v, "triangle");
      break;
    case "pop":
      beep(ac, 660, 0, 0.08, v, "square");
      break;
    case "blip":
      beep(ac, 1760, 0, 0.06, v * 0.8, "sine");
      beep(ac, 2400, 0.05, 0.06, v * 0.6, "sine");
      break;
  }
}

/** Called on incoming decrypted message. Respects user prefs. */
export function playIncomingMessageSound(): void {
  const prefs = getNotificationPrefs();
  if (!prefs.enabled) return;
  if (prefs.onlyWhenHidden && typeof document !== "undefined" && document.visibilityState === "visible") {
    return;
  }
  playSound(prefs.sound, prefs.volume);
}