import { useMemo } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Loader2,
  Play,
  Radio,
  Target,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  computeLocalFlopDiagnostics,
  computeLocalViralGuidelinesStats,
} from '../api';
import { JobManager } from '../components/JobManager';
import { useApp } from '../context/AppContext';
import { Channel, JobStatus, JobType } from '../types';
import { formatCompactNumber, formatDateTime } from '../utils/format';

const JOB_TYPE_NAMES: Record<JobType, string> = {
  scrape: 'Scrape Shorts',
  transcribe: 'Transkrip',
  score: 'Skor Relatif',
  dissect: 'Bedah Skrip',
  aggregate: 'Agregasi',
  build_bible: 'Susun Bible',
  niche: 'Riset Niche',
};

const JOB_STATUS_META: Record<
  JobStatus,
  { label: string; colorClass: string; Icon: typeof CheckCircle2 }
> = {
  done: {
    label: 'Selesai',
    colorClass: 'text-emerald-400',
    Icon: CheckCircle2,
  },
  running: {
    label: 'Berjalan',
    colorClass: 'text-blue-400',
    Icon: Loader2,
  },
  queued: {
    label: 'Antre',
    colorClass: 'text-amber-400',
    Icon: Clock,
  },
  failed: {
    label: 'Gagal',
    colorClass: 'text-rose-400',
    Icon: AlertTriangle,
  },
};

