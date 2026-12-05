import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertOctagon,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  FileText,
  Film,
  History,
  Loader2,
  Play,
  RefreshCw,
  Scissors,
  Sparkles,
  Target,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  buildKnowledgeSummary,
  computeLocalFlopDiagnostics,
  computeLocalViralGuidelinesStats,
  deleteVideoReviewFromHistory,
  getVideoReviewHistory,
  uploadAndAnalyzeVideoWithGemini,
} from '../api';
import { useApp } from '../context/AppContext';
import { BibleScope, UploadedVideoReviewReport } from '../types';
import { formatDateTime } from '../utils/format';

const MAX_FILE_BYTES = 150 * 1024 * 1024;
const ALLOWED_EXT_RE = /\.(mp4|mov|webm|mkv|avi|mpeg|mpg|3gp|m4v)$/i;

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1) return `${Math.round(bytes / 1024)} KB`;
  return `${mb.toFixed(1)} MB`;
}

function buildRevisionMarkdown(r: UploadedVideoReviewReport): string {
  const lines: string[] = [
    `# Hasil Bedah & Revisi Video: ${r.file_name}`,
    `Status Kesiapan: **${r.viral_readiness_label}** · Cakupan Pembanding: ${r.scope_label}`,
    r.working_title ? `Rencana Judul: ${r.working_title}` : '',
    `Topik Terdeteksi: ${r.detected_topic} · Pola Hook: ${r.detected_hook_type} · Durasi: ${r.estimated_duration_sec}d · Reveal: ${r.estimated_reveal_pct}%`,
    '',
    '## Diagnosis Utama',
    r.overall_verdict,
    '',
    '## Komparasi vs Data Pembanding Workspace',
    ...r.benchmark_comparison.map(
      (b) =>
        `- **${b.metric}** [${b.status.toUpperCase()}]: Video Anda (${b.uploaded_value}) vs Standar Viral (${b.viral_benchmark}) — ${b.note}`
    ),
    '',
    '## Rencana Revisi Prioritas agar Viral',
    ...r.revision_action_plan.map(
      (a, i) =>
        `${i + 1}. **[${a.priority.toUpperCase()}] ${a.area}**\n   - Masalah: ${a.current_issue}\n   - Revisi: ${a.exact_fix}\n   - Alasan Data: ${a.data_reason}`
    ),
    '',
    '## Bedah Timeline Segmen',
    ...r.timeline_breakdown.map(
      (t) =>
        `- **${t.timestamp} (${t.segment} — ${t.diagnosis})**: ${t.what_happens_now} → **Revisi:** ${t.exact_revision}`
    ),
    '',
    '## Opsi Hook 0–3 Detik Pengganti',
    ...r.rewritten_hook_options.map(
      (h, i) =>
        `${i + 1}. **${h.angle_name}**: "${h.hook_line}" (Visual: ${h.visual_action})`
    ),
    '',
    '## Naskah Voiceover Hasil Revisi',
    r.revised_voiceover_script,
    '',
    '## Rekomendasi Judul',
    ...r.recommended_titles.map((t, i) => `${i + 1}. ${t}`),
  ];
  return lines.filter((line) => line !== undefined).join('\n');
}

