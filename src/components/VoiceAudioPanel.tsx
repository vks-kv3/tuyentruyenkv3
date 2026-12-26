import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Music, Play, RefreshCw, Square, Volume2 } from 'lucide-react';
import type { BroadcastProject, StoryboardScene, VoiceOption } from '../types/broadcast';
import { VBEE_VOICES } from '../lib/vbeeVoices';
import { SIMILAR_VOICES } from '../lib/similarVoices';
import {
  browserPreviewVoice,
  browserTts,
  browserTtsBulletin,
  getBrowserGeminiKey,
  respeedClips,
  setBrowserGeminiKey,
  takeReadingNotes,
} from '../lib/browserTts';
import { READING_SETTINGS_EVENT, getCheckReading, getReadingDict, setCheckReading, setReadingDict } from '../lib/readingText';
import { hasServer, localBgmUrl } from '../lib/serverless';

interface VoiceAudioPanelProps {
  project: BroadcastProject;
  onUpdateProject: (patch: Partial<BroadcastProject>) => void;
  onUpdateScene: (sceneId: string, patch: Partial<StoryboardScene>) => void;
  onNextStep: () => void;
  onError: (msg: string) => void;
}

const DEFAULT_SAMPLE_TEXT =
  'Bản tin hoạt động của Viện Kiểm sát nhân dân Khu vực 3, tỉnh Quảng Trị. Tiếp tục nâng cao chất lượng công tác thực hành quyền công tố và kiểm sát hoạt động tư pháp.';

const SPEEDS: Array<{ spm: number; label: string }> = [
  { spm: 235, label: 'Chậm' },
  { spm: 265, label: 'Vừa' },
  { spm: 290, label: 'Nhanh' },
  { spm: 315, label: 'Rất nhanh' },
];

type VoiceGroup = 'gemini' | 'similar' | 'vbee';

const VOICE_GROUPS: Array<{ id: VoiceGroup; title: string; note: string }> = [
  { id: 'gemini', title: 'Giọng Gemini', note: 'Dùng khóa Gemini sẵn có' },
  {
    id: 'similar',
    title: 'Giọng tương tự mẫu tin tức miền Bắc',
    note: 'Gemini đọc theo phong cách từng giọng mẫu · không cần tài khoản Vbee',
  },
  { id: 'vbee', title: 'Giọng gốc Vbee', note: 'Cần tài khoản Vbee (VBEE_APP_ID, VBEE_TOKEN)' },
];

const VOICE_OPTIONS: Array<{
  id: VoiceOption;
  group: VoiceGroup;
  label: string;
  desc: string;
  sampleUrl?: string;
  originalUrl?: string;
}> = [
  { id: 'Charon', group: 'gemini', label: 'Charon — Nam trung trầm, trang trọng', desc: 'Phù hợp bản tin thời sự chính thống' },
  { id: 'Fenrir', group: 'gemini', label: 'Fenrir — Nam trầm, đĩnh đạc', desc: 'Chất giọng dày, nghiêm trang hội nghị' },
  { id: 'Orus', group: 'gemini', label: 'Orus — Nam ấm áp, truyền cảm', desc: 'Nhịp đọc mạch lạc, gần gũi' },
  { id: 'Kore', group: 'gemini', label: 'Kore — Nữ phát thanh viên chuẩn mực', desc: 'Tùy chọn giọng nữ truyền hình' },
  // Giọng tin tức miền Bắc của Vbee: nghe thử bằng file mẫu có sẵn, tạo giọng thật qua API Vbee
  ...SIMILAR_VOICES.map((v) => ({
    id: v.id,
    group: 'similar' as const,
    label: `Tương tự ${v.name}`,
    desc: v.desc,
    originalUrl: `${import.meta.env.BASE_URL}voices/${v.slug}.m4a`,
  })),
  ...VBEE_VOICES.map((v) => ({
    id: v.id,
    group: 'vbee' as const,
    label: `Vbee — ${v.name}`,
    desc: 'Giọng tin tức miền Bắc (Vbee) · nghe thử bằng file mẫu',
    sampleUrl: `${import.meta.env.BASE_URL}voices/${v.slug}.m4a`,
  })),
];