export function DashboardScreen() {
  const {
    channels,
    videos,
    videoDetailsMap,
    recentJobs,
    loadingData,
    importingStarter,
    importStarterData,
    setActiveScreen,
    openFlopAuditScreen,
    openViralGuidelinesScreen,
    triggerJob,
    activeChannelJobs,
    handleJobUpdate,
    handleJobComplete,
    handleJobError,
  } = useApp();

  const runningJobs = recentJobs.filter(
    (j) => j.status === 'queued' || j.status === 'running'
  );

  const flopDiagnostics = useMemo(
    () => computeLocalFlopDiagnostics(videos, videoDetailsMap),
    [videos, videoDetailsMap]
  );
  const viralGuidelinesStats = useMemo(
    () => computeLocalViralGuidelinesStats(videos, videoDetailsMap),
    [videos, videoDetailsMap]
  );
  const topRiskTopics = useMemo(
    () => flopDiagnostics.topicRisks.filter((t) => t.flopCount > 0).slice(0, 3),
    [flopDiagnostics.topicRisks]
  );

  const totalChannels = channels.length;
  const totalVideos =
    videos.length > 0
      ? videos.length
      : channels.reduce((acc, c) => acc + c.video_count, 0);
  const totalViral =
    videos.length > 0
      ? videos.filter((v) => v.label === 'viral').length
      : channels.reduce((acc, c) => acc + c.viral_count, 0);
  const totalSemiViral = videos.filter((v) => v.label === 'semi_viral').length;
  const totalOk = videos.filter((v) => v.label === 'ok').length;
  const totalFlop =
    videos.length > 0
      ? videos.filter((v) => v.label === 'flop').length
      : channels.reduce((acc, c) => acc + c.flop_count, 0);

  const viralPct = totalVideos > 0 ? Math.round((totalViral / totalVideos) * 100) : 0;
  const flopPct = totalVideos > 0 ? Math.round((totalFlop / totalVideos) * 100) : 0;

  const chartData = channels.map((ch) => {
    const chVideos = videos.filter((v) => v.channel_id === ch.id);
    if (chVideos.length > 0) {
      return {
        name: ch.name.length > 16 ? `${ch.name.slice(0, 15)}…` : ch.name,
        Viral: chVideos.filter((v) => v.label === 'viral').length,
        'Semi-Viral': chVideos.filter((v) => v.label === 'semi_viral').length,
        OK: chVideos.filter((v) => v.label === 'ok').length,
        FLOP: chVideos.filter((v) => v.label === 'flop').length,
      };
    }
    const okFallback = Math.max(0, ch.video_count - ch.viral_count - ch.flop_count);
    return {
      name: ch.name.length > 16 ? `${ch.name.slice(0, 15)}…` : ch.name,
      Viral: ch.viral_count,
      'Semi-Viral': 0,
      OK: okFallback,
      FLOP: ch.flop_count,
    };
  });

  const getChannelPipeline = (ch: Channel) => {
    const chVideos = videos.filter((v) => v.channel_id === ch.id);
    const scraped = ch.video_count;
    const transcribed =
      ch.transcribed_count ?? chVideos.filter((v) => v.transcript_quality > 0).length;
    const scored = ch.scored_count ?? chVideos.filter((v) => v.rel_score > 0).length;
    const dissected = ch.dissected_count ?? 0;

    const stages: Array<{
      key: JobType;
      label: string;
      count: number;
      target: number;
      done: boolean;
    }> = [
      {
        key: 'scrape',
        label: 'Scrape',
        count: scraped,
        target: scraped,
        done: scraped > 0,
      },
      {
        key: 'transcribe',
        label: 'Transkrip',
        count: transcribed,
        target: scraped,
        done: scraped > 0 && transcribed >= scraped,
      },
      {
        key: 'score',
        label: 'Skor',
        count: scored,
        target: scraped,
        done: scraped > 0 && scored >= scraped,
      },
      {
        key: 'dissect',
        label: 'Bedah',
        count: dissected,
        target: scraped,
        done: scraped > 0 && dissected >= scraped,
      },
    ];

    const nextStage = stages.find((s) => !s.done);
    return { stages, nextStage };
  };

  if (loadingData && channels.length === 0) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="h-24 rounded-lg border border-slate-800 bg-[#111827] p-5 animate-pulse"
            >
              <div className="h-3 w-24 rounded bg-slate-800" />
              <div className="mt-4 h-7 w-16 rounded bg-slate-800" />
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 h-80 rounded-lg border border-slate-800 bg-[#111827] animate-pulse" />
          <div className="lg:col-span-5 h-80 rounded-lg border border-slate-800 bg-[#111827] animate-pulse" />
        </div>
      </div>
    );
  }

  if (!loadingData && channels.length === 0) {
    return (
      <div className="rounded-lg border border-slate-800 bg-[#111827] px-6 py-16 text-center">
        <Radio className="mx-auto h-10 w-10 text-slate-500" />
        <h2 className="mt-4 text-lg font-semibold text-slate-100">
          Workspace Firestore siap digunakan
        </h2>
        <p className="mx-auto mt-2 max-w-lg text-sm text-slate-400">
          Tambahkan channel YouTube Shorts baru, atau impor 8 channel terverifikasi (570 Shorts asli) ke akunmu untuk langsung membedah pola viral.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            disabled={importingStarter}
            onClick={() => void importStarterData()}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 transition-colors"
          >
            {importingStarter && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>
              {importingStarter
                ? 'Mengimpor 570 Shorts...'
                : 'Impor 8 Channel Terverifikasi (570 Shorts)'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveScreen('channels')}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#0B0F17] px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800 transition-colors"
          >
            <span>Tambah Channel Baru</span>
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Row 1: KPI Totals */}
      <section aria-label="Ringkasan metrik" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-lg border border-slate-800 bg-[#111827] p-5">
          <p className="text-xs font-medium text-slate-400">Total Channel</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-100 tabular-nums">
            {totalChannels}
          </p>
          <p className="mt-1 text-xs text-slate-500">Aktif dipantau</p>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#111827] p-5">
          <p className="text-xs font-medium text-slate-400">Total Video</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-slate-100 tabular-nums">
            {formatCompactNumber(totalVideos)}
          </p>
          <p className="mt-1 text-xs text-slate-500">Shorts terindeks</p>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#111827] p-5">
          <p className="text-xs font-medium text-slate-400">Viral & Semi-Viral</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-emerald-400 tabular-nums">
            {totalViral}{' '}
            <span className="text-base font-medium text-cyan-400">
              + {totalSemiViral}
            </span>
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {viralPct}% Viral (&gt;1 jt) · {totalSemiViral} Semi-Viral
          </p>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#111827] p-5">
          <p className="text-xs font-medium text-slate-400">FLOP (&lt;100 rb)</p>
          <p className="mt-2 font-mono text-2xl font-semibold text-rose-400 tabular-nums">
            {totalFlop}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {flopPct}% FLOP · {totalOk} OK (100 rb–&lt;500 rb)
          </p>
        </div>
      </section>

      {/* Row 2: Pipeline per Channel + Distribution Chart */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Pipeline Status per Channel */}
        <div className="lg:col-span-7 rounded-lg border border-slate-800 bg-[#111827] flex flex-col">
          <div className="flex items-center justify-between gap-4 border-b border-slate-800 px-5 py-4">
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Status Pipeline per Channel
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Tahapan: Scrape → Transkrip → Skor → Bedah
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveScreen('channels')}
              className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap shrink-0"
            >
              Kelola channel →
            </button>
          </div>

          <div className="divide-y divide-slate-800/80 flex-1">
            {channels.map((ch) => {
              const { stages, nextStage } = getChannelPipeline(ch);
              const activeJob = activeChannelJobs[ch.id];
              const isRunning =
                activeJob &&
                (activeJob.status === 'queued' || activeJob.status === 'running');

              return (
                <div key={ch.id} className="px-5 py-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      {ch.avatar_url ? (
                        <img
                          src={ch.avatar_url}
                          alt={`Foto profil ${ch.name}`}
                          referrerPolicy="no-referrer"
                          className="h-8 w-8 rounded-full object-cover border border-slate-700 bg-slate-800 shrink-0"
                        />
                      ) : (
                        <div className="h-8 w-8 rounded-full border border-slate-700 bg-slate-800 flex items-center justify-center text-[11px] font-semibold text-slate-200 shrink-0">
                          {ch.name
                            .split(/\s+/)
                            .filter(Boolean)
                            .slice(0, 2)
                            .map((w) => w[0]?.toUpperCase() || '')
                            .join('')}
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-100 truncate">
                          {ch.name}
                        </p>
                        <p className="text-xs text-slate-400 truncate">
                          {ch.handle} · {ch.niche} · {ch.video_count} video
                        </p>
                      </div>
                    </div>

                    {nextStage ? (
                      <button
                        type="button"
                        disabled={Boolean(isRunning)}
                        onClick={() =>
                          void triggerJob({ type: nextStage.key, channel_id: ch.id }, ch.name)
                        }
                        className="inline-flex items-center gap-1.5 rounded-md border border-blue-500/40 bg-blue-600/15 px-3 py-1.5 text-xs font-medium text-blue-300 hover:bg-blue-600/25 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Play className="h-3 w-3" />
                        <span>Jalankan {nextStage.label}</span>
                      </button>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 whitespace-nowrap shrink-0">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Semua tahap selesai</span>
                      </span>
                    )}
                  </div>

                  {/* 4-Step Pipeline Bar */}
                  <div className="grid grid-cols-4 gap-2">
                    {stages.map((stage) => (
                      <div key={stage.key} className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span
                            className={
                              stage.done ? 'text-slate-200 font-medium' : 'text-slate-400'
                            }
                          >
                            {stage.label}
                          </span>
                          <span className="font-mono text-[11px] tabular-nums text-slate-400">
                            {stage.count}/{stage.target || 0}
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              stage.done
                                ? 'bg-emerald-500'
                                : stage.count > 0
                                ? 'bg-amber-500'
                                : 'bg-slate-700'
                            }`}
                            style={{
                              width:
                                stage.target > 0
                                  ? `${Math.min(100, Math.round((stage.count / stage.target) * 100))}%`
                                  : '0%',
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Performance Breakdown Chart */}
        <div className="lg:col-span-5 rounded-lg border border-slate-800 bg-[#111827] flex flex-col">
          <div className="border-b border-slate-800 px-5 py-4">
            <h2 className="text-base font-semibold text-slate-100">
              Distribusi Performa per Channel
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Perbandingan Viral, Semi-Viral, OK, dan FLOP berdasarkan views
            </p>
          </div>

          <div className="flex-1 p-5 min-h-[260px]">
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={chartData} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                <XAxis
                  dataKey="name"
                  tick={{ fill: '#94A3B8', fontSize: 12 }}
                  axisLine={{ stroke: '#1E293B' }}
                  tickLine={false}
                />
                <YAxis
                  tick={{ fill: '#94A3B8', fontSize: 12 }}
                  axisLine={false}
                  tickLine={false}
                  allowDecimals={false}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(148, 163, 184, 0.06)' }}
                  contentStyle={{
                    backgroundColor: '#0F172A',
                    borderColor: '#334155',
                    borderRadius: '8px',
                    fontSize: '12px',
                    color: '#F1F5F9',
                  }}
                />
                <Bar dataKey="Viral" stackId="a" fill="#10B981" radius={[0, 0, 0, 0]} />
                <Bar dataKey="Semi-Viral" stackId="a" fill="#06B6D4" radius={[0, 0, 0, 0]} />
                <Bar dataKey="OK" stackId="a" fill="#475569" radius={[0, 0, 0, 0]} />
                <Bar dataKey="FLOP" stackId="a" fill="#EF4444" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>

      {/* Row 2.5: Kriteria Viral & Kenapa FLOP Summary */}
      {videos.length > 0 && (
        <section className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
                <Target className="h-4 w-4 text-emerald-400 shrink-0" />
                Kriteria Topik Viral, Guidelines Skrip &amp; Audit FLOP
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Benchmark langsung dari {viralGuidelinesStats.totalCount} video workspace untuk acuan topik &amp; penulisan skrip
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setActiveScreen('video_review')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/40 bg-blue-600/15 px-3.5 py-2 text-xs font-medium text-blue-200 hover:bg-blue-600/25 transition-colors whitespace-nowrap shrink-0"
              >
                <span>Upload &amp; Bedah Video</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={openViralGuidelinesScreen}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-600/15 px-3.5 py-2 text-xs font-medium text-emerald-200 hover:bg-emerald-600/25 transition-colors whitespace-nowrap shrink-0"
              >
                <span>Kriteria Topik &amp; Guidelines Skrip</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={openFlopAuditScreen}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-600/15 px-3.5 py-2 text-xs font-medium text-rose-200 hover:bg-rose-600/25 transition-colors whitespace-nowrap shrink-0"
              >
                <span>Audit Kenapa FLOP &amp; Daftar NO-NO</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3.5 space-y-1">
              <p className="text-xs text-slate-400">Benchmark Pemenang</p>
              <p className="font-mono text-lg font-semibold text-emerald-400 tabular-nums">
                {viralGuidelinesStats.winnerRatePct}%{' '}
                <span className="text-xs font-normal text-slate-500">
                  hit rate ({viralGuidelinesStats.winnerCount} video ≥500 rb)
                </span>
              </p>
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                Durasi ideal {viralGuidelinesStats.recommendedDurationRange.min}–
                {viralGuidelinesStats.recommendedDurationRange.max}d ·{' '}
                {viralGuidelinesStats.avgWordsWinner > 0
                  ? `${viralGuidelinesStats.avgWordsWinner} kata`
                  : `${viralGuidelinesStats.dissectedCount} dibedah`}
              </p>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3.5 space-y-1">
              <p className="text-xs text-slate-400">Topik Hit Rate Tertinggi</p>
              <p className="text-sm font-semibold text-slate-100 truncate">
                {viralGuidelinesStats.topicLeaderboard[0]?.topic || 'Belum ada data topik'}
              </p>
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                {viralGuidelinesStats.topicLeaderboard[0]
                  ? `${viralGuidelinesStats.topicLeaderboard[0].winnerRatePct}% menang · avg ${formatCompactNumber(
                      viralGuidelinesStats.topicLeaderboard[0].avgViews
                    )} views`
                  : 'Tambahkan video untuk melihat topik terbaik'}
              </p>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3.5 space-y-1">
              <p className="text-xs text-slate-400">Rasio FLOP &amp; Hook Rawan</p>
              <p className="font-mono text-lg font-semibold text-rose-400 tabular-nums">
                {flopDiagnostics.flopRatePct}%{' '}
                <span className="text-xs font-normal text-slate-500">
                  ({flopDiagnostics.flopCount}/{flopDiagnostics.totalCount})
                </span>
              </p>
              <p className="text-xs text-slate-500 truncate">
                {flopDiagnostics.weakestHooks[0]
                  ? `Hook rawan: ${flopDiagnostics.weakestHooks[0].type} (${flopDiagnostics.weakestHooks[0].flopSharePct}% FLOP)`
                  : 'Semua hook aman di atas 100 rb views'}
              </p>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3.5 space-y-1">
              <p className="text-xs text-slate-400">Topik Paling Rawan NO-NO</p>
              {topRiskTopics.length === 0 ? (
                <p className="text-xs text-slate-500 pt-1">
                  Belum ada topik dengan video di bawah 100 rb views.
                </p>
              ) : (
                <div className="space-y-0.5 pt-0.5">
                  {topRiskTopics.map((t) => (
                    <p
                      key={t.topic}
                      className="text-xs text-slate-200 flex items-center justify-between gap-2"
                    >
                      <span className="truncate">{t.topic}</span>
                      <span className="font-mono text-rose-400 tabular-nums shrink-0">
                        {t.flopRatePct}% ({t.flopCount}/{t.total})
                      </span>
                    </p>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Active Jobs Live Polling via JobManager */}
      {runningJobs.length > 0 && (
        <section className="space-y-3" aria-label="Job aktif">
          {runningJobs.map((job) => (
            <JobManager
              key={job.job_id}
              job={job}
              onJobUpdate={handleJobUpdate}
              onJobComplete={(completedJob, res) =>
                void handleJobComplete(completedJob, res)
              }
              onJobError={handleJobError}
            />
          ))}
        </section>
      )}

      {/* Row 3: Recent Jobs */}
      <section className="rounded-lg border border-slate-800 bg-[#111827]">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-100">Job Terbaru</h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Riwayat eksekusi pipeline backend terbaru
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveScreen('dataset')}
            className="text-xs font-medium text-blue-400 hover:text-blue-300 whitespace-nowrap shrink-0"
          >
            Lihat dataset →
          </button>
        </div>

        {recentJobs.length === 0 ? (
          <div className="px-5 py-10 text-center text-sm text-slate-400">
            Belum ada job yang dijalankan.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-800 text-xs font-medium text-slate-400">
                  <th className="px-5 py-2.5">Tahap</th>
                  <th className="px-5 py-2.5">Target</th>
                  <th className="px-5 py-2.5">Status</th>
                  <th className="px-5 py-2.5 text-right">Progres</th>
                  <th className="px-5 py-2.5 text-right">Waktu</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {recentJobs.slice(0, 6).map((job) => {
                  const meta = JOB_STATUS_META[job.status];
                  const StatusIcon = meta.Icon;
                  return (
                    <tr key={job.job_id} className="hover:bg-slate-800/35 transition-colors">
                      <td className="px-5 py-2.5 font-medium text-slate-200 whitespace-nowrap">
                        {JOB_TYPE_NAMES[job.type] || job.type}
                      </td>
                      <td className="px-5 py-2.5 text-slate-300">
                        {job.channel_name || job.niche || 'Global'}
                      </td>
                      <td className="px-5 py-2.5 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${meta.colorClass}`}>
                          <StatusIcon
                            className={`h-3.5 w-3.5 ${job.status === 'running' ? 'animate-spin' : ''}`}
                          />
                          <span>{meta.label}</span>
                        </span>
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono text-xs tabular-nums text-slate-300">
                        {job.progress}%
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono text-xs tabular-nums text-slate-400 whitespace-nowrap">
                        {formatDateTime(job.updated_at)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
