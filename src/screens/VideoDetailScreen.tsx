import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Captions,
  CheckCircle2,
  ExternalLink,
  Gauge,
  Languages,
  Loader2,
  Mic,
  MicOff,
  Scissors,
  Upload,
  Wand2,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  evaluateVideoWithDecisionApi,
  fetchYouTubeVideoTranscript,
  getVideoDetail,
  saveVideoTranscriptAndDissect,
  transcribeUploadedAudio,
} from '../api';
import { useApp } from '../context/AppContext';
import { getAuthBearerToken } from '../lib/firebase';
import {
  DecisionAnswer,
  DissectionSectionName,
  VideoDetailResponse,
} from '../types';
import {
  formatCompactNumber,
  formatDateShort,
  formatDuration,
  formatRelScore,
  formatVideoLabel,
} from '../utils/format';
import { float32ToBase64Pcm16, Pcm24kPlayer } from '../utils/liveAudio';

const SECTION_STYLE: Record<
  DissectionSectionName,
  { label: string; badge: string; border: string }
> = {
  hook: {
    label: 'Hook',
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
    border: 'border-l-emerald-500',
  },
  context: {
    label: 'Context',
    badge: 'bg-blue-500/15 text-blue-300 border-blue-500/35',
    border: 'border-l-blue-500',
  },
  story: {
    label: 'Story',
    badge: 'bg-slate-600/25 text-slate-200 border-slate-500/40',
    border: 'border-l-slate-400',
  },
  twist: {
    label: 'Twist',
    badge: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
    border: 'border-l-amber-500',
  },
  payoff: {
    label: 'Payoff',
    badge: 'bg-violet-500/15 text-violet-300 border-violet-500/35',
    border: 'border-l-violet-500',
  },
  other: {
    label: 'Lainnya',
    badge: 'bg-slate-700/35 text-slate-300 border-slate-600/40',
    border: 'border-l-slate-600',
  },
};

const TARGET_LANGUAGES = [
  { code: 'en', label: 'Inggris (English)' },
  { code: 'id', label: 'Indonesia' },
  { code: 'ja', label: 'Jepang (Japanese)' },
  { code: 'ko', label: 'Korea (Korean)' },
  { code: 'es', label: 'Spanyol (Spanish)' },
  { code: 'fr', label: 'Prancis (French)' },
];

