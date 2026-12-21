// Xuất video ngay trên trình duyệt (khi không có máy chủ FFmpeg).
// Vẽ từng khung hình bằng chính bộ dựng của màn hình kiểm duyệt, hòa giọng đọc + nhạc nền bằng Web Audio,
// ghi lại bằng MediaRecorder (MP4 H.264 nếu trình duyệt hỗ trợ, nếu không thì WebM).
// Thời gian xuất bằng đúng thời lượng video; cần giữ tab đang mở trong lúc xuất.

import type { BroadcastProject, RenderedVideoResult, UploadedPhoto } from '../types/broadcast';
import { renderBroadcastFrame, type LoadedMediaCache } from './broadcastRenderer';
import { localBgmUrl } from './serverless';
import { loadVisual, type VisualElement } from './mediaLoader';

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function pickMimeType(): { mime: string; ext: 'mp4' | 'webm' } {
  const candidates: Array<[string, 'mp4' | 'webm']> = [
    ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'mp4'],
    ['video/mp4;codecs=avc1.4d0028,mp4a.40.2', 'mp4'],
    ['video/mp4;codecs=avc1,mp4a.40.2', 'mp4'],
    ['video/mp4', 'mp4'],
    ['video/webm;codecs=vp9,opus', 'webm'],
    ['video/webm;codecs=vp8,opus', 'webm'],
    ['video/webm', 'webm'],
  ];
  for (const [mime, ext] of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) return { mime, ext };
  }
  throw new Error('Trình duyệt này không hỗ trợ ghi video. Vui lòng dùng Google Chrome hoặc Microsoft Edge bản mới.');
}

/** Thu nhỏ ảnh về vừa khung (dư 10% cho hiệu ứng phóng to) và giải mã sẵn thành ImageBitmap. */
async function prescaleImage(img: HTMLImageElement, W: number, H: number): Promise<VisualElement> {
  try {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const scale = Math.min(1, Math.max((W * 1.1) / w, (H * 1.1) / h));
    return await createImageBitmap(img, {
      resizeWidth: Math.max(1, Math.round(w * scale)),
      resizeHeight: Math.max(1, Math.round(h * scale)),
      resizeQuality: 'high',
    });
  } catch {
    return img;
  }
}

async function decode(ctx: AudioContext, url: string): Promise<AudioBuffer | null> {
  try {
    const buf = await (await fetch(url)).arrayBuffer();
    return await ctx.decodeAudioData(buf);
  } catch {
    return null;
  }
}

