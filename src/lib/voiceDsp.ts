// Xử lý giọng đọc ngay trên trình duyệt: tách một lượt đọc liền mạch thành từng phân cảnh,
// rút gọn khoảng nghỉ, chỉnh tốc độ (giữ nguyên cao độ) và cân âm lượng.

export interface Pcm {
  pcm: Int16Array;
  rate: number;
}

/** Ước số tiếng (âm tiết) khi đọc một đoạn tiếng Việt; chữ số được quy ra số tiếng khi đọc. */
export function countSyllables(text: string): number {
  let n = 0;
  for (const tok of text.split(/[\s/\-–—.,;:!?()"“”…]+/)) {
    if (!tok) continue;
    if (/^\d+$/.test(tok)) n += tok.length === 1 ? 1 : tok.length === 2 ? 2.5 : tok.length === 3 ? 5 : tok.length === 4 ? 7 : tok.length * 2;
    else if (/^[A-ZĐ]{2,}$/.test(tok) && !/[AEIOUY]/.test(tok)) n += tok.length;
    else if (/[\p{L}\d]/u.test(tok)) n += 1;
  }
  return Math.max(1, n);
}

const FRAME_SEC = 0.01;

/** Đánh dấu từng khung 10 ms là có tiếng (1) hay im lặng (0). */
function speechFrames({ pcm, rate }: Pcm): { voiced: Uint8Array; hop: number } {
  const hop = Math.round(rate * FRAME_SEC);
  const n = Math.floor(pcm.length / hop);
  const rms = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let s = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) s += pcm[i] * pcm[i];
    rms[f] = Math.sqrt(s / hop);
  }
  const sorted = Float32Array.from(rms).sort();
  const loud = sorted[Math.floor(n * 0.9)] || 0;
  const thr = Math.max(60, loud * 0.05);
  const voiced = new Uint8Array(n);
  for (let f = 0; f < n; f++) voiced[f] = rms[f] > thr ? 1 : 0;
  return { voiced, hop };
}

interface Gap {
  start: number;
  end: number;
}

