// Kết nối API Vbee (https://api-docs.vbee.vn) để đọc lời dẫn bằng giọng tin tức miền Bắc.
// Cần 2 biến môi trường phía máy chủ: VBEE_APP_ID, VBEE_TOKEN (lấy tại studio.vbee.vn/apps).
// Các giọng này không có trong Realtime API nên dùng Batch API (async) rồi hỏi kết quả.

import { execFile } from 'child_process';
import fs from 'fs';
import { promisify } from 'util';
import { findVbeeVoice, VBEE_VOICES } from '../src/lib/vbeeVoices.ts';

const execFileAsync = promisify(execFile);

const TTS_URL = 'https://api.vbee.vn/v1/tts';
const VOICES_URL = 'https://vbee.vn/api/public/v1/voices';
const POLL_INTERVAL_MS = 1500;
const POLL_TIMEOUT_MS = 180_000;

export class VbeeError extends Error {
  status: number;
  constructor(message: string, status = 500) {
    super(message);
    this.status = status;
  }
}

function getCredentials(): { appId: string; token: string } {
  const appId = process.env.VBEE_APP_ID?.trim();
  const token = process.env.VBEE_TOKEN?.trim();
  if (!appId || !token) {
    throw new VbeeError(
      'Chưa cấu hình Vbee: cần thêm VBEE_APP_ID và VBEE_TOKEN vào mục Secrets của máy chủ (lấy tại studio.vbee.vn/apps).',
      400
    );
  }
  return { appId, token };
}

function headers(): Record<string, string> {
  const { appId, token } = getCredentials();
  return {
    Authorization: `Bearer ${token}`,
    'App-Id': appId,
    'Content-Type': 'application/json',
  };
}

function normalizeName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function explainVbeeError(httpStatus: number, body: unknown): VbeeError {
  const err = (body as { error?: { code?: string; message?: string } })?.error;
  const code = err?.code || '';
  if (httpStatus === 401 || code === 'UNAUTHORIZED') {
    return new VbeeError('Vbee từ chối kết nối: App ID hoặc Token không đúng hoặc đã hết hạn.', 401);
  }
  if (httpStatus === 429 || code === 'TTS_CCR_MAX_LIMIT_REACHED') {
    return new VbeeError('Vbee đang giới hạn số yêu cầu cùng lúc. Vui lòng thử lại sau vài giây.', 429);
  }
  const msg = err?.message || `HTTP ${httpStatus}`;
  if (/credit/i.test(msg)) {
    return new VbeeError('Tài khoản Vbee không đủ ký tự (credit) để tạo giọng đọc.', 402);
  }
  return new VbeeError(`Vbee báo lỗi: ${msg}`, httpStatus >= 400 && httpStatus < 600 ? httpStatus : 500);
}

// ---------- Tra mã giọng theo tên ----------

let codeCache: Record<string, string> | null = null;

function envOverrides(): Record<string, string> {
  const raw = process.env.VBEE_VOICE_CODES;
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    console.warn('VBEE_VOICE_CODES không phải JSON hợp lệ, bỏ qua.');
    return {};
  }
}

async function fetchAllVoices(): Promise<Array<{ code: string; name: string }>> {
  const all: Array<{ code: string; name: string }> = [];
  for (const ownership of ['VBEE', 'COMMUNITY', 'PERSONAL']) {
    let cursor: string | null = null;
    for (let page = 0; page < 30; page++) {
      const url = new URL(VOICES_URL);
      url.searchParams.set('voice_ownership', ownership);
      url.searchParams.set('limit', '100');
      if (cursor) url.searchParams.set('cursor', cursor);
      const res = await fetch(url, { headers: headers() });
      const body = (await res.json().catch(() => ({}))) as {
        status?: number;
        result?: {
          voices?: Array<{ code?: string; name?: string }>;
          pagination?: { has_next_page?: boolean; next_cursor?: string | null };
        };
      };
      if (res.status === 401) throw explainVbeeError(401, body);
      if (!res.ok || body.status === 0) break;
      for (const v of body.result?.voices || []) {
        if (v.code && v.name) all.push({ code: v.code, name: v.name });
      }
      const p = body.result?.pagination;
      if (!p?.has_next_page || !p.next_cursor) break;
      cursor = p.next_cursor;
    }
  }
  return all;
}

