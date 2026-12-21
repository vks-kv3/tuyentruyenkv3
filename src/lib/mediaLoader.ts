// Tư liệu hình ảnh của bản tin có thể là ảnh hoặc đoạn video ngắn.
// Video được tắt tiếng (bản tin dùng giọng đọc và nhạc nền), phát lặp lại nếu ngắn hơn phân cảnh.

import type { UploadedPhoto } from '../types/broadcast';

export type VisualElement = HTMLImageElement | HTMLVideoElement | ImageBitmap;

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|ogv|mkv|avi|3gp)$/i;

export function isVideoAsset(p: Pick<UploadedPhoto, 'kind' | 'filename'> | undefined | null): boolean {
  if (!p) return false;
  return p.kind === 'video' || (!p.kind && VIDEO_EXT.test(p.filename || ''));
}

export function isVideoFile(f: File): boolean {
  return f.type.startsWith('video/') || VIDEO_EXT.test(f.name);
}

/** Độ dài phần video được dùng (sau khi cắt), giây; 0 nếu chưa biết. */
export function clipLength(p: Pick<UploadedPhoto, 'durationSec' | 'trimStart' | 'trimEnd'>): number {
  const dur = p.durationSec || 0;
  const start = Math.max(0, p.trimStart || 0);
  const end = p.trimEnd && p.trimEnd > start ? Math.min(p.trimEnd, dur || p.trimEnd) : dur;
  return Math.max(0, end - start);
}

/** Ghi điểm cắt vào phần tử video để bộ dựng hình đọc. */
export function applyTrim(v: HTMLVideoElement, p: Pick<UploadedPhoto, 'trimStart' | 'trimEnd'>): void {
  v.dataset.trimStart = String(Math.max(0, p.trimStart || 0));
  v.dataset.trimEnd = p.trimEnd ? String(p.trimEnd) : '';
}

/** Kích thước thật của ảnh/video (0 nếu chưa sẵn sàng). */
export function visualSize(el: VisualElement): { w: number; h: number } {
  if (typeof ImageBitmap !== 'undefined' && el instanceof ImageBitmap) {
    return { w: el.width, h: el.height };
  }
  if (el instanceof HTMLVideoElement) {
    return el.readyState >= 2 ? { w: el.videoWidth, h: el.videoHeight } : { w: 0, h: 0 };
  }
  return { w: el.naturalWidth, h: el.naturalHeight };
}

export function createVideoElement(url: string): HTMLVideoElement {
  const v = document.createElement('video');
  v.crossOrigin = 'anonymous';
  v.muted = true;
  v.defaultMuted = true;
  v.playsInline = true;
  v.loop = true;
  v.preload = 'auto';
  v.src = url;
  return v;
}

/** Nạp ảnh hoặc video; trả về phần tử đã sẵn sàng vẽ (null nếu lỗi). */
export function loadVisual(p: UploadedPhoto, timeoutMs = 20000): Promise<VisualElement | null> {
  return new Promise((resolve) => {
    if (isVideoAsset(p)) {
      const v = createVideoElement(p.url);
      applyTrim(v, p);
      const done = (ok: boolean) => {
        clearTimeout(timer);
        resolve(ok ? v : null);
      };
      const timer = setTimeout(() => done(v.readyState >= 2), timeoutMs);
      v.addEventListener('loadeddata', () => done(true), { once: true });
      v.addEventListener('error', () => done(false), { once: true });
      v.load();
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = p.url;
  });
}

/** Lấy thời lượng video (giây) từ tệp; 0 nếu không đọc được. */
export function readVideoDuration(url: string): Promise<number> {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    const t = setTimeout(() => resolve(0), 10000);
    v.onloadedmetadata = () => {
      clearTimeout(t);
      resolve(Number.isFinite(v.duration) ? v.duration : 0);
    };
    v.onerror = () => {
      clearTimeout(t);
      resolve(0);
    };
    v.src = url;
  });
}

/** Chụp một khung hình của video thành JPEG base64 (để AI xem nội dung). */
export async function videoFrameJpegBase64(url: string, maxW = 768, atSec?: number): Promise<string | null> {
  const v = createVideoElement(url);
  v.loop = false;
  try {
    await new Promise<void>((res, rej) => {
      v.addEventListener('loadeddata', () => res(), { once: true });
      v.addEventListener('error', () => rej(new Error('video')), { once: true });
      v.load();
    });
    const at = atSec ?? Math.min(1, (v.duration || 2) / 2);
    await new Promise<void>((res) => {
      v.addEventListener('seeked', () => res(), { once: true });
      v.currentTime = at;
      setTimeout(res, 3000);
    });
    const scale = Math.min(1, maxW / (v.videoWidth || maxW));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round((v.videoWidth || maxW) * scale));
    c.height = Math.max(1, Math.round((v.videoHeight || maxW * 0.5625) * scale));
    c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.72).split(',')[1] || null;
  } catch {
    return null;
  } finally {
    v.removeAttribute('src');
    v.load();
  }
}
