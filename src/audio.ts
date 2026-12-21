import { Accent } from "./model";

interface ToneNote {
  freq: number;
  start: number;
  dur: number;
  amp: number;
}

class SoundFXController {
  enabled = true;
  private ctx: AudioContext | null = null;

  private ensureContext(): AudioContext | null {
    if (!this.enabled || typeof window === "undefined") return null;
    if (!this.ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private playSequence(notes: ToneNote[]): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const base = ctx.currentTime;
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(n.freq, base + n.start);

      const t0 = base + n.start;
      const tEnd = t0 + n.dur;
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(n.amp * 0.45, t0 + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, tEnd);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t0);
      osc.stop(tEnd + 0.02);
    }
  }

  playCorrect(): void {
    this.playSequence([
      { freq: 523.25, start: 0.0, dur: 0.16, amp: 0.24 },
      { freq: 659.25, start: 0.07, dur: 0.2, amp: 0.26 },
      { freq: 783.99, start: 0.14, dur: 0.26, amp: 0.24 },
    ]);
  }

  playWrong(): void {
    this.playSequence([
      { freq: 220.0, start: 0.0, dur: 0.12, amp: 0.22 },
      { freq: 174.6, start: 0.1, dur: 0.18, amp: 0.2 },
    ]);
  }

  playTap(): void {
    this.playSequence([{ freq: 880.0, start: 0.0, dur: 0.045, amp: 0.12 }]);
  }

  playFlip(): void {
    this.playSequence([
      { freq: 440.0, start: 0.0, dur: 0.06, amp: 0.14 },
      { freq: 587.3, start: 0.03, dur: 0.08, amp: 0.14 },
    ]);
  }

  playComplete(): void {
    this.playSequence([
      { freq: 523.25, start: 0.0, dur: 0.18, amp: 0.22 },
      { freq: 659.25, start: 0.09, dur: 0.18, amp: 0.22 },
      { freq: 783.99, start: 0.18, dur: 0.2, amp: 0.24 },
      { freq: 1046.5, start: 0.27, dur: 0.36, amp: 0.26 },
    ]);
  }

  dispose(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}

class SpeechController {
  private currentAudio: HTMLAudioElement | null = null;

  say(text: string, accent: Accent = "en-US", slow = false): void {
    const clean = text.trim();
    if (!clean || typeof window === "undefined") return;
    this.stop();

    if (clean.length <= 120) {
      this.playDictVoice(clean, accent, slow, () => this.speakWithSynthesis(clean, accent, slow));
      return;
    }
    this.speakWithSynthesis(clean, accent, slow);
  }

  private playDictVoice(
    clean: string,
    accent: Accent,
    slow: boolean,
    onFallback: () => void
  ): void {
    try {
      const type = accent === "en-GB" ? 1 : 2;
      const url = `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(clean)}&type=${type}`;
      const audio = new Audio(url);
      audio.playbackRate = slow ? 0.72 : 1.0;
      this.currentAudio = audio;
      let settled = false;
      const fail = () => {
        if (settled) return;
        settled = true;
        if (this.currentAudio === audio) this.currentAudio = null;
        onFallback();
      };
      audio.addEventListener("error", fail, { once: true });
      audio.addEventListener(
        "ended",
        () => {
          if (this.currentAudio === audio) this.currentAudio = null;
        },
        { once: true }
      );
      const p = audio.play();
      if (p && typeof p.catch === "function") {
        p.catch(fail);
      }
    } catch {
      onFallback();
    }
  }

  private speakWithSynthesis(clean: string, accent: Accent, slow: boolean): void {
    if (!("speechSynthesis" in window)) return;
    try {
      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
      }
      const u = new SpeechSynthesisUtterance(clean);
      u.lang = accent;
      u.rate = slow ? 0.65 : 0.96;
      const voices = window.speechSynthesis.getVoices();
      const preferred =
        voices.find(
          (v) =>
            v.lang.toLowerCase() === accent.toLowerCase() &&
            /samantha|alex|daniel|serena|natural|enhanced|google/i.test(v.name)
        ) ||
        voices.find((v) => v.lang.toLowerCase() === accent.toLowerCase()) ||
        voices.find((v) => v.lang.toLowerCase().startsWith("en"));
      if (preferred) u.voice = preferred;
      window.speechSynthesis.speak(u);
    } catch {
      // Ignore synthesis errors in headless/unsupported environments
    }
  }

  stop(): void {
    if (this.currentAudio) {
      try {
        this.currentAudio.pause();
        this.currentAudio.src = "";
      } catch {
        // ignore
      }
      this.currentAudio = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
      }
    }
  }
}

export const SoundFX = new SoundFXController();
export const Speech = new SpeechController();
