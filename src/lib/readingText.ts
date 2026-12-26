// Chuẩn bị lời dẫn để Gemini đọc đúng chính tả: thống nhất mã chữ tiếng Việt, đọc rõ chữ viết tắt,
// ngày tháng, áp dụng từ điển cách đọc của người dùng; nhận diện họ tên và những từ hay bị đọc nhầm
// để kiểm tra lại sau khi đọc.

const DICT_STORAGE = 'tuyentruyenkv3.readingDict';
const CHECK_STORAGE = 'tuyentruyenkv3.checkReading';
/** Phát trên window khi từ điển hoặc chế độ soát lỗi đổi, để các màn hình dùng chung luôn khớp nhau. */
export const READING_SETTINGS_EVENT = 'tuyentruyenkv3:reading-settings';
const notifySettings = () => window.dispatchEvent(new Event(READING_SETTINGS_EVENT));

/** Chữ viết tắt thường gặp trong tin bài của ngành, đọc thành chữ đầy đủ. */
const ABBR: Array<[string, string]> = [
  ['VKSNDTC', 'Viện kiểm sát nhân dân tối cao'],
  ['VKSTC', 'Viện kiểm sát nhân dân tối cao'],
  ['VKSND', 'Viện kiểm sát nhân dân'],
  ['VKS', 'Viện kiểm sát'],
  ['TANDTC', 'Tòa án nhân dân tối cao'],
  ['TAND', 'Tòa án nhân dân'],
  ['KSV', 'Kiểm sát viên'],
  ['KTV', 'Kiểm tra viên'],
  ['ĐTV', 'Điều tra viên'],
  ['CQĐT', 'Cơ quan điều tra'],
  ['CSĐT', 'Cảnh sát điều tra'],
  ['UBND', 'Ủy ban nhân dân'],
  ['HĐND', 'Hội đồng nhân dân'],
  ['BLTTHS', 'Bộ luật Tố tụng hình sự'],
  ['BLTTDS', 'Bộ luật Tố tụng dân sự'],
  ['BLHS', 'Bộ luật Hình sự'],
  ['BLDS', 'Bộ luật Dân sự'],
  ['THQCT', 'thực hành quyền công tố'],
  ['THADS', 'thi hành án dân sự'],
  ['THAHS', 'thi hành án hình sự'],
  ['CĐS', 'chuyển đổi số'],
  ['CNTT', 'công nghệ thông tin'],
  ['TNCS', 'Thanh niên Cộng sản'],
  ['CAND', 'Công an nhân dân'],
  ['CA', 'Công an'],
  ['Đ/c', 'Đồng chí'],
  ['đ/c', 'đồng chí'],
];
const B = '(?<![\\p{L}\\p{N}])';
const E = '(?![\\p{L}\\p{N}])';
const ABBREVIATIONS: Array<[RegExp, string]> = [
  ...ABBR.map(([a, full]): [RegExp, string] => [new RegExp(`${B}${a.replace('/', '\\/')}${E}`, 'gu'), full]),
  [/(?<![\p{L}\p{N}])TP\.\s*/gu, 'thành phố '],
  [/(?<![\p{L}\p{N}])KV\s?(\d+)/gu, 'khu vực $1'],
];

/** Từ hay bị máy đọc nhầm sang từ khác: [chữ đúng, chữ hay bị đọc thành]. */
export const CONFUSABLE: Array<[string, string]> = [
  ['kiểm sát', 'kiểm soát'],
  ['công tố', 'công tác'],
  ['bị can', 'bị cáo'],
  ['tiếp thu', 'tiếp thủ'],
];

/** Các họ phổ biến, để nhận ra họ tên người trong lời dẫn. */
const SURNAMES =
  'Nguyễn Trần Lê Phạm Hoàng Huỳnh Phan Vũ Võ Đặng Bùi Đỗ Hồ Ngô Dương Lý Cao Mai Đào Đinh Lương Trương Tạ Hà Lâm Đoàn Thái Tô Châu Lưu Kiều Quách Tăng Trịnh Triệu Thân Văn Từ Hứa Mạc La Âu Chu Khổng Nghiêm Phùng Tôn Lục Ông Giang Viên Diệp Đàm Đồng Lã Tống Thạch Khúc Vương Doãn Cù Hầu Mẫn Bạch Nông Lò Lộc';
