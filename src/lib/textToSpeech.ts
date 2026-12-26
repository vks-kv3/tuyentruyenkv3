// Chuyển văn bản thành giọng nói (dùng độc lập với bản tin): đọc cả bài thành một bản âm thanh liền,
// giữ một chất giọng từ đầu đến cuối, và xuất WAV hoặc MP3 ngay trên trình duyệt.

import { readChecked, releaseFallbackLock, type CheckedTake } from './browserTts';
import { prepareForSpeech } from './readingText';
import { wavFromPcm16 } from './serverless';
import { changeTempo, countSyllables, levelVoice, tempoFor, tightenPauses, type Pcm } from './voiceDsp';
import { gapScore, matchVoice, pickReference, voicePrint, type VoicePrint } from './voiceMatch';

// Máy chủ Gemini tự cắt bài dài sau khoảng 500 token và có thể đổi giọng ngay giữa câu chuyện.
// Tự chia ngắn hơn mức đó, ở chỗ hết đoạn văn, thì mới đo và chỉnh giọng từng lượt được.
const MAX_SYLLABLES = 250;

/** Gom các mảnh liền nhau sao cho mỗi nhóm không quá `max` tiếng. */
function pack(pieces: string[], max: number, joiner: string): string[] {
  const out: string[] = [];
  let cur = '';
  let size = 0;
  for (const p of pieces) {
    const n = countSyllables(p);
    if (cur && size + n > max) {
      out.push(cur);
      cur = '';
      size = 0;
    }
    cur = cur ? cur + joiner + p : p;
    size += n;
  }
  if (cur) out.push(cur);
  return out;
}

