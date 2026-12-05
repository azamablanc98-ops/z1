import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Award,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  Flame,
  Loader2,
  PenTool,
  Sparkles,
  Target,
} from 'lucide-react';
import {
  computeLocalViralGuidelinesStats,
  generateViralGuidelinesWithGemini,
  getCachedViralGuidelines,
} from '../api';
import { useApp } from '../context/AppContext';
import { BibleScope, VideoSummary, ViralGuidelinesReport } from '../types';
import { formatCompactNumber, formatDateTime, formatVideoLabel } from '../utils/format';

interface ViralGuidelinesSectionProps {
  scope: BibleScope;
  targetId?: string;
  scopeLabel: string;
  scopedVideos: VideoSummary[];
}

const PRIORITY_STYLES: Record<'wajib' | 'tinggi' | 'pendukung', string> = {
  wajib: 'text-emerald-400',
  tinggi: 'text-blue-400',
  pendukung: 'text-slate-300',
};

function buildMarkdownExport(report: ViralGuidelinesReport): string {
  const lines: string[] = [
    `# Kriteria Topik Viral & Guidelines Penulisan Script — ${report.scope_label}`,
    `Disusun dari ${report.analyzed_total_count} video (${report.analyzed_winner_count} pemenang Viral/Semi-Viral)`,
    '',
    `## Ringkasan Pola Pemenang`,
    report.executive_summary,
    '',
    `## 1. Kriteria Topik yang Viral`,
    ...report.viral_topic_criteria.flatMap((c, i) => [
      `### ${i + 1}. ${c.criterion_name} (${c.priority.toUpperCase()})`,
      `- Syarat Utama: ${c.requirement}`,
      `- Bukti Data: ${c.data_evidence}`,
      ...(c.proven_angles.length > 0
        ? [`- Sudut Pandang Terbukti: ${c.proven_angles.join(' | ')}`]
        : []),
      '',
    ]),
    `## 2. Rubrik Filter Ide Topik`,
    ...report.topic_scoring_rubric.map(
      (r, i) =>
        `${i + 1}. **${r.question}**\n   - Lolos: ${r.pass_condition}\n   - Gagal: ${r.fail_signal}`
    ),
    '',
    `## 3. Guidelines Penulisan Script (Struktur Beat)`,
    ...report.script_structure_blueprint.flatMap((b) => [
      `### ${b.beat} (${b.time_range_sec} · ${b.pct_range} · ${b.word_target})`,
      `- Tujuan Retensi: ${b.retention_goal}`,
      `- Instruksi Penulisan: ${b.writing_instruction}`,
      ...(b.trigger_phrases.length > 0
        ? [`- Frasa Pemicu: ${b.trigger_phrases.join(', ')}`]
        : []),
      '',
    ]),
    `## 4. Template Hook 0–3 Detik`,
    ...report.hook_formulas.map(
      (h, i) =>
        `${i + 1}. **${h.formula_name}**: \`${h.template}\`\n   - Cocok untuk: ${h.best_for}\n   - Contoh data: ${h.example_from_data}`
    ),
    '',
    `## 5. Aturan Pacing & Gaya Bahasa`,
    ...report.pacing_and_style_rules.map((r) => `- ${r}`),
    '',
    `## 6. Checklist Final Sebelum Rekam`,
    ...report.script_review_checklist.map((c) => `- [ ] ${c}`),
  ];
  return lines.join('\n');
}

