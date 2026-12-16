// 11 giọng "tương tự" các giọng tin tức miền Bắc của Vbee, tạo bằng Gemini TTS (dùng khóa Gemini sẵn có).
// Mỗi giọng = 1 giọng dựng sẵn của Gemini có âm sắc gần nhất + mô tả phong cách đọc,
// lấy từ phân tích file mẫu (cao độ trung bình, độ lên xuống, tốc độ, tỉ lệ ngắt nghỉ).
// Đây là giọng gần giống, không phải bản sao giọng gốc.

export interface SimilarVoice {
  id: `mau:${string}`;
  slug: string;
  /** Tên giọng mẫu gốc */
  name: string;
  gender: 'nam' | 'nữ';
  /** Giọng dựng sẵn của Gemini */
  geminiVoice: string;
  /** Giọng dự phòng nếu mô hình không có geminiVoice */
  fallbackVoice: 'Charon' | 'Kore';
  /** Đặc điểm ngắn hiển thị trên giao diện */
  desc: string;
  /** Mô tả phong cách đọc gửi cho Gemini */
  style: string;
}

const BASE =
  'Phát thanh viên đọc bản tin truyền hình, giọng Hà Nội (miền Bắc) chuẩn, phát âm rõ từng tiếng, đúng dấu thanh tiếng Việt, ngắt nghỉ theo dấu câu.';

export const SIMILAR_VOICES: SimilarVoice[] = [
  {
    id: 'mau:bien-tap-vien-le-van',
    slug: 'bien-tap-vien-le-van',
    name: 'Biên tập viên Lê Vân',
    gender: 'nữ',
    geminiVoice: 'Kore',
    fallbackVoice: 'Kore',
    desc: 'Nữ, trang trọng, chậm rãi, ngắt nghỉ rõ',
    style: `${BASE} Nữ biên tập viên thời sự, giọng trong, chắc, trang trọng; nhịp đọc chậm rãi khoảng 120 từ mỗi phút, nghỉ dứt khoát sau mỗi ý.`,
  },
  {
    id: 'mau:btv-minh-yen',
    slug: 'btv-minh-yen',
    name: 'BTV Minh Yến',
    gender: 'nữ',
    geminiVoice: 'Erinome',
    fallbackVoice: 'Kore',
    desc: 'Nữ, trong trẻo, ngữ điệu lên xuống rõ',
    style: `${BASE} Nữ biên tập viên, giọng trong trẻo, ngữ điệu lên xuống rõ ràng, nhấn vào từ khóa; nhịp khoan thai khoảng 125 từ mỗi phút, nghỉ hơi giữa các câu.`,
  },
  {
    id: 'mau:dieu-huong',
    slug: 'dieu-huong',
    name: 'Diệu Hương',
    gender: 'nữ',
    geminiVoice: 'Despina',
    fallbackVoice: 'Kore',
    desc: 'Nữ, mượt, đều, đọc liền mạch',
    style: `${BASE} Giọng nữ mềm mại, mượt mà, đều giọng, đọc liền mạch ít ngắt quãng; tốc độ khoảng 140 từ mỗi phút.`,
  },
  {
    id: 'mau:tin-daily-nu',
    slug: 'tin-daily-nu',
    name: 'Tin Daily Nữ',
    gender: 'nữ',
    geminiVoice: 'Autonoe',
    fallbackVoice: 'Kore',
    desc: 'Nữ, tươi sáng, trẻ trung, nhịp vừa',
    style: `${BASE} Giọng nữ trẻ, tươi sáng, gần gũi như bản tin hằng ngày trên mạng xã hội; tốc độ khoảng 140 từ mỗi phút.`,
  },
  {
    id: 'mau:bo-un-tin-tuc',
    slug: 'bo-un-tin-tuc',
    name: 'Bố Ủn Tin Tức',
    gender: 'nữ',
    geminiVoice: 'Laomedeia',
    fallbackVoice: 'Kore',
    desc: 'Giọng cao, nhanh, sôi nổi, liền mạch',
    style: `${BASE} Giọng cao, sôi nổi, hào hứng, đọc nhanh và liền mạch khoảng 150 từ mỗi phút, rất ít ngắt quãng.`,
  },
  {
    id: 'mau:nam-dua-tin-hot',
    slug: 'nam-dua-tin-hot',
    name: 'Nam Đưa Tin Hot',
    gender: 'nữ',
    geminiVoice: 'Pulcherrima',
    fallbackVoice: 'Kore',
    desc: 'Giọng cao, dồn dập kiểu tin nóng',
    style: `${BASE} Giọng cao, mạnh, dồn dập kiểu đưa tin nóng, nhấn mạnh từ khóa; tốc độ khoảng 140 từ mỗi phút, nghỉ ngắn.`,
  },
  {
    id: 'mau:khanh-doc-tin',
    slug: 'khanh-doc-tin',
    name: 'Khánh Đọc Tin',
    gender: 'nữ',
    geminiVoice: 'Gacrux',
    fallbackVoice: 'Kore',
    desc: 'Trầm ấm, điềm đạm, đọc chậm',
    style: `${BASE} Giọng trầm ấm, điềm đạm, chín chắn; đọc chậm khoảng 110 từ mỗi phút, nghỉ dài sau mỗi câu.`,
  },
  {
    id: 'mau:tuan-anh-news',
    slug: 'tuan-anh-news',
    name: 'Tuấn Anh News',
    gender: 'nam',
    geminiVoice: 'Iapetus',
    fallbackVoice: 'Charon',
    desc: 'Nam trung, rõ ràng, có nhấn nhá',
    style: `${BASE} Giọng nam trung, rõ ràng, tự tin, có nhấn nhá lên xuống tự nhiên; tốc độ khoảng 135 từ mỗi phút.`,
  },
  {
    id: 'mau:tuan-ha-noi',
    slug: 'tuan-ha-noi',
    name: 'Tuân Hà Nội',
    gender: 'nam',
    geminiVoice: 'Rasalgethi',
    fallbackVoice: 'Charon',
    desc: 'Nam, giọng Hà Nội, mạch lạc',
    style: `${BASE} Giọng nam Hà Nội chuẩn, ấm, mạch lạc, mang tính thông tin; tốc độ khoảng 130 từ mỗi phút.`,
  },
  {
    id: 'mau:nguyen-anh-ttcudv',
    slug: 'nguyen-anh-ttcudv',
    name: 'Nguyễn Anh TTCUDV',
    gender: 'nam',
    geminiVoice: 'Schedar',
    fallbackVoice: 'Charon',
    desc: 'Nam trầm, đều đều, nghiêm trang',
    style: `${BASE} Giọng nam trầm, đều đều, nghiêm trang, ít lên xuống như đọc thông cáo chính thức; tốc độ khoảng 130 từ mỗi phút.`,
  },
  {
    id: 'mau:mr-cu',
    slug: 'mr-cu',
    name: 'Mr CU',
    gender: 'nam',
    geminiVoice: 'Fenrir',
    fallbackVoice: 'Charon',
    desc: 'Nam trầm, nhanh, nhấn nhá mạnh',
    style: `${BASE} Giọng nam trầm, khỏe, đọc nhanh khoảng 155 từ mỗi phút, nhấn nhá mạnh và biểu cảm.`,
  },
];

