// Chế độ chạy không có máy chủ (vd. GitHub Pages): mọi bước xử lý ngay trên trình duyệt.
// - Tải tư liệu: đọc file Word bằng mammoth, ảnh/logo giữ dạng blob URL trên máy.
// - Lập kịch bản: gọi Gemini trực tiếp bằng khóa người dùng đã lưu trong trình duyệt.
// - Giọng đọc: Gemini TTS (browserTts.ts).
// - Nhạc nền: tổng hợp ngay trên trình duyệt (cùng thuật toán với máy chủ).

import type { DocumentFacts, StoryboardScene, UploadedPhoto } from '../types/broadcast';
import { getBrowserGeminiKey } from './browserTts';
import { pickTextModels } from './geminiModels';
import { clipLength, isVideoAsset, isVideoFile, readVideoDuration, videoFrameJpegBase64 } from './mediaLoader';

let serverProbe: Promise<boolean> | null = null;

/** true nếu có máy chủ của ứng dụng trả lời (Cloud Run / chạy local), false nếu chỉ là trang tĩnh. */
export function hasServer(): Promise<boolean> {
  if (!serverProbe) {
    serverProbe = fetch('/api/vbee-status')
      .then((r) => Boolean(r.headers.get('content-type')?.includes('application/json')))
      .catch(() => false);
  }
  return serverProbe;
}

export class NeedKeyError extends Error {
  constructor() {
    super('Cần khóa Gemini để chạy trên trình duyệt. Vào bước 03. Giọng đọc, bấm "Nghe thử" để nhập khóa một lần.');
  }
}

function randomId(n = 6): string {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------- 1. Tải tư liệu ----------

export async function localUpload(
  fieldName: string,
  files: File[]
): Promise<{ docText?: string; docFilename?: string; photos?: UploadedPhoto[]; logoUrl?: string }> {
  if (fieldName === 'docx') {
    const f = files[0];
    const name = f.name;
    const lower = name.toLowerCase();
    if (lower.endsWith('.txt') || lower.endsWith('.md')) {
      return { docText: (await f.text()).trim(), docFilename: name };
    }
    if (lower.endsWith('.doc')) {
      throw new Error('File Word cũ (.doc) chưa đọc được. Vui lòng lưu lại dưới dạng .docx rồi tải lên.');
    }
    const mammothMod: any = await import('mammoth');
    const mammoth = mammothMod.default || mammothMod;
    const out = await mammoth.extractRawText({ arrayBuffer: await f.arrayBuffer() });
    return { docText: String(out.value || '').trim(), docFilename: name };
  }
  if (fieldName === 'logo') {
    return { logoUrl: URL.createObjectURL(files[0]) };
  }
  const photos: UploadedPhoto[] = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const url = URL.createObjectURL(f);
    if (isVideoFile(f)) {
      const durationSec = await readVideoDuration(url);
      photos.push({ id: randomId(), filename: f.name, url, kind: 'video', durationSec: Number(durationSec.toFixed(1)) });
    } else {
      photos.push({ id: randomId(), filename: f.name, url, kind: 'image' });
    }
  }
  return { photos };
}

// ---------- 2. Lập kịch bản bằng Gemini ----------

// Ưu tiên mô hình Flash (nhanh) cho việc lập kịch bản; mô hình lớn chỉ dùng dự phòng
const ANALYZE_MODELS = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-4-hydrogen'];

async function imageToJpegBase64(url: string, maxW = 512): Promise<string | null> {
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = url;
    });
    const scale = Math.min(1, maxW / img.naturalWidth);
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.62).split(',')[1] || null;
  } catch {
    return null;
  }
}

