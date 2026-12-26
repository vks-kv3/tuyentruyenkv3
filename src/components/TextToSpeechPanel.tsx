import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Download, FileText, Mic, Play, RefreshCw, Square } from 'lucide-react';
import { getBrowserGeminiKey, setBrowserGeminiKey } from '../lib/browserTts';
import {
  READING_SETTINGS_EVENT,
  getCheckReading,
  getReadingDict,
  prepareForSpeech,
  setCheckReading,
  setReadingDict,
} from '../lib/readingText';
import { localUpload } from '../lib/serverless';
import { SIMILAR_VOICES } from '../lib/similarVoices';
import {
  StoppedError,
  mp3Blob,
  planTakes,
  readWhole,
  renderWhole,
  safeName,
  saveBlob,
  wavBlob,
  type ReadProgress,
  type WholeReading,
} from '../lib/textToSpeech';
import { countSyllables, type Pcm } from '../lib/voiceDsp';

const PREFS = 'tuyentruyenkv3.ttsTool';

const VOICES: Array<{ id: string; gender: 'nam' | 'nữ'; name: string; desc: string }> = [
  { id: 'Charon', gender: 'nam', name: 'Charon', desc: 'Trung trầm, trang trọng' },
  { id: 'Fenrir', gender: 'nam', name: 'Fenrir', desc: 'Trầm, đĩnh đạc' },
  { id: 'Orus', gender: 'nam', name: 'Orus', desc: 'Ấm áp, truyền cảm' },
  { id: 'Kore', gender: 'nữ', name: 'Kore', desc: 'Phát thanh viên chuẩn mực' },
  ...SIMILAR_VOICES.map((v) => ({ id: v.id, gender: v.gender, name: `Tương tự ${v.name}`, desc: v.desc })),
];

const SPEEDS = [
  { spm: 215, label: 'Trang trọng' },
  { spm: 235, label: 'Chậm' },
  { spm: 265, label: 'Vừa' },
  { spm: 290, label: 'Nhanh' },
];

function loadPrefs(): { voice: string; spm: number } {
  let p: { voice?: string; spm?: number } = {};
  try {
    p = JSON.parse(localStorage.getItem(PREFS) || '{}');
  } catch {
    // dùng mặc định
  }
  return {
    voice: VOICES.some((v) => v.id === p.voice) ? p.voice! : 'Charon',
    spm: SPEEDS.some((s) => s.spm === p.spm) ? p.spm! : 215,
  };
}

