// Nghe thử giọng ngay trên trình duyệt khi không có máy chủ (ví dụ trang GitHub Pages).
// Gọi thẳng Gemini TTS bằng khóa Gemini người dùng tự nhập; khóa chỉ lưu trong trình duyệt của máy đó.

import { findSimilarVoice } from './similarVoices';

const KEY_STORAGE = 'tuyentruyenkv3.geminiKey';
const MODELS = ['gemini-3.8-flash-lite-tts', 'gemini-2.5-flash-preview-tts'];
const DEFAULT_STYLE =
  'Phát thanh viên thời sự truyền hình Việt Nam, giọng trang trọng, truyền cảm, phát âm chuẩn tiếng Việt, tốc độ vừa phải khoảng 135 từ mỗi phút, ngắt nghỉ tự nhiên theo dấu câu.';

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
  const style = similar ? similar.style : DEFAULT_STYLE;

  const call = async (model: string, v: string) => {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: `Đọc đoạn sau. Phong cách: ${style}\n\n${text.trim()}` }] }],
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

  let last: { status: number; body: any; model?: string } | null = null;
  outer: for (const model of MODELS) {
    for (const v of voice === fallback ? [voice] : [voice, fallback]) {
      let r = await call(model, v);
      for (let attempt = 1; attempt <= 2 && (r.status === 503 || r.status === 500); attempt++) {
        await new Promise((res) => setTimeout(res, 2000 * attempt));
        r = await call(model, v);
      }
      if (r.status === 429) {
        // Chờ theo gợi ý của Gemini (nếu ngắn) rồi thử lại một lần
        const delay = retryDelaySec(r.body);
        if (delay !== null && delay <= 25) {
          await new Promise((res) => setTimeout(res, (delay + 1) * 1000));
          r = await call(model, v);
        }
      }
      if (r.ok) {
        const inline = r.body?.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData)?.inlineData;
        if (!inline?.data) throw new Error('Gemini không trả về âm thanh.');
        const bytes = Uint8Array.from(atob(inline.data), (c) => c.charCodeAt(0));
        const isWav = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
        const rate = Number(/rate=(\d+)/.exec(inline.mimeType || '')?.[1] || 24000);
        const wav = isWav ? bytes : pcmToWav(bytes, rate);
        return {
          url: URL.createObjectURL(new Blob([wav], { type: 'audio/wav' })),
          durationSec: Number(wavDurationSec(wav).toFixed(2)),
        };
      }
      // Giữ lỗi hạn mức làm lỗi chính để báo cho người dùng
      if (!(last?.status === 429 && r.status === 404)) last = { ...r, model };
      if (r.status === 400 && /api key/i.test(JSON.stringify(r.body))) break outer;
      if (r.status === 401 || r.status === 403) break outer;
      if ([404, 429, 500, 503].includes(r.status)) continue outer; // thử mô hình khác (hạn mức tính riêng)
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