export function VideoDetailScreen() {
  const {
    selectedVideoId,
    videos,
    channels,
    openScriptReviser,
    setActiveScreen,
    pushToast,
  } = useApp();
  const video = videos.find((v) => v.id === selectedVideoId) || videos[0] || null;
  const channel = video ? channels.find((c) => c.id === video.channel_id) : null;

  const [detail, setDetail] = useState<VideoDetailResponse | null>(null);
  const [transcriptDraft, setTranscriptDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [fetchingCaptions, setFetchingCaptions] = useState(false);
  const [dissecting, setDissecting] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [transcribingFile, setTranscribingFile] = useState(false);

  // Live Transcribe (gemini-3.5-transcribe-live)
  const [liveTranscribing, setLiveTranscribing] = useState(false);
  const [interimText, setInterimText] = useState('');
  const liveTranscribeWsRef = useRef<WebSocket | null>(null);
  const transcribeCtxRef = useRef<AudioContext | null>(null);
  const transcribeStreamRef = useRef<MediaStream | null>(null);

  // Live Speech Translation (gemini-3.5-live-translate-preview)
  const [translateTarget, setTranslateTarget] = useState('en');
  const [liveTranslating, setLiveTranslating] = useState(false);
  const [inputSpokenText, setInputSpokenText] = useState('');
  const [translatedSpokenText, setTranslatedSpokenText] = useState('');
  const translateWsRef = useRef<WebSocket | null>(null);
  const translateCtxRef = useRef<AudioContext | null>(null);
  const translateStreamRef = useRef<MediaStream | null>(null);
  const player24kRef = useRef<Pcm24kPlayer | null>(null);

  useEffect(() => {
    if (!video) return;
    let cancelled = false;
    setLoading(true);
    void getVideoDetail(video)
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
        setTranscriptDraft(res.transcript || '');
      })
      .catch((err) => {
        if (!cancelled) {
          pushToast({
            type: 'error',
            title: 'Gagal memuat detail video',
            message: err instanceof Error ? err.message : 'Periksa koneksi Firestore.',
          });
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [video?.id]);

  // Cleanup WebSockets & AudioContexts on unmount
  useEffect(() => {
    return () => {
      stopLiveTranscribe();
      stopLiveTranslate();
    };
  }, []);

  const stopLiveTranscribe = () => {
    try {
      liveTranscribeWsRef.current?.close();
    } catch {
      // Ignore
    }
    liveTranscribeWsRef.current = null;
    try {
      transcribeStreamRef.current?.getTracks().forEach((t) => t.stop());
    } catch {
      // Ignore
    }
    transcribeStreamRef.current = null;
    if (transcribeCtxRef.current && transcribeCtxRef.current.state !== 'closed') {
      void transcribeCtxRef.current.close();
    }
    transcribeCtxRef.current = null;
    setLiveTranscribing(false);
    setInterimText('');
  };

  const startLiveTranscribe = async () => {
    try {
      const token = await getAuthBearerToken();
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(
        `${proto}//${location.host}/ws/live-transcribe?token=${encodeURIComponent(token)}`
      );
      liveTranscribeWsRef.current = ws;

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      transcribeStreamRef.current = stream;
      const inputCtx = new AudioContext({ sampleRate: 16000 });
      transcribeCtxRef.current = inputCtx;

      const source = inputCtx.createMediaStreamSource(stream);
      const processor = inputCtx.createScriptProcessor(4096, 1, 1);
      source.connect(processor);
      processor.connect(inputCtx.destination);

      processor.onaudioprocess = (e) => {
        const socket = liveTranscribeWsRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) return;
        const base64 = float32ToBase64Pcm16(e.inputBuffer.getChannelData(0));
        socket.send(JSON.stringify({ audio: base64 }));
      };

      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data) as {
          interimTranscript?: string;
          transcript?: string;
          error?: string;
        };
        if (msg.error) {
          pushToast({ type: 'error', title: 'Live Transcribe Error', message: msg.error });
          stopLiveTranscribe();
          return;
        }
        if (msg.interimTranscript !== undefined) {
          setInterimText(msg.interimTranscript);
        }
        if (msg.transcript) {
          setInterimText('');
          setTranscriptDraft((prev) =>
            prev ? `${prev.trim()} ${msg.transcript!.trim()}` : msg.transcript!.trim()
          );
        }
      };

      let opened = false;
      ws.onopen = () => {
        opened = true;
      };

      ws.onerror = () => {
        // Defer error toast/cleanup to onclose for accurate close diagnostics
      };

      ws.onclose = (ev) => {
        if (ev.code === 1000 || !liveTranscribeWsRef.current) return;
        pushToast({
          type: 'error',
          title: 'WebSocket Live Transcribe terputus',
          message: !opened
            ? `Koneksi ditutup sebelum terbuka (kode ${ev.code || 1006}). Periksa koneksi atau muat ulang.`
            : `Koneksi terputus tiba-tiba (kode ${ev.code}${ev.reason ? `: ${ev.reason}` : ''}).`,
        });
        stopLiveTranscribe();
      };

      setLiveTranscribing(true);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal memulai mikrofon Live Transcribe',
        message: err instanceof Error ? err.message : 'Pastikan izin mikrofon diizinkan.',
      });
      stopLiveTranscribe();
    }
  };

  const stopLiveTranslate = () => {
    try {
      translateWsRef.current?.close();
    } catch {
      // Ignore
    }
    translateWsRef.current = null;
    try {
      translateStreamRef.current?.getTracks().forEach((t) => t.stop());
    } catch {
      // Ignore
    }
    translateStreamRef.current = null;
    if (translateCtxRef.current && translateCtxRef.current.state !== 'closed') {
      void translateCtxRef.current.close();
    }
    translateCtxRef.current = null;
    player24kRef.current?.close();
    player24kRef.current = null;
    setLiveTranslating(false);
  };

  const startLiveTranslate = async () => {
    try {
      const token = await getAuthBearerToken();
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(
        `${proto}//${location.host}/ws/live-translate?token=${encodeURIComponent(
          token
        )}&target=${encodeURIComponent(translateTarget)}`
      );
      translateWsRef.current = ws;
      player24kRef.current = new Pcm24kPlayer();

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      translateStreamRef.current = stream;
      const inputCtx = new AudioContext({ sampleRate: 16000 });
      translateCtxRef.current = inputCtx;

      const source = inputCtx.createMediaStreamSource(stream);
      const processor = inputCtx.createScriptProcessor(4096, 1, 1);
      source.connect(processor);
      processor.connect(inputCtx.destination);

      processor.onaudioprocess = (e) => {
        const socket = translateWsRef.current;
        if (!socket || socket.readyState !== WebSocket.OPEN) return;
        const base64 = float32ToBase64Pcm16(e.inputBuffer.getChannelData(0));
        socket.send(JSON.stringify({ audio: base64 }));
      };

      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data) as {
          audio?: string;
          inputTranscript?: string;
          outputTranscript?: string;
          interrupted?: boolean;
          error?: string;
        };
        if (msg.error) {
          pushToast({ type: 'error', title: 'Live Translate Error', message: msg.error });
          stopLiveTranslate();
          return;
        }
        if (msg.interrupted) {
          player24kRef.current?.interrupt();
        }
        if (msg.audio) {
          player24kRef.current?.enqueue(msg.audio);
        }
        if (msg.inputTranscript) {
          setInputSpokenText((prev) => `${prev} ${msg.inputTranscript}`.trim());
        }
        if (msg.outputTranscript) {
          setTranslatedSpokenText((prev) => `${prev} ${msg.outputTranscript}`.trim());
        }
      };

      let opened = false;
      ws.onopen = () => {
        opened = true;
      };

      ws.onerror = () => {
        // Defer error toast/cleanup to onclose for accurate close diagnostics
      };

      ws.onclose = (ev) => {
        if (ev.code === 1000 || !translateWsRef.current) return;
        pushToast({
          type: 'error',
          title: 'WebSocket Live Translate terputus',
          message: !opened
            ? `Koneksi ditutup sebelum terbuka (kode ${ev.code || 1006}). Periksa koneksi atau muat ulang.`
            : `Koneksi terputus tiba-tiba (kode ${ev.code}${ev.reason ? `: ${ev.reason}` : ''}).`,
        });
        stopLiveTranslate();
      };

      setInputSpokenText('');
      setTranslatedSpokenText('');
      setLiveTranslating(true);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal memulai Penerjemah Suara Live',
        message: err instanceof Error ? err.message : 'Pastikan izin mikrofon diizinkan.',
      });
      stopLiveTranslate();
    }
  };

  if (!video) {
    return (
      <div className="rounded-lg border border-slate-800 bg-[#111827] p-10 text-center">
        <p className="text-sm text-slate-400">Pilih video dari Dataset untuk dibedah.</p>
        <button
          type="button"
          onClick={() => setActiveScreen('dataset')}
          className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white"
        >
          Ke Dataset
        </button>
      </div>
    );
  }

  const handleFetchYouTubeCaptions = async () => {
    setFetchingCaptions(true);
    try {
      const updated = await fetchYouTubeVideoTranscript(video);
      setDetail(updated);
      setTranscriptDraft(updated.transcript || '');
      if (updated.transcript) {
        pushToast({
          type: 'success',
          title: 'Transkrip YouTube berhasil ditarik',
          message: 'Subtitle asli video disimpan ke Firestore.',
        });
      } else {
        pushToast({
          type: 'info',
          title: 'Subtitle publik tidak tersedia di YouTube',
          message: 'Gunakan Upload Audio atau Dikte Live untuk menranskripsi.',
        });
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menarik transkrip YouTube',
        message: err instanceof Error ? err.message : 'Coba lagi.',
      });
    } finally {
      setFetchingCaptions(false);
    }
  };

  const handleUploadAudio = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setTranscribingFile(true);
    try {
      const arrayBuf = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuf);
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const base64 = btoa(binary);
      const mimeType = file.type || 'audio/mp3';
      const transcript = await transcribeUploadedAudio(base64, mimeType);
      setTranscriptDraft(transcript);
      pushToast({
        type: 'success',
        title: 'Transkrip audio Gemini 3.5 selesai',
        message: `File ${file.name} berhasil ditranskripsi.`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mentranskripsi file audio',
        message: err instanceof Error ? err.message : 'Periksa format file audio.',
      });
    } finally {
      setTranscribingFile(false);
      e.target.value = '';
    }
  };

  const handleDissect = async () => {
    setDissecting(true);
    try {
      const { dissection } = await saveVideoTranscriptAndDissect(video, transcriptDraft);
      setDetail((prev) =>
        prev
          ? { ...prev, transcript: transcriptDraft, dissection }
          : { video, transcript: transcriptDraft, snapshots: [], dissection }
      );
      pushToast({
        type: 'success',
        title: 'Struktur skrip berhasil dibedah Gemini',
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal membedah skrip',
        message: err instanceof Error ? err.message : 'Coba lagi.',
      });
    } finally {
      setDissecting(false);
    }
  };

  const handleDecisionScore = async () => {
    setDeciding(true);
    try {
      const evaluation = await evaluateVideoWithDecisionApi(video, transcriptDraft);
      setDetail((prev) =>
        prev
          ? { ...prev, decisionScore: evaluation }
          : { video, transcript: transcriptDraft, snapshots: [], decisionScore: evaluation }
      );
      pushToast({
        type: 'success',
        title: 'Skor kalibrasi Gemini Decision 1 selesai',
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menilai dengan Decisions API',
        message: err instanceof Error ? err.message : 'Coba lagi.',
      });
    } finally {
      setDeciding(false);
    }
  };

  const snapshotChartData = (detail?.snapshots || []).map((s) => ({
    date: formatDateShort(s.scraped_at),
    views: s.views,
  }));

  const decisionAnswers = detail?.decisionScore?.answers || {};

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setActiveScreen('dataset')}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-slate-100"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Kembali ke Dataset</span>
          </button>

          {!video.id.startsWith('vid_') && (
            <a
              href={`https://www.youtube.com/shorts/${video.id}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-blue-500/50 hover:text-blue-300"
            >
              <span>Buka Shorts di YouTube</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>

        <div className="space-y-2">
          <h2 className="text-lg font-bold text-slate-100">{video.title}</h2>
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
            <span>{channel?.name || video.channel_id}</span>
            <span>·</span>
            <span className="font-mono text-slate-200 tabular-nums">
              {formatCompactNumber(video.views)} views
            </span>
            <span>·</span>
            <span
              className={`font-mono font-medium tabular-nums ${
                video.label === 'viral'
                  ? 'text-emerald-300'
                  : video.label === 'semi_viral'
                  ? 'text-cyan-300'
                  : video.label === 'flop'
                  ? 'text-rose-300'
                  : 'text-slate-300'
              }`}
            >
              {formatRelScore(video.rel_score)} ({formatVideoLabel(video.label)})
            </span>
            <span>·</span>
            <span className="font-mono tabular-nums">
              {video.duration > 0 ? formatDuration(video.duration) : 'Durasi belum ditarik'}
            </span>
            <span>·</span>
            <span>{video.topic}</span>
          </div>
        </div>
      </section>

      {/* Main Grid: Transcript + Audio Tools | Dissection & Decision Score */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Transcript + Audio Capture + Live Translate */}
        <div className="lg:col-span-6 space-y-6">
          <section className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-slate-100">
                Transkrip & Ekstraksi Audio
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={fetchingCaptions}
                  onClick={() => void handleFetchYouTubeCaptions()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#0B0F17] px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-blue-500/50 hover:text-blue-300 disabled:opacity-50"
                >
                  {fetchingCaptions ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Captions className="h-3.5 w-3.5" />
                  )}
                  <span>Tarik Subtitle YouTube</span>
                </button>

                <label className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#0B0F17] px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-blue-500/50 hover:text-blue-300 cursor-pointer">
                  {transcribingFile ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  <span>{transcribingFile ? 'Mentranskripsi...' : 'Upload Audio'}</span>
                  <input
                    type="file"
                    accept="audio/*,video/mp4,video/webm"
                    className="hidden"
                    disabled={transcribingFile}
                    onChange={(e) => void handleUploadAudio(e)}
                  />
                </label>

                <button
                  type="button"
                  onClick={
                    liveTranscribing ? stopLiveTranscribe : () => void startLiveTranscribe()
                  }
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                    liveTranscribing
                      ? 'border-rose-500/60 bg-rose-500/20 text-rose-200'
                      : 'border-slate-700 bg-[#0B0F17] text-slate-200 hover:border-blue-500/50'
                  }`}
                >
                  {liveTranscribing ? (
                    <MicOff className="h-3.5 w-3.5" />
                  ) : (
                    <Mic className="h-3.5 w-3.5" />
                  )}
                  <span>{liveTranscribing ? 'Stop Dikte' : 'Dikte Live'}</span>
                </button>
              </div>
            </div>

            {loading && !detail ? (
              <div className="h-44 rounded bg-slate-800/50 animate-pulse" />
            ) : (
              <>
                <textarea
                  rows={8}
                  value={transcriptDraft}
                  onChange={(e) => setTranscriptDraft(e.target.value)}
                  placeholder="Belum ada transkrip. Klik 'Tarik Subtitle YouTube', unggah file audio (Gemini 3.5 Transcribe), rekam suara via 'Dikte Live', atau tempel naskah di sini..."
                  className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] p-3.5 text-sm text-slate-100 placeholder:text-slate-500 leading-relaxed focus:border-blue-500 focus:outline-none"
                />
                {interimText && (
                  <p className="text-xs italic text-blue-300">
                    Mendengarkan: {interimText}
                  </p>
                )}
              </>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="font-mono text-xs text-slate-400 tabular-nums">
                {transcriptDraft.trim()
                  ? `${transcriptDraft.trim().split(/\s+/).length} kata`
                  : '0 kata'}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={deciding}
                  onClick={() => void handleDecisionScore()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-blue-500/50 hover:text-blue-300 disabled:opacity-50"
                >
                  {deciding ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Gauge className="h-3.5 w-3.5" />
                  )}
                  <span>Skor Kalibrasi (Decision 1)</span>
                </button>
                <button
                  type="button"
                  disabled={dissecting}
                  onClick={() => void handleDissect()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {dissecting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Scissors className="h-3.5 w-3.5" />
                  )}
                  <span>Simpan & Bedah Skrip</span>
                </button>
                <button
                  type="button"
                  disabled={!transcriptDraft.trim()}
                  onClick={() =>
                    openScriptReviser({
                      title: video.title,
                      topic: detail?.dissection?.topic || video.topic,
                      niche: channel?.niche,
                      script: transcriptDraft.trim(),
                      sourceLabel: `Bedah Video: ${video.title}`,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-xs font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-45 transition-colors"
                >
                  <Wand2 className="h-3.5 w-3.5" />
                  <span>Revisi Skrip</span>
                </button>
              </div>
            </div>
          </section>

          {/* Live Speech-to-Speech Translation (gemini-3.5-live-translate-preview) */}
          <section className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <Languages className="h-4 w-4 text-blue-400" />
                  <span>Penerjemah Suara Live (Dubbing & Latihan Skrip)</span>
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Bicara dalam bahasamu dan dengarkan terjemahan suara real-time untuk adaptasi skrip lintas negara.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={translateTarget}
                onChange={(e) => setTranslateTarget(e.target.value)}
                disabled={liveTranslating}
                className="rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-1.5 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
              >
                {TARGET_LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>
                    Target: {l.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={
                  liveTranslating ? stopLiveTranslate : () => void startLiveTranslate()
                }
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors ${
                  liveTranslating
                    ? 'bg-rose-600 text-white hover:bg-rose-500'
                    : 'bg-blue-600 text-white hover:bg-blue-500'
                }`}
              >
                {liveTranslating ? (
                  <MicOff className="h-3.5 w-3.5" />
                ) : (
                  <Mic className="h-3.5 w-3.5" />
                )}
                <span>
                  {liveTranslating ? 'Hentikan Terjemahan Live' : 'Mulai Bicara & Terjemahkan'}
                </span>
              </button>
            </div>

            {(inputSpokenText || translatedSpokenText) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div className="rounded-md border border-slate-800 bg-[#0B0F17] p-3 text-xs">
                  <p className="text-slate-400 font-medium mb-1">Suara Asli:</p>
                  <p className="text-slate-200 leading-relaxed">
                    {inputSpokenText || '—'}
                  </p>
                </div>
                <div className="rounded-md border border-slate-800 bg-[#0B0F17] p-3 text-xs">
                  <p className="text-emerald-400 font-medium mb-1">
                    Terjemahan ({translateTarget.toUpperCase()}):
                  </p>
                  <p className="text-slate-200 leading-relaxed">
                    {translatedSpokenText || '—'}
                  </p>
                </div>
              </div>
            )}
          </section>

          {/* Snapshots Chart */}
          {snapshotChartData.length > 0 && (
            <section className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-100">
                Riwayat Pertumbuhan Views
              </h3>
              <div className="h-48">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={snapshotChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                    <XAxis dataKey="date" tick={{ fill: '#94A3B8', fontSize: 11 }} />
                    <YAxis tick={{ fill: '#94A3B8', fontSize: 11 }} width={55} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0F172A',
                        borderColor: '#334155',
                        borderRadius: '8px',
                        fontSize: '12px',
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="views"
                      stroke="#3B82F6"
                      fill="#3B82F6"
                      fillOpacity={0.2}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </section>
          )}
        </div>

        {/* Right: Dissection & Calibrated Decisions */}
        <div className="lg:col-span-6 space-y-6">
          {/* Gemini Decision 1 Evaluation */}
          <section className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">
                Evaluasi Kalibrasi (Gemini Decision 1)
              </h3>
              {detail?.decisionScore && (
                <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Terkalibrasi</span>
                </span>
              )}
            </div>

            {!detail?.decisionScore ? (
              <p className="text-xs text-slate-400">
                Klik &ldquo;Skor Kalibrasi (Decision 1)&rdquo; untuk mendapatkan probabilitas terkalibrasi kekuatan hook, potensi retensi, dan kategori pembuka tanpa halusinasi token.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {Object.entries(decisionAnswers).map(([key, ans]: [string, DecisionAnswer]) => {
                  const labelMap: Record<string, string> = {
                    has_strong_open_loop: 'Open Loop Kuat',
                    avoids_slow_intro: 'Bebas Intro Lambat',
                    hook_category: 'Kategori Hook',
                    hook_strength: 'Kekuatan Hook (0–3)',
                    retention_potential: 'Potensi Retensi (0–3)',
                  };
                  return (
                    <div
                      key={key}
                      className="rounded-md border border-slate-800 bg-[#0B0F17] p-3 space-y-1"
                    >
                      <p className="text-[11px] font-medium text-slate-400">
                        {labelMap[key] || key}
                      </p>
                      {ans.type === 'noul' && (
                        <p className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
                          {Math.round(ans.noul * 100)}% Ya{' '}
                          <span className="text-xs font-normal text-slate-400">
                            (conf {Math.round(ans.confidence * 100)}%)
                          </span>
                        </p>
                      )}
                      {ans.type === 'choice' && (
                        <p className="text-sm font-semibold text-blue-300">
                          {ans.choice}{' '}
                          <span className="font-mono text-xs font-normal text-slate-400 tabular-nums">
                            ({Math.round(ans.confidence * 100)}%)
                          </span>
                        </p>
                      )}
                      {ans.type === 'score' && (
                        <div>
                          <p className="font-mono text-sm font-semibold text-emerald-300 tabular-nums">
                            {ans.score.toFixed(2)} /{' '}
                            {Math.max(1, Object.keys(ans.legend || {}).length - 1)}
                          </p>
                          <p className="text-[11px] text-slate-400 mt-0.5 leading-snug">
                            {ans.legend?.[
                              Object.entries(ans.probabilities || {}).sort(
                                ([, a], [, b]) => b - a
                              )[0]?.[0] || '0'
                            ] || ''}
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Script Dissection Sections */}
          <section className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
            <h3 className="text-base font-semibold text-slate-100">
              Pembedahan Struktur Naskah (Beat by Beat)
            </h3>

            {!detail?.dissection ? (
              <p className="text-xs text-slate-400">
                Belum ada hasil pembedahan. Klik &ldquo;Simpan & Bedah Skrip&rdquo; untuk memecah naskah ke segmen Hook, Context, Story, Twist, dan Payoff.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="space-y-2.5">
                  {detail.dissection.sections.map((sec, idx) => {
                    const style = SECTION_STYLE[sec.name] || SECTION_STYLE.other;
                    return (
                      <div
                        key={idx}
                        className={`rounded-md border border-slate-800 border-l-4 ${style.border} bg-[#0B0F17] p-3.5 space-y-1.5`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span
                            className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium ${style.badge}`}
                          >
                            {style.label}
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-slate-400">
                            {Math.round(sec.start_pct)}% – {Math.round(sec.end_pct)}%
                          </span>
                        </div>
                        <p className="text-sm text-slate-200 leading-relaxed">{sec.text}</p>
                      </div>
                    );
                  })}
                </div>

                {/* Structural Metadata Grid */}
                <div className="grid grid-cols-2 gap-3 border-t border-slate-800 pt-4 text-xs">
                  <div className="rounded-md bg-[#0B0F17] p-3 border border-slate-800">
                    <p className="text-slate-400">Tipe Hook</p>
                    <p className="mt-1 font-semibold text-slate-100">
                      {detail.dissection.hook.type}
                    </p>
                  </div>
                  <div className="rounded-md bg-[#0B0F17] p-3 border border-slate-800">
                    <p className="text-slate-400">Open Loops & Reveal</p>
                    <p className="mt-1 font-mono font-semibold text-slate-100 tabular-nums">
                      {detail.dissection.hook.open_loops} loop · reveal di{' '}
                      {Math.round(detail.dissection.reveal_position_pct)}%
                    </p>
                  </div>
                  <div className="rounded-md bg-[#0B0F17] p-3 border border-slate-800">
                    <p className="text-slate-400">Tipe Twist & Payoff</p>
                    <p className="mt-1 font-semibold text-slate-100">
                      {detail.dissection.twist_type} → {detail.dissection.payoff_type}
                    </p>
                  </div>
                  <div className="rounded-md bg-[#0B0F17] p-3 border border-slate-800">
                    <p className="text-slate-400">Emosi Dominan</p>
                    <p className="mt-1 font-semibold text-slate-100">
                      {detail.dissection.emotion}
                    </p>
                  </div>
                </div>

                {detail.dissection.transitions.length > 0 && (
                  <div className="text-xs">
                    <p className="text-slate-400 mb-1.5">Frasa Transisi Terdeteksi:</p>
                    <div className="flex flex-wrap gap-1.5">
                      {detail.dissection.transitions.map((t, i) => (
                        <span
                          key={i}
                          className="rounded border border-slate-700 bg-[#0B0F17] px-2 py-0.5 text-slate-200"
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
