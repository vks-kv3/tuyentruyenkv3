import { hasServer, localUpload } from '../lib/serverless';
import { clipLength, isVideoAsset, isVideoFile } from '../lib/mediaLoader';
import React, { useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  FileText,
  Image as ImageIcon,
  Loader2,
  Shield,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { UploadedPhoto } from '../types/broadcast';

interface AssetsUploadPanelProps {
  docText: string;
  docFilename: string;
  photos: UploadedPhoto[];
  logoUrl: string | null;
  isAnalyzing: boolean;
  onDocTextChange: (text: string, filename?: string) => void;
  onAssetsUploaded: (payload: {
    docText?: string;
    docFilename?: string;
    photos?: UploadedPhoto[];
    logoUrl?: string;
  }) => void;
  onRemovePhoto: (id: string) => void;
  onMovePhoto: (index: number, direction: -1 | 1) => void;
  onUpdatePhoto: (id: string, patch: Partial<UploadedPhoto>) => void;
  onAnalyzeStoryboard: () => void;
  onError: (msg: string) => void;
}

export const AssetsUploadPanel: React.FC<AssetsUploadPanelProps> = ({
  docText,
  docFilename,
  photos,
  logoUrl,
  isAnalyzing,
  onDocTextChange,
  onAssetsUploaded,
  onRemovePhoto,
  onMovePhoto,
  onUpdatePhoto,
  onAnalyzeStoryboard,
  onError,
}) => {
  const [uploadingField, setUploadingField] = useState<string | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const photosInputRef = useRef<HTMLInputElement | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  const uploadFormField = async (fieldName: string, fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    // Sao chép ngay: ô chọn tệp được xóa (value = '') ngay sau khi gọi hàm này
    const files = Array.from(fileList);
    setUploadingField(fieldName);
    try {
      // Đoạn video luôn xử lý ngay trên trình duyệt
      if (!(await hasServer()) || files.some((f) => isVideoFile(f))) {
        // Không có máy chủ: đọc tệp ngay trên trình duyệt
        onAssetsUploaded(await localUpload(fieldName, files));
        return;
      }
      const formData = new FormData();
      for (const f of files) {
        formData.append(fieldName, f);
      }

      const res = await fetch('/api/upload-assets', {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Tải tệp lên thất bại.');
      }

      onAssetsUploaded({
        docText: data.docText,
        docFilename: data.docFilename,
        photos: data.photos && data.photos.length > 0 ? data.photos : undefined,
        logoUrl: data.logoUrl,
      });
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : 'Lỗi tải tệp lên.');
    } finally {
      setUploadingField(null);
    }
  };

  const canAnalyze = docText.trim().length >= 20 && photos.length > 0 && !isAnalyzing;

  return (
    <div className="space-y-6">
      {/* Header & Action */}
      <div className="flex flex-col @lg:flex-row @lg:items-center justify-between gap-4 pb-4 border-b border-slate-800">
        <div>
          <h2 className="text-lg font-display font-semibold text-white">
            01. Tiếp nhận tư liệu sản xuất bản tin
          </h2>
          <p className="text-sm text-slate-400 mt-0.5">
            Tải lên file Word chính thức, hình ảnh thực tế của đơn vị và logo ngành Kiểm sát nhân dân.
          </p>
        </div>
        <button
          type="button"
          onClick={onAnalyzeStoryboard}
          disabled={!canAnalyze}
          className="flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-500 disabled:bg-slate-800 disabled:text-slate-500 text-white transition-colors whitespace-nowrap shrink-0"
        >
          {isAnalyzing ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Đang phân tích & lập kịch bản...</span>
            </>
          ) : (
            <>
              <Sparkles className="w-4 h-4" />
              <span>Phân tích & Lập kịch bản chi tiết</span>
            </>
          )}
        </button>
      </div>

      {/* 2x2 Input Grid */}
      <div className="grid grid-cols-1 @4xl:grid-cols-2 gap-5">
        {/* 1. Word Document */}
        <section className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 flex flex-col gap-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <FileText className="w-5 h-5 text-blue-400 shrink-0" />
              <div>
                <h3 className="text-sm font-semibold text-white">1. File Word nội dung tin bài chính thức</h3>
                <p className="text-xs text-slate-400">Hỗ trợ .docx, .txt · Nguồn sự kiện chuẩn xác duy nhất</p>
              </div>
            </div>
            <input
              ref={docInputRef}
              type="file"
              accept=".docx,.doc,.txt,.md"
              className="hidden"
              onChange={(e) => {
                uploadFormField('docx', e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => docInputRef.current?.click()}
              disabled={uploadingField === 'docx'}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors whitespace-nowrap shrink-0"
            >
              {uploadingField === 'docx' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Upload className="w-3.5 h-3.5" />
              )}
              <span>{docFilename ? 'Đổi file' : 'Chọn file Word'}</span>
            </button>
          </div>

          {docFilename && (
            <div className="text-xs text-slate-300 flex items-center gap-2">
              <span className="font-medium text-blue-300 truncate">{docFilename}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular text-slate-400">{docText.length} ký tự</span>
            </div>
          )}

          <textarea
            value={docText}
            onChange={(e) => onDocTextChange(e.target.value)}
            rows={7}
            placeholder="Nội dung trích xuất từ file Word sẽ hiển thị tại đây (hoặc bạn có thể dán trực tiếp văn bản bài viết chính thức)..."
            className="w-full rounded-lg bg-[#0B1120] border border-slate-800 px-3.5 py-2.5 text-sm text-slate-200 placeholder:text-slate-600 focus:outline-none focus:border-blue-500 resize-y leading-relaxed"
          />
        </section>

        {/* 2. Logo + Reference Video */}
        <div className="flex flex-col gap-5">
          {/* Official Logo */}
          <section className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-4 min-w-0">
              <div className="w-16 h-16 rounded-lg bg-[#0B1120] border border-slate-800 flex items-center justify-center shrink-0 overflow-hidden p-1.5">
                {logoUrl ? (
                  <img
                    src={logoUrl}
                    alt="Logo ngành Kiểm sát nhân dân"
                    referrerPolicy="no-referrer"
                    className="max-w-full max-h-full object-contain"
                  />
                ) : (
                  <Shield className="w-6 h-6 text-slate-600" />
                )}
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-white">2. Logo ngành Kiểm sát nhân dân</h3>
                <p className="text-xs text-slate-400 mt-0.5 truncate">
                  {logoUrl
                    ? 'Đã nạp logo · Hiển thị cố định góc trên trái màn hình'
                    : 'Ưu tiên file PNG nền trong suốt (.png, .svg, .jpg)'}
                </p>
              </div>
            </div>
            <input
              ref={logoInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                uploadFormField('logo', e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => logoInputRef.current?.click()}
              disabled={uploadingField === 'logo'}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors whitespace-nowrap shrink-0"
            >
              {uploadingField === 'logo' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Upload className="w-3.5 h-3.5" />
              )}
              <span>{logoUrl ? 'Đổi logo' : 'Tải logo'}</span>
            </button>
          </section>

          {/* Broadcast Layout Standard Summary */}
          <section className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 flex-1 flex flex-col justify-center gap-2">
            <h3 className="text-sm font-semibold text-white">Quy chuẩn đồ họa bản tin</h3>
            <ul className="text-xs text-slate-400 space-y-1.5 leading-relaxed">
              <li>Góc trên trái: Logo ngành Kiểm sát + tên VIỆN KIỂM SÁT NHÂN DÂN KHU VỰC 3 - QUẢNG TRỊ cố định.</li>
              <li>Cạnh dưới: Thanh tiêu đề xanh dương kết hợp mảng đỏ đường chéo, chữ trắng in hoa chạy từ phải sang trái.</li>
              <li>Hình ảnh thực tế giữ nguyên khuôn mặt, bối cảnh và biển bảng; kết thúc bằng khung hình tập thể trang trọng.</li>
            </ul>
          </section>
        </div>
      </div>

      {/* 3. Real Activity Photos Grid */}
      <section className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col @lg:flex-row @lg:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <ImageIcon className="w-5 h-5 text-emerald-400 shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-white">
                3. Hình ảnh, video thực tế hoạt động của đơn vị ({photos.length} tư liệu)
              </h3>
              <p className="text-xs text-slate-400">
                Giữ nguyên bối cảnh, khuôn mặt, biển bảng thực tế · AI sẽ sắp xếp theo đúng diễn biến lời dẫn.
              </p>
            </div>
          </div>
          <input
            ref={photosInputRef}
            type="file"
            accept="image/*,video/*"
            multiple
            className="hidden"
            onChange={(e) => {
              uploadFormField('photos', e.target.files);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => photosInputRef.current?.click()}
            disabled={uploadingField === 'photos'}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 transition-colors whitespace-nowrap shrink-0"
          >
            {uploadingField === 'photos' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Upload className="w-3.5 h-3.5" />
            )}
            <span>Thêm ảnh / video</span>
          </button>
        </div>

        {photos.length === 0 ? (
          <button
            type="button"
            onClick={() => photosInputRef.current?.click()}
            className="w-full rounded-lg border border-dashed border-slate-700 hover:border-blue-500/60 bg-[#0B1120] py-10 px-4 text-center transition-colors"
          >
            <Upload className="w-6 h-6 text-slate-500 mx-auto mb-2" />
            <p className="text-sm font-medium text-slate-300">Nhấn để chọn nhiều hình ảnh hoặc đoạn video hoạt động thực tế</p>
            <p className="text-xs text-slate-500 mt-1">Ảnh JPG, PNG, WEBP · Video MP4, MOV, WEBM (đoạn ngắn, tự tắt tiếng gốc)</p>
          </button>
        ) : (
          <div className="grid grid-cols-2 @lg:grid-cols-3 @2xl:grid-cols-4 @4xl:grid-cols-5 gap-3">
            {photos.map((photo, index) => (
              <div
                key={photo.id}
                className="group bg-[#0B1120] border border-slate-800 rounded-lg overflow-hidden flex flex-col"
              >
                <div className="relative aspect-video bg-slate-950 overflow-hidden">
                  {isVideoAsset(photo) ? (
                    <video
                      src={photo.url}
                      data-trim-video={photo.id}
                      muted
                      playsInline
                      controls
                      preload="metadata"
                      className="w-full h-full object-contain bg-black"
                    />
                  ) : (
                    <img
                      src={photo.url}
                      alt={photo.filename}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  )}
                  {isVideoAsset(photo) && (
                    <span className="absolute top-1.5 right-1.5 bg-rose-600/90 text-white text-[10px] font-semibold px-1.5 py-0.5 rounded pointer-events-none">
                      VIDEO {clipLength(photo) ? `${clipLength(photo).toFixed(1)}s` : ''}
                    </span>
                  )}
                  <span className="absolute top-1.5 left-1.5 bg-slate-950/80 text-slate-200 font-mono-tabular text-[11px] px-1.5 py-0.5 rounded">
                    #{index + 1}
                  </span>
                </div>
                <div className="p-2 flex items-center justify-between gap-1">
                  <span className="text-[11px] text-slate-400 truncate" title={photo.filename}>
                    {photo.filename}
                  </span>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onMovePhoto(index, -1)}
                      disabled={index === 0}
                      className="p-1 text-slate-400 hover:text-white disabled:opacity-25"
                      title="Đưa lên trước"
                    >
                      <ArrowLeft className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onMovePhoto(index, 1)}
                      disabled={index === photos.length - 1}
                      className="p-1 text-slate-400 hover:text-white disabled:opacity-25"
                      title="Đưa ra sau"
                    >
                      <ArrowRight className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemovePhoto(photo.id)}
                      className="p-1 text-slate-400 hover:text-red-400"
                      title="Xóa ảnh"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
                {isVideoAsset(photo) && <VideoTrimEditor photo={photo} onUpdatePhoto={onUpdatePhoto} />}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

/** Cắt ngắn đoạn video: chọn điểm bắt đầu và kết thúc (giây) */
const VideoTrimEditor: React.FC<{
  photo: UploadedPhoto;
  onUpdatePhoto: (id: string, patch: Partial<UploadedPhoto>) => void;
}> = ({ photo, onUpdatePhoto }) => {
  const dur = photo.durationSec || 0;
  const start = Math.max(0, photo.trimStart || 0);
  const end = photo.trimEnd && photo.trimEnd > start ? photo.trimEnd : dur;
  const getPlayer = () =>
    document.querySelector<HTMLVideoElement>(`video[data-trim-video="${photo.id}"]`);
  const clamp = (v: number) => Math.max(0, Math.min(dur || v, Math.round(v * 10) / 10));

  const setStart = (v: number) => {
    const s = clamp(v);
    onUpdatePhoto(photo.id, { trimStart: s, trimEnd: end > s + 0.5 ? end : Math.min(dur || s + 1, s + 1) });
  };
  const setEnd = (v: number) => {
    const e = clamp(v);
    onUpdatePhoto(photo.id, { trimEnd: e > start + 0.5 ? e : start + 0.5 });
  };
  const preview = () => {
    const v = getPlayer();
    if (!v) return;
    v.currentTime = start;
    v.play().catch(() => undefined);
    const stop = () => {
      if (v.currentTime >= end - 0.05) {
        v.pause();
        v.removeEventListener('timeupdate', stop);
      }
    };
    v.addEventListener('timeupdate', stop);
  };
  const trimmed = start > 0 || (dur > 0 && end < dur - 0.05);

  return (
    <div className="px-2 pb-2 space-y-1.5 border-t border-slate-800 pt-2">
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-semibold text-slate-300">✂ Cắt ngắn video</span>
        <span className="text-slate-500">
          Dùng {Math.max(0, end - start).toFixed(1)}s{dur ? ` / ${dur.toFixed(1)}s` : ''}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <label className="text-[10px] text-slate-500">
          Từ giây
          <div className="flex gap-1 mt-0.5">
            <input
              type="number"
              min={0}
              max={dur || undefined}
              step={0.1}
              value={start}
              onChange={(e) => setStart(Number(e.target.value))}
              className="w-full min-w-0 rounded bg-[#070D1A] border border-slate-700 px-1.5 py-1 text-[11px] text-slate-200"
            />
            <button
              type="button"
              title="Lấy vị trí đang xem trên video"
              onClick={() => setStart(getPlayer()?.currentTime || 0)}
              className="px-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] whitespace-nowrap"
            >
              Tại đây
            </button>
          </div>
        </label>
        <label className="text-[10px] text-slate-500">
          Đến giây
          <div className="flex gap-1 mt-0.5">
            <input
              type="number"
              min={0}
              max={dur || undefined}
              step={0.1}
              value={Number(end.toFixed(1))}
              onChange={(e) => setEnd(Number(e.target.value))}
              className="w-full min-w-0 rounded bg-[#070D1A] border border-slate-700 px-1.5 py-1 text-[11px] text-slate-200"
            />
            <button
              type="button"
              title="Lấy vị trí đang xem trên video"
              onClick={() => setEnd(getPlayer()?.currentTime || end)}
              className="px-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] whitespace-nowrap"
            >
              Tại đây
            </button>
          </div>
        </label>
      </div>
      <div className="flex gap-1.5">
        <button
          type="button"
          onClick={preview}
          className="flex-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] py-1"
        >
          ▶ Xem đoạn đã cắt
        </button>
        {trimmed && (
          <button
            type="button"
            onClick={() => onUpdatePhoto(photo.id, { trimStart: 0, trimEnd: undefined })}
            className="rounded bg-slate-900 hover:bg-slate-800 text-slate-400 text-[11px] px-2 py-1"
          >
            Bỏ cắt
          </button>
        )}
      </div>
    </div>
  );
};
