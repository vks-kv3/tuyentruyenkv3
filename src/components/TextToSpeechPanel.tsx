import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Download, FileText, Loader2, Mic, Play, RefreshCw, Square } from 'lucide-react';
import { browserTts, getBrowserGeminiKey, respeedClips, setBrowserGeminiKey, takeReadingNotes } from '../lib/browserTts';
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
import { clipPcm, joinPcm, mp3Blob, safeName, saveBlob, splitForSpeech, wavBlob, type SplitMode } from '../lib/textToSpeech';
import { countSyllables } from '../lib/voiceDsp';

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

interface Clip {
  url: string;
  durationSec: number;
  notes: string[];
}

function loadPrefs(): { voice: string; spm: number; mode: SplitMode } {
  let p: { voice?: string; spm?: number; mode?: SplitMode } = {};
  try {
    p = JSON.parse(localStorage.getItem(PREFS) || '{}');
  } catch {
    // dùng mặc định
  }
  return {
    voice: VOICES.some((v) => v.id === p.voice) ? p.voice! : 'Charon',
    spm: SPEEDS.some((s) => s.spm === p.spm) ? p.spm! : 215,
    mode: p.mode === 'paragraph' ? 'paragraph' : 'auto',
  };
}

function clock(sec: number): string {
  const s = Math.round(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Âm thanh được nhớ theo giọng và chữ sẽ đọc, nên sửa một đoạn thì chỉ đoạn đó phải đọc lại. */
const clipKey = (voice: string, text: string) => `${voice}::${prepareForSpeech(text)}`;

export const TextToSpeechPanel: React.FC<{ active: boolean }> = ({ active }) => {
  const [prefs, setPrefs] = useState(loadPrefs);
  const { voice, spm, mode } = prefs;
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [clips, setClips] = useState<Record<string, Clip>>({});
  const [running, setRunning] = useState<{ done: number; total: number; index: number } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [keyInput, setKeyInput] = useState(getBrowserGeminiKey);
  const [hasKey, setHasKey] = useState(() => Boolean(getBrowserGeminiKey()));
  const [showKey, setShowKey] = useState(false);
  const [check, setCheck] = useState(getCheckReading);
  const [dict, setDict] = useState(getReadingDict);
  const [playing, setPlaying] = useState<string | null>(null);
  const [merged, setMerged] = useState<{ url: string; durationSec: number } | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);
  const [percent, setPercent] = useState(0);
  const stopRef = useRef(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const clipAudio = useRef<HTMLAudioElement | null>(null);
  const mergedAudio = useRef<HTMLAudioElement | null>(null);

  // dict nằm trong danh sách phụ thuộc vì khóa nhớ tính theo cách đọc sau khi áp dụng từ điển
  const units = useMemo(
    () => splitForSpeech(text, mode).map((t) => ({ text: t, key: clipKey(voice, t) })),
    [text, mode, voice, dict]
  );
  const syllables = useMemo(() => units.reduce((s, u) => s + countSyllables(prepareForSpeech(u.text)), 0), [units]);
  const ready = units.filter((u) => clips[u.key]);
  const allReady = units.length > 0 && ready.length === units.length;
  const busy = Boolean(running || exporting);
  const gapSec = mode === 'paragraph' ? 0.6 : 0.4;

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
      clipAudio.current?.pause();
      mergedAudio.current?.pause();
    }
  }, [active]);

  // Ghép bản nghe toàn bài mỗi khi đã đủ các đoạn
  const mergeKey = allReady && !running ? units.map((u) => clips[u.key].url).join('|') + gapSec : '';
  useEffect(() => {
    setMerged(null);
    if (!mergeKey) return;
    let cancelled = false;
    let url = '';
    (async () => {
      const pcm = joinPcm(await Promise.all(units.map((u) => clipPcm(clips[u.key].url))), gapSec);
      if (cancelled) return;
      url = URL.createObjectURL(wavBlob(pcm));
      setMerged({ url, durationSec: pcm.pcm.length / pcm.rate });
    })().catch((e) => !cancelled && setMsg(e instanceof Error ? e.message : 'Không ghép được các đoạn.'));
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mergeKey]);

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

  const speakUnits = async (list: typeof units) => {
    if (!getBrowserGeminiKey()) {
      setShowKey(true);
      setMsg('Cần nhập khóa Gemini trước khi tạo giọng đọc.');
      return;
    }
    setMsg(null);
    clipAudio.current?.pause();
    mergedAudio.current?.pause();
    stopRef.current = false;
    let done = 0;
    try {
      for (const u of list) {
        if (stopRef.current) break;
        setRunning({ done, total: list.length, index: units.indexOf(u) });
        takeReadingNotes();
        const c = await browserTts(voice, u.text, spm);
        const notes = takeReadingNotes();
        setClips((prev) => ({ ...prev, [u.key]: { ...c, notes } }));
        done++;
      }
    } catch (e) {
      const why = e instanceof Error ? e.message : 'Lỗi khi tạo giọng đọc.';
      setMsg(list.length > 1 ? `Đã đọc được ${done}/${list.length} đoạn thì dừng: ${why.replace(/[.\s]+$/, '')}. Các đoạn đã đọc vẫn được giữ, bấm "Đọc tiếp" để làm phần còn lại.` : why);
    } finally {
      setRunning(null);
    }
  };

  const changeSpeed = (next: number) => {
    updatePrefs({ spm: next });
    const keys = Object.keys(clips);
    const out = respeedClips(keys.map((k) => clips[k].url), next);
    setClips((prev) => {
      const copy = { ...prev };
      keys.forEach((k, i) => {
        const c = out[i];
        if (c && copy[k]) copy[k] = { ...copy[k], ...c };
      });
      return copy;
    });
    clipAudio.current?.pause();
  };

  const togglePlay = (key: string) => {
    const a = clipAudio.current;
    if (!a) return;
    if (playing === key) {
      a.pause();
      return;
    }
    mergedAudio.current?.pause();
    a.src = clips[key].url;
    a.play().then(() => setPlaying(key)).catch(() => setPlaying(null));
  };

  const baseName = safeName(title || units[0]?.text || '');
  const download = async (kind: 'mp3' | 'wav', index?: number) => {
    setMsg(null);
    const id = `${kind}${index ?? ''}`;
    setExporting(id);
    setPercent(0);
    try {
      const list = index === undefined ? units : [units[index]];
      const pcm = joinPcm(await Promise.all(list.map((u) => clipPcm(clips[u.key].url))), gapSec);
      const blob = kind === 'wav' ? wavBlob(pcm) : await mp3Blob(pcm, (r) => setPercent(Math.round(r * 100)));
      const name = index === undefined ? baseName : `${String(index + 1).padStart(2, '0')} - ${safeName(units[index].text, 40)}`;
      saveBlob(blob, `${name}.${kind}`);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Không xuất được tệp âm thanh.');
    } finally {
      setExporting(null);
    }
  };

  const missing = units.filter((u) => !clips[u.key]);
  const card = 'bg-[#0F172A] border border-slate-800 rounded-xl p-5 space-y-4';
  const option = (on: boolean) =>
    `rounded-lg border px-3 py-2 text-left text-xs transition-colors disabled:opacity-50 ${
      on ? 'bg-blue-950/50 border-blue-500 text-white' : 'bg-[#0B1120] border-slate-800 text-slate-300 hover:border-slate-700'
    }`;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] gap-5 items-start">
      <audio
        ref={clipAudio}
        onPause={() => setPlaying(null)}
        onEnded={() => setPlaying(null)}
      />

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
            {units.length
              ? `Thời lượng khoảng ${clock((syllables / spm) * 60)} · chia thành ${units.length} đoạn`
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

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={busy || !missing.length}
              onClick={() => speakUnits(missing)}
              className="flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-500 disabled:bg-slate-800 disabled:text-slate-500 text-white"
            >
              {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mic className="w-4 h-4" />}
              {running
                ? `Đang đọc (${running.done + 1}/${running.total})…`
                : allReady
                ? 'Đã đọc xong'
                : ready.length
                ? `Đọc tiếp (còn ${missing.length} đoạn)`
                : 'Tạo giọng đọc'}
            </button>
            {running && (
              <button
                type="button"
                onClick={() => {
                  stopRef.current = true;
                }}
                className="px-4 py-2.5 rounded-lg text-sm font-medium bg-slate-800 hover:bg-slate-700 text-slate-100"
              >
                Dừng sau đoạn này
              </button>
            )}
            {!running && units.length > 1 && !ready.length && (
              <button
                type="button"
                disabled={busy}
                onClick={() => speakUnits(units.slice(0, 1))}
                className="px-4 py-2.5 rounded-lg text-sm font-medium bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-100"
              >
                Đọc thử đoạn đầu
              </button>
            )}
          </div>
        </section>

        {merged && (
          <section className={card}>
            <h3 className="text-sm font-semibold text-white">Toàn bài · {clock(merged.durationSec)}</h3>
            <audio
              ref={mergedAudio}
              src={merged.url}
              controls
              className="w-full"
              onPlay={() => clipAudio.current?.pause()}
            />
            <div className="flex flex-wrap gap-2.5">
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
                  {exporting === k ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  {exporting === k && k === 'mp3' ? `Đang tạo MP3 ${percent}%` : `Tải ${k.toUpperCase()}`}
                </button>
              ))}
            </div>
          </section>
        )}

        {units.length > 0 && (ready.length > 0 || running) && (
          <section className={card}>
            <h3 className="text-sm font-semibold text-white">
              Từng đoạn ({ready.length}/{units.length})
            </h3>
            <ol className="space-y-2">
              {units.map((u, i) => {
                const c = clips[u.key];
                const reading = running?.index === i;
                return (
                  <li key={`${i}-${u.key}`} className="rounded-lg border border-slate-800 bg-[#0B1120] p-3 space-y-2">
                    <div className="flex items-start gap-3">
                      <span className="font-mono-tabular text-xs text-slate-500 pt-0.5">{String(i + 1).padStart(2, '0')}</span>
                      <p className="flex-1 min-w-0 text-xs text-slate-300 leading-relaxed line-clamp-2">{u.text}</p>
                      <span className="font-mono-tabular text-xs text-slate-400 pt-0.5">
                        {reading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : c ? clock(c.durationSec) : '–'}
                      </span>
                    </div>
                    {c && !reading && (
                      <div className="flex flex-wrap gap-2 pl-7">
                        <button type="button" onClick={() => togglePlay(u.key)} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 text-xs">
                          {playing === u.key ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                          {playing === u.key ? 'Dừng' : 'Nghe'}
                        </button>
                        <button type="button" disabled={busy} onClick={() => download('mp3', i)} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-xs">
                          {exporting === `mp3${i}` ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />} MP3
                        </button>
                        <button type="button" disabled={busy} onClick={() => speakUnits([u])} className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-xs">
                          <RefreshCw className="w-3 h-3" /> Đọc lại
                        </button>
                      </div>
                    )}
                    {c && c.notes.length > 0 && (
                      <p className="pl-7 text-xs text-amber-200 leading-relaxed">Nên nghe lại, nghi đọc chưa chuẩn: {c.notes.join('; ')}</p>
                    )}
                  </li>
                );
              })}
            </ol>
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
          <h3 className="text-sm font-semibold text-white">Cách chia đoạn</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="radiogroup" aria-label="Cách chia đoạn">
            <button type="button" role="radio" aria-checked={mode === 'auto'} disabled={busy} onClick={() => updatePrefs({ mode: 'auto' })} className={option(mode === 'auto')}>
              <span className="block font-semibold">Tự động</span>
              <span className="text-slate-400">Mỗi đoạn khoảng 1 phút</span>
            </button>
            <button type="button" role="radio" aria-checked={mode === 'paragraph'} disabled={busy} onClick={() => updatePrefs({ mode: 'paragraph' })} className={option(mode === 'paragraph')}>
              <span className="block font-semibold">Mỗi đoạn văn một tệp</span>
              <span className="text-slate-400">Tiện ghép theo từng cảnh video</span>
            </button>
          </div>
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
