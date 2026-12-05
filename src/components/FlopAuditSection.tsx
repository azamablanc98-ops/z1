import { useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowUpRight,
  Ban,
  CheckCircle2,
  Loader2,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import {
  computeLocalFlopDiagnostics,
  generateFlopAuditWithGemini,
  getCachedFlopAudit,
} from '../api';
import { useApp } from '../context/AppContext';
import { BibleScope, FlopAuditReport, VideoSummary } from '../types';
import { formatCompactNumber, formatDateTime, formatVideoLabel } from '../utils/format';

interface FlopAuditSectionProps {
  scope: BibleScope;
  targetId?: string;
  scopeLabel: string;
  scopedVideos: VideoSummary[];
}

const SEVERITY_STYLES: Record<'kritis' | 'tinggi' | 'sedang', string> = {
  kritis: 'text-rose-400',
  tinggi: 'text-amber-400',
  sedang: 'text-slate-300',
};

export function FlopAuditSection({
  scope,
  targetId,
  scopeLabel,
  scopedVideos,
}: FlopAuditSectionProps) {
  const { videoDetailsMap, openVideoDetail, setActiveScreen, pushToast } = useApp();

  const [report, setReport] = useState<FlopAuditReport | null>(() =>
    getCachedFlopAudit(scope, targetId)
  );
  const [generating, setGenerating] = useState(false);

  // Sync cached report whenever scope or targetId switches
  useEffect(() => {
    setReport(getCachedFlopAudit(scope, targetId));
  }, [scope, targetId]);

  const diagnostics = useMemo(
    () => computeLocalFlopDiagnostics(scopedVideos, videoDetailsMap),
    [scopedVideos, videoDetailsMap]
  );

  const highRiskTopics = useMemo(
    () => diagnostics.topicRisks.filter((t) => t.flopCount > 0),
    [diagnostics.topicRisks]
  );

  const handleRunFlopAudit = async () => {
    if (scopedVideos.length === 0 || generating) return;
    setGenerating(true);
    try {
      const next = await generateFlopAuditWithGemini({
        scope,
        targetId,
        scopeLabel,
        videos: scopedVideos,
        videoDetailsMap,
      });
      setReport(next);
      pushToast({
        type: 'success',
        title: 'Audit Kenapa FLOP & Daftar NO-NO selesai',
        message: `Cakupan ${scopeLabel} berhasil dianalisa.`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menjalankan Audit FLOP',
        message: err instanceof Error ? err.message : 'Terjadi kesalahan Gemini.',
      });
    } finally {
      setGenerating(false);
    }
  };

  if (scopedVideos.length === 0) {
    return (
      <section className="rounded-xl border border-dashed border-slate-800 bg-[#111622] p-10 text-center space-y-3">
        <ShieldAlert className="mx-auto h-9 w-9 text-slate-500" />
        <h2 className="text-sm font-semibold text-slate-100">
          Belum ada data video pada cakupan &ldquo;{scopeLabel}&rdquo;
        </h2>
        <p className="text-xs text-slate-400 max-w-md mx-auto">
          Scrape Shorts dari channel terlebih dahulu agar sistem dapat menghitung rasio FLOP per topik dan membongkar penyebab video gagal tembus 100 ribu views.
        </p>
        <div>
          <button
            type="button"
            onClick={() => setActiveScreen('channels')}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 transition-colors"
          >
            Kelola Channel & Scrape
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Banner + Run Audit Action */}
      <section className="rounded-xl border border-slate-800 bg-[#111622] p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <AlertOctagon className="h-4 w-4 text-rose-400 shrink-0" />
              Kenapa FLOP &amp; Daftar NO-NO ({scopeLabel})
            </h2>
            <p className="text-xs text-slate-400 max-w-3xl leading-relaxed">
              Membandingkan langsung video FLOP (&lt;100 rb views) dengan video Viral/Semi-Viral untuk menemukan pola hook yang bikin penonton langsung swipe, durasi yang memicu drop-off, serta topik &amp; sudut pandang NO-NO yang harus dihindari.
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              disabled={generating || scopedVideos.length === 0}
              onClick={() => void handleRunFlopAudit()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-rose-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-rose-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
            >
              {generating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span>
                {generating
                  ? 'Menganalisa Penyebab FLOP...'
                  : report
                  ? 'Perbarui Audit FLOP & NO-NO'
                  : 'Analisa Kenapa FLOP & Daftar NO-NO'}
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* Row 1: Real Data Evidence Strip */}
      <section
        aria-label="Bukti statistik FLOP vs Pemenang"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
      >
        <div className="rounded-lg border border-slate-800 bg-[#111622] p-4">
          <p className="text-xs font-medium text-slate-400">Rasio FLOP (&lt;100 rb)</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-rose-400 tabular-nums">
            {diagnostics.flopRatePct}%
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {diagnostics.flopCount} FLOP · {diagnostics.okCount} OK · {diagnostics.winnerCount} Viral/Semi
          </p>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#111622] p-4">
          <p className="text-xs font-medium text-slate-400">Durasi Rata-Rata (FLOP vs Viral)</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-slate-100 tabular-nums">
            {diagnostics.avgDurationFlop > 0 ? `${diagnostics.avgDurationFlop}s` : '—'}{' '}
            <span className="text-sm font-normal text-slate-500">vs</span>{' '}
            <span className="text-emerald-400">
              {diagnostics.avgDurationWinner > 0 ? `${diagnostics.avgDurationWinner}s` : '—'}
            </span>
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {diagnostics.avgWordsFlop > 0 || diagnostics.avgWordsWinner > 0
              ? `Rata-rata ${diagnostics.avgWordsFlop || 0}w vs ${diagnostics.avgWordsWinner || 0}w`
              : 'Selisih pacing durasi video'}
          </p>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#111622] p-4">
          <p className="text-xs font-medium text-slate-400">Open Loop &amp; Posisi Reveal</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-slate-100 tabular-nums">
            {diagnostics.avgOpenLoopsFlop}{' '}
            <span className="text-sm font-normal text-slate-500">vs</span>{' '}
            <span className="text-emerald-400">{diagnostics.avgOpenLoopsWinner}</span>
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {diagnostics.avgRevealPctFlop > 0 || diagnostics.avgRevealPctWinner > 0
              ? `Reveal ${diagnostics.avgRevealPctFlop}% vs ${diagnostics.avgRevealPctWinner}%`
              : 'Bedah lebih banyak video untuk skor struktur'}
          </p>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#111622] p-4">
          <p className="text-xs font-medium text-slate-400">Topik Paling Rawan FLOP</p>
          <p className="mt-1.5 text-sm font-semibold text-rose-300 truncate">
            {highRiskTopics[0]?.topic || 'Belum ada video FLOP'}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {highRiskTopics[0]
              ? `${highRiskTopics[0].flopRatePct}% FLOP · ${highRiskTopics[0].flopCount}/${highRiskTopics[0].total} video`
              : 'Semua topik di atas 100 rb views'}
          </p>
        </div>
      </section>

      {/* Row 2: Topic Risk Table + Weakest Hooks Comparison */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Per-Topic FLOP Risk Breakdown */}
        <section className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#111622] overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Peta Risiko Topik (Data Nyata Workspace)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Diurutkan dari rasio FLOP tertinggi (&lt;100 rb views) ke terendah
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
              {diagnostics.topicRisks.length} topik
            </span>
          </div>

          <div className="overflow-x-auto flex-1">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0E131D] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Topik</th>
                  <th className="px-3 py-2.5 font-medium text-right">Video</th>
                  <th className="px-3 py-2.5 font-medium text-right">FLOP</th>
                  <th className="px-3 py-2.5 font-medium text-right">Viral/Semi</th>
                  <th className="px-3 py-2.5 font-medium text-right">Avg Views</th>
                  <th className="px-5 py-2.5 font-medium text-right">Rasio FLOP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {diagnostics.topicRisks.slice(0, 10).map((row) => {
                  const riskColor =
                    row.flopRatePct >= 60
                      ? 'text-rose-400 font-semibold'
                      : row.flopRatePct >= 35
                      ? 'text-amber-400 font-medium'
                      : 'text-emerald-400';
                  return (
                    <tr key={row.topic} className="hover:bg-slate-800/30">
                      <td className="px-5 py-2.5 text-slate-200 font-medium">
                        {row.topic}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300">
                        {row.total}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-rose-300">
                        {row.flopCount}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-300">
                        {row.winnerCount}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300">
                        {formatCompactNumber(row.avgViews)}
                      </td>
                      <td className={`px-5 py-2.5 text-right font-mono tabular-nums ${riskColor}`}>
                        {row.flopRatePct}%
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Hook Archetypes Most Associated with FLOP */}
        <section className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#111622] overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-slate-800">
            <h3 className="text-sm font-semibold text-slate-100">
              Pola Hook yang Sering Berujung FLOP
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Perbandingan frekuensi tipe hook pada video FLOP vs Viral/Semi-Viral
            </p>
          </div>

          <div className="p-4 space-y-2.5 flex-1">
            {diagnostics.weakestHooks.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-800 bg-[#0B0F17] p-6 text-center text-xs text-slate-400">
                Belum ada video berlabel FLOP di cakupan ini untuk membandingkan pola hook.
              </div>
            ) : (
              diagnostics.weakestHooks.map((h) => (
                <div
                  key={h.type}
                  className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-slate-100">{h.type}</span>
                    <span className="font-mono tabular-nums text-rose-400 font-semibold">
                      {h.flopSharePct}% jadi FLOP
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className="h-full bg-rose-500"
                      style={{ width: `${Math.min(100, h.flopSharePct)}%` }}
                    />
                  </div>
                  <p className="text-[11px] font-mono tabular-nums text-slate-500">
                    {h.flopCount} video FLOP · {h.winnerCount} video Viral/Semi-Viral
                  </p>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Row 2B: Payoff Failures, 'Jadi...' Recap Detection & Real FLOP Hook/Payoff Excerpts */}
      {(diagnostics.weakestPayoffs.length > 0 ||
        diagnostics.flopHookPayoffExamples.length > 0 ||
        diagnostics.recapEndingStats.flopWithTranscriptCount > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left: Weakest Payoffs & Recap Ending Comparison */}
          <section className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#111622] overflow-hidden flex flex-col">
            <div className="px-5 py-3.5 border-b border-slate-800">
              <h3 className="text-sm font-semibold text-slate-100">
                Audit Payoff &amp; Penutup Recap (&ldquo;Jadi...&rdquo;)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Penutup yang sekadar mengulang info skrip memutus replay &amp; komentar
              </p>
            </div>

            <div className="p-4 space-y-3 flex-1">
              {(diagnostics.recapEndingStats.flopWithTranscriptCount > 0 ||
                diagnostics.recapEndingStats.winnerWithTranscriptCount > 0) && (
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-lg border border-rose-500/30 bg-rose-950/15 p-3">
                    <p className="text-[11px] text-rose-300 font-medium">
                      FLOP pakai Recap &ldquo;Jadi...&rdquo;
                    </p>
                    <p className="mt-1 font-mono text-lg font-semibold text-rose-400 tabular-nums">
                      {diagnostics.recapEndingStats.flopRecapPct}%
                    </p>
                    <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                      {diagnostics.recapEndingStats.flopRecapCount}/
                      {diagnostics.recapEndingStats.flopWithTranscriptCount} bertranskrip
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3">
                    <p className="text-[11px] text-slate-400 font-medium">
                      Viral pakai Recap &ldquo;Jadi...&rdquo;
                    </p>
                    <p className="mt-1 font-mono text-lg font-semibold text-emerald-400 tabular-nums">
                      {diagnostics.recapEndingStats.winnerRecapPct}%
                    </p>
                    <p className="text-[11px] font-mono text-slate-500 tabular-nums">
                      {diagnostics.recapEndingStats.winnerRecapCount}/
                      {diagnostics.recapEndingStats.winnerWithTranscriptCount} bertranskrip
                    </p>
                  </div>
                </div>
              )}

              {diagnostics.weakestPayoffs.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-800 bg-[#0B0F17] p-5 text-center text-xs text-slate-400">
                  Belum ada data transkrip/bedah Payoff yang cukup untuk membandingkan pola penutup.
                </div>
              ) : (
                diagnostics.weakestPayoffs.map((p) => (
                  <div
                    key={p.type}
                    className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-slate-100">{p.type}</span>
                      <span className="font-mono tabular-nums text-rose-400 font-semibold shrink-0">
                        {p.flopSharePct}% jadi FLOP
                      </span>
                    </div>
                    <p className="text-[11px] font-mono tabular-nums text-slate-500">
                      {p.flopCount} FLOP · {p.winnerCount} Viral/Semi-Viral
                    </p>
                    {p.examplePayoff && (
                      <p className="text-[11px] text-slate-400 italic line-clamp-2">
                        &ldquo;{p.examplePayoff}&rdquo;
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Right: Real FLOP Hook & Payoff Excerpts */}
          <section className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#111622] overflow-hidden flex flex-col">
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Kutipan Hook &amp; Payoff Nyata pada Video FLOP
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Contoh pembuka dan penutup video performa terendah untuk evaluasi langsung
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {diagnostics.flopHookPayoffExamples.length} sampel
              </span>
            </div>

            <div className="divide-y divide-slate-800/80 flex-1">
              {diagnostics.flopHookPayoffExamples.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-400">
                  Bedah atau ambil transkrip video FLOP agar kutipan Hook dan Payoff muncul di sini.
                </div>
              ) : (
                diagnostics.flopHookPayoffExamples.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => openVideoDetail(item.id)}
                    className="w-full text-left p-4 hover:bg-slate-800/30 transition-colors space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-100 truncate">
                        {item.title}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-rose-400 shrink-0">
                        {formatCompactNumber(item.views)} views
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                      <div className="rounded border border-slate-800 bg-[#0B0F17] p-2.5 space-y-1">
                        <p className="font-mono text-slate-400">
                          Hook: <strong className="text-slate-200">{item.hookType}</strong>
                        </p>
                        <p className="text-slate-300 leading-relaxed line-clamp-2">
                          {item.hookText || 'Transkrip hook belum tersedia'}
                        </p>
                      </div>
                      <div
                        className={`rounded border p-2.5 space-y-1 ${
                          item.hasRecapEnding
                            ? 'border-rose-500/35 bg-rose-950/15'
                            : 'border-slate-800 bg-[#0B0F17]'
                        }`}
                      >
                        <p className="font-mono text-slate-400">
                          Payoff:{' '}
                          <strong
                            className={item.hasRecapEnding ? 'text-rose-300' : 'text-slate-200'}
                          >
                            {item.payoffType}
                          </strong>
                        </p>
                        <p className="text-slate-300 leading-relaxed line-clamp-2">
                          {item.payoffText || 'Transkrip payoff belum tersedia'}
                        </p>
                      </div>
                    </div>
                  </button>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {/* Row 3: Deep AI Audit (Kenapa FLOP + Apa yang NO-NO + Topik NO-NO + Checklist) */}
      {generating ? (
        <section className="rounded-xl border border-slate-800 bg-[#111622] p-10 flex flex-col items-center justify-center gap-3 text-center">
          <Loader2 className="h-6 w-6 animate-spin text-rose-400" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-100">
              Gemini sedang membedah penyebab FLOP &amp; menyusun daftar NO-NO...
            </p>
            <p className="text-xs text-slate-400">
              Membandingkan judul, durasi, transkrip, dan struktur hook video FLOP vs pemenang untuk {scopeLabel}.
            </p>
          </div>
        </section>
      ) : report ? (
        <div className="space-y-6">
          {/* Diagnosis Summary */}
          <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-100">
                Ringkasan Diagnosa Utama Kenapa FLOP
              </h3>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {report.analyzed_flop_count} sampel bawah vs {report.analyzed_viral_count} pembanding atas ·{' '}
                {formatDateTime(report.generated_at)}
              </span>
            </div>
            <p className="text-sm text-slate-200 leading-relaxed">
              {report.diagnosis_summary}
            </p>
          </section>

          {/* Why Flop Reasons */}
          {report.why_flop_reasons.length > 0 && (
            <section className="rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
                  Kenapa Video di Cakupan Ini Bisa FLOP
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Akar masalah yang memicu penonton langsung swipe di detik awal atau gagal mengunci retensi sampai payoff
                </p>
              </div>
              <div className="divide-y divide-slate-800/80">
                {report.why_flop_reasons.map((reason, idx) => (
                  <div key={idx} className="p-5 space-y-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h4 className="text-sm font-semibold text-slate-100">
                        <span className="font-mono text-slate-500 mr-2 tabular-nums">
                          {String(idx + 1).padStart(2, '0')}.
                        </span>
                        {reason.title}
                      </h4>
                      <span
                        className={`text-xs font-mono uppercase tracking-wider font-semibold ${
                          SEVERITY_STYLES[reason.severity] || 'text-slate-400'
                        }`}
                      >
                        Dampak {reason.severity}
                      </span>
                    </div>
                    <p className="text-xs font-mono text-slate-400">
                      Bukti data: {reason.evidence}
                    </p>
                    <p className="text-sm text-slate-300 leading-relaxed">
                      {reason.explanation}
                    </p>
                    <div className="rounded-lg border border-slate-800 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-emerald-300">
                      <span className="font-semibold text-emerald-400">Perbaikan langsung: </span>
                      {reason.fix}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* 2-Column NO-NO Rules & NO-NO Topics */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
            {/* Left: Execution / Format / Hook NO-NOs */}
            <section className="rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <Ban className="h-4 w-4 text-rose-400 shrink-0" />
                  Apa yang HARUS NO-NO (Larangan Eksekusi &amp; Hook)
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Kebiasaan skrip, judul, dan pacing yang wajib dicoret sebelum produksi
                </p>
              </div>
              <div className="divide-y divide-slate-800/80">
                {report.no_no_rules.map((item, idx) => (
                  <div key={idx} className="p-4 space-y-2.5">
                    <p className="text-sm font-semibold text-rose-300">
                      NO-NO #{idx + 1}: {item.dont}
                    </p>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      {item.why_fails}
                    </p>
                    {item.example_bad_title && (
                      <p className="text-xs font-mono text-slate-500">
                        Contoh lemah: &ldquo;{item.example_bad_title}&rdquo;
                      </p>
                    )}
                    <div className="rounded-lg border border-slate-800 bg-[#0B0F17] px-3 py-2 text-xs text-emerald-300">
                      <span className="font-semibold text-emerald-400">Ganti dengan: </span>
                      {item.do_instead}
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Right: Topics & Angles NO-NO + Safe Viral Pivots */}
            <section className="rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-rose-400 shrink-0" />
                  Topik &amp; Sudut Pandang yang NO-NO
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Topik berisiko tinggi FLOP dan cara membelokkan sudut pandangnya agar aman
                </p>
              </div>
              <div className="divide-y divide-slate-800/80">
                {report.no_no_topics.map((topicItem, idx) => (
                  <div key={idx} className="p-4 space-y-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="text-sm font-semibold text-rose-300">
                        {topicItem.topic_angle}
                      </p>
                      <span className="text-[11px] font-mono text-slate-400">
                        {topicItem.flop_signal}
                      </span>
                    </div>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      {topicItem.why_viewers_skip}
                    </p>
                    <div className="rounded-lg border border-slate-800 bg-[#0B0F17] px-3 py-2 text-xs text-emerald-300">
                      <span className="font-semibold text-emerald-400">Pivot aman: </span>
                      {topicItem.safe_viral_pivot}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Pre-Publish Anti-FLOP Checklist */}
          {report.anti_flop_checklist.length > 0 && (
            <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-3">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                Checklist Wajib Agar Tidak FLOP (Sebelum Rekam &amp; Upload)
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {report.anti_flop_checklist.map((step, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border border-slate-800 bg-[#0B0F17] px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-slate-200"
                  >
                    <span className="font-mono text-emerald-400 font-semibold shrink-0 tabular-nums">
                      {String(idx + 1).padStart(2, '0')}.
                    </span>
                    <span className="leading-relaxed">{step}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      ) : (
        <section className="rounded-xl border border-dashed border-slate-800 bg-[#111622] p-8 text-center space-y-3">
          <AlertOctagon className="mx-auto h-9 w-9 text-rose-400/80" />
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-100">
              Audit AI &ldquo;Kenapa FLOP &amp; Daftar NO-NO&rdquo; untuk {scopeLabel} belum dijalankan
            </h3>
            <p className="text-xs text-slate-400 max-w-lg mx-auto leading-relaxed">
              Statistik risiko topik dan hook di atas sudah dihitung otomatis dari data Anda. Klik tombol di bawah agar Gemini membedah alasan spesifik kenapa video FLOP, apa saja hal NO-NO, dan topik apa yang perlu dipivot.
            </p>
          </div>
          <div>
            <button
              type="button"
              onClick={() => void handleRunFlopAudit()}
              className="inline-flex items-center gap-2 rounded-lg bg-rose-600 px-4 py-2.5 text-xs font-medium text-white hover:bg-rose-500 transition-colors"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Analisa Kenapa FLOP &amp; Daftar NO-NO</span>
            </button>
          </div>
        </section>
      )}

      {/* Row 4: Worst Real FLOP Videos to Inspect */}
      {diagnostics.worstFlopVideos.length > 0 && (
        <section className="rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                {diagnostics.flopCount > 0
                  ? 'Contoh Video FLOP Nyata di Cakupan Ini'
                  : 'Video Performa Terendah untuk Evaluasi'}
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Klik judul untuk membuka detail transkrip dan hasil bedah strukturnya
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              Menampilkan {diagnostics.worstFlopVideos.length} video
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0E131D] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Judul &amp; Topik</th>
                  <th className="px-3 py-2.5 font-medium">Label</th>
                  <th className="px-3 py-2.5 font-medium text-right">Views</th>
                  <th className="px-3 py-2.5 font-medium text-right">Durasi</th>
                  <th className="px-5 py-2.5 font-medium text-right">Status Bedah</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {diagnostics.worstFlopVideos.map((v) => (
                  <tr
                    key={v.id}
                    onClick={() => openVideoDetail(v.id)}
                    className="hover:bg-slate-800/40 cursor-pointer transition-colors"
                  >
                    <td className="px-5 py-2.5 max-w-md">
                      <div className="flex items-center gap-1.5 text-slate-100 font-medium hover:text-blue-300">
                        <span className="truncate">{v.title}</span>
                        <ArrowUpRight className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {v.topic} · Skor {v.rel_score.toFixed(2)}x
                      </p>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap font-mono text-rose-400">
                      {formatVideoLabel(v.label)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-200">
                      {formatCompactNumber(v.views)}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-400">
                      {v.duration > 0 ? `${v.duration}s` : '—'}
                    </td>
                    <td className="px-5 py-2.5 text-right font-mono text-slate-400 whitespace-nowrap">
                      {v.hasDissection
                        ? 'Sudah dibedah'
                        : v.hasTranscript
                        ? 'Ada transkrip'
                        : 'Metadata saja'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
