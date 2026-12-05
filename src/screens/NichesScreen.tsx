import React, { useEffect, useState } from 'react';
import {
  Compass,
  ExternalLink,
  Gauge,
  Globe,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Target,
} from 'lucide-react';
import Markdown from 'react-markdown';
import {
  evaluateNicheWithDecisionApi,
  saveNicheItem,
  searchGroundingWithGoogle,
  semanticSearchVideos,
} from '../api';
import { useApp } from '../context/AppContext';
import { STARTER_NICHE_SEED } from '../data/verifiedStarterDataset';
import {
  DecisionAnswer,
  NicheItem,
  SearchGroundingResponse,
} from '../types';
import { formatCompactNumber, formatRelScore } from '../utils/format';

function renderDecisionSummary(ans: DecisionAnswer) {
  if (ans.type === 'noul') {
    return `${ans.noul ? 'Ya' : 'Tidak'} (${Math.round(ans.confidence * 100)}%)`;
  }
  if (ans.type === 'choice') {
    return `${ans.choice} (${Math.round(ans.confidence * 100)}%)`;
  }
  return `Skor ${ans.score}/5 (${Math.round(ans.confidence * 100)}%)`;
}

export function NichesScreen() {
  const { niches, videos, openVideoDetail, openViralGuidelinesScreen, pushToast } =
    useApp();

  const [selectedNicheName, setSelectedNicheName] = useState<string>('');
  const [newNicheName, setNewNicheName] = useState('');
  const [savingNiche, setSavingNiche] = useState(false);
  const [seedingNiches, setSeedingNiches] = useState(false);

  // Decision API
  const [evaluating, setEvaluating] = useState(false);

  // Google Search Grounding
  const [searchingTrend, setSearchingTrend] = useState(false);
  const [trendResult, setTrendResult] = useState<SearchGroundingResponse | null>(
    null
  );

  // Semantic Embedding Search (gemini-embedding-2)
  const [embedQuery, setEmbedQuery] = useState('');
  const [embeddingLoading, setEmbeddingLoading] = useState(false);
  const [semanticMatches, setSemanticMatches] = useState<
    Array<{ id: string; similarity: number }>
  >([]);

  useEffect(() => {
    if (niches.length === 0) {
      setSelectedNicheName('');
      return;
    }
    if (!selectedNicheName || !niches.some((n) => n.niche === selectedNicheName)) {
      setSelectedNicheName(niches[0].niche);
    }
  }, [niches, selectedNicheName]);

  const selectedNiche: NicheItem | null =
    niches.find((n) => n.niche === selectedNicheName) || niches[0] || null;

  useEffect(() => {
    if (selectedNiche && !embedQuery) {
      setEmbedQuery(selectedNiche.niche);
    }
  }, [selectedNiche, embedQuery]);

  const handleLoadStarterNiches = async () => {
    setSeedingNiches(true);
    try {
      for (const item of STARTER_NICHE_SEED) {
        await saveNicheItem(item);
      }
      pushToast({
        type: 'success',
        title: 'Baseline niche dimuat',
        message: `${STARTER_NICHE_SEED.length} niche tersimpan ke Firestore.`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal memuat baseline niche',
        message: err instanceof Error ? err.message : 'Kesalahan Firestore.',
      });
    } finally {
      setSeedingNiches(false);
    }
  };

  const handleAddCustomNiche = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newNicheName.trim();
    if (!clean) return;
    setSavingNiche(true);
    try {
      const matchingVideos = videos.filter(
        (v) =>
          v.topic.toLowerCase().includes(clean.toLowerCase()) ||
          v.title.toLowerCase().includes(clean.toLowerCase())
      );
      const viralRatio =
        matchingVideos.length > 0
          ? Number(
              (
                matchingVideos.filter((v) => v.label === 'viral').length /
                matchingVideos.length
              ).toFixed(2)
            )
          : 0.22;

      const hitPct = Math.round(viralRatio * 100);
      const item: NicheItem = {
        niche: clean,
        demand: 72,
        hit_rate: hitPct,
        saturation: 45,
        fit: 75,
        score: Math.round(72 * 0.35 + hitPct * 0.3 + (100 - 45) * 0.15 + 75 * 0.2),
        top_topics: [
          { topic: `${clean} — Hook Kontradiksi`, viral_rate: viralRatio, trend: 'up' },
        ],
      };
      await saveNicheItem(item);
      setSelectedNicheName(clean);
      setNewNicheName('');
      pushToast({
        type: 'success',
        title: 'Niche ditambahkan',
        message: clean,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menambah niche',
        message: err instanceof Error ? err.message : 'Kesalahan Firestore.',
      });
    } finally {
      setSavingNiche(false);
    }
  };

  const handleEvaluateDecision = async () => {
    if (!selectedNiche) return;
    setEvaluating(true);
    try {
      await evaluateNicheWithDecisionApi(selectedNiche);
      pushToast({
        type: 'success',
        title: 'Evaluasi kalibrasi selesai',
        message: `Skor Decision API disimpan untuk ${selectedNiche.niche}.`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mengevaluasi niche',
        message: err instanceof Error ? err.message : 'Kesalahan Decision API.',
      });
    } finally {
      setEvaluating(false);
    }
  };

  const handleValidateWebTrend = async () => {
    if (!selectedNiche) return;
    setSearchingTrend(true);
    try {
      const res = await searchGroundingWithGoogle(
        `Peluang dan tren konten YouTube Shorts niche ${selectedNiche.niche} Indonesia terbaru`
      );
      setTrendResult(res);
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal memvalidasi tren di Google Search',
        message: err instanceof Error ? err.message : 'Kesalahan Search Grounding.',
      });
    } finally {
      setSearchingTrend(false);
    }
  };

  const handleSemanticSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!embedQuery.trim() || videos.length === 0) return;
    setEmbeddingLoading(true);
    try {
      const matches = await semanticSearchVideos(embedQuery.trim(), videos);
      setSemanticMatches(matches.slice(0, 10));
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Pencarian semantik gagal',
        message: err instanceof Error ? err.message : 'Kesalahan Embedding API.',
      });
    } finally {
      setEmbeddingLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Controls */}
      <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">
            Niche Picker & Riset Peluang
          </h1>
          <p className="text-sm text-slate-400 mt-0.5">
            Evaluasi potensi niche dengan Gemini Decision 1, validasi tren lewat Google Search, dan temukan referensi video serupa menggunakan Gemini Embedding 2.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <form onSubmit={handleAddCustomNiche} className="flex items-center gap-2">
            <input
              type="text"
              value={newNicheName}
              onChange={(e) => setNewNicheName(e.target.value)}
              placeholder="Tambah niche baru..."
              className="rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={savingNiche || !newNicheName.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50 transition-colors"
            >
              {savingNiche ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Plus className="h-3.5 w-3.5" />
              )}
              Tambah
            </button>
          </form>

          <button
            type="button"
            onClick={openViralGuidelinesScreen}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-600/15 px-3 py-2 text-xs font-medium text-emerald-200 hover:bg-emerald-600/25 transition-colors whitespace-nowrap shrink-0"
          >
            <Target className="h-3.5 w-3.5 text-emerald-400" />
            Kriteria Topik Viral
          </button>

          {niches.length === 0 && (
            <button
              type="button"
              disabled={seedingNiches}
              onClick={handleLoadStarterNiches}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 transition-colors"
            >
              {seedingNiches && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Muat Baseline Niche
            </button>
          )}
        </div>
      </section>

      {niches.length === 0 ? (
        <section className="rounded-xl border border-dashed border-slate-800 bg-[#111622] p-8 text-center">
          <Compass className="mx-auto h-9 w-9 text-slate-600" />
          <h2 className="mt-3 text-sm font-semibold text-slate-100">
            Belum ada data niche tersimpan
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Tambahkan niche baru di atas atau klik &ldquo;Muat Baseline Niche&rdquo; untuk memulai evaluasi.
          </p>
        </section>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Niche Matrix Table */}
          <section className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">
                Peringkat Niche ({niches.length})
              </h2>
              <span className="text-xs text-slate-500">
                Klik baris untuk detail & evaluasi
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#0E131D] text-xs uppercase tracking-wider text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="px-4 py-3 font-medium">Niche</th>
                    <th className="px-3 py-3 font-medium text-right">Demand</th>
                    <th className="px-3 py-3 font-medium text-right">Hit Rate</th>
                    <th className="px-3 py-3 font-medium text-right">Saturasi</th>
                    <th className="px-4 py-3 font-medium text-right">Skor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {niches.map((n) => {
                    const active = selectedNiche?.niche === n.niche;
                    return (
                      <tr
                        key={n.id || n.niche}
                        onClick={() => {
                          setSelectedNicheName(n.niche);
                          setEmbedQuery(n.niche);
                        }}
                        className={`cursor-pointer transition-colors ${
                          active ? 'bg-blue-600/15' : 'hover:bg-slate-800/30'
                        }`}
                      >
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-100">{n.niche}</p>
                          <p className="text-xs text-slate-500 truncate max-w-[220px]">
                            {n.top_topics.map((t) => t.topic).join(' · ')}
                          </p>
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-slate-300">
                          {n.demand <= 1 ? Math.round(n.demand * 100) : Math.round(n.demand)}%
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-emerald-400">
                          {n.hit_rate <= 1 ? Math.round(n.hit_rate * 100) : Math.round(n.hit_rate)}%
                        </td>
                        <td className="px-3 py-3 text-right font-mono tabular-nums text-amber-300">
                          {n.saturation <= 1 ? Math.round(n.saturation * 100) : Math.round(n.saturation)}%
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-blue-400">
                          {n.score}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Right Inspection Panel */}
          {selectedNiche && (
            <section className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
              <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-100">
                    {selectedNiche.niche}
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Skor Peluang Gabungan:{' '}
                    <span className="font-mono text-blue-400 font-semibold">
                      {selectedNiche.score}/100
                    </span>
                  </p>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={evaluating}
                  onClick={handleEvaluateDecision}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50 transition-colors"
                >
                  {evaluating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Gauge className="h-3.5 w-3.5" />
                  )}
                  Evaluasi Kalibrasi (Decision 1)
                </button>

                <button
                  type="button"
                  disabled={searchingTrend}
                  onClick={handleValidateWebTrend}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 transition-colors"
                >
                  {searchingTrend ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Globe className="h-3.5 w-3.5" />
                  )}
                  Validasi Tren Web
                </button>
              </div>

              {/* Decision API Results */}
              {selectedNiche.decisionSummary && (
                <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3.5 space-y-2">
                  <p className="text-xs font-semibold text-blue-300">
                    Hasil Kalibrasi ({selectedNiche.decisionSummary.model})
                  </p>
                  <div className="space-y-1.5 text-xs">
                    {Object.entries(selectedNiche.decisionSummary.answers).map(
                      ([key, ans]) => (
                        <div
                          key={key}
                          className="flex items-center justify-between gap-2 border-b border-slate-800/60 pb-1 last:border-none last:pb-0"
                        >
                          <span className="text-slate-400 font-mono">{key}</span>
                          <span className="text-slate-100 font-medium">
                            {renderDecisionSummary(ans)}
                          </span>
                        </div>
                      )
                    )}
                  </div>
                </div>
              )}

              {/* Top Topics in Niche */}
              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-slate-400 mb-2">
                  Sub-topik Potensial
                </p>
                <div className="space-y-1.5">
                  {selectedNiche.top_topics.map((t, i) => (
                    <div
                      key={i}
                      className="flex items-center justify-between rounded-md border border-slate-800 bg-[#0B0F17] px-3 py-2 text-xs"
                    >
                      <span className="text-slate-200">{t.topic}</span>
                      <span className="font-mono tabular-nums text-emerald-400">
                        Hit {Math.round(t.viral_rate * 100)}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Google Search Trend Validation */}
              {trendResult && (
                <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3.5 space-y-2">
                  <p className="text-xs font-semibold text-emerald-300">
                    Validasi Tren Google Search
                  </p>
                  <div className="prose prose-invert prose-xs max-w-none text-slate-300">
                    <Markdown>{trendResult.answer}</Markdown>
                  </div>
                  {trendResult.sources.length > 0 && (
                    <div className="pt-2 border-t border-slate-800 space-y-1">
                      {trendResult.sources.slice(0, 4).map((s, idx) => (
                        <a
                          key={idx}
                          href={s.uri}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1 text-xs text-blue-400 hover:underline truncate"
                        >
                          <ExternalLink className="h-3 w-3 shrink-0" />
                          <span className="truncate">{s.title || s.uri}</span>
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* Semantic Search with Gemini Embedding 2 */}
      <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-blue-400" />
            Pencarian Semantik & Pencocokan Referensi (Gemini Embedding 2)
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Temukan video Shorts paling relevan secara makna dari dataset Anda menggunakan vektor embedding dan cosine similarity.
          </p>
        </div>

        <form onSubmit={handleSemanticSearch} className="flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={embedQuery}
              onChange={(e) => setEmbedQuery(e.target.value)}
              placeholder="Contoh: fakta psikologi manipulasi yang bikin penasaran di 3 detik pertama..."
              className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] pl-9 pr-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={embeddingLoading || !embedQuery.trim() || videos.length === 0}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50 transition-colors shrink-0"
          >
            {embeddingLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Cocokkan Video
          </button>
        </form>

        {semanticMatches.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {semanticMatches.map((m) => {
              const vid = videos.find((v) => v.id === m.id);
              if (!vid) return null;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => openVideoDetail(vid.id)}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0B0F17] p-3 text-left hover:border-blue-500/40 hover:bg-slate-800/40 transition-colors"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-slate-100 truncate">
                      {vid.title}
                    </p>
                    <p className="mt-1 text-xs text-slate-400 font-mono tabular-nums">
                      {formatCompactNumber(vid.views)} views · {formatRelScore(vid.rel_score)} · {vid.topic}
                    </p>
                  </div>
                  <span className="shrink-0 rounded-md border border-blue-500/35 bg-blue-500/10 px-2 py-1 text-xs font-mono tabular-nums text-blue-300">
                    {Math.round(m.similarity * 100)}%
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
