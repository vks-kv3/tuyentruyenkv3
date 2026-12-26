// Nghe thử giọng ngay trên trình duyệt khi không có máy chủ (ví dụ trang GitHub Pages).
// Gọi thẳng Gemini TTS bằng khóa Gemini người dùng tự nhập; khóa chỉ lưu trong trình duyệt của máy đó.

import { voiceDelivery, findSimilarVoice } from './similarVoices';
import { pickTextModels, pickTtsModels } from './geminiModels';
import { getCheckReading, prepareForSpeech, pronunciationNote, readingIssues } from './readingText';
import { changeTempo, countSyllables, levelVoice, splitTake, tempoFor, tightenPauses, type Pcm } from './voiceDsp';

const KEY_STORAGE = 'tuyentruyenkv3.geminiKey';
// Bản đầy đủ cho chất giọng tốt nhất; bản lite chỉ dùng khi bản đầy đủ hết hạn mức hoặc không có
const MODELS = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts', 'gemini-3.1-flash-tts-preview'];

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

// Giữ cố định mô hình + giọng đã dùng cho từng giọng, lưu trên máy để các lần sau (kể cả khi tải lại trang) cùng một chất giọng
const LOCK_STORAGE = 'tuyentruyenkv3.ttsLock';
const LOCKED = {
  get(id: string): [string, string] | undefined {
    try {
      return JSON.parse(localStorage.getItem(LOCK_STORAGE) || '{}')[id];
    } catch {
      return undefined;
    }
  },
  set(id: string, combo: [string, string]) {
    try {
      const all = JSON.parse(localStorage.getItem(LOCK_STORAGE) || '{}');
      all[id] = combo;
      localStorage.setItem(LOCK_STORAGE, JSON.stringify(all));
    } catch {
      // bỏ qua
    }
  },
  delete(id: string) {
    try {
      const all = JSON.parse(localStorage.getItem(LOCK_STORAGE) || '{}');
      delete all[id];
      localStorage.setItem(LOCK_STORAGE, JSON.stringify(all));
    } catch {
      // bỏ qua
    }
  },
};
/**
 * Bỏ ghim nếu giọng đang bị ghim vào mô hình dự phòng (do trước đó bản đầy đủ hết lượt),
 * để bài mới được đọc bằng bản tốt nhất. Chỉ gọi khi bắt đầu bài mới, không gọi giữa bài.
 */
export function releaseFallbackLock(voiceName: string): void {
  const lock = LOCKED.get(voiceName);
  if (lock && lock[0] !== MODELS[0]) LOCKED.delete(voiceName);
}

function waitText(sec: number): string {
  if (sec < 90) return `khoảng ${sec} giây nữa`;
  if (sec < 5400) return `khoảng ${Math.ceil(sec / 60)} phút nữa`;
  const at = new Date(Date.now() + sec * 1000);
  const time = `${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`;
  return `sau ${time}${at.getDate() === new Date().getDate() ? ' hôm nay' : ` ngày ${at.getDate()}/${at.getMonth() + 1}`}`;
}

/** Hạt giống cố định để mỗi lần đọc ra cùng một chất giọng, nhịp đọc. */
const VOICE_SEED = 20261216;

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

export interface VoiceClip {
  url: string;
  durationSec: number;
}

/** Bản đọc gốc (chưa chỉnh tốc độ) của từng âm thanh đã tạo, để đổi tốc độ mà không phải tạo lại. */
const ORIGINALS = new Map<string, { raw: Pcm; text: string; groupId: number }>();
let groupSeq = 0;

/** Xử lý các đoạn cùng một lượt đọc với chung một hệ số tốc độ, trả âm thanh phát được. */
function finishClips(raws: Pcm[], texts: string[], spm: number, groupId: number): VoiceClip[] {
  const tight = raws.map((r) => tightenPauses(r));
  const factor = tempoFor(tight, texts, spm);
  console.info(`Giọng đọc: chỉnh tốc độ ×${factor.toFixed(2)} để đạt ${spm} tiếng/phút`);
  return tight.map((t, i) => {
    const { pcm, rate } = levelVoice(changeTempo(t, factor));
    const wav = pcmToWav(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), rate);
    const url = URL.createObjectURL(new Blob([wav as BlobPart], { type: 'audio/wav' }));
    ORIGINALS.set(url, { raw: raws[i], text: texts[i], groupId });
    return { url, durationSec: Number((pcm.length / rate).toFixed(2)) };
  });
}

