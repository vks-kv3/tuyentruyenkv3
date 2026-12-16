// Tự chọn mô hình Gemini theo danh sách mô hình mà khóa của người dùng đang được dùng,
// để khi Google đổi/ngừng mô hình cũ thì phần mềm không bị lỗi.

const cache = new Map<string, Promise<string[]>>();

async function listModels(key: string): Promise<string[]> {
  if (!cache.has(key)) {
    cache.set(
      key,
      (async () => {
        const names: string[] = [];
        let pageToken = '';
        for (let i = 0; i < 5; i++) {
          const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200${pageToken ? `&pageToken=${pageToken}` : ''}`;
          const res = await fetch(url, { headers: { 'x-goog-api-key': key } });
          if (!res.ok) break;
          const body: any = await res.json().catch(() => ({}));
          for (const m of body.models || []) {
            const methods: string[] = m.supportedGenerationMethods || [];
            if (methods.includes('generateContent')) names.push(String(m.name).replace(/^models\//, ''));
          }
          pageToken = body.nextPageToken || '';
          if (!pageToken) break;
        }
        return names;
      })().catch(() => [])
    );
  }
  return cache.get(key)!;
}

/** Số phiên bản trong tên mô hình, vd. gemini-3.5-flash → 3.5 */
function version(name: string): number {
  const m = /gemini-(\d+(?:\.\d+)?)/.exec(name);
  return m ? Number(m[1]) : 0;
}

function rank(names: string[], preferred: string[], filter: (n: string) => boolean): string[] {
  const avail = names.filter(filter);
  const out: string[] = [];
  for (const p of preferred) if (avail.includes(p) && !out.includes(p)) out.push(p);
  // Các mô hình còn lại: bản mới trước, bản ổn định (không "preview"/"exp") trước
  const rest = avail
    .filter((n) => !out.includes(n))
    .sort((a, b) => {
      const pa = /preview|exp/.test(a) ? 1 : 0;
      const pb = /preview|exp/.test(b) ? 1 : 0;
      return version(b) - version(a) || pa - pb;
    });
  return [...out, ...rest];
}

/** Mô hình dùng để lập kịch bản (đọc chữ + ảnh, trả JSON). */
export async function pickTextModels(key: string, preferred: string[]): Promise<string[]> {
  const names = await listModels(key);
  if (names.length === 0) return preferred; // không lấy được danh sách: dùng danh sách mặc định
  const isText = (n: string) => /^gemini-/.test(n) && !/tts|image|embedding|audio|live|veo|imagen|robotics|computer-use/.test(n);
  const flash = rank(names, preferred, (n) => isText(n) && /flash|pro|hydrogen/.test(n) && !/lite/.test(n));
  const lite = rank(names, [], (n) => isText(n) && /lite/.test(n));
  return [...flash.slice(0, 3), ...lite.slice(0, 2)];
}

/** Mô hình đọc giọng (TTS). */
export async function pickTtsModels(key: string, preferred: string[]): Promise<string[]> {
  const names = await listModels(key);
  if (names.length === 0) return preferred;
  const list = rank(names, preferred, (n) => /tts/.test(n));
  return list.length ? list.slice(0, 3) : preferred;
}
