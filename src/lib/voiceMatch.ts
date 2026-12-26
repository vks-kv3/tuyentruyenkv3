// Giữ một chất giọng cho cả bài dài. Gemini đọc bài dài thành nhiều lượt độc lập (kể cả khi gửi cả bài một lần,
// máy chủ cũng tự cắt sau khoảng 2 phút), nên cao độ và âm sắc giữa các lượt có thể lệch nhau.
// Ở đây đo "dấu giọng" của từng lượt, chọn lượt tiêu biểu làm chuẩn, rồi kéo các lượt còn lại về chuẩn đó.

import { changeTempo, type Pcm } from './voiceDsp';

export interface VoicePrint {
  /** Cao độ giữa, tính bằng nửa cung */
  pitch: number;
  /** Độ mạnh từng dải tần (dB), đã trừ trung bình nên không phụ thuộc âm lượng */
  bands: Float32Array;
}

const BANDS = 24;
const F_LO = 120;
const F_HI = 8000;
const FFT = 1024;

const mel = (f: number) => 2595 * Math.log10(1 + f / 700);
const unmel = (m: number) => 700 * (10 ** (m / 2595) - 1);
const CENTERS = Array.from({ length: BANDS }, (_, b) => unmel(mel(F_LO) + ((mel(F_HI) - mel(F_LO)) * (b + 0.5)) / BANDS));

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len;
    for (let k = 0; k < len / 2; k++) {
      const c = Math.cos(a * k);
      const s = Math.sin(a * k);
      for (let i = k; i < n; i += len) {
        const j = i + len / 2;
        const r = re[j] * c - im[j] * s;
        const m = re[j] * s + im[j] * c;
        re[j] = re[i] - r;
        im[j] = im[i] - m;
        re[i] += r;
        im[i] += m;
      }
    }
  }
}

/** Cao độ của một khung (Hz) bằng tự tương quan ở 8 kHz; 0 nếu không phải âm hữu thanh. */
function framePitch(x: Float32Array, at: number, len: number, rate: number): number {
  const lo = Math.floor(rate / 350);
  const hi = Math.ceil(rate / 65);
  let bestLag = 0;
  let best = 0;
  const scores = new Float32Array(hi + 1);
  for (let lag = lo; lag <= hi; lag++) {
    let dot = 0;
    let a = 1;
    let b = 1;
    for (let i = 0; i < len; i++) {
      const p = x[at + i];
      const q = x[at + i + lag];
      dot += p * q;
      a += p * p;
      b += q * q;
    }
    scores[lag] = dot / Math.sqrt(a * b);
    if (scores[lag] > best) {
      best = scores[lag];
      bestLag = lag;
    }
  }
  if (best < 0.6) return 0;
  // Ưu tiên chu kỳ ngắn nhất gần bằng đỉnh, để không nhầm xuống một quãng tám
  for (let lag = lo + 1; lag < bestLag; lag++) {
    if (scores[lag] > best * 0.92 && scores[lag] >= scores[lag - 1] && scores[lag] >= scores[lag + 1]) {
      bestLag = lag;
      break;
    }
  }
  // Nội suy quanh đỉnh để cao độ mịn hơn một bước mẫu
  const a = scores[bestLag - 1];
  const b = scores[bestLag];
  const c = scores[bestLag + 1] ?? a;
  const den = a - 2 * b + c;
  const off = bestLag > lo && bestLag < hi && den < 0 ? (0.5 * (a - c)) / den : 0;
  return rate / (bestLag + off);
}

export function voicePrint({ pcm, rate }: Pcm): VoicePrint {
  // Phổ trung bình của những khung có tiếng
  const hop = Math.max(FFT, Math.floor((pcm.length - FFT) / 1500));
  const frames: Array<{ at: number; e: number }> = [];
  for (let at = 0; at + FFT < pcm.length; at += hop) {
    let e = 0;
    for (let i = 0; i < FFT; i += 4) e += pcm[at + i] ** 2;
    frames.push({ at, e });
  }
  const loud = [...frames].sort((a, b) => b.e - a.e)[Math.floor(frames.length * 0.1)]?.e || 1;
  const power = new Float64Array(BANDS);
  const re = new Float64Array(FFT);
  const im = new Float64Array(FFT);
  for (const f of frames) {
    if (f.e < loud * 0.02) continue;
    for (let i = 0; i < FFT; i++) {
      re[i] = pcm[f.at + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT));
      im[i] = 0;
    }
    fft(re, im);
    for (let b = 0; b < BANDS; b++) {
      const lo = Math.max(1, Math.round((unmel(mel(CENTERS[b]) - (mel(F_HI) - mel(F_LO)) / BANDS) * FFT) / rate));
      const hi = Math.max(lo + 1, Math.round((unmel(mel(CENTERS[b]) + (mel(F_HI) - mel(F_LO)) / BANDS) * FFT) / rate));
      let s = 0;
      for (let k = lo; k <= hi; k++) s += re[k] ** 2 + im[k] ** 2;
      power[b] += s / (hi - lo + 1) / f.e;
    }
  }
  const bands = Float32Array.from(power, (p) => 10 * Math.log10(p + 1e-12));
  const mean = bands.reduce((a, b) => a + b, 0) / BANDS;
  for (let b = 0; b < BANDS; b++) bands[b] -= mean;

  // Cao độ giữa
  const step = Math.max(1, Math.round(rate / 8000));
  const low = new Float32Array(Math.floor(pcm.length / step));
  for (let i = 0; i < low.length; i++) {
    let s = 0;
    for (let k = 0; k < step; k++) s += pcm[i * step + k];
    low[i] = s / step;
  }
  const r = rate / step;
  const len = Math.round(r * 0.03);
  const room = len + Math.ceil(r / 65) + 2;
  const pitches: number[] = [];
  for (const f of frames) {
    const at = Math.floor(f.at / step);
    if (f.e < loud * 0.05 || at + room >= low.length) continue;
    const hz = framePitch(low, at, len, r);
    if (hz) pitches.push(12 * Math.log2(hz / 100));
  }
  pitches.sort((a, b) => a - b);
  return { pitch: pitches[Math.floor(pitches.length / 2)] || 0, bands };
}