const SYSTEM_PROMPT = `Bạn là chuyên gia sản xuất bản tin truyền hình chính thống, biên tập viên thời sự và đạo diễn hình ảnh của ngành Kiểm sát nhân dân Việt Nam.
Nhiệm vụ: Phân tích TÀI LIỆU WORD CHÍNH THỨC dưới đây và các hình ảnh đính kèm để xây dựng:
1) Bản trích xuất sự kiện chính xác tuyệt đối (facts).
2) Kịch bản phân cảnh chi tiết (scenes) dùng TẤT CẢ các hình ảnh phù hợp theo trình tự diễn biến sự kiện.

NGUYÊN TẮC BẮT BUỘC:
- TUYỆT ĐỐI KHÔNG tự ý bịa đặt, suy diễn, thêm bớt tên người, chức danh, cơ quan, địa danh, ngày tháng hay số liệu không có trong file Word.
- Giữ nguyên chính xác tên cơ quan, đơn vị, chức danh, họ tên và nội dung quan trọng từ tài liệu gốc.
- Lời dẫn bản tin (narration) phải viết theo văn phong phát thanh viên truyền hình Việt Nam: trang trọng, mạch lạc, súc tích, dễ đọc thành tiếng (tránh viết tắt khó đọc như "VKSND" nếu cần đọc rõ là "Viện Kiểm sát nhân dân", tránh ký hiệu lạ).
- Giữ nguyên chính xác từng chữ của họ tên người, chức danh, địa danh, tên cơ quan như trong bài gốc (đủ dấu, không viết tắt họ tên). Viết đúng thuật ngữ ngành: "kiểm sát" (Viện kiểm sát, Kiểm sát viên, Đoàn kiểm sát, kiểm sát trực tiếp), tuyệt đối không viết thành "kiểm soát"; viết đầy đủ chữ viết tắt và ngày tháng bằng chữ số rõ ràng.
- Tốc độ đọc chuẩn là 130–145 từ/phút (~2.2–2.4 từ/giây). Mỗi phân cảnh kéo dài khoảng 4–7 giây (tương ứng khoảng 10–20 từ mỗi cảnh) hoặc dài hơn một chút nếu đoạn lời dẫn dài, sao cho toàn bộ bài viết được truyền tải đầy đủ, logic.
- Phân cảnh cuối cùng (isClosingScene = true) ưu tiên chọn ảnh tập thể đơn vị hoặc ảnh toàn cảnh tiêu biểu kết thúc sự kiện.
- Nếu một bức ảnh rõ ràng có nhân vật đang phát biểu/chủ trì được xác nhận tên và chức danh trong file Word, có thể điền personTag (show: true) với đúng họ tên và chức danh trong tài liệu; nếu không chắc chắn ai trong ảnh, đặt show: false và chuỗi rỗng.`;

const S = (description?: string) => ({ type: 'STRING', ...(description ? { description } : {}) });
const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    facts: {
      type: 'OBJECT',
      properties: {
        mainTitle: S('Tiêu đề chính của bài viết từ file Word.'),
        eventTime: S('Thời gian diễn ra sự kiện (hoặc "Không nêu rõ trong tài liệu").'),
        location: S('Địa điểm diễn ra sự kiện.'),
        attendees: { type: 'ARRAY', items: S() },
        keyEvents: { type: 'ARRAY', items: S() },
        outcomes: { type: 'ARRAY', items: S() },
        significance: S(),
        verifiedPersons: {
          type: 'ARRAY',
          items: { type: 'OBJECT', properties: { name: S(), title: S() }, required: ['name', 'title'] },
        },
      },
      required: ['mainTitle', 'eventTime', 'location', 'attendees', 'keyEvents', 'outcomes', 'significance', 'verifiedPersons'],
    },
    tickerText: S('Tiêu đề bản tin viết IN HOA súc tích dựa trên tiêu đề chính của file Word để chạy trên thanh tiêu đề phía dưới.'),
    scenes: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          title: S('Tên ngắn gọn của phân cảnh (VD: Mở đầu - Toàn cảnh hội nghị).'),
          photoId: S('Phải khớp chính xác với một Ảnh ID đã cung cấp.'),
          durationSec: { type: 'NUMBER', description: 'Thời lượng ước tính tính bằng giây (tối thiểu 4, thường 4.5 đến 8 giây tùy độ dài lời dẫn).' },
          narration: S('Lời dẫn phát thanh viên tiếng Việt cho phân cảnh này.'),
          motionEffect: S('Một trong: zoom-in, zoom-out, pan-left, pan-right'),
          transition: S('Một trong: fade, dissolve, slide-left'),
          personTagName: S('Họ tên nhân vật xác nhận trong bài (hoặc chuỗi rỗng).'),
          personTagTitle: S('Chức danh nhân vật xác nhận trong bài (hoặc chuỗi rỗng).'),
          showPersonTag: { type: 'BOOLEAN' },
          isClosingScene: { type: 'BOOLEAN' },
        },
        required: ['title', 'photoId', 'durationSec', 'narration', 'motionEffect', 'transition', 'personTagName', 'personTagTitle', 'showPersonTag', 'isClosingScene'],
      },
    },
  },
  required: ['facts', 'tickerText', 'scenes'],
};