function clock(sec: number): string {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const SAMPLE = 'Viện kiểm sát nhân dân khu vực 3, tỉnh Quảng Trị trân trọng báo cáo tóm tắt kết quả công tác năm 2026.';

/** Bài đã đọc xong; `source` cho biết bản này đọc từ chữ nào, giọng nào. */
interface Result {
  source: string;
  reading: WholeReading;
  pcm: Pcm;
  url: string;
  tookSec: number;
}

export const TextToSpeechPanel: React.FC<{ active: boolean }> = ({ active }) => {
  const [prefs, setPrefs] = useState(loadPrefs);
  const { voice, spm } = prefs;
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [job, setJob] = useState<(ReadProgress & { kind: 'whole' | 'sample'; startedAt: number }) | null>(null);
  const [now, setNow] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [seed, setSeed] = useState(0);
  const [msg, setMsg] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState(getBrowserGeminiKey);
  const [hasKey, setHasKey] = useState(() => Boolean(getBrowserGeminiKey()));
  const [showKey, setShowKey] = useState(false);
  const [check, setCheck] = useState(getCheckReading);
  const [dict, setDict] = useState(getReadingDict);
  const [samplePlaying, setSamplePlaying] = useState(false);
  const [exporting, setExporting] = useState<string | null>(null);
  const [percent, setPercent] = useState(0);
  const stopRef = useRef(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const sampleUrl = useRef('');
  const sampleAudio = useRef<HTMLAudioElement | null>(null);
  const wholeAudio = useRef<HTMLAudioElement | null>(null);

  // dict nằm trong danh sách phụ thuộc vì cách đọc thay đổi theo từ điển
  const spoken = useMemo(() => planTakes(text).map(prepareForSpeech), [text, dict]);
  const expectedSec = useMemo(() => (spoken.reduce((s, t) => s + countSyllables(t), 0) / spm) * 60, [spoken, spm]);
  const source = `${voice}::${seed}::${spoken.join('\n')}`;
  const fresh = result?.source === source;
  const busy = Boolean(job || exporting);

  // Đồng hồ chạy thật trong lúc đọc
  useEffect(() => {
    if (!job) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => {
      clearInterval(t);
      window.removeEventListener('beforeunload', warn);
    };
  }, [Boolean(job)]);

  const updatePrefs = (patch: Partial<typeof prefs>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    try {
      localStorage.setItem(PREFS, JSON.stringify(next));
    } catch {
      // trình duyệt chặn lưu trữ: bỏ qua
    }
  };

  // Từ điển và khóa Gemini dùng chung với bước 03. Giọng đọc
  useEffect(() => {
    const sync = () => {
      setCheck(getCheckReading());
      setDict(getReadingDict());
    };
    window.addEventListener(READING_SETTINGS_EVENT, sync);
    return () => window.removeEventListener(READING_SETTINGS_EVENT, sync);
  }, []);
  useEffect(() => {
    if (active) {
      setKeyInput(getBrowserGeminiKey());
      setHasKey(Boolean(getBrowserGeminiKey()));
    } else {
      sampleAudio.current?.pause();
      wholeAudio.current?.pause();
    }
  }, [active]);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setMsg(null);
    try {
      const r = await localUpload('docx', [file]);
      if (!r.docText) throw new Error('Tệp này không có chữ để đọc.');
      setText(r.docText);
      setTitle(file.name.replace(/\.[^.]+$/, ''));
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Không đọc được tệp.');
    }
  };

  const run = async (kind: 'whole' | 'sample', useSeed = seed) => {
    if (!getBrowserGeminiKey()) {
      setShowKey(true);
      setMsg('Cần nhập khóa Gemini trước khi tạo giọng đọc.');
      return;
    }
    setMsg(null);
    setStopping(false);
    sampleAudio.current?.pause();
    wholeAudio.current?.pause();
    stopRef.current = false;
    const startedAt = Date.now();
    setNow(startedAt);
    const onProgress = (p: ReadProgress) => setJob({ ...p, kind, startedAt });
    try {
      const reading = await readWhole(voice, kind === 'sample' ? SAMPLE : text, {
        seed: useSeed,
        isStopped: () => stopRef.current,
        onProgress,
      });
      const audioSec = reading.parts.reduce((s, p) => s + p.pcm.length / p.rate, 0);
      const pcm = await renderWhole(reading, spm, () => onProgress({ ratio: 1, audioSec, resumedRatio: 0, resumedSec: 0, phase: 'Đang ghép thành một bài' }));
      const url = URL.createObjectURL(wavBlob(pcm));
      if (kind === 'sample') {
        if (sampleUrl.current) URL.revokeObjectURL(sampleUrl.current);
        sampleUrl.current = url;
        const a = sampleAudio.current;
        if (a) {
          a.src = url;
          a.play().then(() => setSamplePlaying(true)).catch(() => undefined);
        }
      } else {
        if (result) URL.revokeObjectURL(result.url);
        setResult({
          source: `${voice}::${useSeed}::${spoken.join('\n')}`,
          reading,
          pcm,
          url,
          tookSec: (Date.now() - startedAt) / 1000,
        });
      }
    } catch (e) {
      const kept = kind === 'whole' ? ' Phần đã đọc được giữ lại, bấm "Đọc cả bài" để làm tiếp.' : '';
      if (e instanceof StoppedError) setMsg(`Đã dừng.${kept}`);
      else setMsg(`${(e instanceof Error ? e.message : 'Lỗi khi tạo giọng đọc').replace(/[.\s]+$/, '')}.${kept}`);
    } finally {
      setJob(null);
    }
  };

  const changeSpeed = async (next: number) => {
    updatePrefs({ spm: next });
    if (!result) return;
    wholeAudio.current?.pause();
    setExporting('speed');
    setPercent(0);
    try {
      const pcm = await renderWhole(result.reading, next, (r) => setPercent(Math.round(r * 100)));
      URL.revokeObjectURL(result.url);
      setResult({ ...result, pcm, url: URL.createObjectURL(wavBlob(pcm)) });
    } finally {
      setExporting(null);
    }
  };

  const download = async (kind: 'mp3' | 'wav') => {
    if (!result) return;
    setMsg(null);
    setExporting(kind);
    setPercent(0);
    try {
      const blob = kind === 'wav' ? wavBlob(result.pcm) : await mp3Blob(result.pcm, (r) => setPercent(Math.round(r * 100)));
      saveBlob(blob, `${safeName(title || text.trim().split('\n')[0])}.${kind}`);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Không xuất được tệp âm thanh.');
    } finally {
      setExporting(null);
    }
  };

  const elapsed = job ? Math.max(0, (now - job.startedAt) / 1000) : 0;
  const rate = job && elapsed > 1 ? Math.max(0, job.audioSec - job.resumedSec) / elapsed : 0;
  // Chỉ ước thời gian còn lại khi đã có số đo thật
  const gained = job ? job.ratio - job.resumedRatio : 0;
  const remain = job && job.audioSec > job.resumedSec && gained > 0 && job.ratio < 1 ? (elapsed / gained) * (1 - job.ratio) : null;
  const pct = job ? Math.floor(job.ratio * 100) : 0;
  const card = 'bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-4';
  const option = (on: boolean) =>
    `rounded-lg border px-3 py-2 text-left text-xs transition-colors disabled:opacity-50 ${
      on ? 'bg-blue-950/50 border-blue-500 text-white' : 'bg-[#0B1120] border-slate-800 text-slate-300 hover:border-slate-700'
    }`;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] gap-5 items-start">
      <audio ref={sampleAudio} onPause={() => setSamplePlaying(false)} onEnded={() => setSamplePlaying(false)} />

      <div className="space-y-5 min-w-0">
        <section className={card}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-display font-semibold text-white">Chuyển văn bản thành giọng nói</h2>
            <button
              type="button"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              className="flex items-center gap-2 px-3 py-2 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-100"
            >
              <FileText className="w-3.5 h-3.5" /> Mở file Word, TXT
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".docx,.txt,.md"
              className="hidden"
              onChange={(e) => {
                void handleFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>
          <textarea
            aria-label="Văn bản cần đọc"
            value={text}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
            placeholder="Dán văn bản cần đọc vào đây…"
            className="w-full h-72 resize-y rounded-lg bg-[#0B1120] border border-slate-800 px-3 py-2.5 text-sm text-slate-200 leading-relaxed focus:outline-none focus:border-blue-500 disabled:opacity-70"
          />
          <p className="text-xs text-slate-400">
            {spoken.length
              ? `Thời lượng bài đọc khoảng ${clock(expectedSec)} · cần ít nhất ${spoken.length} lượt đọc Gemini`
              : 'Chữ viết tắt của ngành (VKSND, KSV, CQĐT…) và ngày tháng được tự đọc thành chữ đầy đủ.'}
          </p>
          <p className="text-xs text-amber-200/90">
            Văn bản được gửi tới Gemini của Google để đọc. Không dán tài liệu mật hoặc thông tin cá nhân trong hồ sơ vụ án.
          </p>

          {msg && (
            <div role="alert" className="flex items-start gap-2.5 bg-red-950/60 border border-red-700/60 text-red-100 px-3 py-2.5 rounded-lg text-xs leading-relaxed">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
              <span className="min-w-0 break-words">{msg}</span>
            </div>
          )}

          {job ? (
            <div className="space-y-2.5 rounded-lg border border-slate-800 bg-[#0B1120] p-4">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-sm font-semibold text-white">
                  {job.kind === 'sample' ? 'Đang tạo câu nghe thử' : job.phase}
                </span>
                <span className="font-mono-tabular text-lg font-semibold text-blue-300">{pct}%</span>
              </div>
              <div role="progressbar" aria-label="Tiến độ đọc" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className="h-2 rounded-full bg-slate-800 overflow-hidden">
                <div className="h-full bg-blue-500 transition-[width] duration-300" style={{ width: `${pct}%` }} />
              </div>
              <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                {[
                  ['Đã chạy', clock(elapsed)],
                  ['Âm thanh đã đọc', clock(job.audioSec)],
                  ['Tốc độ xử lý', rate ? `${rate.toFixed(1).replace('.', ',')} giây đọc/giây` : 'Chờ kết quả đầu'],
                  ['Còn khoảng', remain === null ? '–' : clock(remain)],
                ].map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-slate-400">{k}</dt>
                    <dd className="font-mono-tabular text-slate-100 mt-0.5">{v}</dd>
                  </div>
                ))}
              </dl>
              <button
                type="button"
                disabled={stopping}
                onClick={() => {
                  stopRef.current = true;
                  setStopping(true);
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-60 text-slate-100"
              >
                {stopping ? 'Đang dừng, chờ Gemini trả nốt phần dở…' : 'Dừng'}
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={busy || !spoken.length || fresh}
                onClick={() => run('whole')}
                className="flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-500 disabled:bg-slate-800 disabled:text-slate-500 text-white"
              >
                <Mic className="w-4 h-4" /> {fresh ? 'Đã đọc xong' : 'Đọc cả bài'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => (samplePlaying ? sampleAudio.current?.pause() : run('sample'))}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-100"
              >
                {samplePlaying ? <Square className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                {samplePlaying ? 'Dừng nghe thử' : 'Nghe thử giọng'}
              </button>
              {fresh && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const next = seed + 100;
                    setSeed(next);
                    void run('whole', next);
                  }}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-100"
                >
                  <RefreshCw className="w-4 h-4" /> Đọc lại từ đầu
                </button>
              )}
            </div>
          )}
        </section>

        {result && !job && (
          <section className={card}>
            <h3 className="text-sm font-semibold text-white">Cả bài · {clock(result.pcm.pcm.length / result.pcm.rate)}</h3>
            {!fresh && <p className="text-xs text-amber-200">Đây là bản đọc trước khi sửa chữ hoặc đổi giọng. Bấm "Đọc cả bài" để làm bản mới.</p>}
            <audio ref={wholeAudio} src={result.url} controls className="w-full" onPlay={() => sampleAudio.current?.pause()} />
            <div className="flex flex-wrap items-center gap-2.5">
              {(['mp3', 'wav'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  disabled={busy}
                  onClick={() => download(k)}
                  className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold text-white disabled:opacity-50 ${
                    k === 'mp3' ? 'bg-blue-600 hover:bg-blue-500' : 'bg-slate-800 hover:bg-slate-700'
                  }`}
                >
                  <Download className="w-3.5 h-3.5" />
                  {exporting === 'mp3' && k === 'mp3' ? `Đang tạo MP3 ${percent}%` : `Tải ${k.toUpperCase()}`}
                </button>
              ))}
              {exporting === 'speed' && <span className="text-xs text-slate-300">Đang đổi tốc độ {percent}%</span>}
            </div>
            <p className="text-xs text-slate-400">
              Xử lý hết {clock(result.tookSec)}.
              {result.reading.parts.length > 1 &&
                (result.reading.gapAfter <= 1
                  ? ' Đã đo: giọng đều từ đầu đến cuối.'
                  : ' Đã đo: còn chỗ giọng hơi lệch, nên nghe lại hoặc bấm "Đọc lại từ đầu".')}
            </p>
            {result.reading.notes.length > 0 && (
              <p className="text-xs text-amber-200 leading-relaxed">Nên nghe lại, nghi đọc chưa chuẩn: {result.reading.notes.join('; ')}</p>
            )}
          </section>
        )}
      </div>

      <div className="space-y-5 min-w-0">
        {(!hasKey || showKey) && (
          <section className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-5 space-y-3">
            <h3 className="text-sm font-semibold text-amber-100">Khóa Gemini</h3>
            <p className="text-xs text-amber-200 leading-relaxed">
              Khóa chỉ lưu trên máy này, lấy tại{' '}
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer" className="underline">
                aistudio.google.com/apikey
              </a>
              .
            </p>
            <div className="flex gap-2">
              <input
                type="password"
                autoComplete="off"
                aria-label="Khóa Gemini"
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder="Dán khóa Gemini"
                className="flex-1 min-w-0 rounded bg-[#0B1120] border border-slate-700 px-2 py-2 text-xs text-slate-200 focus:outline-none focus:border-amber-400"
              />
              <button
                type="button"
                onClick={() => {
                  setBrowserGeminiKey(keyInput);
                  setHasKey(Boolean(keyInput.trim()));
                  setShowKey(false);
                  setMsg(null);
                }}
                className="px-3 py-2 rounded text-xs font-semibold bg-amber-500 hover:bg-amber-400 text-slate-900"
              >
                Lưu khóa
              </button>
            </div>
          </section>
        )}

        <section className={card}>
          <h3 className="text-sm font-semibold text-white">Tốc độ đọc</h3>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="radiogroup" aria-label="Tốc độ đọc">
            {SPEEDS.map((s) => (
              <button key={s.spm} type="button" role="radio" aria-checked={spm === s.spm} disabled={busy} onClick={() => changeSpeed(s.spm)} className={option(spm === s.spm)}>
                <span className="block font-semibold">{s.label}</span>
                <span className="text-slate-400">{s.spm} tiếng/phút</span>
              </button>
            ))}
          </div>
          <p className="text-xs text-slate-400">Đổi tốc độ sau khi đọc không tốn thêm lượt Gemini.</p>
        </section>

        {(['nam', 'nữ'] as const).map((g) => (
          <section key={g} className={card}>
            <h3 className="text-sm font-semibold text-white">Giọng {g}</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="radiogroup" aria-label={`Giọng ${g}`}>
              {VOICES.filter((v) => v.gender === g).map((v) => (
                <button key={v.id} type="button" role="radio" aria-checked={voice === v.id} disabled={busy} onClick={() => updatePrefs({ voice: v.id })} className={option(voice === v.id)}>
                  <span className="block font-semibold">{v.name}</span>
                  <span className="text-slate-400">{v.desc}</span>
                </button>
              ))}
            </div>
          </section>
        ))}

        <section className={card}>
          <h3 className="text-sm font-semibold text-white">Đọc đúng chữ</h3>
          <label className="flex items-start gap-2 text-xs text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5"
              disabled={busy}
              checked={check}
              onChange={(e) => setCheckReading(e.target.checked)}
            />
            <span>Tự nghe lại để soát lỗi đọc (chậm hơn, tốn thêm lượt Gemini)</span>
          </label>
          <div className="space-y-1.5">
            <label htmlFor="tts-dict" className="block text-xs text-slate-300">
              Từ điển cách đọc, mỗi dòng: chữ viết = cách đọc
            </label>
            <textarea
              id="tts-dict"
              rows={3}
              disabled={busy}
              value={dict}
              onChange={(e) => setReadingDict(e.target.value)}
              placeholder={'TTHC = thủ tục hành chính\nQLAHS = quản lý án hình sự'}
              className="w-full rounded-lg bg-[#0B1120] border border-slate-800 px-3 py-2 text-xs text-slate-200 leading-relaxed focus:outline-none focus:border-blue-500"
            />
          </div>
          {hasKey && !showKey && (
            <button type="button" onClick={() => setShowKey(true)} className="text-xs text-blue-300 hover:text-blue-200 underline">
              Đổi khóa Gemini
            </button>
          )}
        </section>
      </div>
    </div>
  );
};
