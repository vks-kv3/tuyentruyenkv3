import { useState } from 'react';
import { AlertCircle, AudioLines, Check, Clapperboard, FileText, Film, X } from 'lucide-react';
import { AssetsUploadPanel } from './components/AssetsUploadPanel';
import { BroadcastMonitor } from './components/BroadcastMonitor';
import { ExportVideoPanel } from './components/ExportVideoPanel';
import { StoryboardPanel } from './components/StoryboardPanel';
import { TextToSpeechPanel } from './components/TextToSpeechPanel';
import { VoiceAudioPanel } from './components/VoiceAudioPanel';
import { calibrateTickerParams } from './lib/broadcastRenderer';
import { hasServer, localAnalyzeStoryboard } from './lib/serverless';
import type {
  BroadcastProject,
  RenderedVideoResult,
  StoryboardScene,
  UploadedPhoto,
} from './types/broadcast';

type AppMode = 'bulletin' | 'tts';
type StudioTab = 'assets' | 'storyboard' | 'audio' | 'export';

const INITIAL_PROJECT: BroadcastProject = {
  unitName: 'VIỆN KIỂM SÁT NHÂN DÂN KHU VỰC 3 - QUẢNG TRỊ',
  closingSubtitle: 'BẢN TIN HOẠT ĐỘNG',
  tickerText: 'VIỆN KIỂM SÁT NHÂN DÂN KHU VỰC 3 - QUẢNG TRỊ · BẢN TIN HOẠT ĐỘNG',
  tickerSpeed: 150,
  tickerFontSize: 38,
  openingTallSeconds: 5,
  lowerThirdStyle: 'diagonal-classic',
  // Logo ngành Kiểm sát nhân dân mặc định (có thể thay bằng logo khác ở bước 01)
  logoUrl: `${import.meta.env.BASE_URL}logo-vks.png`,
  voiceName: 'Charon',
  voiceSpeed: 290,
  bgmVolume: 0.12,
  bgmEnabled: true,
  resolution: '1080p',
  facts: null,
  scenes: [],
};