export async function localAnalyzeStoryboard(
  docText: string,
  photos: UploadedPhoto[]
): Promise<{ facts: DocumentFacts; tickerText: string; scenes: StoryboardScene[] }> {
  if (!docText || docText.trim().length < 20) throw new Error('Nội dung file Word quá ngắn hoặc chưa được tải lên.');
  if (photos.length === 0) throw new Error('Vui lòng tải lên ít nhất 1 hình ảnh hoạt động thực tế.');
  const key = getBrowserGeminiKey();
  if (!key) throw new NeedKeyError();

  const parts: Array<Record<string, unknown>> = [
    {
      text: `Dưới đây là ${photos.length} TƯ LIỆU HÌNH ẢNH/VIDEO HOẠT ĐỘNG THỰC TẾ được tải lên. Hãy quan sát nội dung từng ảnh (toàn cảnh hội nghị, phát biểu, trao đổi, ký kết, ảnh tập thể...) để sắp xếp đúng trình tự diễn biến sự kiện và gán đúng photoId vào từng phân cảnh:`,
    },
  ];
  // Chuẩn bị ảnh song song, thu nhỏ còn 512 px để gửi nhanh hơn
  const encoded = await Promise.all(
    photos.map((p) =>
      isVideoAsset(p) ? videoFrameJpegBase64(p.url, 512, (p.trimStart || 0) + Math.min(1, clipLength(p) / 2 || 1)) : imageToJpegBase64(p.url)
    )
  );
  photos.forEach((p, i) => {
    if (isVideoAsset(p)) {
      const len = clipLength(p);
      parts.push({
        text: `[Ảnh ID: "${p.id}" | Tên tệp: "${p.filename}" | ĐOẠN VIDEO dài ${len ? len.toFixed(1) : '?'} giây, dưới đây là một khung hình của video; nên dùng cho phân cảnh có thời lượng gần bằng độ dài video]`,
      });
    } else {
      parts.push({ text: `[Ảnh ID: "${p.id}" | Tên tệp: "${p.filename}"]` });
    }
    const b64 = encoded[i];
    if (b64) parts.push({ inlineData: { mimeType: 'image/jpeg', data: b64 } });
  });
  parts.push({ text: `${SYSTEM_PROMPT}\n\n=== NỘI DUNG FILE WORD CHÍNH THỨC ===\n${docText}` });

  let lastErr = '';
  let firstErr = '';
  let parsed: any = null;
  const models = await pickTextModels(key, ANALYZE_MODELS);
  // Giảm mức "suy nghĩ" của mô hình để trả kết quả nhanh hơn (bỏ nếu mô hình không hỗ trợ)
  const makeBody = (thinking: boolean) =>
    JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
        temperature: 0.4,
        ...(thinking ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
      },
    });
  const bodyFast = makeBody(true);
  const bodyPlain = makeBody(false);
  const noThinking = new Set<string>();
  const post = (model: string) =>
    fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: noThinking.has(model) ? bodyPlain : bodyFast,
    });
  for (const model of models) {
    let res = await post(model);
    if (res.status === 400) {
      const t = await res.clone().text();
      if (/thinking/i.test(t)) {
        noThinking.add(model);
        res = await post(model);
      }
    }
    // Quá tải tạm thời (503/500): chờ rồi thử lại tối đa 2 lần
    for (let attempt = 1; attempt <= 2 && (res.status === 503 || res.status === 500); attempt++) {
      await new Promise((r) => setTimeout(r, 2500 * attempt));
      res = await post(model);
    }
    const body: any = await res.json().catch(() => ({}));
    if (res.ok) {
      const text = (body?.candidates?.[0]?.content?.parts || []).map((x: any) => x.text || '').join('').trim();
      parsed = JSON.parse(text || '{}');
      break;
    }
    lastErr = body?.error?.message || `HTTP ${res.status}`;
    if (/api key not valid|API_KEY_INVALID/i.test(lastErr) || res.status === 401) {
      throw new Error('Khóa Gemini không hợp lệ hoặc chưa được cấp quyền.');
    }
    // Mô hình đã ngừng / không có cho khóa này: thử mô hình khác, không coi là lỗi chính
    const unavailable = res.status === 404 || /no longer available|not found|not supported|deprecated/i.test(lastErr);
    if (!unavailable && !firstErr) firstErr = lastErr;
    if (!unavailable && ![403, 429, 500, 503].includes(res.status)) break;
  }
  if (!parsed) {
    if (firstErr) lastErr = firstErr;
    if (/high demand|overloaded|unavailable/i.test(lastErr) && !/no longer available/i.test(lastErr)) {
      throw new Error('Máy chủ Gemini đang quá tải (không phải lỗi của phần mềm). Vui lòng bấm lại sau 1–2 phút.');
    }
    throw new Error(`Gemini báo lỗi khi lập kịch bản: ${lastErr.slice(0, 300)}`);
  }

  const validIds = new Set(photos.map((p) => p.id));
  const raw: any[] = parsed.scenes || [];
  const scenes: StoryboardScene[] = raw.map((sc, idx) => {
    const motion = ['zoom-in', 'zoom-out', 'pan-left', 'pan-right'].includes(String(sc.motionEffect))
      ? sc.motionEffect
      : idx % 2 === 0
      ? 'zoom-in'
      : 'zoom-out';
    const transition = ['fade', 'dissolve', 'slide-left'].includes(String(sc.transition)) ? sc.transition : 'dissolve';
    const photoId = validIds.has(String(sc.photoId)) ? String(sc.photoId) : photos[idx % photos.length].id;
    const dur = Math.max(4, Math.min(18, Number(sc.durationSec) || 5.5));
    return {
      id: `scene_${idx + 1}_${randomId(3)}`,
      sceneIndex: idx + 1,
      title: String(sc.title || `Phân cảnh ${idx + 1}`),
      photoId,
      durationSec: Number(dur.toFixed(1)),
      narration: String(sc.narration || ''),
      motionEffect: motion,
      transition,
      personTag: {
        name: String(sc.personTagName || ''),
        title: String(sc.personTagTitle || ''),
        show: false, // không dùng thẻ tên nhân vật trên bản tin
      },
      isClosingScene: idx === raw.length - 1 ? true : Boolean(sc.isClosingScene),
    };
  });

  return {
    facts: parsed.facts,
    tickerText: String(parsed.tickerText || parsed.facts?.mainTitle || 'BẢN TIN HOẠT ĐỘNG').toUpperCase(),
    scenes,
  };
}