/** Đổi tốc độ các âm thanh đã tạo (không gọi lại Gemini). Âm thanh không có bản gốc thì trả null. */
export function respeedClips(urls: string[], spm: number): Array<VoiceClip | null> {
  const out: Array<VoiceClip | null> = urls.map(() => null);
  const groups = new Map<number, number[]>();
  urls.forEach((u, i) => {
    const o = ORIGINALS.get(u);
    if (o) groups.set(o.groupId, [...(groups.get(o.groupId) || []), i]);
  });
  for (const [groupId, idx] of groups) {
    const items = idx.map((i) => ORIGINALS.get(urls[i])!);
    finishClips(items.map((o) => o.raw), items.map((o) => o.text), spm, groupId).forEach((c, j) => {
      out[idx[j]] = c;
    });
  }
  return out;
}

/** Tạo âm thanh nghe thử, trả về URL blob phát được ngay. */
export async function browserPreviewVoice(voiceName: string, text: string, spm: number): Promise<string> {
  return (await browserTts(voiceName, text, spm)).url;
}

/** Đọc một đoạn lời dẫn bằng Gemini TTS ngay trên trình duyệt. */
export async function browserTts(voiceName: string, text: string, spm: number): Promise<VoiceClip> {
  const raw = await speakChecked(voiceName, [text]);
  return finishClips([raw], [prepareForSpeech(text)], spm, ++groupSeq)[0];
}

/**
 * Đọc cả bản tin trong một lượt rồi tách theo phân cảnh, để mọi cảnh cùng một chất giọng và nhịp đọc.
 * Bản tin dài được chia thành vài lượt. Lượt nào không tách được chắc chắn thì đọc riêng từng cảnh.
 */
export async function browserTtsBulletin(
  voiceName: string,
  texts: string[],
  spm: number,
  onClip: (index: number, clip: VoiceClip) => void
): Promise<void> {
  const MAX_SYLLABLES = 450; // khoảng 2 phút đọc; dài hơn nữa giọng dễ bị trôi
  const batches: string[][] = [];
  let size = Infinity;
  for (const t of texts) {
    const n = countSyllables(t);
    if (size + n > MAX_SYLLABLES) {
      batches.push([]);
      size = 0;
    }
    batches[batches.length - 1].push(t);
    size += n;
  }
  let done = 0;
  for (const batch of batches) {
    const spoken = batch.map(prepareForSpeech);
    const parts = splitTake(await speakChecked(voiceName, batch), spoken);
    if (parts) {
      for (const c of finishClips(parts, spoken, spm, ++groupSeq)) onClip(done++, c);
    } else {
      console.warn('Không tách được lượt đọc theo phân cảnh, chuyển sang đọc riêng từng cảnh.');
      for (const t of batch) onClip(done++, await browserTts(voiceName, t, spm));
    }
  }
}

/** Những chỗ còn nghi đọc sai sau khi đã đọc lại, để báo cho người dùng. */
let READING_NOTES: string[] = [];
export function takeReadingNotes(): string[] {
  const out = READING_NOTES;
  READING_NOTES = [];
  return out;
}

/**
 * Đọc rồi nghe lại bằng Gemini để soát lỗi đọc (từ hay nhầm như "kiểm sát" → "kiểm soát", họ tên).
 * Có chỗ sai thì đọc lại, tối đa 3 lượt, giữ lượt ít lỗi nhất.
 */
async function speakChecked(voiceName: string, texts: string[]): Promise<Pcm> {
  const { raw, note } = await readChecked(voiceName, texts);
  if (note) READING_NOTES.push(note);
  return raw;
}

export interface CheckedTake {
  raw: Pcm;
  /** Số chỗ còn nghi đọc sai */
  issueCount: number;
  note?: string;
}

/**
 * Như speakChecked nhưng trả luôn ghi chú. `seed` khác nhau cho ra lượt đọc khác nhau;
 * `steady` dùng lời dặn thật ngắn, vì lời dặn dài là nguyên nhân hay làm giọng Gemini bị trôi.
 */