export function ViralGuidelinesSection({
  scope,
  targetId,
  scopeLabel,
  scopedVideos,
}: ViralGuidelinesSectionProps) {
  const { videoDetailsMap, openVideoDetail, setActiveScreen, pushToast } = useApp();

  const [report, setReport] = useState<ViralGuidelinesReport | null>(() =>
    getCachedViralGuidelines(scope, targetId)
  );
  const [generating, setGenerating] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    setReport(getCachedViralGuidelines(scope, targetId));
  }, [scope, targetId]);

  const stats = useMemo(
    () => computeLocalViralGuidelinesStats(scopedVideos, videoDetailsMap),
    [scopedVideos, videoDetailsMap]
  );

  const handleGenerate = async () => {
    if (scopedVideos.length === 0 || generating) return;
    setGenerating(true);
    try {
      const next = await generateViralGuidelinesWithGemini({
        scope,
        targetId,
        scopeLabel,
        videos: scopedVideos,
        videoDetailsMap,
      });
      setReport(next);
      pushToast({
        type: 'success',
        title: 'Kriteria topik & guidelines skrip selesai disusun',
        message: `Merangkum ${scopedVideos.length} video pada cakupan ${scopeLabel}.`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menyusun kriteria & guidelines',
        message: err instanceof Error ? err.message : 'Terjadi kesalahan Gemini.',
      });
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      pushToast({
        type: 'error',
        title: 'Gagal menyalin teks',
        message: 'Izin clipboard ditolak browser.',
      });
    }
  };

  if (scopedVideos.length === 0) {
    return (
      <section className="rounded-xl border border-dashed border-slate-800 bg-[#111622] p-10 text-center space-y-3">
        <Target className="mx-auto h-9 w-9 text-slate-500" />
        <h2 className="text-sm font-semibold text-slate-100">
          Belum ada data video pada cakupan &ldquo;{scopeLabel}&rdquo;
        </h2>
        <p className="text-xs text-slate-400 max-w-md mx-auto">
          Scrape Shorts terlebih dahulu agar sistem dapat merumuskan kriteria topik viral dan SOP penulisan skrip dari seluruh data Anda.
        </p>
        <div>
          <button
            type="button"
            onClick={() => setActiveScreen('channels')}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 transition-colors"
          >
            Kelola Channel &amp; Scrape
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <section className="rounded-xl border border-slate-800 bg-[#111622] p-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Target className="h-4 w-4 text-emerald-400 shrink-0" />
              Kriteria Topik Viral &amp; Guidelines Penulisan Script ({scopeLabel})
            </h2>
            <p className="text-xs text-slate-400 max-w-3xl leading-relaxed">
              Merangkum seluruh {stats.totalCount} video ({stats.viralCount} Viral, {stats.semiViralCount} Semi-Viral, {stats.transcribedCount} bertranskrip, {stats.dissectedCount} terbedah) menjadi syarat pemilihan topik dan SOP penulisan skrip siap pakai.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {report && (
              <button
                type="button"
                onClick={() => handleCopy('export_md', buildMarkdownExport(report))}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                {copiedKey === 'export_md' ? (
                  <Check className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                <span>
                  {copiedKey === 'export_md' ? 'Markdown Tersalin' : 'Salin Guidelines'}
                </span>
              </button>
            )}
            <button
              type="button"
              disabled={generating || scopedVideos.length === 0}
              onClick={() => void handleGenerate()}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
            >
              {generating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span>
                {generating
                  ? 'Menyusun Kriteria & Guidelines...'
                  : report
                  ? 'Perbarui Kriteria & Guidelines'
                  : 'Susun Kriteria & Guidelines Skrip'}
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* Row 1: Real Workspace Benchmark Strip */}
      <section
        aria-label="Benchmark data seluruh dataset"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
      >
        <div className="rounded-lg border border-slate-800 bg-[#111622] p-4">
          <p className="text-xs font-medium text-slate-400">Hit Rate Viral &amp; Semi-Viral</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-emerald-400 tabular-nums">
            {stats.winnerRatePct}%
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {stats.viralCount} Viral (&gt;1 jt) · {stats.semiViralCount} Semi-Viral
          </p>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#111622] p-4">
          <p className="text-xs font-medium text-slate-400">Sweet-Spot Durasi Pemenang</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-slate-100 tabular-nums">
            {stats.recommendedDurationRange.min}–{stats.recommendedDurationRange.max}s
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            Rata-rata pemenang {stats.avgDurationWinner || 0}s · semua {stats.avgDurationAll || 0}s
          </p>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#111622] p-4">
          <p className="text-xs font-medium text-slate-400">Target Kata &amp; Posisi Reveal</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold text-blue-400 tabular-nums">
            {stats.avgWordsWinner > 0 ? `~${stats.avgWordsWinner} kata` : '—'}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {stats.dissectedCount > 0
              ? `Reveal ${stats.avgRevealPctWinner}% · ${stats.avgOpenLoopsWinner} open loop`
              : `${stats.transcribedCount} transkrip · 0 terbedah`}
          </p>
        </div>

        <div className="rounded-lg border border-slate-800 bg-[#111622] p-4">
          <p className="text-xs font-medium text-slate-400">Topik Hit Rate Tertinggi</p>
          <p className="mt-1.5 text-sm font-semibold text-emerald-300 truncate">
            {stats.topicLeaderboard[0]?.topic || 'Umum'}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {stats.topicLeaderboard[0]
              ? `${stats.topicLeaderboard[0].winnerRatePct}% pemenang · avg ${formatCompactNumber(stats.topicLeaderboard[0].avgViews)}`
              : 'Belum ada topik'}
          </p>
        </div>
      </section>

      {/* Row 2: Topic Leaderboard & Dissected Script Benchmarks */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Left: Topic Viral Leaderboard */}
        <section className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#111622] overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Peringkat Topik Berdasarkan Performa Data Nyata
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Diurutkan dari persentase video Viral + Semi-Viral tertinggi dan rata-rata views
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
              {stats.topicLeaderboard.length} topik
            </span>
          </div>

          <div className="overflow-x-auto flex-1">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0E131D] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Topik &amp; Contoh Terbaik</th>
                  <th className="px-3 py-2.5 font-medium text-right">Video</th>
                  <th className="px-3 py-2.5 font-medium text-right">Viral/Semi</th>
                  <th className="px-3 py-2.5 font-medium text-right">Avg Views</th>
                  <th className="px-5 py-2.5 font-medium text-right">Hit Rate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {stats.topicLeaderboard.slice(0, 10).map((row) => (
                  <tr key={row.topic} className="hover:bg-slate-800/30 align-top">
                    <td className="px-5 py-2.5 max-w-xs">
                      <p className="text-slate-100 font-medium">{row.topic}</p>
                      <p className="text-[11px] text-slate-500 truncate mt-0.5">
                        Terbaik ({formatCompactNumber(row.bestViews)}): {row.bestTitle}
                      </p>
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-300">
                      {row.total}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-emerald-300">
                      {row.winnerCount}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-200">
                      {formatCompactNumber(row.avgViews)}
                    </td>
                    <td
                      className={`px-5 py-2.5 text-right font-mono tabular-nums font-semibold ${
                        row.winnerRatePct >= 40
                          ? 'text-emerald-400'
                          : row.winnerRatePct > 0
                          ? 'text-blue-400'
                          : 'text-slate-400'
                      }`}
                    >
                      {row.winnerRatePct}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Right: Hook Effectiveness + Beat Budget Summary */}
        <section className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4 flex flex-col">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Pola Hook &amp; Struktur Pemenang
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Dihitung dari {stats.totalCount} judul &amp; {stats.dissectedCount} hasil bedah skrip
            </p>
          </div>

          <div className="space-y-2">
            {stats.hookLeaderboard.slice(0, 4).map((h) => (
              <div
                key={h.type}
                className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-100 truncate">{h.type}</span>
                  <span className="font-mono tabular-nums text-emerald-400 font-semibold shrink-0">
                    {h.winnerRatePct}% hit · {formatCompactNumber(h.avgViews)}
                  </span>
                </div>
                <p className="text-[11px] font-mono tabular-nums text-slate-500">
                  {h.winnerCount} Viral/Semi · {h.flopCount} FLOP · {h.total} total video
                </p>
                {h.exampleHook && (
                  <p className="text-[11px] text-slate-400 italic line-clamp-2">
                    &ldquo;{h.exampleHook}&rdquo;
                  </p>
                )}
              </div>
            ))}
          </div>

          {stats.payoffLeaderboard.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-slate-800/80">
              <p className="text-xs font-semibold text-slate-200">
                Efektivitas Pola Payoff (Penutup)
              </p>
              {stats.payoffLeaderboard.slice(0, 3).map((p) => {
                const isRecap = /recap|jadi|kesimpulan/i.test(p.type);
                return (
                  <div
                    key={p.type}
                    className={`rounded-lg border p-2.5 space-y-1 ${
                      isRecap
                        ? 'border-rose-500/30 bg-rose-950/15'
                        : 'border-slate-800 bg-[#0B0F17]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span
                        className={`font-medium truncate ${
                          isRecap ? 'text-rose-300' : 'text-slate-100'
                        }`}
                      >
                        {p.type}
                      </span>
                      <span
                        className={`font-mono tabular-nums font-semibold shrink-0 ${
                          isRecap ? 'text-rose-400' : 'text-blue-400'
                        }`}
                      >
                        {p.winnerRatePct}% hit · {formatCompactNumber(p.avgViews)}
                      </span>
                    </div>
                    {p.examplePayoff && (
                      <p className="text-[11px] text-slate-400 italic line-clamp-1">
                        &ldquo;{p.examplePayoff}&rdquo;
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {stats.dissectedCount > 0 && (
            <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3.5 space-y-2 mt-auto">
              <p className="text-xs font-medium text-slate-300">
                Rata-Rata Kata per Beat (Data Terbedah)
              </p>
              <p className="text-xs font-mono tabular-nums text-slate-200">
                Hook {stats.avgWordsPerSectionWinner.hook || 0}w · Konteks{' '}
                {stats.avgWordsPerSectionWinner.context || 0}w · Cerita{' '}
                {stats.avgWordsPerSectionWinner.story || 0}w · Twist{' '}
                {stats.avgWordsPerSectionWinner.twist || 0}w · Payoff{' '}
                {stats.avgWordsPerSectionWinner.payoff || 0}w
              </p>
              {stats.topTransitionsWinner.length > 0 && (
                <p className="text-[11px] text-slate-400">
                  Transisi tersering:{' '}
                  <span className="text-slate-200">
                    {stats.topTransitionsWinner
                      .slice(0, 4)
                      .map((t) => `"${t.phrase}"`)
                      .join(' · ')}
                  </span>
                </p>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Row 2B: Real Hook & Payoff Pair Examples from Winner Videos */}
      {stats.winnerHookPayoffPairs.length > 0 && (
        <section className="rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Peta Hook &amp; Payoff Pemenang (Contoh Nyata dari Dataset)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Menunjukkan persis seperti apa kalimat Hook (pembuka) dan Payoff (penutup non-recap) dari video berforma tertinggi
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {stats.winnerHookPayoffPairs.length} contoh
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:gap-px bg-slate-800/80">
            {stats.winnerHookPayoffPairs.slice(0, 6).map((pair) => (
              <button
                key={pair.id}
                type="button"
                onClick={() => openVideoDetail(pair.id)}
                className="text-left bg-[#111622] hover:bg-slate-800/40 p-4 space-y-2.5 transition-colors"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-100 truncate">
                    {pair.title}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-emerald-400 shrink-0">
                    {formatCompactNumber(pair.views)} views
                  </span>
                </div>
                <div className="space-y-1.5 text-xs">
                  <div className="rounded border border-slate-800 bg-[#0B0F17] px-3 py-2">
                    <span className="font-mono text-[11px] text-blue-300 block mb-0.5">
                      Hook · {pair.hookType}
                    </span>
                    <p className="text-slate-200 leading-relaxed line-clamp-2">
                      &ldquo;{pair.hookText || '—'}&rdquo;
                    </p>
                  </div>
                  <div className="rounded border border-slate-800 bg-[#0B0F17] px-3 py-2">
                    <span className="font-mono text-[11px] text-emerald-300 block mb-0.5">
                      Payoff · {pair.payoffType}
                      {pair.twistType ? ` (Twist: ${pair.twistType})` : ''}
                    </span>
                    <p className="text-slate-200 leading-relaxed line-clamp-2">
                      &ldquo;{pair.payoffText || '—'}&rdquo;
                    </p>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* Row 3: Deep AI Criteria & Script Writing Guidelines */}
      {generating ? (
        <section className="rounded-xl border border-slate-800 bg-[#111622] p-10 flex flex-col items-center justify-center gap-3 text-center">
          <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-slate-100">
              Menyusun Kriteria Topik Viral &amp; Guidelines Penulisan Skrip...
            </p>
            <p className="text-xs text-slate-400">
              Menganalisa seluruh {stats.totalCount} video, transkrip, rasio views, dan hasil bedah pada cakupan {scopeLabel}.
            </p>
          </div>
        </section>
      ) : report ? (
        <div className="space-y-6">
          {/* Executive Summary */}
          <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                <Award className="h-4 w-4 text-emerald-400 shrink-0" />
                Ringkasan Formula Pemenang ({scopeLabel})
              </h3>
              <span className="text-xs font-mono tabular-nums text-slate-500">
                {report.analyzed_total_count} sampel dianalisa · {report.analyzed_winner_count} pemenang ·{' '}
                {formatDateTime(report.generated_at)}
              </span>
            </div>
            <p className="text-sm text-slate-200 leading-relaxed">
              {report.executive_summary}
            </p>
          </section>

          {/* Part A: Kriteria Topik yang Viral */}
          {report.viral_topic_criteria.length > 0 && (
            <section className="rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <Flame className="h-4 w-4 text-emerald-400 shrink-0" />
                  1. Kriteria Topik yang Terbukti Viral
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Syarat utama yang harus dipenuhi sebuah ide topik sebelum ditulis menjadi naskah Shorts
                </p>
              </div>
              <div className="divide-y divide-slate-800/80">
                {report.viral_topic_criteria.map((item, idx) => (
                  <div key={idx} className="p-5 space-y-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h4 className="text-sm font-semibold text-slate-100">
                        <span className="font-mono text-slate-500 mr-2 tabular-nums">
                          {String(idx + 1).padStart(2, '0')}.
                        </span>
                        {item.criterion_name}
                      </h4>
                      <span
                        className={`text-xs font-mono uppercase tracking-wider font-semibold ${
                          PRIORITY_STYLES[item.priority] || 'text-slate-300'
                        }`}
                      >
                        Prioritas {item.priority}
                      </span>
                    </div>
                    <p className="text-sm text-slate-200 leading-relaxed">
                      {item.requirement}
                    </p>
                    <p className="text-xs font-mono text-slate-400">
                      Bukti data: {item.data_evidence}
                    </p>
                    {item.proven_angles.length > 0 && (
                      <div className="rounded-lg border border-slate-800 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-emerald-300 space-y-1">
                        <p className="font-semibold text-emerald-400">
                          Sudut pandang siap garap:
                        </p>
                        <ul className="list-disc pl-4 space-y-0.5 text-slate-200">
                          {item.proven_angles.map((ang, aIdx) => (
                            <li key={aIdx}>{ang}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Topic Scoring Rubric */}
          {report.topic_scoring_rubric.length > 0 && (
            <section className="rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100">
                  2. Rubrik Filter Ide Topik (Lolos vs Skip Sebelum Riset)
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#0E131D] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="px-5 py-2.5 font-medium">Pertanyaan Uji Topik</th>
                      <th className="px-4 py-2.5 font-medium">Syarat Lolos (Garap)</th>
                      <th className="px-5 py-2.5 font-medium">Sinyal Lemah (Skip / Ubah Angle)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {report.topic_scoring_rubric.map((row, idx) => (
                      <tr key={idx} className="hover:bg-slate-800/30 align-top">
                        <td className="px-5 py-3 text-slate-100 font-medium">
                          {row.question}
                        </td>
                        <td className="px-4 py-3 text-emerald-300">{row.pass_condition}</td>
                        <td className="px-5 py-3 text-rose-300">{row.fail_signal}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Part B: Guidelines Penulisan Script Beat-by-Beat */}
          {report.script_structure_blueprint.length > 0 && (
            <section className="rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800">
                <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                  <PenTool className="h-4 w-4 text-blue-400 shrink-0" />
                  3. Guidelines Penulisan Script (Struktur Beat-by-Beat)
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Urutan resmi penulisan naskah voiceover YouTube Shorts dari detik ke-0 sampai penutup
                </p>
              </div>
              <div className="divide-y divide-slate-800/80">
                {report.script_structure_blueprint.map((b, idx) => (
                  <div key={idx} className="p-5 space-y-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <h4 className="text-sm font-semibold text-slate-100">
                        <span className="font-mono text-blue-400 mr-2 tabular-nums">
                          {String(idx + 1).padStart(2, '0')}.
                        </span>
                        {b.beat}
                      </h4>
                      <span className="text-xs font-mono tabular-nums text-slate-400">
                        {b.time_range_sec} · {b.pct_range} · {b.word_target}
                      </span>
                    </div>
                    <p className="text-xs font-medium text-blue-300">
                      Tujuan retensi: {b.retention_goal}
                    </p>
                    <p className="text-sm text-slate-200 leading-relaxed">
                      {b.writing_instruction}
                    </p>
                    {b.trigger_phrases.length > 0 && (
                      <p className="text-xs text-slate-400">
                        <strong className="text-slate-300">Frasa pemicu / transisi: </strong>
                        {b.trigger_phrases.join(' · ')}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Hook Formulas + Pacing Rules */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
            {/* Hook Formulas */}
            {report.hook_formulas.length > 0 && (
              <section className="rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-800">
                  <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                    <FileText className="h-4 w-4 text-blue-400 shrink-0" />
                    4. Template Formula Hook 0–3 Detik
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Klik tombol salin pada template kalimat pembuka untuk langsung dipakai
                  </p>
                </div>
                <div className="divide-y divide-slate-800/80">
                  {report.hook_formulas.map((h, idx) => {
                    const key = `hook_${idx}`;
                    return (
                      <div key={idx} className="p-4 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-semibold text-slate-100">
                              {h.formula_name}
                            </p>
                            <p className="text-xs text-slate-400">{h.best_for}</p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCopy(key, h.template)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-[#0B0F17] px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:text-white shrink-0"
                          >
                            {copiedKey === key ? (
                              <Check className="h-3 w-3 text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            <span>{copiedKey === key ? 'Tersalin' : 'Salin'}</span>
                          </button>
                        </div>
                        <div className="rounded-lg border border-slate-800 bg-[#0B0F17] px-3 py-2 text-xs font-mono text-blue-300">
                          {h.template}
                        </div>
                        <p className="text-xs text-slate-400">
                          <strong className="text-slate-300">Contoh dari data: </strong>
                          {h.example_from_data}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

            {/* Pacing Rules + Review Checklist */}
            <div className="space-y-5">
              {report.pacing_and_style_rules.length > 0 && (
                <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-3">
                  <h3 className="text-sm font-semibold text-slate-100">
                    5. Aturan Pacing, Gaya Bahasa &amp; Penempatan Reveal
                  </h3>
                  <ul className="space-y-2 text-xs text-slate-200">
                    {report.pacing_and_style_rules.map((rule, idx) => (
                      <li
                        key={idx}
                        className="rounded-lg border border-slate-800 bg-[#0B0F17] px-3.5 py-2.5 flex items-start gap-2.5"
                      >
                        <span className="font-mono text-blue-400 font-semibold shrink-0 tabular-nums">
                          {String(idx + 1).padStart(2, '0')}.
                        </span>
                        <span className="leading-relaxed">{rule}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {report.script_review_checklist.length > 0 && (
                <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-3">
                  <h3 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                    6. Checklist SOP Sebelum Rekam Voiceover
                  </h3>
                  <ul className="space-y-2 text-xs text-slate-200">
                    {report.script_review_checklist.map((item, idx) => (
                      <li
                        key={idx}
                        className="rounded-lg border border-slate-800 bg-[#0B0F17] px-3.5 py-2.5 flex items-start gap-2.5"
                      >
                        <span className="font-mono text-emerald-400 font-semibold shrink-0 tabular-nums">
                          {String(idx + 1).padStart(2, '0')}.
                        </span>
                        <span className="leading-relaxed">{item}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          </div>
        </div>
      ) : (
        <section className="rounded-xl border border-dashed border-slate-800 bg-[#111622] p-8 text-center space-y-3">
          <Target className="mx-auto h-9 w-9 text-emerald-400/80" />
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-100">
              Dokumen Kriteria Topik Viral &amp; Guidelines Skrip untuk {scopeLabel} belum disusun
            </h3>
            <p className="text-xs text-slate-400 max-w-lg mx-auto leading-relaxed">
              Peringkat topik dan efektivitas hook di atas sudah dihitung otomatis dari seluruh {stats.totalCount} video saat ini. Klik tombol di bawah agar Gemini merumuskan kriteria pemilihan topik dan SOP penulisan skrip lengkap yang otomatis terhubung ke Script Writer.
            </p>
          </div>
          <div>
            <button
              type="button"
              onClick={() => void handleGenerate()}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-medium text-white hover:bg-emerald-500 transition-colors"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Susun Kriteria &amp; Guidelines Skrip</span>
            </button>
          </div>
        </section>
      )}

      {/* Row 4: Top Performing Reference Videos */}
      {stats.topWinnerVideos.length > 0 && (
        <section className="rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Video Acuan Performa Tertinggi ({scopeLabel})
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Klik judul video untuk mempelajari transkrip lengkap dan bedah strukturnya
              </p>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {stats.topWinnerVideos.length} video acuan
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#0E131D] uppercase tracking-wider text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Judul &amp; Topik</th>
                  <th className="px-3 py-2.5 font-medium">Label</th>
                  <th className="px-3 py-2.5 font-medium">Pola Hook &amp; Payoff</th>
                  <th className="px-3 py-2.5 font-medium text-right">Views</th>
                  <th className="px-5 py-2.5 font-medium text-right">Durasi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {stats.topWinnerVideos.map((v) => (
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
                    <td className="px-3 py-2.5 whitespace-nowrap font-mono text-emerald-400">
                      {formatVideoLabel(v.label)}
                    </td>
                    <td className="px-3 py-2.5 text-slate-300">
                      <span>{v.hookType}</span>
                      {v.payoffType && (
                        <span className="block text-[11px] text-slate-500">
                          Payoff: {v.payoffType}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-100 font-medium">
                      {formatCompactNumber(v.views)}
                    </td>
                    <td className="px-5 py-2.5 text-right font-mono tabular-nums text-slate-400">
                      {v.duration > 0 ? `${v.duration}s` : '—'}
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