const SURNAME_SET = new Set(SURNAMES.split(' '));

export interface DictEntry {
  written: string;
  spoken: string;
}

export function getReadingDict(): string {
  try {
    return localStorage.getItem(DICT_STORAGE) || '';
  } catch {
    return '';
  }
}

export function setReadingDict(text: string): void {
  try {
    if (text.trim()) localStorage.setItem(DICT_STORAGE, text);
    else localStorage.removeItem(DICT_STORAGE);
  } catch {
    // bỏ qua khi trình duyệt chặn lưu trữ
  }
  notifySettings();
}

export function getCheckReading(): boolean {
  try {
    return localStorage.getItem(CHECK_STORAGE) !== '0';
  } catch {
    return true;
  }
}

export function setCheckReading(on: boolean): void {
  try {
    localStorage.setItem(CHECK_STORAGE, on ? '1' : '0');
  } catch {
    // bỏ qua
  }
  notifySettings();
}

/** Mỗi dòng "chữ viết = cách đọc" (hoặc dùng → hay :). */
export function parseDict(text: string): DictEntry[] {
  return text
    .split(/\r?\n/)
    .map((line) => /^(.+?)\s*(?:=|→|->|:)\s*(.+)$/.exec(line.trim()))
    .filter((m): m is RegExpExecArray => Boolean(m))
    .map((m) => ({ written: m[1].trim().normalize('NFC'), spoken: m[2].trim().normalize('NFC') }))
    .filter((e) => e.written && e.spoken);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Đưa chữ về dạng chuẩn để Gemini đọc ổn định. */
export function prepareForSpeech(text: string): string {
  let t = text
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/[\u00A0\u2007\u202F]/g, ' ');
  // Từ điển của người dùng làm trước, để người dùng chỉnh được cả chữ viết tắt
  for (const e of parseDict(getReadingDict())) {
    t = t.replace(new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(e.written)}(?=$|[^\\p{L}\\p{N}])`, 'gu'), `$1${e.spoken}`);
  }
  for (const [re, full] of ABBREVIATIONS) t = t.replace(re, full);
  // Ngày tháng: 15/12/2026 → 15 tháng 12 năm 2026
  t = t.replace(/\b(ngày\s+)?(\d{1,2})\/(\d{1,2})\/(\d{4})\b/gi, (_m, d, a, b, y) => `${d || 'ngày '}${+a} tháng ${+b} năm ${y}`);
  t = t.replace(/\b(tháng\s+)?(\d{1,2})\/(\d{4})\b/gi, (_m, d, a, y) => `${d || 'tháng '}${+a} năm ${y}`);
  return t.replace(/[ \t]{2,}/g, ' ').trim();
}

/** Họ tên người có trong lời dẫn (bắt đầu bằng một họ phổ biến, 2–4 chữ viết hoa). */
export function findPersonNames(text: string): string[] {
  const words = text.normalize('NFC').split(/\s+/);
  const out = new Set<string>();
  const isCap = (w: string) => /^\p{Lu}\p{Ll}*$/u.test(w);
  for (let i = 0; i < words.length; i++) {
    const first = words[i].replace(/^[("“]+/, '');
    if (!SURNAME_SET.has(first)) continue;
    const name = [first];
    for (let j = i + 1; j < words.length && name.length < 4; j++) {
      const w = words[j].replace(/[),.;:!?"”…]+$/, '');
      if (!isCap(w)) break;
      name.push(w);
      if (w !== words[j]) break; // hết câu hoặc có dấu ngắt
    }
    if (name.length >= 2 && !/^(Viện|Tòa|Ủy|Hội|Bộ|Cơ)$/.test(name[1])) {
      out.add(name.join(' '));
      i += name.length - 1;
    }
  }
  return [...out];
}

/**
 * Lời dặn cách đọc gửi kèm (không bị đọc thành tiếng). Luôn giữ nguyên một câu cho mọi lần đọc,
 * vì đổi lời dặn theo từng bài làm chất giọng, nhịp đọc giữa các lần khác nhau.
 */
export function pronunciationNote(): string {
  return (
    'Read the Vietnamese text exactly as written, word by word, with the correct tone of every syllable; ' +
    'never replace a word with a similar-sounding or more common word (e.g. "kiểm sát" is never "kiểm soát", "tiếp thu" is never "tiếp thủ"); ' +
    'pronounce names of people, places and agencies (e.g. Công an tỉnh Quảng Trị) clearly and exactly as spelled'
  );
}

const norm = (s: string) =>
  s
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const count = (hay: string, needle: string) => {
  if (!needle) return 0;
  let n = 0;
  let i = hay.indexOf(needle);
  while (i >= 0) {
    n++;
    i = hay.indexOf(needle, i + needle.length);
  }
  return n;
};

/** Bỏ các tiếng chỉ số (viết bằng chữ số hay bằng chữ), vì bản nghe lại có thể ghi số theo cách khác. */
const NUMBER_WORDS = new Set(
  'không một hai ba bốn năm sáu bảy tám chín mười mươi mốt tư lăm nhăm linh lẻ trăm nghìn ngàn triệu tỷ tỉ phần trăm'.split(' ')
);
/** Khóa so sánh của một tiếng: bỏ khác biệt vị trí đặt dấu (hoà / hòa), giữ đúng thanh điệu. */
function syllableKey(w: string): string {
  const d = w.normalize('NFD');
  const tone = (/[\u0300\u0301\u0303\u0309\u0323]/.exec(d) || [''])[0];
  return d.replace(/[\u0300\u0301\u0303\u0309\u0323]/g, '').normalize('NFC') + (tone ? `#${tone.charCodeAt(0)}` : '');
}
const syllables = (s: string) =>
  norm(s)
    .split(' ')
    .filter((w) => w && !/\d/.test(w) && !NUMBER_WORDS.has(w))
    .map((w) => ({ w, k: syllableKey(w) }));

/** Các cụm tiếng trong lời dẫn không có trong bản nghe lại (so khớp theo thứ tự). */
function missingRuns(target: Array<{ w: string; k: string }>, heard: Array<{ w: string; k: string }>): string[] {
  const n = target.length;
  const m = heard.length;
  const dp: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = target[i].k === heard[j].k ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const runs: string[] = [];
  let cur: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n) {
    if (j < m && target[i].k === heard[j].k) {
      if (cur.length) runs.push(cur.join(' '));
      cur = [];
      i++;
      j++;
    } else if (j < m && dp[i][j + 1] >= dp[i + 1][j]) j++;
    else {
      cur.push(target[i].w);
      i++;
    }
  }
  if (cur.length) runs.push(cur.join(' '));
  return runs;
}

/** So bản nghe lại với lời dẫn, trả các chỗ nghi đọc sai: từ hay nhầm, họ tên và mọi tiếng bị đọc khác. */
export function readingIssues(texts: string[], heard: string): string[] {
  const target = norm(texts.join(' '));
  const got = ` ${norm(heard)} `;
  const issues: string[] = [];
  for (const [right, wrong] of CONFUSABLE) {
    const want = count(` ${target} `, ` ${right} `);
    if (!want) continue;
    const wrongHeard = count(got, ` ${wrong} `) - count(` ${target} `, ` ${wrong} `);
    if (wrongHeard > 0) issues.push(`"${right}" bị đọc thành "${wrong}"`);
  }
  for (const run of missingRuns(syllables(texts.join(' ')), syllables(heard))) {
    if (!issues.some((x) => x.includes(run))) issues.push(`"${run}"`);
  }
  return issues;
}
