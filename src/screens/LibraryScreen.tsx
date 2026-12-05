import { useEffect, useMemo, useState } from 'react';
import {
  Captions,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Film,
  Loader2,
  Scissors,
  ScrollText,
  Search,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import {
  fetchYouTubeVideoTranscript,
  saveVideoTranscriptAndDissect,
} from '../api';
import { JobManager } from '../components/JobManager';
import { useApp } from '../context/AppContext';
import {
  DissectionSectionName,
  VideoDetailRecord,
  VideoLabel,
  VideoSummary,
} from '../types';
import {
  exportRowsToCsv,
  formatCompactNumber,
  formatDateShort,
  formatDuration,
  formatRelScore,
  formatVideoLabel,
} from '../utils/format';

type ScriptAvailabilityFilter = 'all' | 'has_script' | 'dissected' | 'missing_script';
type LibrarySortKey = 'rel_score' | 'views' | 'word_count' | 'published_at';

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

const LABEL_BADGE: Record<VideoLabel, { text: string; classes: string }> = {
  viral: {
    text: 'Viral',
    classes: 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300',
  },
  semi_viral: {
    text: 'Semi-Viral',
    classes: 'border-cyan-500/35 bg-cyan-500/15 text-cyan-300',
  },
  ok: {
    text: 'OK',
    classes: 'border-slate-600/60 bg-slate-700/35 text-slate-300',
  },
  flop: {
    text: 'FLOP',
    classes: 'border-rose-500/35 bg-rose-500/15 text-rose-300',
  },
};

function countWords(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

export function LibraryScreen() {
  const {
    channels,
    videos,
    videoDetailsMap,
    openVideoDetail,
    openScriptReviser,
    setActiveScreen,
    triggerJob,
    recentJobs,
    handleJobUpdate,
    handleJobComplete,
    handleJobError,
    pushToast,
  } = useApp();

  const [channelId, setChannelId] = useState<string>('');
  const [labelFilter, setLabelFilter] = useState<VideoLabel | ''>('');
  const [scriptFilter, setScriptFilter] = useState<ScriptAvailabilityFilter>('all');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<LibrarySortKey>('rel_score');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [readerTab, setReaderTab] = useState<'script' | 'dissection'>('script');

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const [dissectingId, setDissectingId] = useState<string | null>(null);
  const [pinnedJobId, setPinnedJobId] = useState<string | null>(null);
  const [selectedBatchIds, setSelectedBatchIds] = useState<Set<string>>(() => new Set());

  const channelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const ch of channels) map.set(ch.id, ch.name);
    return map;
  }, [channels]);

  const counts = useMemo(() => {
    let withScript = 0;
    let dissected = 0;
    for (const v of videos) {
      const det = videoDetailsMap.get(v.id);
      if (det?.transcript?.trim()) withScript += 1;
      if (det?.dissection) dissected += 1;
    }
    return {
      total: videos.length,
      withScript,
      dissected,
      missingScript: Math.max(0, videos.length - withScript),
    };
  }, [videos, videoDetailsMap]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list: Array<{
      video: VideoSummary;
      detail?: VideoDetailRecord;
      transcript: string;
      wordCount: number;
    }> = [];

    for (const video of videos) {
      if (channelId && video.channel_id !== channelId) continue;
      if (labelFilter && video.label !== labelFilter) continue;

      const detail = videoDetailsMap.get(video.id);
      const transcript = (detail?.transcript || '').trim();
      const hasScript = transcript.length > 0;
      const hasDissection = Boolean(detail?.dissection);

      if (scriptFilter === 'has_script' && !hasScript) continue;
      if (scriptFilter === 'dissected' && !hasDissection) continue;
      if (scriptFilter === 'missing_script' && hasScript) continue;

      if (q) {
        const chName = (channelMap.get(video.channel_id) || '').toLowerCase();
        const hit =
          video.title.toLowerCase().includes(q) ||
          video.topic.toLowerCase().includes(q) ||
          chName.includes(q) ||
          transcript.toLowerCase().includes(q);
        if (!hit) continue;
      }

      list.push({
        video,
        detail,
        transcript,
        wordCount: countWords(transcript),
      });
    }

    list.sort((a, b) => {
      if (sortBy === 'word_count') return b.wordCount - a.wordCount;
      if (sortBy === 'views') return b.video.views - a.video.views;
      if (sortBy === 'published_at') {
        return (
          (new Date(b.video.published_at).getTime() || 0) -
          (new Date(a.video.published_at).getTime() || 0)
        );
      }
      return b.video.rel_score - a.video.rel_score;
    });

    return list;
  }, [
    videos,
    videoDetailsMap,
    channelId,
    labelFilter,
    scriptFilter,
    search,
    sortBy,
    channelMap,
  ]);

  useEffect(() => {
    if (filteredItems.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !filteredItems.some((item) => item.video.id === selectedId)) {
      const firstWithScript = filteredItems.find((i) => i.transcript.length > 0);
      setSelectedId((firstWithScript || filteredItems[0]).video.id);
    }
  }, [filteredItems, selectedId]);

  const activeItem =
    filteredItems.find((item) => item.video.id === selectedId) ||
    filteredItems[0] ||
    null;

  const selectedChannelObj = useMemo(
    () => (channelId ? channels.find((c) => c.id === channelId) || null : null),
    [channelId, channels]
  );

  const filteredUnanalyzed = useMemo(
    () => filteredItems.filter((item) => !item.detail?.dissection),
    [filteredItems]
  );

  const selectedBatchInFilter = useMemo(
    () => filteredItems.filter((item) => selectedBatchIds.has(item.video.id)),
    [filteredItems, selectedBatchIds]
  );

  const allFilteredBatchSelected =
    filteredItems.length > 0 && selectedBatchInFilter.length === filteredItems.length;

  const activeBatchJob = useMemo(() => {
    if (pinnedJobId) {
      const pinned = recentJobs.find((j) => j.job_id === pinnedJobId);
      if (pinned) return pinned;
    }

    const matchesScope = (j: (typeof recentJobs)[number]) =>
      !channelId || !j.channel_id || j.channel_id === channelId;

    const runningMatch = recentJobs.find(
      (j) =>
        (j.type === 'transcribe' || j.type === 'dissect' || j.type === 'scrape') &&
        (j.status === 'queued' || j.status === 'running') &&
        matchesScope(j)
    );
    if (runningMatch) return runningMatch;

    const latestMatch = recentJobs.find(
      (j) =>
        (j.type === 'transcribe' || j.type === 'dissect') && matchesScope(j)
    );
    return latestMatch;
  }, [recentJobs, channelId, pinnedJobId]);

  const batchJobRunning =
    activeBatchJob &&
    (activeBatchJob.status === 'queued' || activeBatchJob.status === 'running');

  const handleCopyScript = async (item: NonNullable<typeof activeItem>) => {
    const dis = item.detail?.dissection;
    const textToCopy =
      readerTab === 'dissection' && dis?.sections?.length
        ? dis.sections
            .map((s) => `[${SECTION_STYLE[s.name]?.label || s.name.toUpperCase()}]\n${s.text}`)
            .join('\n\n')
        : item.transcript;

    if (!textToCopy.trim()) {
      pushToast({
        type: 'info',
        title: 'Belum ada skrip untuk disalin',
        message: 'Tarik transkrip YouTube terlebih dahulu.',
      });
      return;
    }

    try {
      await navigator.clipboard.writeText(textToCopy);
      setCopiedId(item.video.id);
      pushToast({ type: 'success', title: 'Skrip disalin ke clipboard' });
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      pushToast({
        type: 'error',
        title: 'Gagal menyalin otomatis',
        message: 'Pilih teks skrip secara manual lalu salin.',
      });
    }
  };

  const handleFetchSingleTranscript = async (video: VideoSummary) => {
    setFetchingId(video.id);
    try {
      const res = await fetchYouTubeVideoTranscript(video);
      if (res.transcript) {
        pushToast({
          type: 'success',
          title: 'Skrip / transkrip tersimpan ke Library',
          message: `${countWords(res.transcript)} kata berhasil diambil dari YouTube.`,
        });
      } else {
        pushToast({
          type: 'info',
          title: 'Takarir YouTube tidak tersedia',
          message:
            'Video ini tidak memiliki subtitle publik. Gunakan unggah/rekam audio Gemini di halaman Bedah Detail.',
        });
      }
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mengambil transkrip',
        message: err instanceof Error ? err.message : 'Kesalahan jaringan.',
      });
    } finally {
      setFetchingId(null);
    }
  };

  const handleDissectSingle = async (video: VideoSummary, transcript: string) => {
    setDissectingId(video.id);
    try {
      await saveVideoTranscriptAndDissect(video, transcript);
      setReaderTab('dissection');
      pushToast({
        type: 'success',
        title: 'Struktur skrip berhasil dibedah',
        message: video.title,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal membedah skrip',
        message: err instanceof Error ? err.message : 'Kesalahan Gemini API.',
      });
    } finally {
      setDissectingId(null);
    }
  };

  const handleBatchTranscribe = async () => {
    const started = selectedChannelObj
      ? await triggerJob(
          { type: 'transcribe', channel_id: selectedChannelObj.id },
          selectedChannelObj.name,
          selectedChannelObj
        )
      : await triggerJob({ type: 'transcribe' }, 'Semua Channel');
    if (started) {
      setPinnedJobId(started.job_id);
    }
  };

  const toggleBatchItem = (id: string) => {
    setSelectedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllFilteredBatch = () => {
    setSelectedBatchIds((prev) => {
      const next = new Set(prev);
      if (allFilteredBatchSelected) {
        for (const item of filteredItems) next.delete(item.video.id);
      } else {
        for (const item of filteredItems) next.add(item.video.id);
      }
      return next;
    });
  };

  const handleBatchDissect = async () => {
    if (filteredItems.length === 0 || batchJobRunning) return;
    const hasSelection = selectedBatchInFilter.length > 0;
    const targetItems = hasSelection
      ? selectedBatchInFilter
      : filteredUnanalyzed.length > 0
      ? filteredUnanalyzed
      : filteredItems;

    const allAlreadyDissected = targetItems.every((i) => Boolean(i.detail?.dissection));

    const started = await triggerJob(
      {
        type: 'dissect',
        ...(selectedChannelObj ? { channel_id: selectedChannelObj.id } : {}),
        video_ids: targetItems.map((i) => i.video.id),
        force_redissect: allAlreadyDissected,
      },
      selectedChannelObj?.name || `Batch ${targetItems.length} Skrip`,
      selectedChannelObj || undefined
    );
    if (started) {
      setPinnedJobId(started.job_id);
    }
  };

  const handleExportScriptsCsv = () => {
    const withScripts = filteredItems.filter((i) => i.transcript.length > 0);
    const rowsSource = withScripts.length > 0 ? withScripts : filteredItems;
    if (rowsSource.length === 0) {
      pushToast({ type: 'info', title: 'Tidak ada data untuk diekspor' });
      return;
    }

    const headers = [
      'ID',
      'Judul',
      'Channel',
      'Label',
      'Skor Relatif',
      'Views',
      'Durasi (detik)',
      'Jumlah Kata',
      'Hook Type',
      'Skrip / Transkrip',
      'URL',
    ];
    const rows = rowsSource.map((item) => [
      item.video.id,
      item.video.title,
      channelMap.get(item.video.channel_id) || item.video.channel_id,
      item.video.label,
      item.video.rel_score.toFixed(2),
      item.video.views,
      item.video.duration > 0 ? item.video.duration : '',
      item.wordCount,
      item.detail?.dissection?.hook?.type || '',
      item.transcript,
      item.video.id.startsWith('vid_')
        ? ''
        : `https://www.youtube.com/shorts/${item.video.id}`,
    ]);

    exportRowsToCsv(
      `yt-bible-library-skrip-${new Date().toISOString().slice(0, 10)}.csv`,
      headers,
      rows
    );
    pushToast({
      type: 'success',
      title: 'Library Skrip diekspor (CSV)',
      message: `${rowsSource.length} video diekspor (${withScripts.length} dengan skrip).`,
    });
  };

  const handleExportScriptsTxt = () => {
    const withScripts = filteredItems.filter((i) => i.transcript.length > 0);
    if (withScripts.length === 0) {
      pushToast({
        type: 'info',
        title: 'Belum ada skrip terisi pada filter ini',
        message: 'Tarik transkrip terlebih dahulu sebelum mengunduh kumpulan TXT.',
      });
      return;
    }

    const blocks = withScripts.map((item, idx) => {
      const chName = channelMap.get(item.video.channel_id) || item.video.channel_id;
      const lines = [
        `================================================================`,
        `${idx + 1}. ${item.video.title}`,
        `Channel: ${chName} | Label: ${formatVideoLabel(item.video.label)} (${formatRelScore(item.video.rel_score)}) | Views: ${formatCompactNumber(item.video.views)} | ${item.wordCount} kata`,
        `URL: https://www.youtube.com/shorts/${item.video.id}`,
        `----------------------------------------------------------------`,
        item.transcript,
      ];
      if (item.detail?.dissection?.sections?.length) {
        lines.push('');
        lines.push('[STRUKTUR TERBEDAH]');
        for (const s of item.detail.dissection.sections) {
          lines.push(
            `- ${SECTION_STYLE[s.name]?.label || s.name.toUpperCase()} (${s.start_pct}%–${s.end_pct}%): ${s.text}`
          );
        }
      }
      return lines.join('\n');
    });

    const content = blocks.join('\n\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `yt-bible-kumpulan-skrip-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);

    pushToast({
      type: 'success',
      title: 'Kumpulan Skrip diunduh (.txt)',
      message: `${withScripts.length} naskah Shorts digabungkan.`,
    });
  };

  if (videos.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#111622] p-10 text-center">
        <ScrollText className="mx-auto h-10 w-10 text-slate-600" />
        <h2 className="mt-3 text-base font-semibold text-slate-100">
          Library Skrip masih kosong
        </h2>
        <p className="mt-1 text-sm text-slate-400 max-w-md mx-auto">
          Tambahkan channel Shorts, jalankan Scrape, lalu jalankan Transkrip agar seluruh naskah hasil scraping tersimpan rapi di Library ini.
        </p>
        <button
          type="button"
          onClick={() => setActiveScreen('channels')}
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 transition-colors"
        >
          Ke Halaman Channel
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header & Controls */}
      <section className="rounded-xl border border-slate-800 bg-[#111622] p-4 space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Library Skrip & Transkrip Hasil Scraping
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
              <strong className="text-emerald-400">{counts.withScript}</strong> skrip tersedia ·{' '}
              <strong className="text-blue-400">{counts.dissected}</strong> sudah dibedah ·{' '}
              <strong className="text-slate-300">{counts.missingScript}</strong> belum ditarik takarirnya
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={Boolean(batchJobRunning) || videos.length === 0}
              onClick={() => void handleBatchTranscribe()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50 transition-colors"
            >
              {batchJobRunning && activeBatchJob?.type === 'transcribe' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Captions className="h-3.5 w-3.5" />
              )}
              <span>
                {selectedChannelObj
                  ? `Tarik Semua Skrip (${selectedChannelObj.name})`
                  : counts.missingScript > 0
                  ? `Tarik Semua Skrip (${counts.missingScript})`
                  : `Perbarui Semua Skrip (${counts.total})`}
              </span>
            </button>

            <button
              type="button"
              disabled={Boolean(batchJobRunning) || filteredItems.length === 0}
              onClick={() => void handleBatchDissect()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50 transition-colors"
            >
              {batchJobRunning && activeBatchJob?.type === 'dissect' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Scissors className="h-3.5 w-3.5" />
              )}
              <span>
                {selectedBatchInFilter.length > 0
                  ? `Batch Bedah Terpilih (${selectedBatchInFilter.length})`
                  : filteredUnanalyzed.length > 0
                  ? `Batch Bedah (${filteredUnanalyzed.length})`
                  : `Bedah Ulang (${filteredItems.length})`}
              </span>
            </button>

            <button
              type="button"
              onClick={handleExportScriptsTxt}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs font-medium text-slate-200 hover:border-blue-500/50 hover:text-blue-300 transition-colors"
            >
              <FileText className="h-3.5 w-3.5" />
              <span>Unduh TXT</span>
            </button>

            <button
              type="button"
              onClick={handleExportScriptsCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs font-medium text-slate-200 hover:border-blue-500/50 hover:text-blue-300 transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Ekspor CSV</span>
            </button>
          </div>
        </div>

        {/* Active Batch Job Progress */}
        {activeBatchJob && (
          <JobManager
            job={activeBatchJob}
            onJobUpdate={handleJobUpdate}
            onJobComplete={(j, res) => void handleJobComplete(j, res)}
            onJobError={handleJobError}
          />
        )}

        {/* Filter Row */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <div className="relative md:col-span-4">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari judul atau kata di dalam isi skrip..."
              className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] pl-9 pr-8 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <select
            value={channelId}
            onChange={(e) => setChannelId(e.target.value)}
            className="md:col-span-3 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            <option value="">Semua Channel ({channels.length})</option>
            {channels.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {ch.name}
              </option>
            ))}
          </select>

          <select
            value={scriptFilter}
            onChange={(e) => setScriptFilter(e.target.value as ScriptAvailabilityFilter)}
            className="md:col-span-3 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            <option value="all">Semua Video ({counts.total})</option>
            <option value="has_script">Ada Skrip / Transkrip ({counts.withScript})</option>
            <option value="dissected">Sudah Dibedah ({counts.dissected})</option>
            <option value="missing_script">Belum Ada Skrip ({counts.missingScript})</option>
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as LibrarySortKey)}
            className="md:col-span-2 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            <option value="rel_score">Skor Relatif</option>
            <option value="views">Views Tertinggi</option>
            <option value="word_count">Skrip Terpanjang</option>
            <option value="published_at">Terbaru</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-[#0B0F17] p-1 border border-slate-800">
            {(
              [
                { value: '', label: 'Semua' },
                { value: 'viral', label: 'Viral' },
                { value: 'semi_viral', label: 'Semi-Viral' },
                { value: 'ok', label: 'OK' },
                { value: 'flop', label: 'FLOP' },
              ] as const
            ).map((opt) => {
              const active = labelFilter === opt.value;
              return (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => setLabelFilter(opt.value)}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                    active
                      ? opt.value === 'viral'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : opt.value === 'semi_viral'
                        ? 'bg-cyan-500/20 text-cyan-300'
                        : opt.value === 'flop'
                        ? 'bg-rose-500/20 text-rose-300'
                        : 'bg-slate-800 text-slate-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <span className="text-xs text-slate-400 tabular-nums">
            Menampilkan <strong className="text-slate-200">{filteredItems.length}</strong> video
          </span>
        </div>
      </section>

      {/* Master-Detail Reader Grid */}
      {filteredItems.length === 0 ? (
        <section className="rounded-xl border border-dashed border-slate-800 bg-[#111622] p-10 text-center">
          <Film className="mx-auto h-8 w-8 text-slate-600" />
          <p className="mt-3 text-sm font-medium text-slate-200">
            Tidak ada video atau skrip yang cocok dengan filter ini
          </p>
          <button
            type="button"
            onClick={() => {
              setChannelId('');
              setLabelFilter('');
              setScriptFilter('all');
              setSearch('');
            }}
            className="mt-3 rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
          >
            Reset Filter
          </button>
        </section>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Left List */}
          <section className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
            <div className="flex items-center justify-between gap-2 border-b border-slate-800 bg-[#0E1420] px-3.5 py-2 text-[11px] text-slate-400">
              <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={allFilteredBatchSelected}
                  onChange={toggleSelectAllFilteredBatch}
                  className="h-3.5 w-3.5 rounded border-slate-600 bg-[#0B0F17] text-violet-600 focus:ring-violet-500"
                />
                <span>
                  Pilih semua untuk batch ({filteredItems.length})
                </span>
              </label>
              {selectedBatchInFilter.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedBatchIds(new Set())}
                  className="text-violet-300 hover:text-violet-200 font-medium"
                >
                  Reset ({selectedBatchInFilter.length})
                </button>
              )}
            </div>
            <div className="max-h-[68vh] overflow-y-auto divide-y divide-slate-800/80">
              {filteredItems.map((item) => {
                const selected = activeItem?.video.id === item.video.id;
                const batchChecked = selectedBatchIds.has(item.video.id);
                const badge = LABEL_BADGE[item.video.label];
                const chName =
                  channelMap.get(item.video.channel_id) || item.video.channel_id;
                return (
                  <div
                    key={item.video.id}
                    onClick={() => setSelectedId(item.video.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedId(item.video.id);
                      }
                    }}
                    className={`w-full text-left p-3.5 transition-colors cursor-pointer ${
                      selected
                        ? 'bg-blue-600/15 border-l-2 border-l-blue-500'
                        : 'hover:bg-slate-800/35 border-l-2 border-l-transparent'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        <input
                          type="checkbox"
                          aria-label={`Pilih ${item.video.title} untuk batch bedah`}
                          checked={batchChecked}
                          onChange={() => toggleBatchItem(item.video.id)}
                          onClick={(e) => e.stopPropagation()}
                          className="mt-0.5 h-3.5 w-3.5 rounded border-slate-600 bg-[#0B0F17] text-violet-600 focus:ring-violet-500 shrink-0 cursor-pointer"
                        />
                        <p className="text-xs font-medium text-slate-100 line-clamp-2 leading-snug">
                          {item.video.title}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.classes}`}
                      >
                        {badge.text}
                      </span>
                    </div>

                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400 tabular-nums">
                      <span className="text-slate-300 font-medium truncate max-w-[140px]">
                        {chName}
                      </span>
                      <span>·</span>
                      <span className="font-mono">
                        {formatCompactNumber(item.video.views)} views
                      </span>
                      <span>·</span>
                      <span className="font-mono text-emerald-400">
                        {formatRelScore(item.video.rel_score)}
                      </span>
                    </div>

                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
                      <span
                        className={`font-mono ${
                          item.wordCount > 0 ? 'text-blue-300' : 'text-slate-500'
                        }`}
                      >
                        {item.wordCount > 0
                          ? `${item.wordCount} kata skrip`
                          : 'Belum ada transkrip'}
                      </span>
                      <div className="flex items-center gap-2">
                        {item.detail?.dissection && (
                          <span className="text-violet-300 font-medium">
                            Terbedah
                          </span>
                        )}
                        {item.video.duration > 0 && (
                          <span className="font-mono text-slate-500">
                            {formatDuration(item.video.duration)}
                          </span>
                        )}
                      </div>
                    </div>

                    {item.transcript && (
                      <p className="mt-1.5 text-[11px] text-slate-400/90 line-clamp-2 leading-relaxed">
                        {item.transcript}
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* Right Script Reader */}
          {activeItem && (
            <section className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
              {/* Video Header */}
              <div className="border-b border-slate-800 pb-4 space-y-2.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded border px-2 py-0.5 text-[11px] font-medium ${
                          LABEL_BADGE[activeItem.video.label].classes
                        }`}
                      >
                        {LABEL_BADGE[activeItem.video.label].text}
                      </span>
                      <span className="text-xs text-slate-400">
                        {channelMap.get(activeItem.video.channel_id) ||
                          activeItem.video.channel_id}
                      </span>
                      <span className="text-xs text-slate-600">·</span>
                      <span className="text-xs text-slate-400">
                        {activeItem.video.topic}
                      </span>
                    </div>
                    <h3 className="text-base font-semibold text-slate-100 leading-snug">
                      {activeItem.video.title}
                    </h3>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {!activeItem.video.id.startsWith('vid_') && (
                      <a
                        href={`https://www.youtube.com/shorts/${activeItem.video.id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:border-slate-500 hover:text-slate-100 transition-colors"
                      >
                        <span>Shorts</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => openVideoDetail(activeItem.video.id)}
                      className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 transition-colors"
                    >
                      Buka Bedah Detail
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400 font-mono tabular-nums">
                  <span>{formatCompactNumber(activeItem.video.views)} views</span>
                  <span className="text-emerald-400">
                    {formatRelScore(activeItem.video.rel_score)}
                  </span>
                  <span>
                    Durasi:{' '}
                    {activeItem.video.duration > 0
                      ? formatDuration(activeItem.video.duration)
                      : '—'}
                  </span>
                  <span>Rilis: {formatDateShort(activeItem.video.published_at)}</span>
                  {activeItem.wordCount > 0 && (
                    <span className="text-blue-300">
                      {activeItem.wordCount} kata
                      {activeItem.video.duration > 0
                        ? ` (~${Math.round(
                            (activeItem.wordCount / activeItem.video.duration) * 60
                          )} WPM)`
                        : ''}
                    </span>
                  )}
                </div>
              </div>

              {/* Action Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!activeItem.transcript}
                    onClick={() => void handleCopyScript(activeItem)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-blue-500/50 disabled:opacity-45 transition-colors"
                  >
                    {copiedId === activeItem.video.id ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {copiedId === activeItem.video.id ? 'Tersalin' : 'Salin Skrip'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={fetchingId === activeItem.video.id}
                    onClick={() => void handleFetchSingleTranscript(activeItem.video)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-blue-500/50 disabled:opacity-50 transition-colors"
                  >
                    {fetchingId === activeItem.video.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-400" />
                    ) : (
                      <Captions className="h-3.5 w-3.5 text-blue-400" />
                    )}
                    <span>
                      {activeItem.transcript
                        ? 'Perbarui Transkrip YouTube'
                        : 'Tarik Transkrip YouTube'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={dissectingId === activeItem.video.id}
                    onClick={() =>
                      void handleDissectSingle(activeItem.video, activeItem.transcript)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/40 bg-violet-500/10 px-3 py-1.5 text-xs font-medium text-violet-200 hover:bg-violet-500/20 disabled:opacity-50 transition-colors"
                  >
                    {dissectingId === activeItem.video.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Scissors className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {activeItem.detail?.dissection ? 'Bedah Ulang' : 'Bedah Struktur'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={!activeItem.transcript}
                    onClick={() =>
                      openScriptReviser({
                        title: activeItem.video.title,
                        topic:
                          activeItem.detail?.dissection?.topic || activeItem.video.topic,
                        niche: channels.find(
                          (c) => c.id === activeItem.video.channel_id
                        )?.niche,
                        script: activeItem.transcript,
                        sourceLabel: `Library: ${activeItem.video.title}`,
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-45 transition-colors"
                  >
                    <Wand2 className="h-3.5 w-3.5" />
                    <span>Revisi Skrip</span>
                  </button>
                </div>

                {activeItem.detail?.dissection && (
                  <div className="inline-flex rounded-lg bg-[#0B0F17] p-1 border border-slate-800">
                    <button
                      type="button"
                      onClick={() => setReaderTab('script')}
                      className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                        readerTab === 'script'
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Teks Lengkap
                    </button>
                    <button
                      type="button"
                      onClick={() => setReaderTab('dissection')}
                      className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                        readerTab === 'dissection'
                          ? 'bg-slate-800 text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Blok Struktur
                    </button>
                  </div>
                )}
              </div>

              {/* Script / Dissection Content */}
              {readerTab === 'dissection' && activeItem.detail?.dissection ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-2.5">
                      <span className="text-slate-500 block">Tipe Hook</span>
                      <span className="font-medium text-emerald-300">
                        {activeItem.detail.dissection.hook?.type || '—'}
                      </span>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-2.5">
                      <span className="text-slate-500 block">Open Loops</span>
                      <span className="font-mono text-slate-200">
                        {activeItem.detail.dissection.hook?.open_loops ?? 0}
                      </span>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-2.5">
                      <span className="text-slate-500 block">Posisi Reveal</span>
                      <span className="font-mono text-amber-300">
                        {activeItem.detail.dissection.reveal_position_pct}%
                      </span>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-2.5">
                      <span className="text-slate-500 block">Emosi Dominan</span>
                      <span className="text-slate-200">
                        {activeItem.detail.dissection.emotion || '—'}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    {activeItem.detail.dissection.sections.map((sec, idx) => {
                      const style = SECTION_STYLE[sec.name] || SECTION_STYLE.other;
                      return (
                        <div
                          key={`${sec.name}-${idx}`}
                          className={`rounded-lg border border-slate-800 border-l-4 ${style.border} bg-[#0B0F17] p-3.5 space-y-1.5`}
                        >
                          <div className="flex items-center justify-between text-xs">
                            <span
                              className={`rounded border px-2 py-0.5 text-[11px] font-medium ${style.badge}`}
                            >
                              {style.label}
                            </span>
                            <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                              {sec.start_pct}% – {sec.end_pct}%
                            </span>
                          </div>
                          <p className="text-sm text-slate-200 leading-relaxed whitespace-pre-wrap">
                            {sec.text}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : activeItem.transcript ? (
                <div className="rounded-xl border border-slate-800 bg-[#0B0F17] p-5">
                  <p className="text-sm text-slate-100 leading-7 whitespace-pre-wrap selection:bg-blue-500/30">
                    {activeItem.transcript}
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-slate-800 bg-[#0B0F17] p-8 text-center space-y-3">
                  <Sparkles className="mx-auto h-7 w-7 text-slate-600" />
                  <div>
                    <p className="text-sm font-medium text-slate-200">
                      Transkrip / skrip untuk video ini belum tersedia
                    </p>
                    <p className="mt-1 text-xs text-slate-400 max-w-md mx-auto">
                      Klik tombol di bawah untuk menarik skrip/transkrip otomatis dari YouTube &amp; transkripsi Gemini, atau gunakan tombol &ldquo;Tarik Semua Skrip&rdquo; di atas untuk seluruh video sekaligus.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      disabled={fetchingId === activeItem.video.id}
                      onClick={() => void handleFetchSingleTranscript(activeItem.video)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50 transition-colors"
                    >
                      {fetchingId === activeItem.video.id ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Captions className="h-3.5 w-3.5" />
                      )}
                      <span>Tarik Transkrip Sekarang</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openVideoDetail(activeItem.video.id)}
                      className="rounded-lg border border-slate-700 bg-slate-800/70 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors"
                    >
                      Buka Bedah Detail
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