export default function App() {
  const [mode, setMode] = useState<AppMode>('bulletin');
  const [activeTab, setActiveTab] = useState<StudioTab>('assets');
  const [project, setProject] = useState<BroadcastProject>(INITIAL_PROJECT);
  const [docText, setDocText] = useState('');
  const [docFilename, setDocFilename] = useState('');
  const [photos, setPhotos] = useState<UploadedPhoto[]>([]);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [renderedVideo, setRenderedVideo] = useState<RenderedVideoResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleUpdateProject = (patch: Partial<BroadcastProject>) => {
    setProject((prev) => ({ ...prev, ...patch }));
  };

  const handleAssetsUploaded = (payload: {
    docText?: string;
    docFilename?: string;
    photos?: UploadedPhoto[];
    logoUrl?: string;
  }) => {
    setErrorMsg(null);
    if (payload.docText !== undefined) {
      setDocText(payload.docText);
    }
    if (payload.docFilename !== undefined) {
      setDocFilename(payload.docFilename);
    }
    if (payload.photos && payload.photos.length > 0) {
      setPhotos((prev) => [...prev, ...payload.photos!]);
    }
    if (payload.logoUrl) {
      handleUpdateProject({ logoUrl: payload.logoUrl });
    }
  };

  const handleRemovePhoto = (id: string) => {
    setPhotos((prev) => prev.filter((p) => p.id !== id));
  };

  const handleUpdatePhoto = (id: string, patch: Partial<UploadedPhoto>) => {
    setPhotos((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const handleMovePhoto = (index: number, direction: -1 | 1) => {
    setPhotos((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const handleAnalyzeStoryboard = async () => {
    setErrorMsg(null);
    setIsAnalyzing(true);
    try {
      let data: { facts: any; tickerText: string; scenes: StoryboardScene[] };
      if (!(await hasServer())) {
        data = await localAnalyzeStoryboard(docText, photos);
      } else {
        const res = await fetch('/api/analyze-and-storyboard', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            docText,
            photos: photos.map((p) => ({ id: p.id, filename: p.filename, url: p.url })),
          }),
        });
        data = await res.json();
        if (!res.ok) {
          throw new Error((data as any).error || 'Không thể phân tích tài liệu.');
        }
      }

      const cal = calibrateTickerParams(data.tickerText || '');
      setProject((prev) => ({
        ...prev,
        facts: data.facts,
        tickerText: data.tickerText || prev.tickerText,
        tickerFontSize: cal.fontSize,
        tickerSpeed: cal.speed,
        scenes: data.scenes || [],
      }));
      setRenderedVideo(null);
      setActiveTab('storyboard');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi khi phân tích tài liệu.');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleUpdateScene = (sceneId: string, patch: Partial<StoryboardScene>) => {
    setProject((prev) => ({
      ...prev,
      scenes: prev.scenes.map((sc) => (sc.id === sceneId ? { ...sc, ...patch } : sc)),
    }));
  };

  const handleMoveScene = (index: number, direction: -1 | 1) => {
    setProject((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.scenes.length) return prev;
      const copy = [...prev.scenes];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return {
        ...prev,
        scenes: copy.map((s, idx) => ({ ...s, sceneIndex: idx + 1 })),
      };
    });
  };

  const handleDeleteScene = (sceneId: string) => {
    setProject((prev) => {
      if (prev.scenes.length <= 1) return prev;
      const filtered = prev.scenes.filter((s) => s.id !== sceneId);
      return {
        ...prev,
        scenes: filtered.map((s, idx) => ({ ...s, sceneIndex: idx + 1 })),
      };
    });
  };

  const handleAddScene = () => {
    if (photos.length === 0) return;
    setProject((prev) => {
      const idx = prev.scenes.length + 1;
      const newScene: StoryboardScene = {
        id: `scene_custom_${Date.now()}`,
        sceneIndex: idx,
        title: `Phân cảnh bổ sung ${idx}`,
        photoId: photos[0].id,
        durationSec: 5,
        narration: '',
        motionEffect: idx % 2 === 0 ? 'zoom-out' : 'zoom-in',
        transition: 'dissolve',
        personTag: { name: '', title: '', show: false },
        isClosingScene: false,
      };
      return { ...prev, scenes: [...prev.scenes, newScene] };
    });
  };

  const allVoiced = project.scenes.length > 0 && project.scenes.every((sc) => Boolean(sc.audioUrl));
  const NAV_ITEMS: Array<{ id: StudioTab; num: string; label: string; icon: typeof FileText; done: boolean; hint: string }> = [
    {
      id: 'assets',
      num: '01',
      label: 'Tư liệu',
      icon: FileText,
      done: Boolean(docText.trim()) && photos.length > 0,
      hint: photos.length ? `${photos.length} ảnh` : 'Word, ảnh, logo',
    },
    {
      id: 'storyboard',
      num: '02',
      label: 'Kịch bản',
      icon: Clapperboard,
      done: project.scenes.length > 0,
      hint: project.scenes.length ? `${project.scenes.length} cảnh` : 'Phân cảnh',
    },
    {
      id: 'audio',
      num: '03',
      label: 'Giọng đọc',
      icon: AudioLines,
      done: allVoiced,
      hint: project.scenes.length
        ? `${project.scenes.filter((sc) => sc.audioUrl).length}/${project.scenes.length} cảnh`
        : 'Chọn giọng',
    },
    {
      id: 'export',
      num: '04',
      label: 'Xuất video',
      icon: Film,
      done: Boolean(renderedVideo),
      hint: renderedVideo ? 'Đã xuất' : 'MP4',
    },
  ];

  return (
    <div className="min-h-screen bg-[#0B1120] text-slate-100 flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-[#0B1120]/95 backdrop-blur border-b border-slate-800">
        <div className="max-w-[1680px] mx-auto px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-x-8 gap-y-2">
          <button
            type="button"
            onClick={() => {
              setMode('bulletin');
              setActiveTab('assets');
            }}
            className="font-display text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0 text-left"
          >
            Xưởng Bản Tin VKSND Khu Vực 3
          </button>
          <nav className="flex gap-1 rounded-lg bg-slate-900 border border-slate-800 p-1" aria-label="Chức năng">
            {([
              ['bulletin', 'Dựng bản tin'],
              ['tts', 'Văn bản thành giọng nói'],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-current={mode === id ? 'page' : undefined}
                onClick={() => setMode(id)}
                className={`px-3 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap transition-colors ${
                  mode === id ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
          {mode === 'bulletin' && (
            <button
              type="button"
              onClick={() => setActiveTab('export')}
              className="px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0"
            >
              Xuất Video MP4
            </button>
          )}
        </div>
      </header>

      {/* Main Broadcast Production Workspace: màn hình bên trái, khung các bước bên phải */}
      {/* Hai chức năng cùng được giữ, chỉ ẩn đi, để chuyển qua lại không mất việc đang làm */}
      <main className={`flex-1 max-w-[1680px] w-full mx-auto px-4 sm:px-6 py-5 ${mode === 'tts' ? '' : 'hidden'}`}>
        <TextToSpeechPanel active={mode === 'tts'} />
      </main>
      <main className={`flex-1 max-w-[1680px] w-full mx-auto px-6 py-5 ${mode === 'bulletin' ? 'grid' : 'hidden'} grid-cols-1 xl:grid-cols-[minmax(0,1.35fr)_minmax(520px,1fr)] gap-5 items-start`}>
        <div className="space-y-4 xl:sticky xl:top-[72px]">
          {errorMsg && (
            <div className="flex items-start justify-between gap-3 bg-red-950/60 border border-red-700/60 text-red-100 px-4 py-3 rounded-xl text-sm">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="text-red-300 hover:text-white shrink-0"
                aria-label="Đóng thông báo lỗi"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* 16:9 Live Broadcast Monitor */}
          <BroadcastMonitor project={project} photos={photos} active={mode === 'bulletin'} />
        </div>

        {/* Khung chọn bước: Tư liệu – Kịch bản – Giọng đọc – Xuất video */}
        <section className="rounded-2xl border border-slate-800 bg-[#0F172A] overflow-hidden xl:sticky xl:top-[72px] xl:max-h-[calc(100vh-88px)] flex flex-col">
          <div className="grid grid-cols-4 gap-1.5 p-2 border-b border-slate-800 bg-[#0B1120]/60 shrink-0" role="tablist">
            {NAV_ITEMS.map((item) => {
              const active = activeTab === item.id;
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(item.id)}
                  className={`relative flex flex-col items-center gap-1 rounded-xl px-2 py-2.5 text-center transition-colors ${
                    active
                      ? 'bg-blue-600/20 border border-blue-500/60 text-white'
                      : 'border border-transparent text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
                  }`}
                >
                  {item.done && (
                    <span className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-emerald-500 flex items-center justify-center">
                      <Check className="w-3 h-3 text-white" strokeWidth={3} />
                    </span>
                  )}
                  <Icon className={`w-5 h-5 ${active ? 'text-blue-300' : ''}`} />
                  <span className="text-xs font-semibold leading-tight whitespace-nowrap">
                    {item.num}. {item.label}
                  </span>
                  <span className="text-[10px] text-slate-500 leading-tight whitespace-nowrap">{item.hint}</span>
                </button>
              );
            })}
          </div>

          <div className="@container overflow-y-auto p-3 min-h-0">
        <div>
          {activeTab === 'assets' && (
            <AssetsUploadPanel
              docText={docText}
              docFilename={docFilename}
              photos={photos}
              logoUrl={project.logoUrl}
              isAnalyzing={isAnalyzing}
              onDocTextChange={(text, fname) => {
                setDocText(text);
                if (fname !== undefined) setDocFilename(fname);
              }}
              onAssetsUploaded={handleAssetsUploaded}
              onRemovePhoto={handleRemovePhoto}
              onMovePhoto={handleMovePhoto}
              onUpdatePhoto={handleUpdatePhoto}
              onAnalyzeStoryboard={handleAnalyzeStoryboard}
              onError={(msg) => setErrorMsg(msg)}
            />
          )}

          {activeTab === 'storyboard' && (
            <StoryboardPanel
              project={project}
              photos={photos}
              onUpdateProject={handleUpdateProject}
              onUpdateScene={handleUpdateScene}
              onMoveScene={handleMoveScene}
              onDeleteScene={handleDeleteScene}
              onAddScene={handleAddScene}
              onNextStep={() => setActiveTab('audio')}
            />
          )}

          {activeTab === 'audio' && (
            <VoiceAudioPanel
              project={project}
              onUpdateProject={handleUpdateProject}
              onUpdateScene={handleUpdateScene}
              onNextStep={() => setActiveTab('export')}
              onError={(msg) => setErrorMsg(msg)}
            />
          )}

          {activeTab === 'export' && (
            <ExportVideoPanel
              project={project}
              photos={photos}
              renderedVideo={renderedVideo}
              onUpdateProject={handleUpdateProject}
              onRenderComplete={(res) => setRenderedVideo(res)}
              onError={(msg) => setErrorMsg(msg)}
            />
          )}
          </div>
          </div>
        </section>
      </main>
    </div>
  );
}