/** Lệch cao độ (nửa cung) và âm sắc (dB) giữa hai dấu giọng. */
export function voiceGap(a: VoicePrint, b: VoicePrint): { pitch: number; tone: number } {
  let s = 0;
  for (let i = 0; i < BANDS; i++) s += (a.bands[i] - b.bands[i]) ** 2;
  return { pitch: Math.abs(a.pitch - b.pitch), tone: Math.sqrt(s / BANDS) };
}

/** 1 là vừa chạm ngưỡng nghe ra khác giọng. */
export function gapScore(a: VoicePrint, b: VoicePrint): number {
  const g = voiceGap(a, b);
  return Math.max(g.pitch / PITCH_LIMIT, g.tone / TONE_LIMIT);
}
// Đo trên một phát thanh viên thật đọc liền 20 phút: các phút lệch nhau tối đa 0,7 nửa cung và 0,7 dB
export const PITCH_LIMIT = 0.9;
export const TONE_LIMIT = 1.5;

/** Lượt gần với tất cả các lượt khác nhất: dùng làm giọng chuẩn của cả bài. */
export function pickReference(prints: VoicePrint[]): number {
  let best = 0;
  let bestSum = Infinity;
  prints.forEach((p, i) => {
    const sum = prints.reduce((s, q) => s + Math.min(3, gapScore(p, q)), 0);
    if (sum < bestSum) {
      bestSum = sum;
      best = i;
    }
  });
  return best;
}

/** Đổi cao độ mà giữ nguyên độ dài. */
function shiftPitch(src: Pcm, semitones: number): Pcm {
  const f = 2 ** (semitones / 12);
  const n = Math.floor((src.pcm.length - 1) / f);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * f;
    const k = Math.floor(p);
    const t = p - k;
    out[i] = Math.round(src.pcm[k] * (1 - t) + (src.pcm[k + 1] || 0) * t);
  }
  return changeTempo({ pcm: out, rate: src.rate }, 1 / f);
}

/** Bù âm sắc: tăng giảm từng dải tần cho gần giọng chuẩn. */
function matchTone(src: Pcm, from: VoicePrint, to: VoicePrint): Pcm {
  const N = 256;
  const gains = CENTERS.map((_, b) => Math.max(-5, Math.min(5, to.bands[b] - from.bands[b])));
  const at = (f: number) => {
    if (f <= CENTERS[0]) return gains[0];
    for (let b = 1; b < BANDS; b++) {
      if (f <= CENTERS[b]) {
        const t = (f - CENTERS[b - 1]) / (CENTERS[b] - CENTERS[b - 1]);
        return gains[b - 1] * (1 - t) + gains[b] * t;
      }
    }
    return gains[BANDS - 1];
  };
  // Bộ lọc pha tuyến tính 127 điểm, dựng từ đường tăng giảm mong muốn
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let k = 0; k <= N / 2; k++) {
    re[k] = 10 ** (at((k * src.rate) / N) / 20);
    if (k && k < N / 2) re[N - k] = re[k];
  }
  fft(re, im);
  const H = 63;
  const taps = new Float32Array(2 * H + 1);
  for (let i = -H; i <= H; i++) taps[i + H] = (re[(i + N) % N] / N) * (0.5 + 0.5 * Math.cos((Math.PI * i) / (H + 1)));
  const n = src.pcm.length;
  const x = new Float32Array(n + 2 * H);
  x.set(src.pcm, H);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k <= 2 * H; k++) s += x[i + k] * taps[k];
    out[i] = Math.max(-32768, Math.min(32767, Math.round(s)));
  }
  return { pcm: out, rate: src.rate };
}

/** Kéo một lượt đọc về giọng chuẩn. Lệch quá nhiều thì chỉ bù một phần để tiếng không bị méo. */
export function matchVoice(src: Pcm, print: VoicePrint, ref: VoicePrint): Pcm {
  const d = Math.max(-2, Math.min(2, ref.pitch - print.pitch));
  // Dưới 0,25 nửa cung là khác biệt bình thường giữa các câu
  const shifted = Math.abs(d) > 0.25 ? shiftPitch(src, d) : src;
  const now = shifted === src ? print : voicePrint(shifted);
  return voiceGap(now, ref).tone > 0.6 ? matchTone(shifted, now, ref) : shifted;
}
