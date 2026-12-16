// Nghe thử giọng ngay trên trình duyệt khi không có máy chủ (ví dụ trang GitHub Pages).
// Gọi thẳng Gemini TTS bằng khóa Gemini người dùng tự nhập; khóa chỉ lưu trong trình duyệt của máy đó.

import { findSimilarVoice } from './similarVoices';
import { pickTtsModels } from './geminiModels';

const KEY_STORAGE = 'tuyentruyenkv3.geminiKey';
const MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-3.5-flash-tts', 'gemini-2.5-flash-preview-tts'];

export function getBrowserGeminiKey(): string {
  try {
    return localStorage.getItem(KEY_STORAGE) || '';
  } catch {
    return '';
  }
}

export function setBrowserGeminiKey(key: string): void {
  try {
    if (key.trim()) localStorage.setItem(KEY_STORAGE, key.trim());
    else localStorage.removeItem(KEY_STORAGE);
  } catch {
    // trình duyệt chặn lưu trữ: bỏ qua
  }
}

function pcmToWav(pcm: Uint8Array, sampleRate: number): Uint8Array {
  const header = new DataView(new ArrayBuffer(44));
  const w = (o: number, s: string) => [...s].forEach((c, i) => header.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  header.setUint32(4, 36 + pcm.length, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  w(36, 'data');
  header.setUint32(40, pcm.length, true);
  const out = new Uint8Array(44 + pcm.length);
  out.set(new Uint8Array(header.buffer), 0);
  out.set(pcm, 44);
  return out;
}

function retryDelaySec(body: any): number | null {
  const details: any[] = body?.error?.details || [];
  const d = details.find((x) => typeof x?.retryDelay === 'string')?.retryDelay;
  const m = d ? /([\d.]+)s/.exec(d) : null;
  if (m) return Math.ceil(Number(m[1]));
  const m2 = /retry in ([\d.]+)s/i.exec(body?.error?.message || '');
  return m2 ? Math.ceil(Number(m2[1])) : null;
}

const LOCKED = new Map<string, [string, string]>();

/** Lấy dữ liệu PCM 16-bit mono từ file WAV. */
function wavPcm(b: Uint8Array): { pcm: Int16Array; rate: number } {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const rate = v.getUint32(24, true) || 24000;
  let off = 12;
  while (off + 8 <= b.length) {
    const id = String.fromCharCode(b[off], b[off + 1], b[off + 2], b[off + 3]);
    const size = v.getUint32(off + 4, true);
    if (id === 'data') {
      const len = Math.min(size, b.length - off - 8) & ~1;
      return { pcm: new Int16Array(b.slice(off + 8, off + 8 + len).buffer), rate };
    }
    off += 8 + size + (size % 2);
  }
  return { pcm: new Int16Array(b.slice(44, 44 + ((b.length - 44) & ~1)).buffer), rate };
}

/**
 * Làm đều giọng giữa các phân cảnh: cắt khoảng lặng thừa ở đầu/cuối (giữ 0,12 giây)
 * và đưa âm lượng về cùng mức (RMS khoảng -18 dBFS, không để vượt đỉnh).
 */
function normalizeVoice(pcm: Int16Array, rate: number): Int16Array {
  if (pcm.length === 0) return pcm;
  const thr = 600;
  let a = 0;
  while (a < pcm.length && Math.abs(pcm[a]) < thr) a++;
  let z = pcm.length - 1;
  while (z > a && Math.abs(pcm[z]) < thr) z--;
  const pad = Math.round(rate * 0.12);
  const s = Math.max(0, a - pad);
  const e = Math.min(pcm.length, z + pad);
  const seg = pcm.slice(s, e > s ? e : pcm.length);
  let sum = 0;
  let peak = 1;
  for (let i = 0; i < seg.length; i++) {
    const x = seg[i];
    sum += x * x;
    const ax = Math.abs(x);
    if (ax > peak) peak = ax;
  }
  const rms = Math.sqrt(sum / seg.length) || 1;
  const target = 32767 * Math.pow(10, -18 / 20);
  const gain = Math.min(target / rms, (32767 * 0.94) / peak);
  for (let i = 0; i < seg.length; i++) seg[i] = Math.max(-32768, Math.min(32767, Math.round(seg[i] * gain)));
  return seg;
}

function wavDurationSec(b: Uint8Array): number {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const channels = v.getUint16(22, true) || 1;
  const rate = v.getUint32(24, true) || 24000;
  const bits = v.getUint16(34, true) || 16;
  let off = 12;
  while (off + 8 <= b.length) {
    const id = String.fromCharCode(b[off], b[off + 1], b[off + 2], b[off + 3]);
    const size = v.getUint32(off + 4, true);
    if (id === 'data') return Math.min(size, b.length - off - 8) / (rate * channels * (bits / 8));
    off += 8 + size + (size % 2);
  }
  return (b.length - 44) / (rate * channels * (bits / 8));
}

/** Tạo âm thanh nghe thử, trả về URL blob phát được ngay. */
export async function browserPreviewVoice(voiceName: string, text: string): Promise<string> {
  return (await browserTts(voiceName, text)).url;
}

/** Đọc `text` bằng Gemini TTS ngay trên trình duyệt; trả blob URL (WAV) và thời lượng. */
export async function browserTts(voiceName: string, text: string): Promise<{ url: string; durationSec: number }> {
  const key = getBrowserGeminiKey();
  if (!key) throw new Error('Chưa nhập khóa Gemini.');

  const similar = findSimilarVoice(voiceName);
  const voice = similar ? similar.geminiVoice : voiceName;
  const fallback = similar ? similar.fallbackVoice : voiceName;

  // Chỉ gửi đúng lời dẫn (không kèm câu hướng dẫn) để Gemini không đọc nhầm phần hướng dẫn thành tiếng
  const call = async (model: string, v: string) => {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: text.trim() }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: v } } },
          },
        }),
      }
    );
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body };
  };

  // Giữ cố định mô hình + giọng đã dùng được cho giọng này, để mọi phân cảnh cùng một giọng
  const lockedCombo = LOCKED.get(voiceName);
  const models = lockedCombo ? [] : await pickTtsModels(key, MODELS);
  const combos: Array<[string, string]> = lockedCombo
    ? [lockedCombo]
    : models.flatMap((m) => (voice === fallback ? [[m, voice]] : [[m, voice], [m, fallback]]) as Array<[string, string]>);

  let last: { status: number; body: any; model?: string } | null = null;
  for (let ci = 0; ci < combos.length; ci++) {
    const [model, v] = combos[ci];
    {
      let r = await call(model, v);
      for (let attempt = 1; attempt <= 3 && (r.status === 503 || r.status === 500); attempt++) {
        await new Promise((res) => setTimeout(res, 2500 * attempt));
        r = await call(model, v);
      }
      if (r.status === 429) {
        // Chờ theo gợi ý của Gemini (nếu ngắn) rồi thử lại
        const delay = retryDelaySec(r.body);
        if (delay !== null && delay <= 40) {
          await new Promise((res) => setTimeout(res, (delay + 1) * 1000));
          r = await call(model, v);
        }
      }
      if (r.ok) {
        const inline = r.body?.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData)?.inlineData;
        if (!inline?.data) throw new Error('Gemini không trả về âm thanh.');
        LOCKED.set(voiceName, [model, v]);
        const bytes = Uint8Array.from(atob(inline.data), (c) => c.charCodeAt(0));
        const isWav = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
        let pcm: Int16Array;
        let rate: number;
        if (isWav) {
          const info = wavPcm(bytes);
          pcm = info.pcm;
          rate = info.rate;
        } else {
          rate = Number(/rate=(\d+)/.exec(inline.mimeType || '')?.[1] || 24000);
          pcm = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.byteLength & ~1)));
        }
        const cleaned = normalizeVoice(pcm, rate);
        const wav = pcmToWav(new Uint8Array(cleaned.buffer, cleaned.byteOffset, cleaned.byteLength), rate);
        return {
          url: URL.createObjectURL(new Blob([wav], { type: 'audio/wav' })),
          durationSec: Number((cleaned.length / rate).toFixed(2)),
        };
      }
  // Giữ lỗi hạn mức làm lỗi chính để báo cho người dùng
      if (!(last && last.status !== 404 && (r.status === 404 || /no longer available/i.test(JSON.stringify(r.body))))) last = { ...r, model };
      if (r.status === 400 && /api key/i.test(JSON.stringify(r.body))) break;
      if (r.status === 401 || r.status === 403) break;
      const gone = /no longer available|not found|not supported/i.test(JSON.stringify(r.body?.error || ''));
      if ([404, 429, 500, 503].includes(r.status) || gone) {
        // thử mô hình khác (hạn mức tính riêng): bỏ qua các giọng còn lại của mô hình đang lỗi
        while (ci + 1 < combos.length && combos[ci + 1][0] === model && r.status !== 400) ci++;
        continue;
      }
    }
  }
  const msg = last?.body?.error?.message || `HTTP ${last?.status}`;
  console.warn('Gemini TTS error', last);
  if (last?.status === 401 || last?.status === 403 || /api key not valid/i.test(msg)) {
    throw new Error('Khóa Gemini không hợp lệ hoặc chưa được cấp quyền.');
  }
  if (last?.status === 429) {
    const zero = /limit:\s*0\b/.test(msg);
    const delay = retryDelaySec(last.body);
    throw new Error(
      zero
        ? `Khóa Gemini này chưa có hạn mức cho mô hình đọc giọng (${last.model}). Cần bật thanh toán (billing) cho dự án của khóa trong Google AI Studio, hoặc dùng khóa của dự án đã bật thanh toán. Chi tiết: ${msg.slice(0, 300)}`
        : `Khóa Gemini đã hết lượt đọc giọng trong lúc này (${last.model})${delay ? `, thử lại sau khoảng ${delay} giây` : ', thử lại sau ít phút'}. Chi tiết: ${msg.slice(0, 300)}`
    );
  }
  if (/high demand|overloaded|unavailable/i.test(msg)) {
    throw new Error('Máy chủ Gemini đang quá tải (không phải lỗi của phần mềm). Vui lòng thử lại sau 1–2 phút.');
  }
  throw new Error(`Gemini báo lỗi: ${msg}`);
}