// ---------- 3. Nhạc nền ----------

const bgmCache = new Map<number, string>();

/** Nhạc nền thời sự không lời (WAV 24 kHz mono), tạo trên trình duyệt; trả blob URL. */
export function localBgmUrl(totalDurationSec: number): string {
  const dur = Math.max(10, Math.ceil(totalDurationSec));
  const cached = bgmCache.get(dur);
  if (cached) return cached;

  const SR = 24000;
  const n = Math.ceil(dur * SR);
  const pcm = new Int16Array(n);
  const chords = [
    [130.81, 196.0, 261.63, 329.63],
    [123.47, 196.0, 246.94, 293.66],
    [110.0, 164.81, 220.0, 261.63],
    [87.31, 174.61, 220.0, 261.63],
  ];
  const chordDuration = 4.0;
  const fadeIn = 1.2;
  const fadeOut = Math.min(3.0, Math.max(1.5, dur * 0.15));
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const ci = Math.floor(t / chordDuration) % chords.length;
    const ni = (ci + 1) % chords.length;
    const lt = t % chordDuration;
    const blend = lt > chordDuration - 0.6 ? (lt - (chordDuration - 0.6)) / 0.6 : 0;
    let pad = 0;
    for (let k = 0; k < 4; k++) {
      const f1 = chords[ci][k];
      const f2 = chords[ni][k];
      const s1 = Math.sin(2 * Math.PI * f1 * t) * 0.75 + Math.sin(4 * Math.PI * f1 * t) * 0.12;
      const s2 = Math.sin(2 * Math.PI * f2 * t) * 0.75 + Math.sin(4 * Math.PI * f2 * t) * 0.12;
      pad += (s1 * (1 - blend) + s2 * blend) * 0.22;
    }
    const beatT = t % 0.5;
    const beatIdx = Math.floor(t / 0.5) % 8;
    const pulse = Math.sin(2 * Math.PI * (beatIdx % 2 === 0 ? 523.25 : 392.0) * t) * Math.exp(-beatT * 10.5) * 0.14;
    let env = 1;
    if (t < fadeIn) env = t / fadeIn;
    else if (t > dur - fadeOut) env = Math.max(0, (dur - t) / fadeOut);
    pcm[i] = Math.max(-32768, Math.min(32767, Math.round((pad + pulse) * env * 0.35 * 32767)));
  }
  const url = URL.createObjectURL(new Blob([wavFromPcm16(pcm, SR)], { type: 'audio/wav' }));
  bgmCache.set(dur, url);
  return url;
}

export function wavFromPcm16(pcm: Int16Array, sampleRate: number): ArrayBuffer {
  const dataLen = pcm.byteLength;
  const buf = new ArrayBuffer(44 + dataLen);
  const v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF');
  v.setUint32(4, 36 + dataLen, true);
  w(8, 'WAVE');
  w(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  w(36, 'data');
  v.setUint32(40, dataLen, true);
  new Int16Array(buf, 44).set(pcm);
  return buf;
}