type VbeeStatus = { configured: boolean; error?: string; voices: Array<{ id: string; available: boolean }> };

export const VoiceAudioPanel: React.FC<VoiceAudioPanelProps> = ({
  project,
  onUpdateProject,
  onUpdateScene,
  onNextStep,
  onError,
}) => {
  const [autoSyncDuration, setAutoSyncDuration] = useState(true);
  const [generatingSceneId, setGeneratingSceneId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(null);
  const [sampleText, setSampleText] = useState(
    () => project.scenes[0]?.narration?.trim() || DEFAULT_SAMPLE_TEXT
  );
  const [previewCache, setPreviewCache] = useState<Record<string, string>>({});
  const [loadingPreviewVoice, setLoadingPreviewVoice] = useState<VoiceOption | null>(null);
  const [playingPreviewVoice, setPlayingPreviewVoice] = useState<VoiceOption | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const [vbeeStatus, setVbeeStatus] = useState<VbeeStatus | null>(null);
  const [playingOriginal, setPlayingOriginal] = useState<string | null>(null);
  const [noServer, setNoServer] = useState(false);
  const [panelMsg, setPanelMsg] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);

  const similarOf = (vbeeId: string): VoiceOption => `mau:${vbeeId.slice('vbee:'.length)}` as VoiceOption;
  const selectVoice = (id: VoiceOption) => {
    if (noServer && id.startsWith('vbee:')) {
      const alt = similarOf(id);
      onUpdateProject({ voiceName: alt });
      setPanelMsg({
        kind: 'info',
        text: `Giọng gốc Vbee chỉ dùng được khi chạy trên máy chủ. Đã chọn giọng tương tự: ${
          VOICE_OPTIONS.find((o) => o.id === alt)?.label || alt
        }.`,
      });
      return;
    }
    setPanelMsg(null);
    onUpdateProject({ voiceName: id });
  };
  const [checkReading, setCheckReadingState] = useState(() => getCheckReading());
  const [readingDict, setReadingDictState] = useState(() => getReadingDict());
  // Từ điển và chế độ soát lỗi cũng sửa được ở màn hình "Văn bản thành giọng nói"
  useEffect(() => {
    const sync = () => {
      setCheckReadingState(getCheckReading());
      setReadingDictState(getReadingDict());
    };
    window.addEventListener(READING_SETTINGS_EVENT, sync);
    return () => window.removeEventListener(READING_SETTINGS_EVENT, sync);
  }, []);
  const [showKeyBox, setShowKeyBox] = useState(false);
  const [keyInput, setKeyInput] = useState(() => getBrowserGeminiKey());
  const [pendingPreview, setPendingPreview] = useState<VoiceOption | null>(null);

  const handlePlayOriginal = (id: string, url: string) => {
    const audio = previewAudioRef.current;
    if (!audio) return;
    if (playingOriginal === id) {
      audio.pause();
      audio.currentTime = 0;
      setPlayingOriginal(null);
      return;
    }
    audio.pause();
    setPlayingPreviewVoice(null);
    audio.src = url;
    audio.currentTime = 0;
    setPlayingOriginal(id);
    audio.play().catch(() => setPlayingOriginal(null));
  };

  // Khi bất kỳ âm thanh nào khác bắt đầu phát (vd. phát bản tin), dừng ngay bản nghe thử để không bị lẫn tiếng
  useEffect(() => {
    const onPlay = (e: Event) => {
      const preview = previewAudioRef.current;
      if (preview && e.target !== preview && !preview.paused) {
        preview.pause();
        preview.currentTime = 0;
        setPlayingPreviewVoice(null);
        setPlayingOriginal(null);
      }
    };
    document.addEventListener('play', onPlay, true);
    return () => document.removeEventListener('play', onPlay, true);
  }, []);

  useEffect(() => {
    hasServer().then((ok) => {
      if (!ok) setNoServer(true);
    });
  }, []);

  // Trang không có máy chủ mà đang chọn giọng gốc Vbee: tự chuyển sang giọng tương tự
  useEffect(() => {
    if (noServer && project.voiceName.startsWith('vbee:')) {
      selectVoice(project.voiceName);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noServer, project.voiceName]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/vbee-status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data) setVbeeStatus(data as VbeeStatus);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const vbeeNote = (id: VoiceOption): string | null => {
    if (!id.startsWith('vbee:') || !vbeeStatus) return null;
    if (!vbeeStatus.configured) return 'Chưa kết nối Vbee (thiếu VBEE_APP_ID / VBEE_TOKEN)';
    const hit = vbeeStatus.voices.find((x) => x.id === id);
    return hit && !hit.available ? 'Chưa tìm thấy giọng này trên tài khoản Vbee' : null;
  };

  useEffect(() => {
    const firstNarration = project.scenes[0]?.narration?.trim();
    if (firstNarration && sampleText === DEFAULT_SAMPLE_TEXT) {
      setSampleText(firstNarration);
    }
  }, [project.scenes, sampleText]);

  useEffect(() => {
    return () => {
      previewAudioRef.current?.pause();
    };
  }, []);

  const handlePreviewVoice = async (voiceId: VoiceOption) => {
    // Toggle stop if this voice is currently playing
    if (playingPreviewVoice === voiceId && previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current.currentTime = 0;
      setPlayingPreviewVoice(null);
      return;
    }

    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      setPlayingPreviewVoice(null);
      setPlayingOriginal(null);
    }

    const option = VOICE_OPTIONS.find((o) => o.id === voiceId);
    const cacheKey = `${voiceId}::${project.voiceSpeed}::${sampleText.trim()}`;
    let audioUrl = option?.sampleUrl || previewCache[cacheKey];

    if (!audioUrl) {
      setLoadingPreviewVoice(voiceId);
      try {
        const textToSpeak = sampleText.trim() || DEFAULT_SAMPLE_TEXT;
        let serverless = noServer || !(await hasServer());
        if (serverless) setNoServer(true);
        if (!serverless) {
          let res: Response | null = null;
          try {
            res = await fetch('/api/preview-voice', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ voiceName: voiceId, sampleText: textToSpeak }),
            });
          } catch {
            res = null;
          }
          const isJson = Boolean(res?.headers.get('content-type')?.includes('application/json'));
          if (!res || !isJson) {
            // Không có máy chủ (vd. GitHub Pages): chuyển sang nghe thử trên trình duyệt
            serverless = true;
            setNoServer(true);
          } else {
            const data = await res.json();
            if (!res.ok) {
              throw new Error(data.error || 'Không thể tạo mẫu nghe thử giọng đọc.');
            }
            audioUrl = data.audioUrl;
          }
        }
        if (serverless) {
          if (!getBrowserGeminiKey()) {
            setPendingPreview(voiceId);
            setShowKeyBox(true);
            return;
          }
          audioUrl = await browserPreviewVoice(voiceId, textToSpeak, project.voiceSpeed);
        }
        const url = audioUrl as string;
        setPreviewCache((prev) => ({ ...prev, [cacheKey]: url }));
      } catch (err: unknown) {
        onError(err instanceof Error ? err.message : 'Lỗi khi tạo mẫu nghe thử.');
        setLoadingPreviewVoice(null);
        return;
      } finally {
        setLoadingPreviewVoice(null);
      }
    }

    if (previewAudioRef.current && audioUrl) {
      previewAudioRef.current.src = audioUrl;
      previewAudioRef.current.currentTime = 0;
      setPlayingPreviewVoice(voiceId);
      previewAudioRef.current.play().catch(() => {
        setPlayingPreviewVoice(null);
      });
    }
  };

  /** Trang không có máy chủ: kiểm tra đủ điều kiện tạo giọng trên trình duyệt. */
  const ensureBrowserTts = () => {
    setNoServer(true);
    if (project.voiceName.startsWith('vbee:')) {
      throw new Error('Giọng gốc Vbee cần chạy trên máy chủ. Trên trang này hãy chọn giọng trong nhóm "Giọng tương tự" hoặc "Giọng Gemini".');
    }
    if (!getBrowserGeminiKey()) {
      setShowKeyBox(true);
      throw new Error('Cần nhập khóa Gemini (ô màu vàng ở mục chọn giọng) để tạo giọng đọc trên trình duyệt.');
    }
  };

  const applyClip = (scene: StoryboardScene, audioUrl: string, durationSec: number) => {
    const patch: Partial<StoryboardScene> = {
      audioUrl,
      audioDurationSec: durationSec,
      audioVoice: project.voiceName,
    };
    if (autoSyncDuration && durationSec > 0) {
      // Pad slightly (0.8s) for clean transition breathing room, minimum 4.0s
      patch.durationSec = Number(Math.max(4, durationSec + 0.8).toFixed(1));
    }
    onUpdateScene(scene.id, patch);
  };

  const handleChangeSpeed = (spm: number) => {
    onUpdateProject({ voiceSpeed: spm });
    const voiced = project.scenes.filter((s) => s.audioUrl);
    respeedClips(voiced.map((s) => s.audioUrl as string), spm).forEach((clip, i) => {
      if (!clip) return;
      const patch: Partial<StoryboardScene> = { audioUrl: clip.url, audioDurationSec: clip.durationSec };
      if (autoSyncDuration) patch.durationSec = Number(Math.max(4, clip.durationSec + 0.8).toFixed(1));
      onUpdateScene(voiced[i].id, patch);
    });
  };

  const generateSingleTts = async (scene: StoryboardScene): Promise<void> => {
    let data: { audioUrl: string; durationSec: number };
    if (!(await hasServer())) {
      ensureBrowserTts();
      const r = await browserTts(project.voiceName, scene.narration, project.voiceSpeed);
      data = { audioUrl: r.url, durationSec: r.durationSec };
      const notes = takeReadingNotes();
      if (notes.length) {
        setPanelMsg({
          kind: 'info',
          text: `Cảnh ${scene.sceneIndex}: đã đọc lại 3 lượt nhưng vẫn nghi đọc chưa chuẩn ${notes.join('; ')}. Anh/chị nghe lại; nếu sai, thêm cách đọc vào "Từ điển cách đọc" rồi bấm tạo lại cảnh này.`,
        });
      }
    } else {
      const res = await fetch('/api/generate-tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sceneId: scene.id,
          text: scene.narration,
          voiceName: project.voiceName,
        }),
      });
      data = await res.json();
      if (!res.ok) {
        throw new Error((data as any).error || `Không thể tạo giọng đọc cho cảnh ${scene.sceneIndex}.`);
      }
    }

    applyClip(scene, data.audioUrl, data.durationSec);
  };

  const handleGenerateAll = async () => {
    const validScenes = project.scenes.filter((s) => s.narration.trim().length > 0);
    const emptyScenes = project.scenes.filter((s) => s.narration.trim().length === 0);
    if (validScenes.length === 0) {
      const text =
        'Các phân cảnh chưa có lời dẫn nên chưa có gì để đọc. Vào bước 02. Kịch bản, nhập lời dẫn cho từng cảnh ' +
        '(hoặc ở bước 01 bấm "Phân tích & Lập kịch bản chi tiết" để AI tự viết lời dẫn), rồi quay lại đây.';
      setPanelMsg({ kind: 'error', text });
      onError(text);
      return;
    }

    setBatchProgress({ current: 0, total: validScenes.length });
    setPanelMsg(null);
    const failed: string[] = [];
    let lastErr = '';
    try {
      if (!(await hasServer())) {
        // Đọc cả bản tin một lượt để mọi cảnh cùng một chất giọng, nhịp đọc
        let done = 0;
        try {
          ensureBrowserTts();
          await browserTtsBulletin(
            project.voiceName,
            validScenes.map((s) => s.narration),
            project.voiceSpeed,
            (i, c) => {
              done = i + 1;
              setBatchProgress({ current: done, total: validScenes.length });
              applyClip(validScenes[i], c.url, c.durationSec);
            }
          );
        } catch (err: unknown) {
          lastErr = err instanceof Error ? err.message : 'Lỗi khi tạo giọng đọc.';
          failed.push(...validScenes.slice(done).map((s) => `cảnh ${s.sceneIndex}`));
        }
      } else for (let i = 0; i < validScenes.length; i++) {
        setBatchProgress({ current: i + 1, total: validScenes.length });
        setGeneratingSceneId(validScenes[i].id);
        try {
          await generateSingleTts(validScenes[i]);
        } catch (err: unknown) {
          lastErr = err instanceof Error ? err.message : 'Lỗi khi tạo giọng đọc.';
          failed.push(`cảnh ${validScenes[i].sceneIndex}`);
          // Lỗi do cấu hình (thiếu khóa, khóa sai, giọng không dùng được): dừng luôn, các cảnh sau cũng sẽ lỗi
          if (/khóa|Vbee|không hợp lệ/i.test(lastErr)) break;
        }
      }
      const notes = takeReadingNotes();
      if (failed.length) {
        const text = `Chưa tạo được giọng đọc cho ${failed.join(', ')}: ${lastErr}`;
        setPanelMsg({ kind: 'error', text });
        onError(text);
      } else if (notes.length) {
        setPanelMsg({
          kind: 'info',
          text: `Đã tự nghe lại và đọc lại, nhưng còn nghi đọc chưa chuẩn: ${notes.join('; ')}. Anh/chị nghe lại các cảnh này; nếu sai, thêm cách đọc vào "Từ điển cách đọc" rồi tạo lại riêng cảnh đó.`,
        });
      } else if (emptyScenes.length) {
        setPanelMsg({
          kind: 'info',
          text: `Đã bỏ qua ${emptyScenes.map((s) => `cảnh ${s.sceneIndex}`).join(', ')} vì chưa có lời dẫn.`,
        });
      }
    } finally {
      setBatchProgress(null);
      setGeneratingSceneId(null);
    }
  };

  const handleRegenerateOne = async (scene: StoryboardScene) => {
    setGeneratingSceneId(scene.id);
    try {
      await generateSingleTts(scene);
    } catch (err: unknown) {
      const text = err instanceof Error ? err.message : 'Lỗi khi tạo lại giọng đọc.';
      setPanelMsg({ kind: 'error', text });
      onError(text);
    } finally {
      setGeneratingSceneId(null);
    }
  };

  // Các cảnh đã tạo bằng giọng khác với giọng đang chọn
  const otherVoiceScenes = project.scenes.filter((s) => s.audioUrl && s.audioVoice && s.audioVoice !== project.voiceName);
  const voicedCount = project.scenes.filter((s) => Boolean(s.audioUrl)).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col @lg:flex-row @lg:items-center justify-between gap-4 pb-4 border-b border-slate-800">
        <div>
          <h2 className="text-lg font-display font-semibold text-white">
            03. Giọng đọc phát thanh viên & Nhạc nền thời sự
          </h2>
          <p className="text-sm text-slate-400 mt-0.5">
            Đã tạo giọng đọc{' '}
            <span className="font-mono-tabular text-slate-200">
              {voicedCount}/{project.scenes.length}
            </span>{' '}
            phân cảnh · Cả bản tin được đọc trong một lượt để đồng nhất giọng
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={handleGenerateAll}
            disabled={project.scenes.length === 0 || Boolean(batchProgress)}
            className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 disabled:bg-slate-800 disabled:text-slate-500 text-white transition-colors whitespace-nowrap shrink-0"
          >
            {batchProgress ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>
                  Đang tạo giọng ({batchProgress.current}/{batchProgress.total})...
                </span>
              </>
            ) : (
              <>
                <Mic className="w-3.5 h-3.5" />
                <span>Tạo toàn bộ giọng đọc bản tin</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={onNextStep}
            disabled={project.scenes.length === 0}
            className="px-4 py-2 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-100 transition-colors whitespace-nowrap shrink-0"
          >
            Tiếp tục: Xuất MP4 →
          </button>
        </div>
      </div>

      {panelMsg && (
        <div
          className={`flex items-start justify-between gap-3 rounded-lg px-3 py-2.5 text-xs leading-relaxed border ${
            panelMsg.kind === 'error'
              ? 'bg-red-950/60 border-red-700/60 text-red-100'
              : 'bg-amber-500/10 border-amber-500/40 text-amber-100'
          }`}
        >
          <span>{panelMsg.text}</span>
          <button type="button" onClick={() => setPanelMsg(null)} className="shrink-0 opacity-70 hover:opacity-100" aria-label="Đóng">
            ✕
          </button>
        </div>
      )}

      {otherVoiceScenes.length > 0 && !batchProgress && (
        <div className="rounded-lg px-3 py-2.5 text-xs leading-relaxed border bg-amber-500/10 border-amber-500/40 text-amber-100">
          {otherVoiceScenes.map((s) => `Cảnh ${s.sceneIndex}`).join(', ')} đang dùng giọng khác với giọng vừa chọn. Bấm
          "Tạo toàn bộ giọng đọc bản tin" để cả bản tin cùng một giọng.
        </div>
      )}

      {/* Voice & BGM Settings */}
      <audio
        ref={previewAudioRef}
        onEnded={() => {
          setPlayingPreviewVoice(null);
          setPlayingOriginal(null);
        }}
        onError={() => {
          setPlayingPreviewVoice(null);
          setPlayingOriginal(null);
        }}
      />
      <div className="grid grid-cols-1 @4xl:grid-cols-2 gap-5">
        <section className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Volume2 className="w-4 h-4 text-blue-400" />
              <h3 className="text-sm font-semibold text-white">Chọn & nghe thử giọng phát thanh viên</h3>
            </div>
            <span className="text-[11px] text-slate-400">Nghe thử trước khi chọn</span>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1.5">
              Câu mẫu nghe thử (có thể sửa lại theo ý bạn)
            </label>
            <textarea
              rows={2}
              value={sampleText}
              onChange={(e) => setSampleText(e.target.value)}
              className="w-full rounded-lg bg-[#0B1120] border border-slate-800 px-3 py-2 text-xs text-slate-200 leading-relaxed focus:outline-none focus:border-blue-500"
            />
          </div>

          {noServer && (
            <div>
              <div className="text-xs text-slate-400 mb-1.5">
                Tốc độ đọc (đổi được ngay, không cần tạo lại giọng)
              </div>
              <div className="grid grid-cols-4 gap-1.5" role="radiogroup" aria-label="Tốc độ đọc">
                {SPEEDS.map((sp) => (
                  <button
                    key={sp.spm}
                    type="button"
                    role="radio"
                    aria-checked={project.voiceSpeed === sp.spm}
                    disabled={Boolean(batchProgress || generatingSceneId)}
                    onClick={() => handleChangeSpeed(sp.spm)}
                    className={`rounded-lg border px-2 py-2 text-xs font-medium transition-colors disabled:opacity-50 ${
                      project.voiceSpeed === sp.spm
                        ? 'bg-blue-950/50 border-blue-500 text-white'
                        : 'bg-[#0B1120] border-slate-800 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    {sp.label}
                    <span className="block text-[10px] text-slate-400">{sp.spm} tiếng/phút</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {noServer && (
            <div className="rounded-lg border border-slate-800 bg-[#0B1120] p-3 space-y-2">
              <label className="flex items-start gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={checkReading}
                  onChange={(e) => {
                    setCheckReadingState(e.target.checked);
                    setCheckReading(e.target.checked);
                  }}
                />
                <span>
                  Tự nghe lại để soát lỗi đọc
                  <span className="block text-[11px] text-slate-400 leading-relaxed">
                    Sau khi đọc, Gemini nghe lại bản đọc; nếu đọc sai "kiểm sát" thành "kiểm soát" hoặc sai họ tên thì tự đọc lại (tối đa 3 lượt). Tạo giọng chậm hơn một chút.
                  </span>
                </span>
              </label>
              <div>
                <div className="text-xs text-slate-400 mb-1">
                  Từ điển cách đọc (mỗi dòng: <span className="text-slate-200">chữ viết = cách đọc</span>)
                </div>
                <textarea
                  rows={3}
                  value={readingDict}
                  onChange={(e) => {
                    setReadingDictState(e.target.value);
                    setReadingDict(e.target.value);
                  }}
                  placeholder={'TTHC = thủ tục hành chính\nTBRKN = thông báo rút kinh nghiệm'}
                  className="w-full rounded-lg bg-[#060B16] border border-slate-800 px-3 py-2 text-xs text-slate-200 leading-relaxed focus:outline-none focus:border-blue-500"
                />
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  Chữ viết tắt thường gặp (VKSND, KSV, CQĐT, UBND, BLHS…) và ngày tháng (15/12/2026) đã tự đọc thành chữ đầy đủ.
                  Thêm dòng ở đây khi một chữ viết tắt riêng hay một tên riêng cứ bị đọc sai: bên trái là chữ trong lời dẫn, bên phải là cách muốn đọc.
                </p>
              </div>
            </div>
          )}

          {(showKeyBox || (noServer && getBrowserGeminiKey())) && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 space-y-2">
              <p className="text-[11px] text-amber-200 leading-relaxed">
                Trang này đang chạy không có máy chủ nên nghe thử bằng khóa Gemini ngay trên trình duyệt.
                Khóa chỉ lưu trên máy này (lấy tại aistudio.google.com/apikey).
              </p>
              <div className="flex gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                  placeholder="Dán khóa Gemini (AIza...)"
                  className="flex-1 min-w-0 rounded bg-[#0B1120] border border-slate-700 px-2 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-amber-400"
                />
                <button
                  type="button"
                  onClick={() => {
                    setBrowserGeminiKey(keyInput);
                    setShowKeyBox(false);
                    const v = pendingPreview;
                    setPendingPreview(null);
                    if (v && keyInput.trim()) handlePreviewVoice(v);
                  }}
                  className="px-3 py-1.5 rounded text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-900 whitespace-nowrap"
                >
                  {keyInput.trim() ? 'Lưu và nghe thử' : 'Xóa khóa'}
                </button>
              </div>
            </div>
          )}

          {VOICE_GROUPS.map((g) => (
          <div key={g.id} className="space-y-2">
            <div className="flex items-baseline justify-between gap-2 pt-1">
              <h4 className="text-xs font-semibold text-slate-200">{g.title}</h4>
              <span className="text-[11px] text-slate-500 text-right">
                {noServer && g.id === 'vbee' ? 'Trang đang chạy không có máy chủ nên chưa dùng được nhóm này' : g.note}
              </span>
            </div>
          <div className="grid grid-cols-1 @lg:grid-cols-2 gap-2.5">
            {VOICE_OPTIONS.filter((v) => v.group === g.id).map((v) => {
              const active = project.voiceName === v.id;
              const isLoading = loadingPreviewVoice === v.id;
              const isPlaying = playingPreviewVoice === v.id;
              return (
                <div
                  key={v.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => selectVoice(v.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      selectVoice(v.id);
                    }
                  }}
                  className={`text-left p-3 rounded-lg border transition-colors cursor-pointer flex flex-col justify-between gap-2.5 ${
                    noServer && v.group === 'vbee' ? 'opacity-60 ' : ''
                  }${
                    active
                      ? 'bg-blue-950/50 border-blue-500 text-white'
                      : 'bg-[#0B1120] border-slate-800 text-slate-300 hover:border-slate-700'
                  }`}
                >
                  <div>
                    <div className="text-xs font-semibold leading-snug">{v.label}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">{v.desc}</div>
                    {noServer && v.group === 'vbee' && (
                      <div className="text-[11px] text-amber-400 mt-0.5">
                        Chỉ dùng khi chạy trên máy chủ · bấm sẽ chọn giọng tương tự
                      </div>
                    )}
                    {!noServer && vbeeNote(v.id) && (
                      <div className="text-[11px] text-amber-400 mt-0.5">{vbeeNote(v.id)}</div>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
                    <span className={`text-[11px] font-medium ${active ? 'text-blue-300' : 'text-slate-500'}`}>
                      {active ? 'Đang chọn' : 'Nhấn thẻ để chọn'}
                    </span>
                    <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handlePreviewVoice(v.id);
                      }}
                      disabled={Boolean(loadingPreviewVoice && !isLoading)}
                      className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                        isPlaying
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                          : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                      }`}
                    >
                      {isLoading ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          <span>Đang tạo...</span>
                        </>
                      ) : isPlaying ? (
                        <>
                          <Square className="w-3 h-3 fill-current" />
                          <span>Dừng</span>
                        </>
                      ) : (
                        <>
                          <Play className="w-3 h-3 fill-current" />
                          <span>Nghe thử</span>
                        </>
                      )}
                    </button>
                    {v.originalUrl && (
                      <button
                        type="button"
                        title="Nghe file mẫu gốc để so sánh"
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePlayOriginal(v.id, v.originalUrl as string);
                        }}
                        className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                          playingOriginal === v.id
                            ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                            : 'bg-slate-900 hover:bg-slate-800 text-slate-400 border border-slate-800'
                        }`}
                      >
                        {playingOriginal === v.id ? (
                          <Square className="w-3 h-3 fill-current" />
                        ) : (
                          <Volume2 className="w-3 h-3" />
                        )}
                        <span>Mẫu gốc</span>
                      </button>
                    )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          </div>
          ))}

          <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pt-1">
            <input
              type="checkbox"
              checked={autoSyncDuration}
              onChange={(e) => setAutoSyncDuration(e.target.checked)}
              className="accent-blue-500 rounded"
            />
            <span>Tự động điều chỉnh thời lượng phân cảnh khớp chính xác với độ dài file giọng đọc (+0.8s)</span>
          </label>
        </section>

        <section className="bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Music className="w-4 h-4 text-amber-400" />
              <h3 className="text-sm font-semibold text-white">Nhạc nền thời sự không lời</h3>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={project.bgmEnabled}
                onChange={(e) => onUpdateProject({ bgmEnabled: e.target.checked })}
                className="accent-blue-500 rounded"
              />
              <span>Bật nhạc nền trang trọng</span>
            </label>
          </div>

          <div>
            <div className="flex items-center justify-between text-xs text-slate-400 mb-1.5">
              <span>Âm lượng nhạc nền (luôn nhỏ hơn rõ rệt so với giọng đọc)</span>
              <span className="font-mono-tabular text-slate-200">{Math.round(project.bgmVolume * 100)}%</span>
            </div>
            <input
              type="range"
              min={0.04}
              max={0.25}
              step={0.01}
              disabled={!project.bgmEnabled}
              value={project.bgmVolume}
              onChange={(e) => onUpdateProject({ bgmVolume: Number(e.target.value) })}
              className="w-full accent-blue-500 disabled:opacity-40"
            />
          </div>

          <div className="pt-1">
            <p className="text-xs text-slate-400 mb-1.5">Nghe thử giai điệu nhạc nền thời sự:</p>
            <audio controls src={noServer ? localBgmUrl(24) : "/api/bgm-preview?duration=24"} className="w-full h-9" preload="none" />
          </div>
        </section>
      </div>

      {/* Per-Scene Audio List */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-white">Giọng đọc từng phân cảnh</h3>
        {project.scenes.length === 0 ? (
          <div className="bg-[#0F172A] border border-dashed border-slate-800 rounded-xl p-8 text-center text-sm text-slate-400">
            Chưa có phân cảnh nào. Vui lòng hoàn tất Bước 01 và 02 trước.
          </div>
        ) : (
          <div className="space-y-2.5">
            {project.scenes.map((sc) => {
              const isBusy = generatingSceneId === sc.id;
              return (
                <div
                  key={sc.id}
                  className="bg-[#0F172A] border border-slate-800 rounded-xl p-4 flex flex-col @4xl:flex-row @4xl:items-center justify-between gap-4"
                >
                  <div className="space-y-1 flex-1 min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-mono-tabular font-semibold text-blue-400">
                        Cảnh {String(sc.sceneIndex).padStart(2, '0')}
                      </span>
                      <span className="text-slate-300 font-medium truncate">{sc.title}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular text-slate-400">
                        Thời lượng cảnh: {sc.durationSec}s
                      </span>
                      {sc.audioDurationSec && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-tabular text-emerald-400">
                            Giọng đọc: {sc.audioDurationSec}s
                          </span>
                        </>
                      )}
                    </div>
                    <p className="text-sm text-slate-200 leading-relaxed">{sc.narration}</p>
                  </div>

                  <div className="flex items-center gap-2.5 shrink-0">
                    {sc.audioUrl ? (
                      <audio controls src={sc.audioUrl} className="h-9 w-56" preload="none" />
                    ) : (
                      <span className="text-xs text-slate-500 px-3">Chưa tạo âm thanh</span>
                    )}
                    <button
                      type="button"
                      onClick={() => handleRegenerateOne(sc)}
                      disabled={isBusy || Boolean(batchProgress) || !sc.narration.trim()}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 transition-colors whitespace-nowrap shrink-0"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3.5 h-3.5" />
                      )}
                      <span>{sc.audioUrl ? 'Tạo lại' : 'Tạo giọng'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
