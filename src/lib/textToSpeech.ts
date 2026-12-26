// Chuyển văn bản thành giọng nói (dùng độc lập với bản tin): chia văn bản thành từng đoạn vừa một lượt đọc,
// ghép các đoạn đã đọc và xuất WAV hoặc MP3 ngay trên trình duyệt.

import { countSyllables, type Pcm } from './voiceDsp';
import { wavFromPcm16 } from './serverless';

/** auto: gộp các đoạn văn ngắn cho đủ một lượt đọc; paragraph: mỗi đoạn văn một tệp. */
export type SplitMode = 'auto' | 'paragraph';

// Khoảng 1 phút đọc: đủ dài để giọng liền mạch, đủ ngắn để không bị trôi giọng và đọc lại nhanh khi sai
const MAX_SYLLABLES = 220;
// Chế độ mỗi đoạn văn một tệp: chỉ cắt khi đoạn quá dài
const MAX_PARAGRAPH = 380;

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

export function splitForSpeech(text: string, mode: SplitMode): string[] {
  const paragraphs = text
    .normalize('NFC')
    .split(/\r?\n+/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    // Bỏ dòng chỉ có dấu gạch, dấu sao dùng để phân cách
    .filter((p) => /[\p{L}\p{N}]/u.test(p));
  if (mode === 'paragraph') return paragraphs.flatMap((p) => breakLong(p, MAX_PARAGRAPH));
  return pack(paragraphs.flatMap((p) => breakLong(p, MAX_SYLLABLES)), MAX_SYLLABLES, '\n');
}

/** Lấy lại dữ liệu âm thanh từ blob WAV do browserTts tạo (phần đầu tệp luôn dài 44 byte). */
export async function clipPcm(url: string): Promise<Pcm> {
  const buf = await (await fetch(url)).arrayBuffer();
  return { pcm: new Int16Array(buf.slice(44)), rate: new DataView(buf).getUint32(24, true) };
}

/** Nối các đoạn, chèn khoảng nghỉ ở giữa. */
export function joinPcm(parts: Pcm[], gapSec: number): Pcm {
  const rate = parts[0].rate;
  if (parts.some((p) => p.rate !== rate)) throw new Error('Các đoạn có tần số âm thanh khác nhau, hãy đọc lại toàn bộ.');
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