export async function readChecked(
  voiceName: string,
  texts: string[],
  { seed = 0, steady = false, onStep }: { seed?: number; steady?: boolean; onStep?: (step: 'read' | 'check') => void } = {}
): Promise<CheckedTake> {
  onStep?.('read');
  if (!getCheckReading()) return { raw: await speak(voiceName, texts, seed, steady), issueCount: 0 };
  const spoken = texts.map(prepareForSpeech);
  let best: { raw: Pcm; issues: string[] } | null = null;
  // Bài dài cần nhiều lượt nên chỉ đọc lại một lần, để dành hạn mức
  for (let attempt = 0; attempt < (steady ? 2 : 3); attempt++) {
    let raw: Pcm;
    try {
      if (attempt) onStep?.('read');
      raw = await speak(voiceName, texts, seed + attempt, steady);
    } catch (e) {
      if (!best) throw e;
      break; // hết lượt đọc lại (ví dụ hết hạn mức): giữ bản tốt nhất đã có
    }
    let issues: string[];
    onStep?.('check');
    try {
      issues = readingIssues(spoken, await transcribe(raw));
    } catch (e) {
      console.warn('Không nghe lại được để soát lỗi đọc:', e);
      return { raw: best?.raw ?? raw, issueCount: best?.issues.length ?? 0 };
    }
    if (issues.length) console.info(`Lượt đọc ${attempt + 1} nghi sai: ${issues.join('; ')}`);
    if (!best || issues.length < best.issues.length) best = { raw, issues };
    if (!best.issues.length) break;
  }
  let note: string | undefined;
  if (best!.issues.length) {
    const where = spoken.join(' ').slice(0, 40);
    const shown = best!.issues.slice(0, 5).join(', ') + (best!.issues.length > 5 ? '…' : '');
    note = `${shown} (chỗ "${where}…")`;
  }
  return { raw: best!.raw, issueCount: best!.issues.length, note };
}

/** Gemini nghe lại âm thanh và chép đúng những gì đã đọc. */
async function transcribe(raw: Pcm): Promise<string> {
  const key = getBrowserGeminiKey();
  // Hạ về 16 kHz cho nhẹ
  const ratio = raw.rate / 16000;
  const n = Math.floor(raw.pcm.length / ratio);
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) pcm[i] = raw.pcm[Math.floor(i * ratio)];
  const wav = pcmToWav(new Uint8Array(pcm.buffer), 16000);
  let bin = '';
  for (let i = 0; i < wav.length; i += 0x8000) bin += String.fromCharCode(...wav.subarray(i, i + 0x8000));
  const models = await pickTextModels(key, ['gemini-3.5-flash-lite', 'gemini-3.5-flash']);
  let lastErr = '';
  for (const model of models.slice(0, 2)) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: { mimeType: 'audio/wav', data: btoa(bin) } },
              {
                text:
                  'Chép lại nguyên văn bằng chữ tiếng Việt những gì người đọc nói trong đoạn âm thanh, đúng từng âm đã nghe, ' +
                  'kể cả khi đọc sai từ hoặc sai tên riêng (ví dụ nghe "kiểm soát" thì ghi "kiểm soát"). ' +
                  'Không sửa lỗi, không đoán theo ngữ cảnh, không thêm lời bình. Chỉ trả về văn bản đã chép.',
              },
            ],
          },
        ],
        generationConfig: { temperature: 0 },
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      const text = (body?.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join(' ');
      if (text.trim()) return text;
    }
    lastErr = body?.error?.message || `HTTP ${res.status}`;
  }
  throw new Error(lastErr || 'không có kết quả');
}

/** Lấy âm thanh PCM từ kết quả Gemini TTS. */
function toPcm(body: any): Pcm {
  const inline = body?.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData)?.inlineData;
  if (!inline?.data) throw new Error('Gemini không trả về âm thanh.');
  const bytes = Uint8Array.from(atob(inline.data), (c) => c.charCodeAt(0));
  const isWav = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  if (isWav) return wavPcm(bytes);
  const rate = Number(/rate=(\d+)/.exec(inline.mimeType || '')?.[1] || 24000);
  return { pcm: new Int16Array(bytes.buffer.slice(0, bytes.byteLength & ~1)), rate };
}