export function VideoReviewScreen() {
  const {
    channels,
    videos,
    videoDetailsMap,
    openViralGuidelinesScreen,
    openFlopAuditScreen,
    setActiveScreen,
    pushToast,
  } = useApp();

  const [scope, setScope] = useState<BibleScope>('global');
  const [targetId, setTargetId] = useState<string>('');

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [videoMeta, setVideoMeta] = useState<{
    durationSec: number;
    width: number;
    height: number;
  }>({ durationSec: 0, width: 0, height: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const [workingTitle, setWorkingTitle] = useState('');
  const [creatorNote, setCreatorNote] = useState('');

  const [stage, setStage] = useState<'idle' | 'uploading' | 'processing' | 'analyzing'>(
    'idle'
  );
  const [uploadPct, setUploadPct] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);

  const [history, setHistory] = useState<UploadedVideoReviewReport[]>(() =>
    getVideoReviewHistory()
  );
  const [activeReport, setActiveReport] = useState<UploadedVideoReviewReport | null>(
    () => getVideoReviewHistory()[0] || null
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoPlayerRef = useRef<HTMLVideoElement | null>(null);
  const resultsRef = useRef<HTMLElement | null>(null);

  const uniqueNiches = useMemo(
    () =>
      Array.from(
        new Set(
          [...channels.map((c) => c.niche), ...videos.map((v) => v.topic)].filter(Boolean)
        )
      ),
    [channels, videos]
  );

  useEffect(() => {
    if (scope === 'global') {
      setTargetId('');
    } else if (scope === 'niche') {
      if (!targetId || !uniqueNiches.includes(targetId)) {
        setTargetId(uniqueNiches[0] || '');
      }
    } else if (scope === 'channel') {
      if (!targetId || !channels.some((c) => c.id === targetId)) {
        setTargetId(channels[0]?.id || '');
      }
    }
  }, [scope, targetId, uniqueNiches, channels]);

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  const scopedVideos = useMemo(() => {
    if (scope === 'global') return videos;
    if (scope === 'niche') {
      const chIds = new Set(
        channels.filter((c) => c.niche === targetId).map((c) => c.id)
      );
      return videos.filter((v) => v.topic === targetId || chIds.has(v.channel_id));
    }
    return videos.filter((v) => v.channel_id === targetId);
  }, [scope, targetId, videos, channels]);

  const scopeLabel = useMemo(() => {
    if (scope === 'global') return 'Semua Channel Workspace';
    if (scope === 'niche') return targetId || 'Niche';
    return channels.find((c) => c.id === targetId)?.name || 'Channel';
  }, [scope, targetId, channels]);

  const viralStats = useMemo(
    () => computeLocalViralGuidelinesStats(scopedVideos, videoDetailsMap),
    [scopedVideos, videoDetailsMap]
  );

  const flopStats = useMemo(
    () => computeLocalFlopDiagnostics(scopedVideos, videoDetailsMap),
    [scopedVideos, videoDetailsMap]
  );

  const knowledgeSummary = useMemo(
    () => buildKnowledgeSummary(scopedVideos, videoDetailsMap),
    [scopedVideos, videoDetailsMap]
  );

  const handleSelectFile = (file: File | null | undefined) => {
    if (!file) return;
    setError(null);

    if (!file.type.startsWith('video/') && !ALLOWED_EXT_RE.test(file.name)) {
      const msg = 'Format file tidak didukung. Pilih video MP4, MOV, WebM, MKV, atau AVI.';
      setError(msg);
      pushToast({ type: 'error', title: 'Format video tidak valid', message: msg });
      return;
    }

    if (file.size > MAX_FILE_BYTES) {
      const msg = `Ukuran file (${formatBytes(file.size)}) melebihi batas maksimal 150 MB.`;
      setError(msg);
      pushToast({ type: 'error', title: 'File terlalu besar', message: msg });
      return;
    }

    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
    }
    const nextUrl = URL.createObjectURL(file);
    setSelectedFile(file);
    setPreviewUrl(nextUrl);
    setVideoMeta({ durationSec: 0, width: 0, height: 0 });
  };

  const handleAnalyzeVideo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || stage !== 'idle') return;

    setError(null);
    setUploadPct(0);
    try {
      const report = await uploadAndAnalyzeVideoWithGemini({
        file: selectedFile,
        durationSec: videoMeta.durationSec,
        videoWidth: videoMeta.width,
        videoHeight: videoMeta.height,
        workingTitle,
        creatorNote,
        scope,
        targetId: scope === 'global' ? undefined : targetId,
        scopeLabel,
        scopedVideos,
        videoDetailsMap,
        onStageChange: (nextStage) => setStage(nextStage),
        onProgress: (pct) => setUploadPct(pct),
      });

      setActiveReport(report);
      setHistory(getVideoReviewHistory());
      pushToast({
        type: 'success',
        title: 'Bedah & analisis revisi selesai',
        message: `${report.viral_readiness_label} · ${report.revision_action_plan.length} poin revisi disiapkan.`,
      });
      window.setTimeout(() => {
        resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menganalisis video.';
      setError(msg);
      pushToast({ type: 'error', title: 'Analisis video gagal', message: msg });
    } finally {
      setStage('idle');
      setUploadPct(0);
    }
  };

  const handleSeekVideo = (startSec: number) => {
    if (!videoPlayerRef.current || !previewUrl) return;
    videoPlayerRef.current.currentTime = Math.max(0, startSec);
    void videoPlayerRef.current.play().catch(() => {
      // Autoplay may be blocked; seeking still works cleanly
    });
    videoPlayerRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const handleCopyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      pushToast({ type: 'success', title: `${label} disalin` });
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      pushToast({ type: 'error', title: 'Gagal menyalin ke clipboard' });
    }
  };

  const handleDeleteHistory = (id: string) => {
    const next = deleteVideoReviewFromHistory(id);
    setHistory(next);
    if (activeReport?.id === id) {
      setActiveReport(next[0] || null);
    }
  };

  const isBusy = stage !== 'idle';
  const isLandscapeUploaded =
    videoMeta.width > 0 && videoMeta.height > 0 && videoMeta.width > videoMeta.height;

  return (
    <div className="space-y-6">
      {/* Header & Scope Controls */}
      <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Film className="h-4 w-4 text-blue-400 shrink-0" />
              Analisis &amp; Revisi Video Upload
            </h2>
            <p className="mt-1 text-xs text-slate-400 leading-relaxed max-w-3xl">
              Unggah draf video Shorts Anda sebelum dipublikasikan. AI akan menonton visual, mendengar voiceover, membedah detik demi detik, lalu menyusun daftar revisi spesifik berdasarkan pola pemenang &amp; daftar NO-NO di workspace Anda.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <select
              aria-label="Cakupan data pembanding"
              value={scope}
              onChange={(e) => setScope(e.target.value as BibleScope)}
              className="rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              <option value="global">Pembanding: Global Workspace</option>
              <option value="niche">Pembanding: Per Niche</option>
              <option value="channel">Pembanding: Per Channel</option>
            </select>

            {scope === 'niche' && (
              <select
                aria-label="Pilih niche pembanding"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                className="rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none max-w-[200px]"
              >
                {uniqueNiches.length === 0 ? (
                  <option value="">Belum ada niche</option>
                ) : (
                  uniqueNiches.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))
                )}
              </select>
            )}

            {scope === 'channel' && (
              <select
                aria-label="Pilih channel pembanding"
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                className="rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none max-w-[200px]"
              >
                {channels.length === 0 ? (
                  <option value="">Belum ada channel</option>
                ) : (
                  channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))
                )}
              </select>
            )}
          </div>
        </div>

        {/* Workspace Comparison Context Strip */}
        <div className="pt-3 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-400 font-mono tabular-nums">
            <span className="text-slate-200 font-sans font-medium">
              Acuan Data ({scopeLabel}):
            </span>
            <span>{viralStats.totalCount} video</span>
            <span aria-hidden="true">·</span>
            <span className="text-emerald-400">
              {viralStats.winnerCount} pemenang (≥500 rb)
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-rose-400">{flopStats.flopCount} FLOP</span>
            <span aria-hidden="true">·</span>
            <span>{knowledgeSummary.knowledgeAmount} sudah dibedah</span>
            <span aria-hidden="true">·</span>
            <span>
              Durasi ideal {viralStats.recommendedDurationRange.min}–
              {viralStats.recommendedDurationRange.max}d
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={openViralGuidelinesScreen}
              className="text-xs font-medium text-emerald-400 hover:text-emerald-300 whitespace-nowrap"
            >
              Kriteria Viral →
            </button>
            <button
              type="button"
              onClick={openFlopAuditScreen}
              className="text-xs font-medium text-rose-400 hover:text-rose-300 whitespace-nowrap"
            >
              Daftar NO-NO →
            </button>
          </div>
        </div>
      </section>

      {videos.length === 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-200">
          <p>
            Workspace belum memiliki dataset video pembanding. Anda tetap dapat mengunggah dan membedah video, namun hasil komparasi akan jauh lebih akurat setelah menambahkan channel Shorts.
          </p>
          <button
            type="button"
            onClick={() => setActiveScreen('channels')}
            className="text-xs font-medium text-amber-100 underline hover:text-white whitespace-nowrap shrink-0"
          >
            Tambah Channel →
          </button>
        </div>
      )}

      {/* Main Upload + Video Preview Form */}
      <form
        onSubmit={handleAnalyzeVideo}
        className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start"
      >
        {/* Left: Dropzone & Local Player */}
        <section className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
          <input
            ref={fileInputRef}
            type="file"
            accept="video/mp4,video/quicktime,video/webm,video/x-matroska,video/avi,.mp4,.mov,.webm,.mkv,.avi,.3gp,.m4v"
            className="hidden"
            onChange={(e) => handleSelectFile(e.target.files?.[0])}
          />

          {!previewUrl || !selectedFile ? (
            <div
              role="button"
              tabIndex={0}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                handleSelectFile(e.dataTransfer.files?.[0]);
              }}
              className={`rounded-xl border-2 border-dashed p-8 text-center cursor-pointer transition-colors ${
                isDragging
                  ? 'border-blue-400 bg-blue-500/10'
                  : 'border-slate-700 bg-[#0B0F17] hover:border-slate-500'
              }`}
            >
              <Upload className="mx-auto h-9 w-9 text-blue-400" />
              <p className="mt-3 text-sm font-semibold text-slate-100">
                Klik atau seret file video ke sini
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Mendukung MP4, MOV, WebM, MKV, AVI · Maksimal 150 MB
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="rounded-xl overflow-hidden bg-black border border-slate-800 flex items-center justify-center">
                <video
                  ref={videoPlayerRef}
                  src={previewUrl}
                  controls
                  playsInline
                  onLoadedMetadata={(e) => {
                    const el = e.currentTarget;
                    setVideoMeta({
                      durationSec: Math.round(el.duration || 0),
                      width: el.videoWidth || 0,
                      height: el.videoHeight || 0,
                    });
                  }}
                  className="max-h-[420px] w-full object-contain"
                />
              </div>

              <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
                <div className="min-w-0">
                  <p className="font-medium text-slate-200 truncate">
                    {selectedFile.name}
                  </p>
                  <p className="font-mono tabular-nums text-slate-400">
                    {formatBytes(selectedFile.size)}
                    {videoMeta.durationSec > 0 ? ` · ${videoMeta.durationSec} detik` : ''}
                    {videoMeta.width > 0
                      ? ` · ${videoMeta.width}×${videoMeta.height}`
                      : ''}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Ganti Video
                </button>
              </div>

              {isLandscapeUploaded && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>
                    Rasio video terdeteksi landscape ({videoMeta.width}×{videoMeta.height}). Untuk YouTube Shorts, disarankan ekspor ulang ke format vertikal 9:16 (1080×1920).
                  </span>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right: Context Inputs & Launch Action */}
        <section className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Konteks &amp; Target Evaluasi
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Opsional — isi rencana judul atau bagian yang ingin difokuskan sebelum bedah dimulai.
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <label
                htmlFor="video-working-title"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                Rencana Judul Shorts (opsional)
              </label>
              <input
                id="video-working-title"
                type="text"
                value={workingTitle}
                onChange={(e) => setWorkingTitle(e.target.value)}
                placeholder="Misal: Kenapa orang pintar justru sering gagal mengambil keputusan?"
                className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="video-creator-note"
                className="block text-xs font-medium text-slate-300 mb-1"
              >
                Catatan Kreator / Fokus Audit (opsional)
              </label>
              <textarea
                id="video-creator-note"
                rows={3}
                value={creatorNote}
                onChange={(e) => setCreatorNote(e.target.value)}
                placeholder="Contoh: Tolong cek apakah 3 detik awalnya cukup nendang, tempo bicaranya kelambatan atau pas, dan bagian mana yang harus dipotong biar gak drop."
                className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none resize-none"
              />
            </div>
          </div>

          {/* What Gemini Checks Summary */}
          <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-4 space-y-2 text-xs text-slate-400">
            <p className="font-semibold text-slate-200">
              Yang akan dibedah dari video Anda:
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5">
              <span>1. Transkrip verbatim &amp; deteksi pola hook 0–3 detik</span>
              <span>2. Komparasi durasi, reveal % &amp; open loop vs pemenang</span>
              <span>3. Evaluasi visual, subtitle layar, pacing cut &amp; audio</span>
              <span>4. Cek risiko pola FLOP &amp; daftar NO-NO workspace</span>
              <span>5. Daftar revisi prioritas detik demi detik</span>
              <span>6. 3 hook pengganti &amp; skrip voiceover hasil revisi</span>
            </div>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 flex items-start gap-2">
              <AlertCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {isBusy && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-400 font-mono tabular-nums">
                <span>
                  {stage === 'uploading'
                    ? 'Mengunggah video bertahap ke server...'
                    : stage === 'processing'
                    ? 'Menyiapkan video di Gemini Files API...'
                    : 'Membedah visual, audio & daftar revisi...'}
                </span>
                <span>{stage === 'uploading' ? `${uploadPct}%` : '100%'}</span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-blue-500 transition-all duration-200"
                  style={{
                    width: `${stage === 'uploading' ? Math.max(4, uploadPct) : 100}%`,
                  }}
                />
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              {selectedFile
                ? `Siap bedah: ${selectedFile.name}`
                : 'Pilih file video terlebih dahulu'}
            </span>
            <button
              type="submit"
              disabled={!selectedFile || isBusy}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
            >
              {isBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span>
                {stage === 'uploading'
                  ? `Mengunggah video (${uploadPct}%)...`
                  : stage === 'processing'
                  ? 'Memproses video di Gemini...'
                  : stage === 'analyzing'
                  ? 'Membedah & menyusun revisi...'
                  : 'Upload & Bedah Video Sekarang'}
              </span>
            </button>
          </div>
        </section>
      </form>

      {/* Active Analysis Report */}
      {activeReport && (
        <section ref={resultsRef} className="space-y-5">
          {/* Overall Verdict Banner */}
          <div className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
            <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
              <div className="space-y-1.5 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {activeReport.viral_readiness_label === 'Siap Viral' ? (
                    <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-400">
                      <CheckCircle2 className="h-4 w-4" />
                      {activeReport.viral_readiness_label}
                    </span>
                  ) : activeReport.viral_readiness_label === 'Butuh Revisi Ringan' ? (
                    <span className="inline-flex items-center gap-1.5 font-semibold text-amber-300">
                      <AlertTriangle className="h-4 w-4 text-amber-400" />
                      {activeReport.viral_readiness_label}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 font-semibold text-rose-400">
                      <AlertOctagon className="h-4 w-4" />
                      {activeReport.viral_readiness_label}
                    </span>
                  )}
                  <span className="text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-slate-300 font-medium truncate">
                    {activeReport.file_name}
                  </span>
                  <span className="text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-slate-400">
                    Pembanding: {activeReport.scope_label}
                  </span>
                </div>

                <p className="text-sm text-slate-200 leading-relaxed">
                  {activeReport.overall_verdict}
                </p>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 font-mono tabular-nums pt-1">
                  <span>Topik: {activeReport.detected_topic}</span>
                  <span aria-hidden="true">·</span>
                  <span>Hook: {activeReport.detected_hook_type}</span>
                  <span aria-hidden="true">·</span>
                  <span>Durasi: {activeReport.estimated_duration_sec}d</span>
                  <span aria-hidden="true">·</span>
                  <span>Reveal: {activeReport.estimated_reveal_pct}%</span>
                  <span aria-hidden="true">·</span>
                  <span>Open loops: {activeReport.open_loops_count}</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  void handleCopyText(
                    'markdown_brief',
                    buildRevisionMarkdown(activeReport),
                    'Brief revisi lengkap'
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                {copiedKey === 'markdown_brief' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>Salin Brief Revisi</span>
              </button>
            </div>

            <div className="pt-3 border-t border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-emerald-400 flex items-center gap-1.5">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Yang Sudah Kuat (Pertahankan)
                </h3>
                <ul className="space-y-1.5 text-xs text-slate-300 leading-relaxed">
                  {activeReport.what_already_works.map((item, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <span className="font-mono text-emerald-500 shrink-0">
                        0{idx + 1}.
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-rose-400 flex items-center gap-1.5">
                  <AlertOctagon className="h-3.5 w-3.5" />
                  Risiko FLOP Jika Tidak Direvisi
                </h3>
                <ul className="space-y-1.5 text-xs text-slate-300 leading-relaxed">
                  {activeReport.why_it_might_flop_now.map((item, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <span className="font-mono text-rose-400 shrink-0">
                        0{idx + 1}.
                      </span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </div>

          {/* Benchmark Comparison Table */}
          <div className="rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Target className="h-4 w-4 text-emerald-400" />
                Komparasi Video Anda vs Benchmark Pemenang Data Workspace
              </h3>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                {activeReport.workspace_videos_referenced} video acuan
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-[#0E131D] text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="px-4 py-3 font-medium">Metrik</th>
                    <th className="px-4 py-3 font-medium">Video Anda</th>
                    <th className="px-4 py-3 font-medium">Standar Viral Data</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium">Catatan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {activeReport.benchmark_comparison.map((row, idx) => (
                    <tr key={idx} className="hover:bg-slate-800/25">
                      <td className="px-4 py-3 font-medium text-slate-200 whitespace-nowrap">
                        {row.metric}
                      </td>
                      <td className="px-4 py-3 text-slate-300 font-mono tabular-nums">
                        {row.uploaded_value}
                      </td>
                      <td className="px-4 py-3 text-emerald-300 font-mono tabular-nums">
                        {row.viral_benchmark}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {row.status === 'lolos' ? (
                          <span className="inline-flex items-center gap-1 font-medium text-emerald-400">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            Lolos
                          </span>
                        ) : row.status === 'kritis' ? (
                          <span className="inline-flex items-center gap-1 font-medium text-rose-400">
                            <AlertOctagon className="h-3.5 w-3.5" />
                            Kritis
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 font-medium text-amber-300">
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                            Perlu Revisi
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-400 leading-relaxed min-w-[220px]">
                        {row.note}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Priority Revision Action Plan */}
          <div className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Scissors className="h-4 w-4 text-blue-400" />
                Daftar Revisi Prioritas agar Video Siap Viral ({activeReport.revision_action_plan.length} Aksi)
              </h3>
            </div>

            <div className="divide-y divide-slate-800">
              {activeReport.revision_action_plan.map((item, idx) => (
                <div key={idx} className="py-4 first:pt-1 last:pb-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono text-slate-500 tabular-nums">
                      #{idx + 1}
                    </span>
                    <span
                      className={`font-semibold ${
                        item.priority === 'kritis'
                          ? 'text-rose-400'
                          : item.priority === 'tinggi'
                          ? 'text-amber-300'
                          : 'text-blue-300'
                      }`}
                    >
                      {item.priority === 'kritis'
                        ? 'Prioritas Kritis'
                        : item.priority === 'tinggi'
                        ? 'Prioritas Tinggi'
                        : 'Polesan'}
                    </span>
                    <span className="text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-semibold text-slate-100">{item.area}</span>
                  </div>

                  <p className="text-xs text-slate-400">
                    <strong className="text-slate-300 font-medium">Kondisi saat ini:</strong>{' '}
                    {item.current_issue}
                  </p>
                  <p className="text-xs text-slate-100 leading-relaxed">
                    <strong className="text-emerald-400 font-medium">Revisi spesifik:</strong>{' '}
                    {item.exact_fix}
                  </p>
                  <p className="text-xs text-slate-500">
                    <strong className="text-slate-400 font-medium">Dasar data workspace:</strong>{' '}
                    {item.data_reason}
                  </p>
                </div>
              ))}
            </div>
          </div>

          {/* Segment-by-Segment Timeline Breakdown */}
          <div className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Clock className="h-4 w-4 text-cyan-400" />
                Bedah Timeline Detik demi Detik
              </h3>
              {previewUrl && (
                <span className="text-xs text-slate-400">
                  Klik timestamp untuk lompat ke detik tersebut di pemutar video
                </span>
              )}
            </div>

            <div className="divide-y divide-slate-800">
              {activeReport.timeline_breakdown.map((seg, idx) => (
                <div
                  key={idx}
                  className="py-3.5 first:pt-1 last:pb-1 grid grid-cols-1 md:grid-cols-12 gap-3 items-start"
                >
                  <div className="md:col-span-3 space-y-1">
                    {previewUrl ? (
                      <button
                        type="button"
                        onClick={() => handleSeekVideo(seg.start_sec)}
                        className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-blue-400 hover:text-blue-300 tabular-nums"
                      >
                        <Play className="h-3 w-3" />
                        <span>{seg.timestamp}</span>
                      </button>
                    ) : (
                      <span className="font-mono text-xs font-semibold text-slate-300 tabular-nums">
                        {seg.timestamp}
                      </span>
                    )}
                    <p className="text-xs font-semibold text-slate-100">{seg.segment}</p>
                    <p
                      className={`text-xs font-medium ${
                        seg.diagnosis === 'kuat'
                          ? 'text-emerald-400'
                          : seg.diagnosis === 'kritis'
                          ? 'text-rose-400'
                          : 'text-amber-300'
                      }`}
                    >
                      {seg.diagnosis === 'kuat'
                        ? 'Segmen Kuat'
                        : seg.diagnosis === 'kritis'
                        ? 'Titik Drop Kritis'
                        : 'Perlu Diperketat'}
                    </p>
                  </div>

                  <div className="md:col-span-9 space-y-1.5 text-xs leading-relaxed">
                    <p className="text-slate-300">
                      <strong className="text-slate-400 font-medium">Terlihat &amp; terdengar:</strong>{' '}
                      {seg.what_happens_now}
                    </p>
                    <p className="text-slate-100">
                      <strong className="text-emerald-400 font-medium">Revisi di segmen ini:</strong>{' '}
                      {seg.exact_revision}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Rewritten Hooks + Revised Full Voiceover Script + Visual/Editing Notes */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left: 3 Replacement Hooks + Titles */}
            <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
              <h3 className="text-sm font-semibold text-slate-100">
                3 Opsi Hook 0–3 Detik Pengganti
              </h3>

              <div className="divide-y divide-slate-800">
                {activeReport.rewritten_hook_options.map((opt, idx) => (
                  <div key={idx} className="py-3.5 first:pt-1 last:pb-1 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-emerald-400">
                        {idx + 1}. {opt.angle_name}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopyText(
                            `hook_${idx}`,
                            opt.hook_line,
                            'Kalimat hook'
                          )
                        }
                        className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200 whitespace-nowrap shrink-0"
                      >
                        {copiedKey === `hook_${idx}` ? (
                          <Check className="h-3 w-3 text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        Salin
                      </button>
                    </div>
                    <p className="text-sm font-medium text-slate-100 leading-snug">
                      &ldquo;{opt.hook_line}&rdquo;
                    </p>
                    <p className="text-xs text-slate-400">
                      <strong className="text-slate-300 font-medium">Aksi visual:</strong>{' '}
                      {opt.visual_action}
                    </p>
                    <p className="text-xs text-slate-500">{opt.why_it_fits_data}</p>
                  </div>
                ))}
              </div>

              {activeReport.recommended_titles.length > 0 && (
                <div className="pt-3 border-t border-slate-800 space-y-2">
                  <h4 className="text-xs font-semibold text-slate-200">
                    Rekomendasi Judul Sesuai Data Pemenang
                  </h4>
                  <ul className="space-y-1.5 text-xs text-slate-300">
                    {activeReport.recommended_titles.map((t, idx) => (
                      <li key={idx} className="flex items-center justify-between gap-2">
                        <span>
                          {idx + 1}. {t}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopyText(`title_${idx}`, t, 'Judul')}
                          className="text-slate-500 hover:text-slate-200 shrink-0"
                          aria-label="Salin judul"
                        >
                          {copiedKey === `title_${idx}` ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* Right: Revised Voiceover Script + Editing Notes + Original Transcript */}
            <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-100">
                  Naskah Voiceover Hasil Revisi Siap Rekam Ulang
                </h3>
                <button
                  type="button"
                  onClick={() =>
                    void handleCopyText(
                      'revised_script',
                      activeReport.revised_voiceover_script,
                      'Naskah revisi'
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  {copiedKey === 'revised_script' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  Salin Naskah Revisi
                </button>
              </div>

              <div className="rounded-lg bg-[#0B0F17] p-4 text-sm text-slate-100 whitespace-pre-wrap leading-relaxed">
                {activeReport.revised_voiceover_script}
              </div>

              <div className="pt-2 border-t border-slate-800 space-y-1.5">
                <h4 className="text-xs font-semibold text-slate-200">
                  Evaluasi Editing, Subtitle &amp; Audio
                </h4>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {activeReport.visual_and_editing_notes}
                </p>
              </div>

              {activeReport.detected_transcript && (
                <div className="pt-2 border-t border-slate-800 space-y-1.5">
                  <h4 className="text-xs font-semibold text-slate-400 flex items-center gap-1.5">
                    <FileText className="h-3.5 w-3.5" />
                    Transkrip Awal Terdeteksi dari Video Anda
                  </h4>
                  <p className="text-xs text-slate-400 leading-relaxed whitespace-pre-wrap">
                    {activeReport.detected_transcript}
                  </p>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* History List */}
      {history.length > 0 && (
        <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <History className="h-4 w-4 text-slate-400" />
            Riwayat Bedah Video Terbaru ({history.length})
          </h3>
          <div className="divide-y divide-slate-800">
            {history.map((item) => {
              const isSelected = activeReport?.id === item.id;
              return (
                <div
                  key={item.id}
                  className={`py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                    isSelected ? 'opacity-100' : 'opacity-85 hover:opacity-100'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setActiveReport(item);
                      resultsRef.current?.scrollIntoView({
                        behavior: 'smooth',
                        block: 'start',
                      });
                    }}
                    className="text-left min-w-0 flex-1 space-y-0.5"
                  >
                    <p className="text-xs font-semibold text-slate-100 truncate">
                      {item.file_name}
                      {item.working_title ? ` — ${item.working_title}` : ''}
                    </p>
                    <p className="text-xs text-slate-400 font-mono tabular-nums">
                      <span
                        className={
                          item.viral_readiness_label === 'Siap Viral'
                            ? 'text-emerald-400'
                            : item.viral_readiness_label === 'Butuh Revisi Ringan'
                            ? 'text-amber-300'
                            : 'text-rose-400'
                        }
                      >
                        {item.viral_readiness_label}
                      </span>
                      {' · '}
                      {item.revision_action_plan.length} revisi
                      {' · '}
                      {item.scope_label}
                      {' · '}
                      {formatDateTime(item.created_at)}
                    </p>
                  </button>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setActiveReport(item)}
                      className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap"
                    >
                      {isSelected ? 'Sedang Dibuka' : 'Buka Hasil'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteHistory(item.id)}
                      aria-label={`Hapus riwayat ${item.file_name}`}
                      className="p-1 text-slate-500 hover:text-rose-400 transition-colors"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
