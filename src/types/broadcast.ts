export type MotionEffect = 'zoom-in' | 'zoom-out' | 'pan-left' | 'pan-right';
export type TransitionEffect = 'fade' | 'dissolve' | 'slide-left';
export type GeminiVoice = 'Charon' | 'Fenrir' | 'Orus' | 'Kore';
export type VoiceOption = GeminiVoice | `vbee:${string}` | `mau:${string}`;
export type ExportResolution = '1080p' | '4k';
export type LowerThirdStyle = 'diagonal-classic' | 'modern-chevron' | 'minimal-editorial';

export interface UploadedPhoto {
  id: string;
  filename: string;
  url: string;
  /** Ảnh (mặc định) hoặc đoạn video ngắn */
  kind?: 'image' | 'video';
  /** Thời lượng đoạn video (giây) */
  durationSec?: number;
  /** Cắt video: dùng từ giây trimStart đến giây trimEnd (để trống = từ đầu / đến hết) */
  trimStart?: number;
  trimEnd?: number;
  width?: number;
  height?: number;
}

export interface VerifiedPerson {
  name: string;
  title: string;
}

export interface DocumentFacts {
  mainTitle: string;
  eventTime: string;
  location: string;
  attendees: string[];
  keyEvents: string[];
  outcomes: string[];
  significance: string;
  verifiedPersons: VerifiedPerson[];
}

export interface StoryboardScene {
  id: string;
  sceneIndex: number;
  title: string;
  photoId: string;
  durationSec: number;
  narration: string;
  motionEffect: MotionEffect;
  transition: TransitionEffect;
  personTag: {
    name: string;
    title: string;
    show: boolean;
  };
  audioUrl?: string;
  audioDurationSec?: number;
  /** Giọng đã dùng để tạo âm thanh của cảnh này */
  audioVoice?: VoiceOption;
  isClosingScene?: boolean;
}

export interface BroadcastProject {
  unitName: string;
  closingSubtitle: string;
  tickerText: string;
  tickerSpeed: number;
  tickerFontSize: number;
  openingTallSeconds: number;
  lowerThirdStyle: LowerThirdStyle;
  logoUrl: string | null;
  voiceName: VoiceOption;
  /** Tốc độ đọc, tính bằng tiếng (âm tiết) mỗi phút */
  voiceSpeed: number;
  bgmVolume: number;
  bgmEnabled: boolean;
  resolution: ExportResolution;
  facts: DocumentFacts | null;
  scenes: StoryboardScene[];
}

export interface RenderedVideoResult {
  videoUrl: string;
  filename: string;
  durationSec: number;
  fileSizeBytes: number;
  resolution: string;
}