/** Gọi Gemini TTS đọc các đoạn liền nhau trong một lượt; trả âm thanh gốc chưa xử lý. */
async function speak(voiceName: string, texts: string[], take = 0, steady = false): Promise<Pcm> {
  const key = getBrowserGeminiKey();
  if (!key) throw new Error('Chưa nhập khóa Gemini.');

  const similar = findSimilarVoice(voiceName);
  const voice = similar ? similar.geminiVoice : voiceName;
  const fallback = similar ? similar.fallbackVoice : voiceName;

  const lines = texts.map((t) => prepareForSpeech(t).replace(/[<>]/g, ' ').trim());
  // Phong cách đọc phải giống hệt nhau ở mọi lần đọc, nên không đưa nội dung thay đổi theo bài vào đây
  const style = steady ? voiceDelivery(voiceName) : `${voiceDelivery(voiceName)}. ${pronunciationNote()}`;
  // Dòng 3.8 trở lên có ô riêng cho phong cách đọc và thẻ nghỉ, không bị đọc thành tiếng.
  // Dòng cũ hơn chỉ nhận đúng lời dẫn, vì kèm hướng dẫn thì dễ bị đọc lẫn vào bản tin.
  let useSeed = true;
  const post = (model: string, v: string, directed: boolean) =>
    fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              directed
                ? { text: lines.join('\n<long pause>\n'), speechMetadata: { style } }
                : { text: lines.join('\n\n') },
            ],
          },
        ],
        generationConfig: {
          responseModalities: ['AUDIO'],
          ...(useSeed ? { seed: VOICE_SEED + take } : {}),
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: v } } },
        },
      }),
    });
  const call = async (model: string, v: string) => {
    const directed = Number(/gemini-(\d+(?:\.\d+)?)/.exec(model)?.[1] || 0) >= 3.8;
    let res = await post(model, v, directed);
    if (res.status === 400 && useSeed && /seed/i.test(await res.clone().text())) {
      useSeed = false;
      res = await post(model, v, directed);
    }
    if (directed && res.status === 400) {
      const msg = await res.clone().text();
      if (/speech_?metadata/i.test(msg)) res = await post(model, v, false);
    }
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body };
  };

  // Giữ cố định mô hình + giọng đã dùng được cho giọng này, để mọi phân cảnh cùng một giọng
  let lockedCombo = LOCKED.get(voiceName);
  // Mô hình đã khóa bị Google ngừng cung cấp: bỏ khóa để chọn lại
  if (lockedCombo) {
    const probe = await call(lockedCombo[0], lockedCombo[1]);
    const gone = probe.status === 404 || /no longer available|not found|not supported/i.test(JSON.stringify(probe.body?.error || ''));
    if (gone) {
      LOCKED.delete(voiceName);
      lockedCombo = undefined;
    } else if (probe.ok) {
      return toPcm(probe.body);
    }
  }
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
        const out = toPcm(r.body);
        LOCKED.set(voiceName, [model, v]);
        return out;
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
    const limit = /limit:\s*(\d+)/.exec(msg)?.[1];
    const daily = /PerDay/i.test(JSON.stringify(last.body)) || (delay ?? 0) > 3600;
    console.info('Hạn mức Gemini:', msg);
    throw new Error(
      zero
        ? `Khóa Gemini này chưa có hạn mức cho mô hình đọc giọng (${last.model}). Cần bật thanh toán (billing) cho dự án của khóa trong Google AI Studio, hoặc dùng khóa của dự án đã bật thanh toán. Chi tiết: ${msg.slice(0, 300)}`
        : `Khóa Gemini đã hết lượt đọc giọng ${daily ? 'của hôm nay' : 'trong lúc này'} (${last.model}${limit ? `, tối đa ${limit} lượt${daily ? '/ngày' : ''}` : ''}). Đọc tiếp được ${delay ? waitText(delay) : 'sau ít phút'}${daily ? ', hoặc bật thanh toán cho khóa này trong Google AI Studio để có thêm lượt' : ''}.`
    );
  }
  if (/high demand|overloaded|unavailable/i.test(msg)) {
    throw new Error('Máy chủ Gemini đang quá tải (không phải lỗi của phần mềm). Vui lòng thử lại sau 1–2 phút.');
  }
  throw new Error(`Gemini báo lỗi: ${msg}`);
}
