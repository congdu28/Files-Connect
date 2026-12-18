const SOUND_STORAGE_KEY = 'files_connect_sound';

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioCtx) {
      audioCtx = new AudioCtx();
    }
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  } catch {
    return null;
  }
}

export function isSoundEnabled(): boolean {
  try {
    const saved = localStorage.getItem(SOUND_STORAGE_KEY);
    if (saved === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

export function setSoundEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SOUND_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
}

function playTone(
  freq: number,
  startOffset: number,
  duration: number,
  peakGain = 0.045,
  type: OscillatorType = 'sine'
): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peakGain, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + duration + 0.02);
  } catch {
    // ignore audio autoplay restrictions
  }
}

export function playSendChime(): void {
  if (!isSoundEnabled()) return;
  playTone(587.33, 0, 0.14, 0.035);
  playTone(880, 0.06, 0.18, 0.04);
}

export function playIncomingChime(): void {
  if (!isSoundEnabled()) return;
  playTone(783.99, 0, 0.16, 0.04);
  playTone(1046.5, 0.09, 0.24, 0.045);
}

export function playCompleteChime(): void {
  if (!isSoundEnabled()) return;
  playTone(659.25, 0, 0.15, 0.035);
  playTone(830.61, 0.07, 0.17, 0.04);
  playTone(1318.51, 0.14, 0.28, 0.045);
}