/** Các khoảng lặng dài từ minSec trở lên, không tính đầu và cuối. */
function innerGaps(voiced: Uint8Array, minSec: number): Gap[] {
  const gaps: Gap[] = [];
  const min = Math.round(minSec / FRAME_SEC);
  let i = 0;
  while (i < voiced.length && !voiced[i]) i++;
  while (i < voiced.length) {
    if (voiced[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < voiced.length && !voiced[j]) j++;
    if (j < voiced.length && j - i >= min) gaps.push({ start: i, end: j });
    i = j;
  }
  return gaps;
}

/**
 * Cắt một lượt đọc liền mạch thành đúng số đoạn của `texts`, cắt ở giữa khoảng lặng.
 * Chọn bộ khoảng lặng sao cho độ dài từng đoạn khớp nhất với số tiếng của lời dẫn, ưu tiên khoảng lặng dài.
 * Trả null khi không đủ tin cậy (bên gọi sẽ đọc riêng từng cảnh).
 */
export function splitTake(take: Pcm, texts: string[]): Pcm[] | null {
  const k = texts.length;
  if (k <= 1) return [take];
  const { voiced, hop } = speechFrames(take);
  const gaps = innerGaps(voiced, 0.15);
  if (gaps.length < k - 1) return null;

  // Thời gian có tiếng cộng dồn: không phụ thuộc các khoảng nghỉ dài ngắn
  const cum = new Float64Array(voiced.length + 1);
  for (let f = 0; f < voiced.length; f++) cum[f + 1] = cum[f] + voiced[f];
  const total = cum[voiced.length];
  const syl = texts.map(countSyllables);
  const sylSum = syl.reduce((a, b) => a + b, 0);
  const exp = syl.map((s) => (s / sylSum) * total);

  const pos = gaps.map((g) => cum[g.start]);
  const bonus = gaps.map((g) => 0.12 * Math.min(1.2, (g.end - g.start) * FRAME_SEC));
  const cost = (len: number, i: number) => ((len - exp[i]) / exp[i]) ** 2;

  const G = gaps.length;
  let prev = pos.map((p, g) => cost(p, 0) - bonus[g]);
  const back: Int32Array[] = [];
  for (let i = 1; i < k - 1; i++) {
    const cur = new Array<number>(G).fill(Infinity);
    const from = new Int32Array(G).fill(-1);
    for (let g = i; g < G; g++) {
      for (let h = i - 1; h < g; h++) {
        const c = prev[h] + cost(pos[g] - pos[h], i) - bonus[g];
        if (c < cur[g]) {
          cur[g] = c;
          from[g] = h;
        }
      }
    }
    back.push(from);
    prev = cur;
  }
  let best = -1;
  let bestCost = Infinity;
  for (let g = k - 2; g < G; g++) {
    const c = prev[g] + cost(total - pos[g], k - 1);
    if (c < bestCost) {
      bestCost = c;
      best = g;
    }
  }
  if (best < 0) return null;
  const cuts = [best];
  for (let i = back.length - 1; i >= 0; i--) cuts.unshift(back[i][cuts[0]]);

  const edges = [0, ...cuts.map((g) => pos[g]), total];
  for (let i = 0; i < k; i++) {
    const ratio = (edges[i + 1] - edges[i]) / exp[i];
    if (ratio < 0.6 || ratio > 1.6) return null;
  }
  const at = [0, ...cuts.map((g) => Math.round(((gaps[g].start + gaps[g].end) / 2) * hop)), take.pcm.length];
  return texts.map((_, i) => ({ pcm: take.pcm.slice(at[i], at[i + 1]), rate: take.rate }));
}

/** Cắt lặng thừa ở đầu/cuối và rút các khoảng nghỉ giữa câu dài hơn maxGapSec. */
export function tightenPauses(src: Pcm, maxGapSec = 0.32): Pcm {
  const { pcm, rate } = src;
  const { voiced, hop } = speechFrames(src);
  const first = voiced.indexOf(1);
  if (first < 0) return src;
  const last = voiced.lastIndexOf(1);
  const pad = Math.round(rate * 0.08);
  const ranges: Array<[number, number]> = [];
  let start = Math.max(0, first * hop - pad);
  const half = Math.round((maxGapSec / 2) * rate);
  for (const g of innerGaps(voiced, maxGapSec + 0.04)) {
    ranges.push([start, g.start * hop + half]);
    start = g.end * hop - half;
  }
  ranges.push([start, Math.min(pcm.length, (last + 1) * hop + pad)]);

  const out = new Int16Array(ranges.reduce((s, [a, b]) => s + b - a, 0));
  const fade = Math.round(rate * 0.006);
  let o = 0;
  for (const [a, b] of ranges) {
    const len = b - a;
    for (let i = 0; i < len; i++) {
      const g = Math.min(1, (i + 1) / fade, (len - i) / fade);
      out[o++] = Math.round(pcm[a + i] * g);
    }
  }
  return { pcm: out, rate };
}

/** Đổi tốc độ đọc mà giữ nguyên cao độ (WSOLA). factor > 1 là nhanh hơn. */
export function changeTempo({ pcm, rate }: Pcm, factor: number): Pcm {
  const hop = Math.round(rate * 0.015);
  const win = hop * 2;
  const search = Math.round(rate * 0.009);
  if (Math.abs(factor - 1) < 0.02 || pcm.length < win * 4) return { pcm, rate };
  const outLen = Math.floor(pcm.length / factor);
  const acc = new Float32Array(outLen + win);
  const w = new Float32Array(win);
  for (let i = 0; i < win; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / win);

  let prev = 0;
  for (let o = 0; o < outLen; o += hop) {
    let pos = 0;
    if (o > 0) {
      const ideal = Math.round(o * factor);
      const natural = prev + hop; // đoạn nối tiếp tự nhiên của khung trước
      const lo = Math.max(0, ideal - search);
      const hi = Math.min(pcm.length - win, ideal + search);
      const score = (p: number, step: number) => {
        let dot = 0;
        let en = 1;
        for (let i = 0; i < hop; i += step) {
          const a = pcm[p + i];
          dot += a * (pcm[natural + i] || 0);
          en += a * a;
        }
        return dot / Math.sqrt(en);
      };
      pos = Math.max(0, Math.min(ideal, pcm.length - win));
      let best = -Infinity;
      for (let p = lo; p <= hi; p += 3) {
        const s = score(p, 3);
        if (s > best) {
          best = s;
          pos = p;
        }
      }
      best = -Infinity;
      const c = pos;
      for (let p = Math.max(lo, c - 2); p <= Math.min(hi, c + 2); p++) {
        const s = score(p, 1);
        if (s > best) {
          best = s;
          pos = p;
        }
      }
    }
    for (let i = 0; i < win; i++) {
      // Nửa đầu của khung đầu tiên không có khung trước để chồng lên
      acc[o + i] += (pcm[pos + i] || 0) * (o === 0 && i < hop ? 1 : w[i]);
    }
    prev = pos;
  }
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(acc[i])));
  return { pcm: out, rate };
}

/** Đưa phần có tiếng về cùng mức -18 dBFS; đỉnh cao được nén mềm thay vì hạ cả đoạn. */
export function levelVoice(src: Pcm): Pcm {
  const { voiced, hop } = speechFrames(src);
  let sum = 0;
  let n = 0;
  for (let f = 0; f < voiced.length; f++) {
    if (!voiced[f]) continue;
    for (let i = f * hop; i < (f + 1) * hop; i++) sum += (src.pcm[i] / 32768) ** 2;
    n += hop;
  }
  if (!n) return src;
  const gain = Math.min(8, Math.pow(10, -18 / 20) / (Math.sqrt(sum / n) || 1));
  const knee = 0.7;
  const top = 0.95;
  const out = new Int16Array(src.pcm.length);
  for (let i = 0; i < out.length; i++) {
    const x = (src.pcm[i] / 32768) * gain;
    const a = Math.abs(x);
    const y = a <= knee ? a : knee + (top - knee) * Math.tanh((a - knee) / (top - knee));
    out[i] = Math.round(Math.sign(x) * y * 32767);
  }
  return { pcm: out, rate: src.rate };
}

/** Hệ số đổi tốc độ để đạt `targetSpm` tiếng/phút; giới hạn để giọng không bị méo. */
export function tempoFor(parts: Pcm[], texts: string[], targetSpm: number): number {
  const sec = parts.reduce((s, p) => s + p.pcm.length / p.rate, 0);
  const spm = (texts.reduce((s, t) => s + countSyllables(t), 0) / sec) * 60;
  return Math.max(0.85, Math.min(1.45, targetSpm / spm));
}
