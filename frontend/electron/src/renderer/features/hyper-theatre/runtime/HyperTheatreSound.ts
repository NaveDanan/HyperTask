import { storeMutate, storeSnapshot } from './HyperTheatreStore';

/** Small WebAudio cues, only after a user gesture. The first cue reveals the Stage mute button (`_sound`). */
export type HyperSound = 'tap' | 'success' | 'error' | 'pop';

let audio: AudioContext | undefined;
let gestured = false;
let listening = false;

export function hyperListenForGesture(signal: AbortSignal) {
  if (listening) return;
  listening = true;
  const mark = () => { gestured = true; };
  for (const type of ['pointerdown', 'keydown', 'touchstart']) window.addEventListener(type, mark, { capture: true, passive: true, signal });
  signal.addEventListener('abort', () => { listening = false; });
}

export interface HyperSoundState { used: boolean; muted: boolean }
export function hyperSoundState(): HyperSoundState {
  const value = storeSnapshot('_sound').value as Partial<HyperSoundState> | undefined;
  return { used: Boolean(value?.used), muted: Boolean(value?.muted) };
}
export const hyperSetMuted = (muted: boolean) => storeMutate('_sound', () => ({ used: true, muted }));

type Note = { at: number; freq: number; to?: number; length: number; type: OscillatorType; gain: number };
const CUES: Record<HyperSound, Note[]> = {
  tap: [{ at: 0, freq: 1320, to: 980, length: 0.05, type: 'sine', gain: 0.10 }],
  pop: [{ at: 0, freq: 420, to: 1250, length: 0.11, type: 'sine', gain: 0.16 }],
  success: [
    { at: 0, freq: 523.25, length: 0.22, type: 'triangle', gain: 0.12 },
    { at: 0.09, freq: 659.25, length: 0.22, type: 'triangle', gain: 0.12 },
    { at: 0.18, freq: 783.99, length: 0.36, type: 'triangle', gain: 0.13 },
    { at: 0.18, freq: 1567.98, length: 0.30, type: 'sine', gain: 0.035 },
  ],
  error: [
    { at: 0, freq: 330, to: 300, length: 0.14, type: 'triangle', gain: 0.13 },
    { at: 0.13, freq: 247, to: 220, length: 0.22, type: 'triangle', gain: 0.13 },
  ],
};

export function hyperPlay(sound: HyperSound) {
  try {
    if (!CUES[sound]) return;
    const userActivation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    if (!gestured && !userActivation?.hasBeenActive) return;
    const state = hyperSoundState();
    if (!state.used) storeMutate('_sound', previous => ({ ...(previous as object), used: true, muted: Boolean((previous as HyperSoundState | undefined)?.muted) }));
    if (state.muted) return;
    const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return;
    audio ??= new Context();
    if (audio.state === 'suspended') void audio.resume();
    const now = audio.currentTime + 0.01;
    const master = audio.createGain();
    master.gain.value = 0.9;
    master.connect(audio.destination);
    for (const note of CUES[sound]) {
      const oscillator = audio.createOscillator(), gain = audio.createGain();
      oscillator.type = note.type;
      oscillator.frequency.setValueAtTime(note.freq, now + note.at);
      if (note.to) oscillator.frequency.exponentialRampToValueAtTime(note.to, now + note.at + note.length);
      gain.gain.setValueAtTime(0.0001, now + note.at);
      gain.gain.exponentialRampToValueAtTime(note.gain, now + note.at + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.at + note.length);
      oscillator.connect(gain).connect(master);
      oscillator.start(now + note.at);
      oscillator.stop(now + note.at + note.length + 0.02);
    }
  } catch { /* audio is decoration */ }
}