export async function resolveVoiceCodes(force = false): Promise<Record<string, string>> {
  if (codeCache && !force) return codeCache;
  const overrides = envOverrides();
  const result: Record<string, string> = {};
  const needLookup = VBEE_VOICES.filter((v) => !overrides[v.slug]);

  if (needLookup.length > 0) {
    const voices = await fetchAllVoices();
    for (const v of needLookup) {
      const target = normalizeName(v.name);
      const hit =
        voices.find((x) => normalizeName(x.name) === target) ||
        voices.find((x) => normalizeName(x.name).endsWith(target));
      if (hit) result[v.slug] = hit.code;
    }
  }
  for (const v of VBEE_VOICES) {
    if (overrides[v.slug]) result[v.slug] = overrides[v.slug];
  }
  codeCache = result;
  return result;
}

export async function getVoiceCode(voiceId: string): Promise<string> {
  const voice = findVbeeVoice(voiceId);
  if (!voice) throw new VbeeError('Giọng Vbee không hợp lệ.', 400);
  let codes = await resolveVoiceCodes();
  if (!codes[voice.slug]) codes = await resolveVoiceCodes(true);
  const code = codes[voice.slug];
  if (!code) {
    throw new VbeeError(
      `Không tìm thấy giọng "${voice.name}" trên tài khoản Vbee. Hãy kiểm tra giọng này có trong tài khoản, ` +
        `hoặc khai báo mã giọng trong biến VBEE_VOICE_CODES, ví dụ {"${voice.slug}":"<mã giọng>"}.`,
      404
    );
  }
  return code;
}

// ---------- Tạo giọng đọc ----------

/**
 * Đọc `text` bằng giọng Vbee, ghi ra `outWavPath` dạng WAV 24 kHz mono 16-bit
 * (cùng định dạng với giọng Gemini để phần dựng video dùng chung).
 */
export async function synthesizeToWav(opts: {
  voiceId: string;
  text: string;
  webhookUrl: string;
  outWavPath: string;
}): Promise<void> {
  const voiceCode = await getVoiceCode(opts.voiceId);

  const createRes = await fetch(TTS_URL, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({
      text: opts.text.trim(),
      voiceCode,
      mode: 'async',
      outputFormat: 'mp3',
      bitrate: 128,
      speed: 1.0,
      webhookUrl: opts.webhookUrl,
    }),
  });
  const created = (await createRes.json().catch(() => ({}))) as { requestId?: string; error?: unknown };
  if (!createRes.ok || !created.requestId) throw explainVbeeError(createRes.status, created);

  const started = Date.now();
  let audioLink: string | undefined;
  while (Date.now() - started < POLL_TIMEOUT_MS) {
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
    const r = await fetch(`${TTS_URL}/requests/${encodeURIComponent(created.requestId)}`, { headers: headers() });
    const body = (await r.json().catch(() => ({}))) as { status?: string; audioLink?: string; error?: unknown };
    if (!r.ok || body.error) throw explainVbeeError(r.status, body);
    if (body.status === 'COMPLETED' && body.audioLink) {
      audioLink = body.audioLink;
      break;
    }
    if (body.status && body.status !== 'PROCESSING' && body.status !== 'COMPLETED') {
      throw new VbeeError(`Vbee không tạo được giọng đọc (trạng thái ${body.status}).`, 502);
    }
  }
  if (!audioLink) throw new VbeeError('Vbee xử lý quá lâu, vui lòng thử lại.', 504);

  const audioRes = await fetch(audioLink);
  if (!audioRes.ok) throw new VbeeError('Không tải được file âm thanh từ Vbee.', 502);
  const mp3Path = `${opts.outWavPath}.mp3`;
  fs.writeFileSync(mp3Path, Buffer.from(await audioRes.arrayBuffer()));
  try {
    await execFileAsync('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', mp3Path,
      '-map_metadata', '-1', '-fflags', '+bitexact',
      '-ac', '1', '-ar', '24000', '-c:a', 'pcm_s16le',
      opts.outWavPath,
    ]);
  } finally {
    fs.rmSync(mp3Path, { force: true });
  }
}