export function findSimilarVoice(id: unknown): SimilarVoice | undefined {
  return typeof id === 'string' ? SIMILAR_VOICES.find((v) => v.id === id) : undefined;
}

// Chỉ đạo giọng ngắn gọn cho Gemini 3.8 (ô speech_metadata.style). Tài liệu khuyên viết ngắn:
// mô tả dài làm giọng bị trôi. Yêu cầu đọc nhanh sẵn vì Gemini đọc tiếng Việt khá chậm;
// mức tốc độ chính xác do phần mềm chỉnh sau (voiceDsp.ts).
const ANCHOR = 'professional Vietnamese TV news anchor, standard Hanoi accent, speaking fast, rapid fluent delivery';
const DELIVERY: Record<string, string> = {
  Charon: 'authoritative, fluent',
  Fenrir: 'deep, dignified, confident',
  Orus: 'warm, engaging, fluent',
  Kore: 'clear, poised, confident',
  'mau:bien-tap-vien-le-van': 'formal, clear, poised',
  'mau:btv-minh-yen': 'bright, expressive intonation, fluent',
  'mau:dieu-huong': 'soft, smooth, flowing',
  'mau:tin-daily-nu': 'fresh, youthful, friendly',
  'mau:bo-un-tin-tuc': 'lively, energetic',
  'mau:nam-dua-tin-hot': 'urgent breaking news, energetic',
  'mau:khanh-doc-tin': 'warm, calm, mature',
  'mau:tuan-anh-news': 'confident, natural intonation, fluent',
  'mau:tuan-ha-noi': 'warm, informative, fluent',
  'mau:nguyen-anh-ttcudv': 'deep, even, solemn, official',
  'mau:mr-cu': 'deep, strong, emphatic',
};

export function voiceDelivery(id: string): string {
  return `${ANCHOR}, ${DELIVERY[id] || DELIVERY.Charon}`;
}