export async function renderVideoInBrowser(
  project: BroadcastProject,
  photos: UploadedPhoto[],
  onProgress: (msg: string) => void
): Promise<RenderedVideoResult> {
  const { mime, ext } = pickMimeType();
  const W = 1920;
  const H = 1080;
  const total = project.scenes.reduce((s, sc) => s + sc.durationSec, 0);
  if (total <= 0) throw new Error('Chưa có phân cảnh để xuất video.');

  onProgress('Đang nạp hình ảnh và âm thanh...');
  await document.fonts.ready;
  const media: LoadedMediaCache = {
    logoImg: project.logoUrl ? await loadImage(project.logoUrl) : null,
    photos: new Map(),
  };
  for (const p of photos) {
    const el = await loadVisual(p);
    if (!el) continue;
    if (el instanceof HTMLImageElement) {
      // Thu ảnh về đúng cỡ khung hình và giải mã sẵn, để mỗi khung vẽ nhẹ, không khựng khi chuyển cảnh
      media.photos.set(p.id, await prescaleImage(el, W, H));
    } else {
      media.photos.set(p.id, el);
    }
  }
  media.playing = true; // đoạn video chạy theo thời gian thực trong lúc ghi
  media.keepAlive = new Set();

  // Mốc bắt đầu của từng phân cảnh có video: khởi động video trước ~0,8 giây cho mượt
  const videoStarts: Array<{ at: number; v: HTMLVideoElement }> = [];
  {
    let acc = 0;
    for (const sc of project.scenes) {
      const el = media.photos.get(sc.photoId);
      if (el instanceof HTMLVideoElement) videoStarts.push({ at: acc, v: el });
      acc += sc.durationSec;
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('Không khởi tạo được khung vẽ video.');
  renderBroadcastFrame(g, W, H, project, media, 0);

  const actx = new AudioContext({ sampleRate: 48000 });
  const dest = actx.createMediaStreamDestination();
  const voiceGain = actx.createGain();
  voiceGain.gain.value = 1;
  voiceGain.connect(dest);

  // Lên lịch giọng đọc theo mốc từng phân cảnh (bắt đầu sau 0,2 giây như bản dựng máy chủ)
  const voices: Array<{ buf: AudioBuffer; at: number; maxDur: number }> = [];
  let cursor = 0;
  for (const sc of project.scenes) {
    if (sc.audioUrl) {
      const buf = await decode(actx, sc.audioUrl);
      if (buf) voices.push({ buf, at: cursor + 0.2, maxDur: Math.max(0, sc.durationSec - 0.1) });
    }
    cursor += sc.durationSec;
  }
  const bgmBuf = project.bgmEnabled ? await decode(actx, localBgmUrl(total + 1)) : null;

  // Chỉ ghi khung hình khi đã vẽ xong (requestFrame) để nhịp hình đều
  const videoTrack = canvas.captureStream(0).getVideoTracks()[0] as MediaStreamTrack & { requestFrame?: () => void };
  const stream = new MediaStream([videoTrack, ...dest.stream.getAudioTracks()]);
  const recorder = new MediaRecorder(stream, {
    mimeType: mime,
    videoBitsPerSecond: 10_000_000,
    audioBitsPerSecond: 192_000,
  });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });

  if (actx.state === 'suspended') await actx.resume();
  recorder.start(1000);
  const t0 = actx.currentTime + 0.15;

  for (const v of voices) {
    const src = actx.createBufferSource();
    src.buffer = v.buf;
    src.connect(voiceGain);
    src.start(t0 + v.at, 0, Math.min(v.buf.duration, v.maxDur));
  }
  if (bgmBuf) {
    const bgmGain = actx.createGain();
    bgmGain.gain.value = Math.min(0.4, project.bgmVolume);
    bgmGain.connect(dest);
    const src = actx.createBufferSource();
    src.buffer = bgmBuf;
    src.connect(bgmGain);
    src.start(t0, 0, total);
  }

  await new Promise<void>((resolve) => {
    let lastPct = -1;
    let finished = false;
    // Nhịp 30 khung/giây do một Worker phát, không bị trình duyệt làm chậm như setTimeout
    const workerUrl = URL.createObjectURL(
      new Blob(['let id=setInterval(()=>postMessage(0),1000/30);onmessage=()=>clearInterval(id);'], {
        type: 'text/javascript',
      })
    );
    const ticker = new Worker(workerUrl);
    const draw = () => {
      if (finished) return;
      const t = actx.currentTime - t0;
      const tc = Math.max(0, Math.min(total, t));
      // Khởi động trước đoạn video của cảnh sắp tới
      for (const vs of videoStarts) {
        if (tc >= vs.at - 0.8 && tc < vs.at && media.keepAlive && !media.keepAlive.has(vs.v)) {
          media.keepAlive.add(vs.v);
          vs.v.currentTime = Number(vs.v.dataset.trimStart) || 0;
          vs.v.play().catch(() => undefined);
        }
        if (tc >= vs.at && media.keepAlive) media.keepAlive.delete(vs.v);
      }
      renderBroadcastFrame(g, W, H, project, media, tc);
      videoTrack.requestFrame?.();
      const pct = Math.floor((Math.max(0, t) / total) * 100);
      if (pct !== lastPct && pct >= 0) {
        lastPct = pct;
        onProgress(`Đang ghi video trên trình duyệt: ${Math.min(100, pct)}% (giữ nguyên tab này đến khi xong)`);
      }
      if (t >= total + 0.3) {
        finished = true;
        ticker.postMessage(0);
        ticker.terminate();
        URL.revokeObjectURL(workerUrl);
        resolve();
      }
    };
    ticker.onmessage = draw;
    draw();
  });

  recorder.stop();
  await stopped;
  for (const el of media.photos.values()) {
    if (el instanceof HTMLVideoElement) el.pause();
  }
  videoTrack.stop();
  await actx.close();

  const blob = new Blob(chunks, { type: mime.split(';')[0] });
  return {
    videoUrl: URL.createObjectURL(blob),
    filename: `Bản tin VKSND KV3.${ext}`,
    durationSec: total,
    fileSizeBytes: blob.size,
    resolution: '1920x1080',
  };
}