/** Cắt một đoạn quá dài: ưu tiên hết câu, rồi dấu phẩy, cuối cùng mới cắt theo chữ. */
function breakLong(text: string, max: number): string[] {
  if (countSyllables(text) <= max) return [text];
  for (const re of [/(?<=[.!?…;:]["”)]?)\s+/u, /(?<=,)\s+/u, /\s+/u]) {
    const pieces = text.split(re).filter(Boolean);
    if (pieces.length > 1) return pack(pieces, max, ' ').flatMap((p) => (p === text ? [p] : breakLong(p, max)));
  }
  return [text];
}

/** Chia bài thành các lượt đọc dài gần bằng nhau (lượt quá ngắn thì khó đo giọng). */
export function planTakes(text: string): string[] {
  const paragraphs = text
    .normalize('NFC')
    .split(/\r?\n+/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    // Bỏ dòng chỉ có dấu gạch, dấu sao dùng để phân cách
    .filter((p) => /[\p{L}\p{N}]/u.test(p));
  const size = (t: string) => countSyllables(prepareForSpeech(t));
  const total = paragraphs.reduce((s, p) => s + size(p), 0);
  const count = Math.ceil(total / (MAX_SYLLABLES * 0.85));
  const target = total / Math.max(1, count);
  const pieces = paragraphs.flatMap((p) => breakLong(p, MAX_SYLLABLES * 0.6));
  const out: string[] = [];
  let cur = '';
  let n = 0;
  for (const p of pieces) {
    const k = size(p);
    // Sang lượt mới khi thêm vào sẽ quá dài, hoặc dừng ở đây gần mức chia đều hơn
    if (cur && (n + k > MAX_SYLLABLES || n + k - target > target - n)) {
      out.push(cur);
      cur = '';
      n = 0;
    }
    cur = cur ? `${cur}\n${p}` : p;
    n += k;
  }
  if (cur) {
    if (out.length && n < 60 && size(out[out.length - 1]) + n <= MAX_SYLLABLES * 1.15) out[out.length - 1] += `\n${cur}`;
    else out.push(cur);
  }
  return out;
}

export interface ReadProgress {
  /** Phần việc đã xong thật, 0–1 */
  ratio: number;
  /** Số giây âm thanh Gemini đã đọc xong */
  audioSec: number;
  /** Phần có sẵn từ lần đọc trước, không tính vào tốc độ xử lý */
  resumedRatio: number;
  resumedSec: number;
  phase: string;
}

/** Bản đọc cả bài đã khớp giọng, chưa chỉnh tốc độ; đổi tốc độ thì dựng lại từ đây, không gọi Gemini. */
export interface WholeReading {
  parts: Pcm[];
  spoken: string[];
  notes: string[];
  /** Độ lệch giọng lớn nhất giữa các lượt trước và sau khi chỉnh (1 = ngưỡng nghe ra khác giọng) */
  gapBefore: number;
  gapAfter: number;
}

export class StoppedError extends Error {}

const PARALLEL = 3;
const MAX_RETAKES = 1;
// Lệch dưới mức này thì chỉnh cao độ, âm sắc là đủ; quá mức này mới tốn thêm lượt đọc lại
const RETAKE_AT = 2;
/** Các lượt đã đọc, để khi hết hạn mức hoặc dừng giữa chừng thì lần sau làm tiếp. */
const TAKES = new Map<string, CheckedTake>();
const takeKey = (voice: string, spoken: string, seed: number) => `${voice}::${seed}::${spoken}`;
const seconds = (p: Pcm) => p.pcm.length / p.rate;
const breathe = () => new Promise((r) => setTimeout(r));

export async function readWhole(
  voice: string,
  text: string,
  { seed, isStopped, onProgress }: { seed: number; isStopped: () => boolean; onProgress: (p: ReadProgress) => void }
): Promise<WholeReading> {
  const texts = planTakes(text);
  const spoken = texts.map(prepareForSpeech);
  const weight = spoken.map(countSyllables);
  const total = weight.reduce((a, b) => a + b, 0);
  const takes: CheckedTake[] = new Array(texts.length);
  // Mỗi lượt: đọc xong được 70%, soát lỗi xong được trọn; đọc cả bài chiếm 90%, chỉnh giọng 10%
  const share = new Array<number>(texts.length).fill(0);
  let audioSec = 0;
  const kept = spoken.map((t) => TAKES.get(takeKey(voice, t, seed)));
  const resumedSec = kept.reduce((s, t) => s + (t ? seconds(t.raw) : 0), 0);
  const resumedRatio = kept.reduce((s, t, i) => s + (t ? weight[i] / total : 0), 0) * 0.9;
  let phase = 'Đang đọc';
  let tail = 0;
  const report = () =>
    onProgress({
      ratio: share.reduce((s, x, i) => s + (x * weight[i]) / total, 0) * 0.9 + tail * 0.1,
      audioSec,
      resumedRatio,
      resumedSec,
      phase,
    });

  const readOne = async (i: number) => {
    const key = takeKey(voice, spoken[i], seed);
    let take = TAKES.get(key);
    if (!take) {
      take = await readChecked(voice, [texts[i]], {
        seed,
        steady: true,
        onStep: (s) => {
          if (s === 'check') {
            share[i] = 0.7;
            report();
          }
        },
      });
      TAKES.set(key, take);
    }
    takes[i] = take;
    share[i] = 1;
    audioSec += seconds(take.raw);
    report();
  };

  /** Chạy song song vài lượt; có lỗi hoặc bấm dừng thì không mở thêm lượt mới, lượt đang chạy vẫn được giữ. */
  const runAll = async (jobs: Array<() => Promise<void>>) => {
    let next = 0;
    let failure: unknown = null;
    await Promise.all(
      Array.from({ length: Math.min(PARALLEL, jobs.length) }, async () => {
        while (next < jobs.length && !failure && !isStopped()) {
          const job = jobs[next++];
          try {
            await job();
          } catch (e) {
            failure ??= e;
          }
        }
      })
    );
    if (failure) throw failure;
    if (isStopped()) throw new StoppedError('Đã dừng.');
  };

  report();
  if (!kept.some(Boolean)) releaseFallbackLock(voice);
  // Lượt đầu chạy một mình để chốt mô hình và giọng, các lượt sau dùng đúng như vậy
  await readOne(0);
  await runAll(texts.slice(1).map((_, k) => () => readOne(k + 1)));

  let parts = takes.map((t) => t.raw);
  let gapBefore = 0;
  let gapAfter = 0;
  if (parts.length > 1) {
    phase = 'Đang đo và khớp giọng';
    report();
    const prints: VoicePrint[] = [];
    for (const p of parts) {
      prints.push(voicePrint(p));
      await breathe();
    }
    const ref = prints[pickReference(prints)];
    gapBefore = Math.max(...prints.map((p) => gapScore(p, ref)));

    // Lượt nào lệch giọng rõ thì đọc lại, giữ lượt gần giọng chuẩn nhất
    const off = prints.map((p, i) => ({ i, g: gapScore(p, ref) })).filter((x) => x.g > RETAKE_AT);
    if (off.length) {
      phase = `Đang đọc lại ${off.length} chỗ bị lệch giọng`;
      let fixed = 0;
      report();
      try {
        await runAll(
          off.map(({ i }) => async () => {
            for (let r = 1; r <= MAX_RETAKES && gapScore(prints[i], ref) > RETAKE_AT && !isStopped(); r++) {
              const s = seed + r * 10;
              const key = takeKey(voice, spoken[i], s);
              const again = TAKES.get(key) ?? (await readChecked(voice, [texts[i]], { seed: s, steady: true }));
              TAKES.set(key, again);
              const print = voicePrint(again.raw);
              const cost = (t: CheckedTake, p: VoicePrint) => gapScore(p, ref) + t.issueCount * 0.5;
              if (cost(again, print) < cost(takes[i], prints[i])) {
                takes[i] = again;
                prints[i] = print;
              }
            }
            tail = (++fixed / off.length) * 0.7;
            report();
          })
        );
      } catch (e) {
        // Hết hạn mức khi đọc lại: vẫn dùng lượt đã có, phần lệch được chỉnh ở bước sau
        if (e instanceof StoppedError) throw e;
        console.warn('Không đọc lại được chỗ lệch giọng:', e);
      }
      phase = 'Đang đo và khớp giọng';
    }

    parts = [];
    for (let i = 0; i < takes.length; i++) {
      const m = matchVoice(takes[i].raw, prints[i], ref);
      parts.push(m);
      gapAfter = Math.max(gapAfter, gapScore(voicePrint(m), ref));
      tail = 0.7 + (0.3 * (i + 1)) / takes.length;
      report();
      await breathe();
    }
    console.info(`Độ lệch giọng lớn nhất: ${gapBefore.toFixed(2)} → ${gapAfter.toFixed(2)} (dưới 1 là cùng một giọng)`);
  }
  return { parts, spoken, notes: takes.flatMap((t) => (t.note ? [t.note] : [])), gapBefore, gapAfter };
}

/** Dựng bản hoàn chỉnh ở tốc độ mong muốn, các lượt nối liền thành một. */
export async function renderWhole(r: WholeReading, spm: number, onProgress?: (ratio: number) => void): Promise<Pcm> {
  const tight = r.parts.map((p) => tightenPauses(p));
  const common = tempoFor(tight, r.spoken, spm);
  const done: Pcm[] = [];
  for (let i = 0; i < tight.length; i++) {
    // Nhịp đọc chung cho cả bài, chỉ bù nhẹ lượt nhanh chậm hơn hẳn (số tiếng của đoạn nhiều con số chỉ là ước tính)
    const own = tempoFor([tight[i]], [r.spoken[i]], spm);
    done.push(levelVoice(changeTempo(tight[i], common * Math.max(0.93, Math.min(1.07, own / common)))));
    onProgress?.((i + 1) / tight.length);
    await breathe();
  }
  return joinPcm(done, 0.38);
}

function joinPcm(parts: Pcm[], gapSec: number): Pcm {
  const rate = parts[0].rate;
  const gap = Math.round(gapSec * rate);
  const pcm = new Int16Array(parts.reduce((s, p) => s + p.pcm.length, 0) + gap * (parts.length - 1));
  let o = 0;
  for (const p of parts) {
    pcm.set(p.pcm, o);
    o += p.pcm.length + gap;
  }
  return { pcm, rate };
}

export function wavBlob({ pcm, rate }: Pcm): Blob {
  return new Blob([wavFromPcm16(pcm, rate)], { type: 'audio/wav' });
}

interface LameEncoder {
  encodeBuffer(samples: Int16Array): Int8Array;
  flush(): Int8Array;
}
type Lame = { Mp3Encoder: new (channels: number, rate: number, kbps: number) => LameEncoder };

let lamePromise: Promise<Lame> | null = null;

/** Bộ mã hóa MP3 (lamejs, giấy phép LGPL) để riêng một tệp, chỉ tải khi cần. */
function loadLame(): Promise<Lame> {
  if (!lamePromise) {
    lamePromise = new Promise<Lame>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = `${import.meta.env.BASE_URL}vendor/lamejs/lame.min.js`;
      s.onload = () => {
        const lib = (window as unknown as { lamejs?: Lame }).lamejs;
        if (lib?.Mp3Encoder) resolve(lib);
        else reject(new Error('Bộ tạo MP3 không chạy được. Hãy tải bản WAV.'));
      };
      s.onerror = () => {
        s.remove();
        reject(new Error('Không tải được bộ tạo MP3. Kiểm tra mạng rồi thử lại, hoặc tải bản WAV.'));
      };
      document.head.appendChild(s);
    });
    lamePromise.catch(() => {
      lamePromise = null;
    });
  }
  return lamePromise;
}

export async function mp3Blob({ pcm, rate }: Pcm, onProgress?: (ratio: number) => void): Promise<Blob> {
  const lame = await loadLame();
  const enc = new lame.Mp3Encoder(1, rate, 96);
  const out: BlobPart[] = [];
  const push = (b: Int8Array) => {
    if (b.length) out.push(b as unknown as BlobPart);
  };
  const FRAME = 1152;
  let pausedAt = performance.now();
  for (let i = 0; i < pcm.length; i += FRAME) {
    push(enc.encodeBuffer(pcm.subarray(i, i + FRAME)));
    // Nhường cho giao diện để trang không bị đơ khi tệp dài
    if (performance.now() - pausedAt > 40) {
      onProgress?.(i / pcm.length);
      await new Promise((r) => setTimeout(r));
      pausedAt = performance.now();
    }
  }
  push(enc.flush());
  return new Blob(out, { type: 'audio/mpeg' });
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Tên tệp giữ dấu tiếng Việt, bỏ các ký tự Windows không cho dùng. */
export function safeName(text: string, max = 60): string {
  const t = text.replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  const cut = t.length > max ? t.slice(0, max).replace(/\s+\S*$/, '') : t;
  return cut.replace(/[. ]+$/, '') || 'Giọng đọc';
}
