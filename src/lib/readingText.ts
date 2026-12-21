// Chuẩn bị lời dẫn để Gemini đọc đúng chính tả: thống nhất mã chữ tiếng Việt, đọc rõ chữ viết tắt,
// ngày tháng, áp dụng từ điển cách đọc của người dùng; nhận diện họ tên và những từ hay bị đọc nhầm
// để kiểm tra lại sau khi đọc.

const DICT_STORAGE = 'tuyentruyenkv3.readingDict';
const CHECK_STORAGE = 'tuyentruyenkv3.checkReading';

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

/** Gợi ý cách đọc gửi kèm (không bị đọc thành tiếng) cho mô hình có ô phong cách đọc riêng. */
export function pronunciationNote(texts: string[]): string {
  const all = texts.join(' ');
  const names = findPersonNames(all);
  const words = CONFUSABLE.filter(([right]) => all.toLowerCase().includes(right)).map(
    ([right, wrong]) => `"${right}" (never "${wrong}")`
  );
  let note =
    'Read the Vietnamese text exactly as written, word for word, with correct tones; never replace a word with a similar-sounding or more common word';
  if (words.length) note += `; keep these words with exactly their written tones: ${words.join(', ')}`;
  if (names.length) note += `; pronounce these personal names syllable by syllable exactly as spelled: ${names.join(', ')}`;
  return note;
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

/** So bản nghe lại với lời dẫn, trả các chỗ nghi đọc sai (từ hay nhầm, họ tên). */
export function readingIssues(texts: string[], heard: string): string[] {
  const target = norm(texts.join(' '));
  const got = ` ${norm(heard)} `;
  const issues: string[] = [];
  for (const [right, wrong] of CONFUSABLE) {
    const want = count(` ${target} `, ` ${right} `);
    if (!want) continue;
    const wrongHeard = count(got, ` ${wrong} `) - count(` ${target} `, ` ${wrong} `);
    if (wrongHeard > 0 || count(got, ` ${right} `) < want) issues.push(`"${right}" bị đọc thành "${wrong}"`);
  }
  for (const name of findPersonNames(texts.join(' '))) {
    if (!got.includes(` ${norm(name)} `)) issues.push(`họ tên "${name}"`);
  }
  return issues;
}
