import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertOctagon,
  BookOpen,
  ExternalLink,
  FileText,
  Globe,
  Loader2,
  Sparkles,
  Target,
  Telescope,
  Upload,
} from 'lucide-react';
import Markdown from 'react-markdown';
import {
  analyzeDocumentWithGemini,
  generateBibleWithGemini,
  getBible,
  pollDeepResearch,
  searchGroundingWithGoogle,
  startDeepResearch,
} from '../api';
import { FlopAuditSection } from '../components/FlopAuditSection';
import { ViralGuidelinesSection } from '../components/ViralGuidelinesSection';
import { useApp } from '../context/AppContext';
import {
  BibleResponse,
  BibleScope,
  DeepResearchStatus,
  SearchGroundingResponse,
} from '../types';
import { formatDateTime } from '../utils/format';

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Gagal membaca file.'));
    reader.readAsDataURL(file);
  });
}

export function BibleScreen() {
  const { channels, videos, bibleTab, setBibleTab, setActiveScreen, pushToast } = useApp();

  const [scope, setScope] = useState<BibleScope>('global');
  const [targetId, setTargetId] = useState<string>('');
  const [bible, setBible] = useState<BibleResponse | null>(null);
  const [loadingBible, setLoadingBible] = useState(false);
  const [generatingBible, setGeneratingBible] = useState(false);

  // Document analysis (.pdf, .docx, .xlsx, .pptx, .csv, .txt)
  const [docQuestion, setDocQuestion] = useState(
    'Ringkas formula hook, struktur storytelling, dan poin eksekusi terbaik untuk Shorts dari dokumen ini.'
  );
  const [analyzingDoc, setAnalyzingDoc] = useState(false);
  const [docResult, setDocResult] = useState<{
    fileName: string;
    analysis: string;
  } | null>(null);

  // Google Search Grounding
  const [searchQuery, setSearchQuery] = useState(
    'Tren format YouTube Shorts retensi tinggi dan hook viral terbaru'
  );
  const [searchingWeb, setSearchingWeb] = useState(false);
  const [searchResult, setSearchResult] = useState<SearchGroundingResponse | null>(
    null
  );

  // Deep Research Agent
  const [researchQuery, setResearchQuery] = useState(
    'Riset mendalam strategi retensi 3 detik pertama, pola storytelling 30-55 detik, dan struktur payoff YouTube Shorts berbahasa Indonesia.'
  );
  const [startingResearch, setStartingResearch] = useState(false);
  const [researchStatus, setResearchStatus] = useState<DeepResearchStatus | null>(
    null
  );
  const [researchError, setResearchError] = useState<string | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const uniqueNiches = useMemo(
    () =>
      Array.from(
        new Set(
          [
            ...channels.map((c) => c.niche),
            ...videos.map((v) => v.topic),
          ].filter(Boolean)
        )
      ),
    [channels, videos]
  );

  // Keep targetId aligned with scope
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
  }, [scope, uniqueNiches, channels, targetId]);

  const scopedVideos = useMemo(() => {
    if (scope === 'global') return videos;
    if (scope === 'niche') {
      const chIds = new Set(
        channels.filter((c) => c.niche === targetId).map((c) => c.id)
      );
      return videos.filter(
        (v) => v.topic === targetId || chIds.has(v.channel_id)
      );
    }
    return videos.filter((v) => v.channel_id === targetId);
  }, [scope, targetId, videos, channels]);

  const scopeLabel = useMemo(() => {
    if (scope === 'global') return 'Semua Channel Workspace';
    if (scope === 'niche') return targetId || 'Niche';
    return channels.find((c) => c.id === targetId)?.name || 'Channel';
  }, [scope, targetId, channels]);

  const scopedFlopCount = useMemo(
    () => scopedVideos.filter((v) => v.label === 'flop').length,
    [scopedVideos]
  );

  // Load saved Bible from Firestore
  useEffect(() => {
    if (scope !== 'global' && !targetId) {
      setBible(null);
      return;
    }
    let cancelled = false;
    setLoadingBible(true);
    getBible(scope, scope === 'global' ? undefined : targetId)
      .then((res) => {
        if (!cancelled) setBible(res);
      })
      .catch(() => {
        if (!cancelled) setBible(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingBible(false);
      });
    return () => {
      cancelled = true;
    };
  }, [scope, targetId]);

  // Cleanup Deep Research polling timer on unmount
  useEffect(() => {
    return () => {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
      }
    };
  }, []);

  const handleGenerateBible = async () => {
    if (scopedVideos.length === 0) {
      pushToast({
        type: 'error',
        title: 'Belum ada video pada cakupan ini',
        message: 'Scrape Shorts terlebih dahulu sebelum menyusun YT Bible.',
      });
      return;
    }
    setGeneratingBible(true);
    try {
      const generated = await generateBibleWithGemini({
        scope,
        targetId: scope === 'global' ? undefined : targetId,
        scopeLabel,
        videos: scopedVideos,
      });
      setBible(generated);
      pushToast({
        type: 'success',
        title: 'YT Bible berhasil disusun',
        message: `Disimpan untuk cakupan ${scopeLabel}.`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menyusun YT Bible',
        message: err instanceof Error ? err.message : 'Terjadi kesalahan Gemini.',
      });
    } finally {
      setGeneratingBible(false);
    }
  };

  const handleAnalyzeDoc = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setAnalyzingDoc(true);
    try {
      const fileBase64 = await fileToBase64(file);
      const res = await analyzeDocumentWithGemini({
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        fileBase64,
        question: docQuestion.trim() || undefined,
      });
      setDocResult(res);
      pushToast({
        type: 'success',
        title: 'Dokumen selesai dianalisis',
        message: file.name,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menganalisis dokumen',
        message: err instanceof Error ? err.message : 'Format atau ukuran file gagal diproses.',
      });
    } finally {
      setAnalyzingDoc(false);
    }
  };

  const handleWebSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearchingWeb(true);
    try {
      const res = await searchGroundingWithGoogle(searchQuery.trim());
      setSearchResult(res);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mencari data Google Search',
        message: err instanceof Error ? err.message : 'Permintaan search grounding gagal.',
      });
    } finally {
      setSearchingWeb(false);
    }
  };

  const handleStartDeepResearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!researchQuery.trim()) return;
    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }

    setResearchError(null);
    setStartingResearch(true);
    try {
      const started = await startDeepResearch({ query: researchQuery.trim() });
      setResearchStatus({
        interactionId: started.interactionId,
        status: started.status || 'in_progress',
        outputText: '',
        thoughts: [],
      });

      const pollOnce = async () => {
        try {
          const next = await pollDeepResearch(started.interactionId);
          setResearchStatus(next);
          if (next.status === 'completed' || next.status === 'failed') {
            if (pollTimerRef.current) {
              window.clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
            if (next.status === 'failed' && next.error) {
              setResearchError(next.error);
            }
          }
        } catch (pollErr) {
          if (pollTimerRef.current) {
            window.clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          setResearchError(
            pollErr instanceof Error ? pollErr.message : 'Polling Deep Research gagal.'
          );
        }
      };

      await pollOnce();
      pollTimerRef.current = window.setInterval(() => {
        void pollOnce();
      }, 3500);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Deep Research gagal dimulai.';
      setResearchError(msg);
      pushToast({
        type: 'error',
        title: 'Deep Research gagal dimulai',
        message: msg,
      });
    } finally {
      setStartingResearch(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Scope Controls + Generate Bible */}
      <section className="rounded-xl border border-slate-800 bg-[#111622] p-5">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-3">
            <div>
              <h1 className="text-lg font-semibold text-slate-100">
                YT Bible — Playbook Formula &amp; Audit FLOP
              </h1>
              <p className="text-sm text-slate-400 mt-0.5">
                Sintesis aturan formula viral sekaligus membongkar kenapa video FLOP (&lt;100 rb views), daftar NO-NO, dan topik yang rawan diskip.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {(['global', 'niche', 'channel'] as BibleScope[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setScope(s)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                    scope === s
                      ? 'border-blue-500/50 bg-blue-600/20 text-blue-300'
                      : 'border-slate-700 bg-[#0B0F17] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {s === 'global'
                    ? 'Global Workspace'
                    : s === 'niche'
                    ? 'Per Niche'
                    : 'Per Channel'}
                </button>
              ))}

              {scope === 'niche' && (
                <select
                  value={targetId}
                  onChange={(e) => setTargetId(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-1.5 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  {uniqueNiches.length === 0 && (
                    <option value="">Belum ada niche</option>
                  )}
                  {uniqueNiches.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              )}

              {scope === 'channel' && (
                <select
                  value={targetId}
                  onChange={(e) => setTargetId(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-1.5 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  {channels.length === 0 && (
                    <option value="">Belum ada channel</option>
                  )}
                  {channels.map((ch) => (
                    <option key={ch.id} value={ch.id}>
                      {ch.name} ({ch.handle})
                    </option>
                  ))}
                </select>
              )}

              <span className="text-xs font-mono text-slate-500 tabular-nums">
                {scopedVideos.length} video · {scopedFlopCount} FLOP
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setActiveScreen('studio')}
              className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            >
              <span>Story & Script Studio</span>
            </button>
            {bibleTab === 'playbook' && (
              <button
                type="button"
                disabled={generatingBible || scopedVideos.length === 0}
                onClick={handleGenerateBible}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
              >
                {generatingBible ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                <span>
                  {generatingBible
                    ? 'Menyusun Playbook...'
                    : bible
                    ? 'Perbarui YT Bible'
                    : 'Susun YT Bible'}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Mode Switcher Tabs: Formula Playbook vs Kriteria & Guidelines vs Kenapa FLOP */}
        <div className="mt-4 pt-4 border-t border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setBibleTab('playbook')}
              className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                bibleTab === 'playbook'
                  ? 'border-blue-500/50 bg-blue-600/20 text-blue-200'
                  : 'border-slate-800 bg-[#0B0F17] text-slate-400 hover:text-slate-200'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>Playbook Formula Viral</span>
            </button>
            <button
              type="button"
              onClick={() => setBibleTab('viral_guidelines')}
              className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                bibleTab === 'viral_guidelines'
                  ? 'border-emerald-500/50 bg-emerald-600/20 text-emerald-200'
                  : 'border-slate-800 bg-[#0B0F17] text-slate-400 hover:text-slate-200'
              }`}
            >
              <Target className="h-3.5 w-3.5 text-emerald-400" />
              <span>Kriteria Topik &amp; Guidelines Skrip</span>
            </button>
            <button
              type="button"
              onClick={() => setBibleTab('flop_audit')}
              className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                bibleTab === 'flop_audit'
                  ? 'border-rose-500/50 bg-rose-600/20 text-rose-200'
                  : 'border-slate-800 bg-[#0B0F17] text-slate-400 hover:text-slate-200'
              }`}
            >
              <AlertOctagon className="h-3.5 w-3.5 text-rose-400" />
              <span>Kenapa FLOP &amp; Daftar NO-NO ({scopedFlopCount})</span>
            </button>
          </div>
          {bibleTab === 'playbook' && (
            <div className="flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={() => setBibleTab('viral_guidelines')}
                className="text-xs font-medium text-emerald-400 hover:text-emerald-300 whitespace-nowrap"
              >
                Lihat kriteria topik viral &amp; guidelines skrip →
              </button>
              {scopedFlopCount > 0 && (
                <button
                  type="button"
                  onClick={() => setBibleTab('flop_audit')}
                  className="text-xs font-medium text-rose-400 hover:text-rose-300 whitespace-nowrap"
                >
                  Lihat kenapa {scopedFlopCount} video masih FLOP &amp; topik NO-NO →
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      {bibleTab === 'viral_guidelines' ? (
        <ViralGuidelinesSection
          scope={scope}
          targetId={scope === 'global' ? undefined : targetId}
          scopeLabel={scopeLabel}
          scopedVideos={scopedVideos}
        />
      ) : bibleTab === 'flop_audit' ? (
        <FlopAuditSection
          scope={scope}
          targetId={scope === 'global' ? undefined : targetId}
          scopeLabel={scopeLabel}
          scopedVideos={scopedVideos}
        />
      ) : (
        <>
      {/* Main Bible Content */}
      {loadingBible ? (
        <div className="rounded-xl border border-slate-800 bg-[#111622] p-10 flex items-center justify-center gap-2 text-sm text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-blue-400" />
          Memuat YT Bible dari Firestore...
        </div>
      ) : bible ? (
        <div className="space-y-5">
          {/* Beat Blueprint Timeline */}
          {bible.blueprint.length > 0 && (
            <section className="rounded-xl border border-slate-800 bg-[#111622] p-5">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-slate-100">
                  Beat Blueprint Timeline ({scopeLabel})
                </h2>
                <span className="text-xs text-slate-500">
                  Disusun {formatDateTime(bible.generated_at)}
                </span>
              </div>

              <div className="flex h-3 w-full overflow-hidden rounded-md bg-slate-900 border border-slate-800 mb-4">
                {bible.blueprint.map((b, idx) => {
                  const width = Math.max(5, b.end_pct - b.start_pct);
                  const colors = [
                    'bg-emerald-500',
                    'bg-blue-500',
                    'bg-slate-400',
                    'bg-amber-500',
                    'bg-violet-500',
                  ];
                  return (
                    <div
                      key={`${b.beat}-${idx}`}
                      title={`${b.beat}: ${b.start_pct}%–${b.end_pct}% (~${b.word_budget} kata)`}
                      style={{ width: `${width}%` }}
                      className={`${colors[idx % colors.length]} border-r border-[#0B0F17]`}
                    />
                  );
                })}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                {bible.blueprint.map((b, idx) => (
                  <div
                    key={`${b.beat}-${idx}`}
                    className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3"
                  >
                    <p className="text-xs font-semibold text-slate-200">{b.beat}</p>
                    <p className="mt-1 text-xs font-mono tabular-nums text-blue-400">
                      {b.start_pct}% – {b.end_pct}%
                    </p>
                    <p className="mt-0.5 text-xs text-slate-400 tabular-nums">
                      Budget ~{b.word_budget} kata
                    </p>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Actionable Rules Table */}
          {bible.rules.length > 0 && (
            <section className="rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-800">
                <h2 className="text-sm font-semibold text-slate-100">
                  Aturan Main Terukur (Actionable Rules)
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-[#0E131D] text-xs uppercase tracking-wider text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="px-5 py-3 font-medium">Aturan & Contoh</th>
                      <th className="px-4 py-3 font-medium text-right">Bukti (n)</th>
                      <th className="px-4 py-3 font-medium text-right">Lift</th>
                      <th className="px-4 py-3 font-medium text-right">Keyakinan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {bible.rules.map((r, idx) => (
                      <tr key={idx} className="hover:bg-slate-800/30 align-top">
                        <td className="px-5 py-3.5">
                          <p className="text-slate-100 font-medium">{r.rule}</p>
                          {r.examples?.length > 0 && (
                            <p className="mt-1 text-xs text-slate-400">
                              Contoh: {r.examples.join(' · ')}
                            </p>
                          )}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-300">
                          {r.evidence_n}
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono tabular-nums text-emerald-400 font-semibold">
                          {Number(r.lift).toFixed(2)}x
                        </td>
                        <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-300">
                          {typeof r.confidence === 'number'
                            ? `${Math.round(r.confidence * 100)}%`
                            : r.confidence}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Markdown Playbook */}
          <section className="rounded-xl border border-slate-800 bg-[#111622] p-5">
            <h2 className="text-sm font-semibold text-slate-100 mb-3">
              Playbook Naskah & Panduan Eksekusi
            </h2>
            <div className="prose prose-invert prose-sm max-w-none text-slate-300 prose-headings:text-slate-100 prose-strong:text-slate-100 prose-li:marker:text-blue-400">
              <Markdown>{bible.markdown}</Markdown>
            </div>
          </section>
        </div>
      ) : (
        <section className="rounded-xl border border-dashed border-slate-800 bg-[#111622] p-8 text-center">
          <BookOpen className="mx-auto h-9 w-9 text-slate-600" />
          <h2 className="mt-3 text-sm font-semibold text-slate-100">
            YT Bible untuk cakupan &ldquo;{scopeLabel}&rdquo; belum disusun
          </h2>
          <p className="mt-1 text-xs text-slate-400 max-w-md mx-auto">
            Klik tombol &ldquo;Susun YT Bible&rdquo; di atas agar Gemini 4 Hydrogen menganalisis judul, rasio performa, dan transkrip video viral vs flop Anda.
          </p>
        </section>
      )}

      {/* Document & Brief Analyzer */}
      <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <FileText className="h-4 w-4 text-blue-400" />
              Analisis Dokumen, PDF & Spreadsheet Referensi
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Unggah brief kampanye, riset kompetitor, atau CSV/XLSX/PDF/DOCX/PPTX untuk dianalisis oleh Gemini 4 Hydrogen.
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-700 bg-slate-800/80 px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 transition-colors shrink-0">
            {analyzingDoc ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-400" />
            ) : (
              <Upload className="h-3.5 w-3.5 text-blue-400" />
            )}
            <span>{analyzingDoc ? 'Menganalisis File...' : 'Pilih Dokumen'}</span>
            <input
              type="file"
              accept=".pdf,.docx,.xlsx,.pptx,.csv,.txt,.md,.json"
              disabled={analyzingDoc}
              onChange={handleAnalyzeDoc}
              className="hidden"
            />
          </label>
        </div>

        <input
          type="text"
          value={docQuestion}
          onChange={(e) => setDocQuestion(e.target.value)}
          placeholder="Instruksi atau pertanyaan analisis untuk dokumen..."
          className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
        />

        {docResult && (
          <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-4 space-y-2">
            <p className="text-xs font-mono text-blue-400">
              File: {docResult.fileName}
            </p>
            <div className="prose prose-invert prose-sm max-w-none text-slate-300">
              <Markdown>{docResult.analysis}</Markdown>
            </div>
          </div>
        )}
      </section>

      {/* Google Search Grounding + Deep Research */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Google Search Grounding */}
        <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Globe className="h-4 w-4 text-emerald-400" />
              Riset Tren Real-time (Google Search Grounding)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Mengambil konteks web terkini via Gemini 4 Hydrogen + Google Search beserta tautan sumber asli.
            </p>
          </div>

          <form onSubmit={handleWebSearch} className="flex gap-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari tren format atau topik Shorts terbaru..."
              className="flex-1 min-w-0 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={searchingWeb || !searchQuery.trim()}
              className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50 transition-colors shrink-0 inline-flex items-center gap-1.5"
            >
              {searchingWeb && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Cari
            </button>
          </form>

          {searchResult && (
            <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-4 space-y-3">
              <div className="prose prose-invert prose-sm max-w-none text-slate-300">
                <Markdown>{searchResult.answer}</Markdown>
              </div>

              {searchResult.sources.length > 0 && (
                <div className="border-t border-slate-800 pt-3">
                  <p className="text-xs font-medium text-slate-400 mb-2">
                    Sumber Google Search:
                  </p>
                  <ul className="space-y-1">
                    {searchResult.sources.map((src, i) => (
                      <li key={`${src.uri}-${i}`}>
                        <a
                          href={src.uri}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 text-xs text-blue-400 hover:text-blue-300 hover:underline break-all"
                        >
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          <span>{src.title || src.uri}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Deep Research Agent */}
        <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
              <Telescope className="h-4 w-4 text-violet-400" />
              Deep Research Agent (deep-research-preview-04-2026)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Riset mendalam multi-langkah di latar belakang dengan pembaruan progres otomatis. Memerlukan kunci API berbayar yang aktif.
            </p>
          </div>

          <form onSubmit={handleStartDeepResearch} className="space-y-2.5">
            <textarea
              rows={2}
              value={researchQuery}
              onChange={(e) => setResearchQuery(e.target.value)}
              placeholder="Tuliskan topik riset mendalam untuk strategi YouTube Shorts..."
              className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={
                startingResearch ||
                !researchQuery.trim() ||
                researchStatus?.status === 'in_progress'
              }
              className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-violet-500 disabled:opacity-50 transition-colors"
            >
              {(startingResearch || researchStatus?.status === 'in_progress') && (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              )}
              <span>
                {researchStatus?.status === 'in_progress'
                  ? 'Riset Berjalan...'
                  : 'Mulai Deep Research'}
              </span>
            </button>
          </form>

          {researchError && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200 flex items-start gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
              <span>{researchError}</span>
            </div>
          )}

          {researchStatus && (
            <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-4 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-mono text-slate-400">
                  ID: {researchStatus.interactionId}
                </span>
                <span className="font-medium text-violet-300 uppercase">
                  {researchStatus.status}
                </span>
              </div>

              {researchStatus.thoughts.length > 0 && (
                <div className="space-y-1 border-t border-slate-800 pt-2">
                  <p className="text-xs font-medium text-slate-400">
                    Jejak Penelusuran:
                  </p>
                  <ul className="space-y-1 text-xs text-slate-400 list-disc pl-4">
                    {researchStatus.thoughts.slice(-5).map((t, idx) => (
                      <li key={idx}>{t}</li>
                    ))}
                  </ul>
                </div>
              )}

              {researchStatus.outputText && (
                <div className="border-t border-slate-800 pt-3 prose prose-invert prose-sm max-w-none text-slate-300">
                  <Markdown>{researchStatus.outputText}</Markdown>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
        </>
      )}
    </div>
  );
}
