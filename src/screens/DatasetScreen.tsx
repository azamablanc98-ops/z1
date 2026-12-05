import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Film,
  Loader2,
  Scissors,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { semanticSearchVideos } from '../api';
import { JobManager } from '../components/JobManager';
import { useApp } from '../context/AppContext';
import { VideoLabel, VideoSummary } from '../types';
import {
  buildCsvString,
  exportRowsToCsv,
  formatCompactNumber,
  formatDateShort,
  formatDuration,
  formatRelScore,
  formatVideoLabel,
} from '../utils/format';

const DATASET_FILTERS_KEY = 'yt_bible_dataset_filters_v2';

interface DatasetFiltersState {
  channelId: string;
  label: VideoLabel | '';
  topic: string;
  search: string;
  sortKey: keyof VideoSummary;
  sortDir: 'asc' | 'desc';
}

const DEFAULT_FILTERS: DatasetFiltersState = {
  channelId: '',
  label: '',
  topic: '',
  search: '',
  sortKey: 'rel_score',
  sortDir: 'desc',
};

function loadDatasetFilters(): DatasetFiltersState {
  try {
    const raw = localStorage.getItem(DATASET_FILTERS_KEY);
    if (!raw) return DEFAULT_FILTERS;
    return { ...DEFAULT_FILTERS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_FILTERS;
  }
}

const LABEL_BADGE_MAP: Record<
  VideoLabel,
  { text: string; classes: string }
> = {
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

const PERFORMANCE_SORT_OPTIONS: Array<{
  key: keyof VideoSummary;
  label: string;
}> = [
  { key: 'rel_score', label: 'Skor Relatif (x median)' },
  { key: 'views', label: 'Views' },
  { key: 'transcript_quality', label: 'Kualitas Transkrip' },
  { key: 'duration', label: 'Durasi' },
  { key: 'published_at', label: 'Tanggal Rilis' },
  { key: 'title', label: 'Judul (A-Z)' },
];

export function DatasetScreen() {
  const {
    channels,
    videos: contextVideos,
    videoDetailsMap,
    loadingData,
    pushToast,
    setActiveScreen,
    openVideoDetail,
    triggerJob,
    recentJobs,
    handleJobUpdate,
    handleJobComplete,
    handleJobError,
  } = useApp();

  const [filters, setFilters] = useState<DatasetFiltersState>(() => loadDatasetFilters());
  const [semanticQuery, setSemanticQuery] = useState('');
  const [semanticLoading, setSemanticLoading] = useState(false);
  const [semanticScores, setSemanticScores] = useState<Record<string, number> | null>(
    null
  );
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [pinnedJobId, setPinnedJobId] = useState<string | null>(null);
  const [csvPreview, setCsvPreview] = useState<{
    filename: string;
    content: string;
    rowCount: number;
  } | null>(null);
  const [copiedCsv, setCopiedCsv] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(DATASET_FILTERS_KEY, JSON.stringify(filters));
    } catch {
      // Ignore
    }
  }, [filters]);

  const channelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const ch of channels) {
      map.set(ch.id, ch.name);
    }
    return map;
  }, [channels]);

  const availableTopics = useMemo(() => {
    const set = new Set<string>();
    for (const v of contextVideos) {
      if (v.topic) set.add(v.topic);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [contextVideos]);

  const baseMatchedRows = useMemo(() => {
    const needle = filters.search.trim().toLowerCase();
    return contextVideos.filter((v) => {
      if (filters.channelId && v.channel_id !== filters.channelId) return false;
      if (filters.topic && v.topic !== filters.topic) return false;
      if (needle && !semanticScores) {
        const chName = (channelMap.get(v.channel_id) || '').toLowerCase();
        const matches =
          v.title.toLowerCase().includes(needle) ||
          v.topic.toLowerCase().includes(needle) ||
          chName.includes(needle);
        if (!matches) return false;
      }
      return true;
    });
  }, [
    contextVideos,
    filters.channelId,
    filters.topic,
    filters.search,
    semanticScores,
    channelMap,
  ]);

  const labelCounts = useMemo(() => {
    const counts = {
      all: baseMatchedRows.length,
      viral: 0,
      semi_viral: 0,
      ok: 0,
      flop: 0,
    };
    for (const v of baseMatchedRows) {
      counts[v.label] += 1;
    }
    return counts;
  }, [baseMatchedRows]);

  const activeChannelMedian = useMemo(() => {
    if (!filters.channelId) return null;
    const chVideos = contextVideos.filter((v) => v.channel_id === filters.channelId);
    if (chVideos.length === 0) return null;
    const sorted = chVideos.map((v) => v.views).sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
      ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
      : sorted[mid];
  }, [filters.channelId, contextVideos]);

  const visibleRows = useMemo(() => {
    let filtered = filters.label
      ? baseMatchedRows.filter((v) => v.label === filters.label)
      : baseMatchedRows;

    if (semanticScores) {
      filtered = filtered.filter((v) => semanticScores[v.id] !== undefined);
      return [...filtered].sort(
        (a, b) => (semanticScores[b.id] || 0) - (semanticScores[a.id] || 0)
      );
    }

    const sorted = [...filtered];
    const key = filters.sortKey;
    const desc = filters.sortDir === 'desc';

    sorted.sort((a, b) => {
      const av = a[key];
      const bv = b[key];
      if (key === 'published_at') {
        const at = new Date(String(av)).getTime() || 0;
        const bt = new Date(String(bv)).getTime() || 0;
        return desc ? bt - at : at - bt;
      }
      if (typeof av === 'number' && typeof bv === 'number') {
        return desc ? bv - av : av - bv;
      }
      return desc
        ? String(bv).localeCompare(String(av), 'id')
        : String(av).localeCompare(String(bv), 'id');
    });

    return sorted;
  }, [baseMatchedRows, filters.label, filters.sortKey, filters.sortDir, semanticScores]);

  const selectedVisibleIds = useMemo(
    () => visibleRows.filter((v) => selectedIds.has(v.id)).map((v) => v.id),
    [visibleRows, selectedIds]
  );

  const visibleUnanalyzedIds = useMemo(
    () =>
      visibleRows
        .filter((v) => !videoDetailsMap.get(v.id)?.dissection)
        .map((v) => v.id),
    [visibleRows, videoDetailsMap]
  );

  const activeDissectJob = useMemo(() => {
    if (pinnedJobId) {
      const pinned = recentJobs.find((j) => j.job_id === pinnedJobId);
      if (pinned) return pinned;
    }
    return recentJobs.find(
      (j) =>
        j.type === 'dissect' && (j.status === 'queued' || j.status === 'running')
    );
  }, [recentJobs, pinnedJobId]);

  const dissectRunning = Boolean(
    activeDissectJob &&
      (activeDissectJob.status === 'queued' || activeDissectJob.status === 'running')
  );

  const allVisibleSelected =
    visibleRows.length > 0 && selectedVisibleIds.length === visibleRows.length;

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const row of visibleRows) next.delete(row.id);
      } else {
        for (const row of visibleRows) next.add(row.id);
      }
      return next;
    });
  };

  const handleBatchDissect = async () => {
    if (visibleRows.length === 0 || dissectRunning) return;
    const hasSelection = selectedVisibleIds.length > 0;
    const targetIds = hasSelection
      ? selectedVisibleIds
      : visibleUnanalyzedIds.length > 0
      ? visibleUnanalyzedIds
      : visibleRows.map((v) => v.id);

    const allTargetAlreadyDissected = targetIds.every((id) =>
      Boolean(videoDetailsMap.get(id)?.dissection)
    );

    const chObj = filters.channelId
      ? channels.find((c) => c.id === filters.channelId)
      : undefined;

    const job = await triggerJob(
      {
        type: 'dissect',
        ...(chObj ? { channel_id: chObj.id } : {}),
        video_ids: targetIds,
        force_redissect: allTargetAlreadyDissected,
      },
      chObj?.name || `Batch ${targetIds.length} Video`,
      chObj
    );
    if (job) {
      setPinnedJobId(job.job_id);
    }
  };

  const handleRunSemanticSearch = async () => {
    const query = (semanticQuery || filters.search).trim();
    if (!query) {
      pushToast({
        type: 'info',
        title: 'Masukkan kata kunci atau konsep',
        message: 'Contoh: "rahasia uang dan psikologi konsumsi"',
      });
      return;
    }

    const pool = contextVideos.filter((v) => {
      if (filters.channelId && v.channel_id !== filters.channelId) return false;
      if (filters.topic && v.topic !== filters.topic) return false;
      return true;
    });

    if (pool.length === 0) return;

    setSemanticLoading(true);
    try {
      const results = await semanticSearchVideos(query, pool);
      const map: Record<string, number> = {};
      for (const r of results) {
        map[r.id] = r.similarity;
      }
      setSemanticScores(map);
      setSemanticQuery(query);
      pushToast({
        type: 'success',
        title: 'Pencarian semantik Gemini Embedding 2 selesai',
        message: `${results.length} Shorts diurutkan berdasarkan kemiripan makna.`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Pencarian semantik gagal',
        message: err instanceof Error ? err.message : 'Coba lagi.',
      });
    } finally {
      setSemanticLoading(false);
    }
  };

  const clearSemanticSearch = () => {
    setSemanticScores(null);
    setSemanticQuery('');
  };

  const handleToggleLabel = (target: VideoLabel | '') => {
    setFilters((prev) => ({
      ...prev,
      label: prev.label === target && target !== '' ? '' : target,
    }));
  };

  const handleSort = (key: keyof VideoSummary) => {
    setSemanticScores(null);
    setFilters((prev) => {
      if (prev.sortKey === key) {
        return { ...prev, sortDir: prev.sortDir === 'desc' ? 'asc' : 'desc' };
      }
      return {
        ...prev,
        sortKey: key,
        sortDir: key === 'title' || key === 'topic' ? 'asc' : 'desc',
      };
    });
  };

  const resetFilters = () => {
    setFilters(DEFAULT_FILTERS);
    clearSemanticSearch();
  };

  const handleExportCsv = () => {
    if (visibleRows.length === 0) {
      pushToast({ type: 'info', title: 'Tidak ada baris untuk diekspor' });
      return;
    }

    const headers = [
      'ID',
      'Judul',
      'Channel',
      'URL',
      'Views',
      'Durasi (detik)',
      'Skor Relatif (x median)',
      'Label',
      'Topik',
      'Kualitas Transkrip',
      'Tanggal Rilis',
    ];

    const csvRows = visibleRows.map((v) => [
      v.id,
      v.title,
      channelMap.get(v.channel_id) || v.channel_id,
      v.id.startsWith('vid_') ? '' : `https://www.youtube.com/shorts/${v.id}`,
      v.views,
      v.duration > 0 ? v.duration : '',
      v.rel_score.toFixed(2),
      formatVideoLabel(v.label),
      v.topic,
      v.transcript_quality > 0 ? `${Math.round(v.transcript_quality * 100)}%` : 'Belum transkrip',
      v.published_at,
    ]);

    const filename = `yt-bible-dataset-${new Date().toISOString().slice(0, 10)}.csv`;
    const csvText = buildCsvString(headers, csvRows);

    try {
      exportRowsToCsv(filename, headers, csvRows);
    } catch {
      // Preview modal remains available
    }

    setCopiedCsv(false);
    setCsvPreview({ filename, content: csvText, rowCount: visibleRows.length });
    pushToast({
      type: 'success',
      title: 'CSV siap diunduh & disalin',
      message: `${visibleRows.length} baris video diekspor.`,
    });
  };

  const handleCopyCsv = async () => {
    if (!csvPreview) return;
    try {
      await navigator.clipboard.writeText(csvPreview.content);
      setCopiedCsv(true);
      pushToast({ type: 'success', title: 'CSV disalin ke clipboard' });
      window.setTimeout(() => setCopiedCsv(false), 2500);
    } catch {
      pushToast({
        type: 'error',
        title: 'Gagal menyalin otomatis',
        message: 'Pilih teks di pratinjau lalu tekan Ctrl+C.',
      });
    }
  };

  const renderSortIcon = (key: keyof VideoSummary) => {
    if (filters.sortKey !== key) {
      return <ArrowUpDown className="h-3 w-3 text-slate-500" />;
    }
    return filters.sortDir === 'desc' ? (
      <ArrowDown className="h-3 w-3 text-blue-400" />
    ) : (
      <ArrowUp className="h-3 w-3 text-blue-400" />
    );
  };

  const hasActiveFilters =
    Boolean(filters.channelId) ||
    Boolean(filters.label) ||
    Boolean(filters.topic) ||
    Boolean(filters.search) ||
    Boolean(semanticScores);

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-slate-800 bg-[#111827] p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center gap-3">
          <div className="relative flex-1 min-w-[220px] flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={filters.search}
                onChange={(e) => {
                  setSemanticScores(null);
                  setFilters((prev) => ({ ...prev, search: e.target.value }));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && filters.search.trim()) {
                    void handleRunSemanticSearch();
                  }
                }}
                placeholder="Cari judul, topik, atau konsep konten..."
                className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] pl-9 pr-8 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
              {filters.search && (
                <button
                  type="button"
                  aria-label="Hapus pencarian"
                  onClick={() => {
                    clearSemanticSearch();
                    setFilters((prev) => ({ ...prev, search: '' }));
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={semanticLoading || !filters.search.trim()}
              onClick={() => void handleRunSemanticSearch()}
              title="Urutkan kemiripan makna dengan Gemini Embedding 2"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                semanticScores
                  ? 'border-blue-500/60 bg-blue-600/20 text-blue-300'
                  : 'border-slate-700 bg-[#0B0F17] text-slate-200 hover:border-blue-500/50 hover:text-blue-300'
              }`}
            >
              {semanticLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
              <span>Cari Semantik AI</span>
            </button>
          </div>

          <select
            aria-label="Filter channel"
            value={filters.channelId}
            onChange={(e) => {
              setSemanticScores(null);
              setFilters((prev) => ({ ...prev, channelId: e.target.value }));
            }}
            className="rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            <option value="">Semua channel</option>
            {channels.map((ch) => (
              <option key={ch.id} value={ch.id}>
                {ch.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter topik"
            value={filters.topic}
            onChange={(e) => {
              setSemanticScores(null);
              setFilters((prev) => ({ ...prev, topic: e.target.value }));
            }}
            className="rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none"
          >
            <option value="">Semua topik</option>
            {availableTopics.map((topic) => (
              <option key={topic} value={topic}>
                {topic}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1.5">
            <select
              aria-label="Urutkan berdasarkan metrik"
              value={filters.sortKey}
              onChange={(e) => {
                setSemanticScores(null);
                setFilters((prev) => ({
                  ...prev,
                  sortKey: e.target.value as keyof VideoSummary,
                }));
              }}
              className="rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              {PERFORMANCE_SORT_OPTIONS.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  Urut: {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                setSemanticScores(null);
                setFilters((prev) => ({
                  ...prev,
                  sortDir: prev.sortDir === 'desc' ? 'asc' : 'desc',
                }));
              }}
              title={filters.sortDir === 'desc' ? 'Tertinggi ke terendah' : 'Terendah ke tertinggi'}
              aria-label="Ubah arah urutan"
              className="rounded-lg border border-slate-700 bg-[#0B0F17] p-2 text-slate-300 hover:border-blue-500/50 hover:text-blue-300 transition-colors"
            >
              {filters.sortDir === 'desc' ? (
                <ArrowDown className="h-4 w-4" />
              ) : (
                <ArrowUp className="h-4 w-4" />
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={dissectRunning || visibleRows.length === 0}
              onClick={() => void handleBatchDissect()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-violet-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-violet-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {dissectRunning ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Scissors className="h-4 w-4" />
              )}
              <span>
                {selectedVisibleIds.length > 0
                  ? `Batch Bedah Terpilih (${selectedVisibleIds.length})`
                  : visibleUnanalyzedIds.length > 0
                  ? `Batch Bedah (${visibleUnanalyzedIds.length})`
                  : `Bedah Ulang (${visibleRows.length})`}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveScreen('library')}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 text-sm font-medium text-slate-200 hover:border-blue-500/50 hover:text-blue-300 transition-colors whitespace-nowrap shrink-0"
            >
              <FileText className="h-4 w-4 text-blue-400" />
              <span>Library Skrip</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={visibleRows.length === 0}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 text-sm font-medium text-slate-200 hover:border-blue-500/50 hover:text-blue-300 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="h-4 w-4" />
              <span>Ekspor CSV</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div
            role="group"
            aria-label="Filter label performa"
            className="inline-flex flex-wrap items-center gap-1 rounded-lg bg-[#0B0F17] p-1 border border-slate-800"
          >
            {(
              [
                { value: '', label: 'Semua', count: labelCounts.all },
                { value: 'viral', label: 'Viral', count: labelCounts.viral },
                { value: 'semi_viral', label: 'Semi-Viral', count: labelCounts.semi_viral },
                { value: 'ok', label: 'OK', count: labelCounts.ok },
                { value: 'flop', label: 'FLOP', count: labelCounts.flop },
              ] as const
            ).map((opt) => {
              const active = filters.label === opt.value;
              return (
                <button
                  key={opt.label}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleToggleLabel(opt.value)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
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
                  <span>{opt.label}</span>
                  <span className="font-mono text-[11px] tabular-nums opacity-75">
                    {opt.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
            {semanticScores && (
              <span className="font-medium text-blue-300">
                Pencarian semantik aktif: &ldquo;{semanticQuery}&rdquo;
              </span>
            )}
            {activeChannelMedian !== null && (
              <span className="font-mono tabular-nums text-slate-300">
                Median channel: {formatCompactNumber(activeChannelMedian)}
              </span>
            )}
            <span className="hidden xl:inline font-mono text-[11px] tabular-nums text-slate-500">
              &gt;1 jt Viral · 500 rb–1 jt Semi-Viral · 100 rb–&lt;500 rb OK · &lt;100 rb FLOP
            </span>
            <span className="tabular-nums">
              Menampilkan <strong className="text-slate-200">{visibleRows.length}</strong>{' '}
              video
            </span>
            {selectedVisibleIds.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="text-violet-300 hover:text-violet-200 font-medium"
              >
                Bersihkan pilihan ({selectedVisibleIds.length})
              </button>
            )}
            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="text-blue-400 hover:text-blue-300 font-medium"
              >
                Reset filter
              </button>
            )}
          </div>
        </div>

        {activeDissectJob && (
          <JobManager
            job={activeDissectJob}
            onJobUpdate={handleJobUpdate}
            onJobComplete={(j, res) => void handleJobComplete(j, res)}
            onJobError={handleJobError}
          />
        )}
      </section>

      <section className="rounded-lg border border-slate-800 bg-[#111827] overflow-hidden">
        {loadingData && visibleRows.length === 0 ? (
          <div className="divide-y divide-slate-800/80">
            {Array.from({ length: 8 }).map((_, idx) => (
              <div key={idx} className="flex items-center gap-4 px-4 py-3 animate-pulse">
                <div className="h-3.5 flex-1 rounded bg-slate-800" />
                <div className="h-3.5 w-20 rounded bg-slate-800" />
                <div className="h-3.5 w-24 rounded bg-slate-800" />
                <div className="h-5 w-14 rounded bg-slate-800" />
              </div>
            ))}
          </div>
        ) : visibleRows.length === 0 ? (
          <div className="px-6 py-14 text-center">
            <Film className="mx-auto h-9 w-9 text-slate-500" />
            <h3 className="mt-3 text-base font-semibold text-slate-100">
              {hasActiveFilters
                ? 'Tidak ada video yang cocok dengan filter'
                : 'Belum ada video di dataset'}
            </h3>
            <p className="mt-1 text-sm text-slate-400">
              {hasActiveFilters
                ? 'Coba ubah kata kunci pencarian atau reset filter yang aktif.'
                : 'Tambahkan channel dan jalankan proses Scrape untuk mengisi dataset.'}
            </p>
            <button
              type="button"
              onClick={hasActiveFilters ? resetFilters : () => setActiveScreen('channels')}
              className="mt-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 transition-colors"
            >
              <span>{hasActiveFilters ? 'Reset Filter' : 'Ke Halaman Channel'}</span>
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm border-collapse">
              <thead>
                <tr className="border-b border-slate-800 bg-[#0E1420] text-xs font-medium text-slate-400">
                  <th className="pl-4 pr-2 py-2.5 w-8">
                    <input
                      type="checkbox"
                      aria-label="Pilih semua video yang tampil"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAllVisible}
                      className="h-3.5 w-3.5 rounded border-slate-600 bg-[#0B0F17] text-violet-600 focus:ring-violet-500 cursor-pointer"
                    />
                  </th>
                  <th className="px-3 py-2.5">
                    <button
                      type="button"
                      onClick={() => handleSort('title')}
                      className="inline-flex items-center gap-1.5 hover:text-slate-200 whitespace-nowrap"
                    >
                      <span>Judul Video</span>
                      {renderSortIcon('title')}
                    </button>
                  </th>
                  {semanticScores && (
                    <th className="px-3 py-2.5 text-right whitespace-nowrap text-blue-300">
                      Relevansi AI
                    </th>
                  )}
                  <th className="px-3 py-2.5 whitespace-nowrap">Channel</th>
                  <th className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('views')}
                      className="inline-flex items-center justify-end gap-1.5 hover:text-slate-200 whitespace-nowrap"
                    >
                      <span>Views</span>
                      {renderSortIcon('views')}
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('duration')}
                      className="inline-flex items-center justify-end gap-1.5 hover:text-slate-200 whitespace-nowrap"
                    >
                      <span>Durasi</span>
                      {renderSortIcon('duration')}
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('rel_score')}
                      className="inline-flex items-center justify-end gap-1.5 hover:text-slate-200 whitespace-nowrap"
                    >
                      <span>Skor Relatif</span>
                      {renderSortIcon('rel_score')}
                    </button>
                  </th>
                  <th className="px-3 py-2.5 whitespace-nowrap">Label</th>
                  <th className="px-3 py-2.5">
                    <button
                      type="button"
                      onClick={() => handleSort('topic')}
                      className="inline-flex items-center gap-1.5 hover:text-slate-200 whitespace-nowrap"
                    >
                      <span>Topik</span>
                      {renderSortIcon('topic')}
                    </button>
                  </th>
                  <th className="px-3 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('transcript_quality')}
                      className="inline-flex items-center justify-end gap-1.5 hover:text-slate-200 whitespace-nowrap"
                    >
                      <span>Transkrip</span>
                      {renderSortIcon('transcript_quality')}
                    </button>
                  </th>
                  <th className="px-3 py-2.5 whitespace-nowrap">Bedah</th>
                  <th className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      onClick={() => handleSort('published_at')}
                      className="inline-flex items-center justify-end gap-1.5 hover:text-slate-200 whitespace-nowrap"
                    >
                      <span>Rilis</span>
                      {renderSortIcon('published_at')}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {visibleRows.map((video) => {
                  const badge = LABEL_BADGE_MAP[video.label];
                  const isRealYouTubeId = !video.id.startsWith('vid_');
                  const sim = semanticScores?.[video.id];
                  const isDissected = Boolean(videoDetailsMap.get(video.id)?.dissection);
                  const isChecked = selectedIds.has(video.id);
                  return (
                    <tr
                      key={video.id}
                      className={`h-10 transition-colors ${
                        isChecked ? 'bg-violet-500/10' : 'hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="pl-4 pr-2 py-2 w-8">
                        <input
                          type="checkbox"
                          aria-label={`Pilih ${video.title}`}
                          checked={isChecked}
                          onChange={() => toggleSelectRow(video.id)}
                          className="h-3.5 w-3.5 rounded border-slate-600 bg-[#0B0F17] text-violet-600 focus:ring-violet-500 cursor-pointer"
                        />
                      </td>
                      <td className="px-3 py-2 max-w-[340px]">
                        <div className="flex items-center gap-2 min-w-0">
                          <button
                            type="button"
                            onClick={() => openVideoDetail(video.id)}
                            className="text-left text-sm text-slate-100 font-medium truncate hover:text-blue-400 transition-colors"
                            title={`${video.title} — klik untuk bedah video & transkrip`}
                          >
                            {video.title}
                          </button>
                          {isRealYouTubeId && (
                            <a
                              href={`https://www.youtube.com/shorts/${video.id}`}
                              target="_blank"
                              rel="noreferrer"
                              title="Buka Shorts di YouTube"
                              className="text-slate-500 hover:text-blue-400 shrink-0"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          )}
                        </div>
                      </td>
                      {semanticScores && (
                        <td className="px-3 py-2 text-right font-mono text-xs tabular-nums text-blue-300 whitespace-nowrap">
                          {sim !== undefined ? `${Math.round(sim * 100)}%` : '—'}
                        </td>
                      )}
                      <td className="px-3 py-2 text-xs text-slate-400 whitespace-nowrap">
                        {channelMap.get(video.channel_id) || video.channel_id}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-xs tabular-nums text-slate-200 whitespace-nowrap">
                        {formatCompactNumber(video.views)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-xs tabular-nums text-slate-400 whitespace-nowrap">
                        {video.duration > 0 ? formatDuration(video.duration) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                        <span
                          className={
                            video.label === 'viral'
                              ? 'text-emerald-300 font-medium'
                              : video.label === 'semi_viral'
                              ? 'text-cyan-300 font-medium'
                              : video.label === 'flop'
                              ? 'text-rose-300'
                              : 'text-slate-300'
                          }
                        >
                          {formatRelScore(video.rel_score)}
                        </span>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleToggleLabel(video.label)}
                          className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-medium transition-opacity hover:opacity-85 ${badge.classes}`}
                        >
                          {badge.text}
                        </button>
                      </td>
                      <td className="px-3 py-2 text-xs text-slate-300 whitespace-nowrap">
                        {video.topic}
                      </td>
                      <td className="px-3 py-2 text-right font-mono text-xs tabular-nums text-slate-400 whitespace-nowrap">
                        {video.transcript_quality > 0
                          ? `${Math.round(video.transcript_quality * 100)}%`
                          : '—'}
                      </td>
                      <td className="px-3 py-2 text-xs whitespace-nowrap">
                        {isDissected ? (
                          <span className="text-violet-300 font-medium">Terbedah</span>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                      <td className="px-4 py-2 text-right font-mono text-xs tabular-nums text-slate-400 whitespace-nowrap">
                        {formatDateShort(video.published_at)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {csvPreview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="csv-preview-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div className="w-full max-w-3xl rounded-lg border border-slate-700 bg-[#111827] shadow-2xl flex flex-col max-h-[85vh]">
            <div className="flex items-center justify-between gap-4 border-b border-slate-800 px-5 py-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <FileText className="h-4 w-4 text-blue-400 shrink-0" />
                <div className="min-w-0">
                  <h3
                    id="csv-preview-title"
                    className="text-sm font-semibold text-slate-100 truncate"
                  >
                    Pratinjau Ekspor CSV ({csvPreview.rowCount} baris)
                  </h3>
                  <p className="font-mono text-xs text-slate-400 truncate">
                    {csvPreview.filename}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCsvPreview(null)}
                aria-label="Tutup pratinjau CSV"
                className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-4 flex-1 overflow-hidden flex flex-col">
              <textarea
                readOnly
                value={csvPreview.content}
                onFocus={(e) => e.target.select()}
                className="w-full flex-1 min-h-[320px] rounded-md border border-slate-800 bg-[#080B11] p-3 font-mono text-xs text-slate-200 leading-relaxed focus:outline-none focus:border-blue-500 resize-none"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 px-5 py-3.5">
              <p className="text-xs text-slate-400">
                Jika unduhan otomatis terblokir browser/iframe, salin isi CSV di atas lalu tempel ke Excel / Google Sheets.
              </p>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCopyCsv()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:border-blue-500/50 hover:text-blue-300 transition-colors"
                >
                  {copiedCsv ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedCsv ? 'Tersalin' : 'Salin CSV'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const blob = new Blob(['\uFEFF' + csvPreview.content], {
                      type: 'text/csv;charset=utf-8;',
                    });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = csvPreview.filename;
                    a.click();
                    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 transition-colors"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Unduh .csv</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
