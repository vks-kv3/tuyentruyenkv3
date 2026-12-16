// Danh sách giọng đọc tin tức miền Bắc của Vbee (dùng chung cho giao diện và máy chủ).
// File nghe thử nằm trong public/voices/<slug>.m4a.
// Mã giọng (voiceCode) được máy chủ tự tra theo tên trên tài khoản Vbee;
// có thể ghi đè bằng biến môi trường VBEE_VOICE_CODES (JSON: {"<slug>": "<voiceCode>"}).

export interface VbeeVoice {
  /** Giá trị lưu trong project.voiceName, dạng "vbee:<slug>" */
  id: `vbee:${string}`;
  slug: string;
  /** Tên giọng đúng như hiển thị trên Vbee */
  name: string;
}

const RAW: Array<[string, string]> = [
  ['bien-tap-vien-le-van', 'Biên tập viên Lê Vân'],
  ['btv-minh-yen', 'BTV Minh Yến'],
  ['dieu-huong', 'Diệu Hương'],
  ['tin-daily-nu', 'Tin Daily Nữ'],
  ['bo-un-tin-tuc', 'Bố Ủn Tin Tức'],
  ['nam-dua-tin-hot', 'Nam Đưa Tin Hot'],
  ['tuan-anh-news', 'Tuấn Anh News'],
  ['tuan-ha-noi', 'Tuân Hà Nội'],
  ['nguyen-anh-ttcudv', 'Nguyễn Anh TTCUDV'],
  ['khanh-doc-tin', 'Khánh Đọc Tin'],
  ['mr-cu', 'Mr CU'],
];

export const VBEE_VOICES: VbeeVoice[] = RAW.map(([slug, name]) => ({
  id: `vbee:${slug}`,
  slug,
  name,
}));

export function isVbeeVoiceId(v: unknown): v is `vbee:${string}` {
  return typeof v === 'string' && VBEE_VOICES.some((x) => x.id === v);
}

export function findVbeeVoice(id: string): VbeeVoice | undefined {
  return VBEE_VOICES.find((x) => x.id === id);
}
