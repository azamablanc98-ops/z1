import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  ExternalLink,
  FileCheck2,
  Film,
  Globe,
  Loader2,
  Lock,
  PenTool,
  Radio,
  ShieldAlert,
  Sparkles,
  Target,
  Wand2,
  Zap,
} from 'lucide-react';
import {
  buildKnowledgeSummary,
  computeLocalFlopDiagnostics,
  computeLocalViralGuidelinesStats,
  findStoriesWithGemini,
  getBible,
  getCachedFlopAudit,
  getCachedViralGuidelines,
  quickDissectTopVideos,
  reviseScriptWithKnowledge,
  writeScriptWithKnowledge,
} from '../api';
import { useApp } from '../context/AppContext';
import {
  BibleResponse,
  DissectionSectionName,
  GeneratedScriptResult,
  RevisedScriptResult,
  StoryFinderResponse,
  StoryFinderStory,
} from '../types';
import { formatCompactNumber } from '../utils/format';

const FALLBACK_NICHES = [
  'Psikologi & Fakta Manusia',
  'Sejarah & Misteri',
  'Sains & Eksperimen',
  'Teknologi & AI',
  'Bisnis & Keuangan',
  'Produktivitas & Mindset',
];

const SCRIPT_STYLES = [
  'Storytelling Tajam',
  'Edukasi Cepat & Faktual',
  'Kontradiksi / Myth-Busting',
  'Investigasi Misteri',
];

const DURATION_OPTIONS = [30, 45, 60];

const SECTION_LABELS: Record<DissectionSectionName, string> = {
  hook: 'Hook',
  context: 'Konteks',
  story: 'Cerita / Bukti',
  twist: 'Twist',
  payoff: 'Payoff',
  other: 'Lainnya',
};

const REVISION_PRESETS = [
  {
    label: 'Perkuat Hook 0–3d',
    instruction:
      'Ubah kalimat 0–3 detik pertama menjadi hook paling tajam yang memutus scroll tanpa sapaan/basa-basi.',
  },
  {
    label: 'Padatkan & Anti-Bosan',
    instruction:
      'Potong bagian bertele-tele, padatkan kalimat agar tempo lebih cepat dan bebas jeda membosankan.',
  },
  {
    label: 'Tambah Open Loop & Twist',
    instruction:
      'Sisipkan open loop di awal/tengah cerita dan tunda reveal sampai sekitar 65–75% durasi lalu beri twist tajam.',
  },
  {
    label: 'Terapkan Anti-FLOP & Guidelines',
    instruction:
      'Audit dan bersihkan semua pola penyebab FLOP serta sesuaikan struktur beat dengan guidelines pemenang workspace.',
  },
  {
    label: 'Perbaiki Payoff (Anti-Kesimpulan & Tanya)',
    instruction:
      'Ganti penutup menjadi pernyataan fakta konsekuensi akhir atau ironi tajam (titik ".") — DILARANG KERAS menutup dengan kesimpulan/recap ("Jadi...", "Kesimpulannya...", "Intinya...") MAUPUN pertanyaan penutup ("?", "Menurut kalian...?").',
  },
];

export function StudioScreen() {
  const {
    channels,
    videos,
    videoDetailsMap,
    niches,
    setActiveScreen,
    openFlopAuditScreen,
    openViralGuidelinesScreen,
    scriptRevisionDraft,
    setScriptRevisionDraft,
    pushToast,
  } = useApp();

  const knowledgeSummary = useMemo(
    () => buildKnowledgeSummary(videos, videoDetailsMap),
    [videos, videoDetailsMap]
  );

  const flopDiagnostics = useMemo(
    () => computeLocalFlopDiagnostics(videos, videoDetailsMap),
    [videos, videoDetailsMap]
  );

  const viralStats = useMemo(
    () => computeLocalViralGuidelinesStats(videos, videoDetailsMap),
    [videos, videoDetailsMap]
  );

  const isLocked = knowledgeSummary.knowledgeAmount === 0;

  const availableNiches = useMemo(() => {
    const items = new Set<string>();
    for (const ch of channels) {
      if (ch.niche?.trim()) items.add(ch.niche.trim());
    }
    for (const n of niches) {
      if (n.niche?.trim()) items.add(n.niche.trim());
    }
    for (const fallback of FALLBACK_NICHES) {
      items.add(fallback);
    }
    return Array.from(items);
  }, [channels, niches]);

  const [selectedNiche, setSelectedNiche] = useState<string>(
    availableNiches[0] || FALLBACK_NICHES[0]
  );
  const [selectedTopicFilter, setSelectedTopicFilter] = useState<string>('');
  const [customAngle, setCustomAngle] = useState<string>('');

  // Quick Dissect when Knowledge Amount === 0 or user wants more analyses
  const [quickDissecting, setQuickDissecting] = useState(false);
  const [quickProgress, setQuickProgress] = useState<{
    done: number;
    total: number;
    title: string;
  } | null>(null);

  // Story Finder state
  const [findingStories, setFindingStories] = useState(false);
  const [storyResult, setStoryResult] = useState<StoryFinderResponse | null>(null);
  const [storyError, setStoryError] = useState<string | null>(null);

  // Script Writer state
  const [bibleDoc, setBibleDoc] = useState<BibleResponse | null>(null);
  const [selectedStory, setSelectedStory] = useState<StoryFinderStory | null>(null);
  const [writerTopic, setWriterTopic] = useState<string>('');
  const [writerStoryInfo, setWriterStoryInfo] = useState<string>('');
  const [writerPrompt, setWriterPrompt] = useState<string>('');
  const [durationSec, setDurationSec] = useState<number>(45);
  const [scriptStyle, setScriptStyle] = useState<string>(SCRIPT_STYLES[0]);
  const [writingScript, setWritingScript] = useState(false);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const [generatedScript, setGeneratedScript] = useState<GeneratedScriptResult | null>(
    null
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Script Reviser state
  const [revTitle, setRevTitle] = useState<string>('');
  const [revTopic, setRevTopic] = useState<string>('');
  const [revNiche, setRevNiche] = useState<string>(
    availableNiches[0] || FALLBACK_NICHES[0]
  );
  const [revDurationSec, setRevDurationSec] = useState<number>(45);
  const [revStoryInfo, setRevStoryInfo] = useState<string>('');
  const [revGoal, setRevGoal] = useState<string>('');
  const [revDraftScript, setRevDraftScript] = useState<string>('');
  const [revSourceLabel, setRevSourceLabel] = useState<string>('');
  const [revisingScript, setRevisingScript] = useState<boolean>(false);
  const [reviseError, setReviseError] = useState<string | null>(null);
  const [revisedResult, setRevisedResult] = useState<RevisedScriptResult | null>(null);

  const scriptWriterRef = useRef<HTMLElement | null>(null);
  const scriptReviserRef = useRef<HTMLElement | null>(null);

  // Sync default niche when channels load
  useEffect(() => {
    if (availableNiches.length > 0 && !availableNiches.includes(selectedNiche)) {
      setSelectedNiche(availableNiches[0]);
    }
    if (availableNiches.length > 0 && !availableNiches.includes(revNiche)) {
      setRevNiche(availableNiches[0]);
    }
  }, [availableNiches, selectedNiche, revNiche]);

  // Receive draft handoff from Library / Video Detail / other screens
  useEffect(() => {
    if (!scriptRevisionDraft) return;
    setRevDraftScript(scriptRevisionDraft.script || '');
    setRevTitle(scriptRevisionDraft.title || '');
    setRevTopic(scriptRevisionDraft.topic || '');
    setRevStoryInfo(scriptRevisionDraft.storyInfo || '');
    if (scriptRevisionDraft.niche?.trim()) {
      setRevNiche(scriptRevisionDraft.niche.trim());
    }
    setRevSourceLabel(scriptRevisionDraft.sourceLabel || '');
    setRevisedResult(null);
    setReviseError(null);
    setScriptRevisionDraft(null);
    window.setTimeout(() => {
      scriptReviserRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  }, [scriptRevisionDraft, setScriptRevisionDraft]);

  // Sync default topic filter from analyzed topics
  useEffect(() => {
    const topics = knowledgeSummary.analyzedTopics;
    if (topics.length === 0) {
      setSelectedTopicFilter('');
      return;
    }
    if (
      !selectedTopicFilter ||
      (selectedTopicFilter !== 'ALL' &&
        !topics.some((t) => t.topic === selectedTopicFilter))
    ) {
      setSelectedTopicFilter(topics[0].topic);
    }
  }, [knowledgeSummary.analyzedTopics, selectedTopicFilter]);

  // Sync writerTopic with chosen topic filter if writerTopic is empty
  useEffect(() => {
    if (!selectedStory && !writerTopic && selectedTopicFilter && selectedTopicFilter !== 'ALL') {
      setWriterTopic(selectedTopicFilter);
    }
  }, [selectedStory, writerTopic, selectedTopicFilter]);

  // Load saved YT Bible (niche first, fallback global) to enrich Script Writer
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const nicheBible = await getBible('niche', selectedNiche);
        if (!cancelled && nicheBible) {
          setBibleDoc(nicheBible);
          return;
        }
        const globalBible = await getBible('global');
        if (!cancelled) {
          setBibleDoc(globalBible);
        }
      } catch {
        if (!cancelled) setBibleDoc(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedNiche]);

  const cachedFlopAudit = useMemo(
    () => getCachedFlopAudit('niche', selectedNiche) || getCachedFlopAudit('global'),
    [selectedNiche]
  );

  const cachedViralGuidelines = useMemo(
    () =>
      getCachedViralGuidelines('niche', selectedNiche) ||
      getCachedViralGuidelines('global'),
    [selectedNiche]
  );

  const highRiskTopics = useMemo(
    () => flopDiagnostics.topicRisks.filter((t) => t.flopRatePct >= 40 && t.flopCount > 0),
    [flopDiagnostics.topicRisks]
  );

  const unanalyzedCount = useMemo(
    () => videos.filter((v) => !videoDetailsMap.get(v.id)?.dissection).length,
    [videos, videoDetailsMap]
  );

  const handleQuickDissect = async (maxCount = 10) => {
    if (videos.length === 0 || quickDissecting || unanalyzedCount === 0) return;
    const targetTotal =
      maxCount > 0 ? Math.min(maxCount, unanalyzedCount) : unanalyzedCount;
    setQuickDissecting(true);
    setQuickProgress({ done: 0, total: targetTotal, title: '' });
    try {
      const doneCount = await quickDissectTopVideos({
        videos,
        videoDetailsMap,
        maxCount,
        onProgress: (done, total, currentTitle) => {
          setQuickProgress({ done, total, title: currentTitle });
        },
      });
      pushToast({
        type: 'success',
        title: 'Batch analisa selesai',
        message: `${doneCount} video berhasil dibedah. Knowledge Amount bertambah!`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal menjalankan batch analisa',
        message: err instanceof Error ? err.message : 'Terjadi kesalahan Gemini.',
      });
    } finally {
      setQuickDissecting(false);
      setQuickProgress(null);
    }
  };

  const handleFindStories = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLocked || findingStories) return;

    const effectiveTopic =
      selectedTopicFilter === 'ALL'
        ? knowledgeSummary.analyzedTopics.map((t) => t.topic).slice(0, 4).join(', ')
        : selectedTopicFilter || knowledgeSummary.analyzedTopics[0]?.topic || selectedNiche;

    setFindingStories(true);
    setStoryError(null);
    try {
      const res = await findStoriesWithGemini({
        niche: selectedNiche,
        topicFilter: effectiveTopic,
        customAngle: customAngle.trim() || undefined,
        knowledgeAmount: knowledgeSummary.knowledgeAmount,
        analyzedTopics: knowledgeSummary.analyzedTopics,
      });
      setStoryResult(res);
      pushToast({
        type: 'success',
        title: `${res.stories.length} cerita terpercaya ditemukan`,
        message: `Niche ${selectedNiche} · Topik ${effectiveTopic}`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Gagal mencari cerita terpercaya.';
      setStoryError(msg);
      pushToast({
        type: 'error',
        title: 'Story Finder gagal',
        message: msg,
      });
    } finally {
      setFindingStories(false);
    }
  };

  const handleAttachStoryToWriter = (story: StoryFinderStory) => {
    setSelectedStory(story);
    setWriterTopic(story.topic || selectedTopicFilter || selectedNiche);
    const factsText =
      story.key_facts.length > 0
        ? `\n\nFakta Kunci:\n- ${story.key_facts.join('\n- ')}`
        : '';
    setWriterStoryInfo(`${story.title}\n\n${story.detailed_story}${factsText}`.trim());
    setScriptError(null);
    scriptWriterRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    pushToast({
      type: 'info',
      title: 'Cerita dipilih untuk Script Writer',
      message: story.title,
    });
  };

  const buildFlopGuardrailsPayload = () => {
    const rawRules = cachedFlopAudit?.no_no_rules || [];
    const payoffPriorityRegex =
      /payoff|penutup|akhir|recap|kesimpulan|jadi|tanya|pertanyaan|komentar|retoris|hook/i;
    const prioritizedRules = [
      ...rawRules.filter((r) => payoffPriorityRegex.test(`${r.dont} ${r.do_instead}`)),
      ...rawRules.filter((r) => !payoffPriorityRegex.test(`${r.dont} ${r.do_instead}`)),
    ].slice(0, 12);

    const baselinePayoffRules = [
      {
        dont: 'Menutup skrip atau beat payoff dengan pertanyaan retoris / pemancing komentar ("?", "Menurut kalian...?", "Kalau kamu...?", "Pernahkah...?")',
        do_instead:
          'Tutup dengan 1–2 kalimat pernyataan deklaratif keras (diakhiri titik ".") berupa fakta konsekuensi terakhir atau ironi faktual tajam.',
      },
      {
        dont: 'Menutup skrip dengan kesimpulan / recap / pesan moral ("Jadi...", "Kesimpulannya...", "Intinya...", "Itulah kenapa...", "Dari kisah ini...", "Hal ini membuktikan...")',
        do_instead:
          'Beri informasi atau konsekuensi baru di detik akhir tanpa mengulang isi cerita yang sudah disampaikan.',
      },
    ];

    return {
      weakTopics: highRiskTopics
        .slice(0, 5)
        .map((t) => `${t.topic} (${t.flopRatePct}% FLOP)`),
      weakestPayoffs: flopDiagnostics.weakestPayoffs.slice(0, 4).map((p) => ({
        type: p.type,
        flopCount: p.flopCount,
        flopSharePct: p.flopSharePct,
      })),
      recapEndingStats: flopDiagnostics.recapEndingStats,
      noNoRules: [
        ...prioritizedRules.map((r) => ({
          dont: r.dont,
          do_instead: r.do_instead,
        })),
        ...baselinePayoffRules,
      ],
      noNoTopics: (cachedFlopAudit?.no_no_topics || []).slice(0, 6).map((t) => ({
        topic_angle: t.topic_angle,
        safe_viral_pivot: t.safe_viral_pivot,
      })),
    };
  };

  const buildViralGuidelinesPayload = (targetSec: number) => {
    const targetWords = Math.round(targetSec * 2.55);
    const minWords = Math.round(targetSec * 2.3);
    const maxWords = Math.round(targetSec * 2.85);
    const hookWords = Math.max(10, Math.round(targetWords * 0.11));
    const contextWords = Math.max(15, Math.round(targetWords * 0.18));
    const storyWords = Math.max(30, Math.round(targetWords * 0.47));
    const twistWords = Math.max(10, Math.round(targetWords * 0.12));
    const payoffWords = Math.max(
      10,
      targetWords - (hookWords + contextWords + storyWords + twistWords)
    );

    if (cachedViralGuidelines) {
      return {
        viralCriteria: cachedViralGuidelines.viral_topic_criteria
          .slice(0, 5)
          .map((c) => ({
            criterion_name: c.criterion_name,
            requirement: `${c.requirement} (Indikator: ${c.data_evidence})`,
          })),
        hookFormulas: cachedViralGuidelines.hook_formulas.slice(0, 5).map((h) => ({
          formula_name: h.formula_name,
          template: h.template,
        })),
        scriptBlueprint: cachedViralGuidelines.script_structure_blueprint
          .slice(0, 5)
          .map((b) => {
            const lowerBeat = b.beat.toLowerCase();
            const scaledTarget = lowerBeat.includes('hook')
              ? `~${hookWords} kata`
              : lowerBeat.includes('konteks') || lowerBeat.includes('context')
              ? `~${contextWords} kata`
              : lowerBeat.includes('twist') || lowerBeat.includes('reveal')
              ? `~${twistWords} kata`
              : lowerBeat.includes('payoff') || lowerBeat.includes('akhir')
              ? `~${payoffWords} kata`
              : `~${storyWords} kata`;
            return {
              beat: `${b.beat} (skala ${targetSec} dtk)`,
              word_target: scaledTarget,
              writing_instruction: b.writing_instruction,
            };
          }),
        pacingRules: [
          `TARGET DURASI WAJIB: ${targetSec} detik (${minWords}–${maxWords} kata, ideal ~${targetWords} kata). Abaikan panjang pendek rata-rata workspace jika berbeda dengan target ini.`,
          ...cachedViralGuidelines.pacing_and_style_rules
            .filter((r) => !/durasi ideal|total kata|detik/i.test(r))
            .slice(0, 5),
        ],
      };
    }

    if (viralStats.totalCount > 0) {
      return {
        viralCriteria: viralStats.topicLeaderboard
          .filter((t) => t.winnerCount > 0 || t.okCount > 0)
          .slice(0, 4)
          .map((t) => ({
            criterion_name: `Topik Berperforma: ${t.topic}`,
            requirement: `${t.winnerRatePct}% tembus Viral/Semi-Viral (avg ${formatCompactNumber(t.avgViews)} views)`,
          })),
        hookFormulas: viralStats.hookLeaderboard.slice(0, 4).map((h) => ({
          formula_name: h.type,
          template: `Hook ${h.type} (${h.winnerRatePct}% hit rate, avg ${formatCompactNumber(h.avgViews)} views)`,
        })),
        scriptBlueprint: [
          {
            beat: `Hook (0–${Math.max(3, Math.round(targetSec * 0.1))}s)`,
            word_target: `~${hookWords} kata`,
            writing_instruction: `Mulai dengan ${viralStats.hookLeaderboard[0]?.type || 'hook kontradiksi / pertanyaan spesifik'} dan pasang ${viralStats.avgOpenLoopsWinner || 1.5} open loop awal.`,
          },
          {
            beat: `Konteks & Cerita / Eskalasi Bukti (~${viralStats.avgRevealPctWinner || 65}% posisi reveal)`,
            word_target: `~${contextWords + storyWords} kata`,
            writing_instruction: `Perdalam kronologi adegan & fakta agar naskah tepat berdurasi ${targetSec} detik (${minWords}–${maxWords} kata total).`,
          },
          {
            beat: 'Twist & Payoff (Non-Recap & Non-Pertanyaan)',
            word_target: `~${twistWords + payoffWords} kata`,
            writing_instruction: `Gunakan tipe payoff ${viralStats.topPayoffTypesWinner[0]?.type || 'Fakta Konsekuensi Terakhir / Ironi Tajam'} berupa pernyataan deklaratif (titik "."), tanpa kesimpulan/recap "Jadi..." dan tanpa pertanyaan penutup "?".`,
          },
        ],
        pacingRules: [
          `TARGET DURASI WAJIB: ${targetSec} detik (${minWords}–${maxWords} kata, ideal ~${targetWords} kata)`,
          `Target posisi reveal: sekitar ${viralStats.avgRevealPctWinner || 65}% dari total durasi`,
          ...viralStats.topTransitionsWinner
            .slice(0, 3)
            .map((tr) => `Gunakan frasa transisi retensi tinggi: "${tr.phrase}"`),
        ],
      };
    }

    return null;
  };

  const handleWriteScript = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLocked || writingScript) return;

    const topicToUse =
      selectedStory?.topic ||
      writerTopic.trim() ||
      (selectedTopicFilter !== 'ALL' ? selectedTopicFilter : '') ||
      knowledgeSummary.analyzedTopics[0]?.topic ||
      selectedNiche;

    setWritingScript(true);
    setScriptError(null);
    try {
      const result = await writeScriptWithKnowledge({
        niche: selectedStory?.niche || selectedNiche,
        topic: topicToUse,
        storyInfo: writerStoryInfo.trim() || undefined,
        customPrompt: writerPrompt.trim() || undefined,
        durationSec,
        style: scriptStyle,
        story: selectedStory,
        knowledgeSummary,
        bibleSummary: bibleDoc
          ? {
              markdown: bibleDoc.markdown,
              rules: bibleDoc.rules,
              blueprint: bibleDoc.blueprint,
            }
          : null,
        flopGuardrails: buildFlopGuardrailsPayload(),
        viralGuidelines: buildViralGuidelinesPayload(durationSec),
      });
      setGeneratedScript(result);
      pushToast({
        type: 'success',
        title: 'Skrip Shorts selesai ditulis',
        message: `Menggunakan ${result.knowledge_amount} hasil analisa (${result.total_words} kata).`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Gagal menulis skrip dari knowledge base.';
      setScriptError(msg);
      pushToast({
        type: 'error',
        title: 'Script Writer gagal',
        message: msg,
      });
    } finally {
      setWritingScript(false);
    }
  };

  const handleSendGeneratedToReviser = () => {
    if (!generatedScript) return;
    setRevTitle(generatedScript.title_ideas[0] || '');
    setRevTopic(generatedScript.topic || '');
    setRevNiche(generatedScript.niche || selectedNiche);
    setRevDurationSec(durationSec);
    if (writerStoryInfo.trim()) {
      setRevStoryInfo(writerStoryInfo.trim());
    }
    setRevDraftScript(generatedScript.full_voiceover_script);
    setRevSourceLabel('Dari hasil Script Writer');
    setRevisedResult(null);
    setReviseError(null);
    scriptReviserRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleAppendRevisionPreset = (instruction: string) => {
    setRevGoal((prev) => {
      const trimmed = prev.trim();
      if (!trimmed) return instruction;
      if (trimmed.includes(instruction)) return trimmed;
      return `${trimmed}\n- ${instruction}`;
    });
  };

  const handleReviseScript = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!revDraftScript.trim() || revisingScript) return;

    setRevisingScript(true);
    setReviseError(null);
    try {
      const result = await reviseScriptWithKnowledge({
        draftScript: revDraftScript.trim(),
        workingTitle: revTitle.trim() || undefined,
        niche: revNiche,
        topic: revTopic.trim() || undefined,
        storyInfo: revStoryInfo.trim() || undefined,
        targetDurationSec: revDurationSec,
        revisionGoal: revGoal.trim() || undefined,
        knowledgeSummary,
        bibleSummary: bibleDoc
          ? {
              markdown: bibleDoc.markdown,
              rules: bibleDoc.rules,
              blueprint: bibleDoc.blueprint,
            }
          : null,
        flopGuardrails: buildFlopGuardrailsPayload(),
        viralGuidelines: buildViralGuidelinesPayload(revDurationSec),
      });
      setRevisedResult(result);
      pushToast({
        type: 'success',
        title: 'Revisi skrip selesai',
        message: `${result.issues_found.length} kelemahan dibedah · ${result.revised_words} kata siap rekam.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Gagal merevisi draft skrip.';
      setReviseError(msg);
      pushToast({
        type: 'error',
        title: 'Revisi Skrip gagal',
        message: msg,
      });
    } finally {
      setRevisingScript(false);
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

  return (
    <div className="space-y-6">
      {/* Knowledge Amount & Pattern Summary Banner */}
      <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-lg font-semibold text-slate-100">
                Story Finder & Script Writer
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-mono tabular-nums font-semibold ${
                  isLocked
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                    : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
                Knowledge Amount: {knowledgeSummary.knowledgeAmount} analisa
              </span>
            </div>
            <p className="text-sm text-slate-400">
              Story Finder mencari 5 cerita detail terpercaya sesuai niche & filter topik dari hasil analisa. Script Writer merangkai skrip Shorts dari seluruh pola hasil bedah video Anda.
            </p>
            <p className="text-xs text-slate-500 font-mono tabular-nums">
              {knowledgeSummary.viralAndSemiViralAnalyzed} Viral/Semi-Viral teranalisa ·{' '}
              {knowledgeSummary.flopAnalyzed} FLOP teranalisa ·{' '}
              {knowledgeSummary.analyzedTopics.length} topik terdeteksi · reveal rata-rata{' '}
              {knowledgeSummary.avgRevealPositionPct}% · open loop rata-rata{' '}
              {knowledgeSummary.avgOpenLoops}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() =>
                scriptReviserRef.current?.scrollIntoView({
                  behavior: 'smooth',
                  block: 'start',
                })
              }
              className="inline-flex items-center gap-2 rounded-lg border border-violet-500/45 bg-violet-600/15 px-3.5 py-2 text-xs font-medium text-violet-200 hover:bg-violet-600/25 transition-colors whitespace-nowrap"
            >
              <Wand2 className="h-3.5 w-3.5 text-violet-400" />
              <span>Revisi Skrip</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveScreen('video_review')}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <Film className="h-3.5 w-3.5 text-blue-400" />
              <span>Upload &amp; Bedah Video</span>
            </button>
            {videos.length > 0 && unanalyzedCount > 0 && (
              <>
                <button
                  type="button"
                  disabled={quickDissecting}
                  onClick={() => void handleQuickDissect(10)}
                  className="inline-flex items-center gap-2 rounded-lg border border-blue-500/40 bg-blue-600/20 px-3.5 py-2 text-xs font-medium text-blue-200 hover:bg-blue-600/30 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {quickDissecting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Zap className="h-3.5 w-3.5 text-blue-400" />
                  )}
                  <span>
                    {quickDissecting && quickProgress
                      ? `Membedah ${quickProgress.done}/${quickProgress.total}...`
                      : `Batch Bedah Top ${Math.min(10, unanalyzedCount)}`}
                  </span>
                </button>
                {unanalyzedCount > 10 && (
                  <button
                    type="button"
                    disabled={quickDissecting}
                    onClick={() => void handleQuickDissect(0)}
                    className="inline-flex items-center gap-2 rounded-lg border border-violet-500/40 bg-violet-600/20 px-3.5 py-2 text-xs font-medium text-violet-200 hover:bg-violet-600/30 disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-violet-400" />
                    <span>Bedah Semua ({unanalyzedCount})</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {quickDissecting && quickProgress && (
          <div className="rounded-lg border border-blue-500/30 bg-blue-500/5 px-3.5 py-2.5 text-xs text-blue-200 flex items-center gap-2.5">
            <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0 text-blue-400" />
            <span className="truncate">
              Membedah video ({quickProgress.done}/{quickProgress.total}):{' '}
              {quickProgress.title || 'Menyiapkan...'}
            </span>
          </div>
        )}

        {/* Zero Knowledge Gate */}
        {isLocked ? (
          <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <Lock className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="text-sm font-semibold text-amber-200">
                  Knowledge Amount masih 0 — Story Finder (filter topik analisa) & Script Writer belum bisa menulis
                </p>
                <p className="text-xs text-amber-100/80 leading-relaxed">
                  Script Writer hanya menulis berdasarkan hasil bedah video yang sudah ada di workspace agar hook, pacing, dan struktur skrip mengikuti data nyata. Jalankan analisa minimal 1 video terlebih dahulu.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {videos.length > 0 ? (
                <button
                  type="button"
                  disabled={quickDissecting}
                  onClick={() => void handleQuickDissect(10)}
                  className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <Zap className="h-3.5 w-3.5" />
                  <span>
                    Batch Bedah Top {Math.min(10, unanalyzedCount)} Video
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setActiveScreen('channels')}
                  className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 transition-colors whitespace-nowrap"
                >
                  <Radio className="h-3.5 w-3.5" />
                  <span>Scrape Channel Dulu</span>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
            <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3">
              <p className="text-xs text-slate-500">Pola Hook Dominan</p>
              <p className="mt-1 text-xs font-medium text-slate-200">
                {knowledgeSummary.hookDistribution.length > 0
                  ? knowledgeSummary.hookDistribution
                      .slice(0, 3)
                      .map((h) => `${h.type} (${h.count})`)
                      .join(' · ')
                  : 'Belum terdeteksi'}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3">
              <p className="text-xs text-slate-500">Transisi & Retensi Terbanyak</p>
              <p className="mt-1 text-xs font-medium text-slate-200">
                {knowledgeSummary.topTransitions.length > 0
                  ? knowledgeSummary.topTransitions
                      .slice(0, 3)
                      .map((t) => `"${t.phrase}"`)
                      .join(' · ')
                  : knowledgeSummary.topRetentionDevices
                      .slice(0, 3)
                      .map((r) => r.device)
                      .join(' · ') || 'Pola transisi siap dipakai'}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3">
              <p className="text-xs text-slate-500">Budget Kata Rata-rata per Beat</p>
              <p className="mt-1 text-xs font-mono tabular-nums text-slate-200">
                Hook {knowledgeSummary.avgWordsPerSection.hook || 0}w · Konteks{' '}
                {knowledgeSummary.avgWordsPerSection.context || 0}w · Cerita{' '}
                {knowledgeSummary.avgWordsPerSection.story || 0}w · Twist{' '}
                {knowledgeSummary.avgWordsPerSection.twist || 0}w · Payoff{' '}
                {knowledgeSummary.avgWordsPerSection.payoff || 0}w
              </p>
            </div>
          </div>
        )}
      </section>

      {/* Section 1: Story Finder */}
      <section className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Globe className="h-4 w-4 text-emerald-400" />
              1. Story Finder — 5 Cerita Detail dari Sumber Terpercaya
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Menggunakan Google Search Grounding berdasarkan niche pilihan dan filter topik yang muncul dari hasil bedah video Anda.
            </p>
          </div>
          {bibleDoc && (
            <span className="text-xs text-emerald-300 font-mono shrink-0">
              YT Bible aktif terbaca
            </span>
          )}
        </div>

        <form onSubmit={handleFindStories} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="story-niche-select"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Niche Channel
              </label>
              <select
                id="story-niche-select"
                value={selectedNiche}
                disabled={isLocked}
                onChange={(e) => setSelectedNiche(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none disabled:opacity-50"
              >
                {availableNiches.map((niche) => (
                  <option key={niche} value={niche}>
                    {niche}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="story-angle-input"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Sudut Pandang / Kata Kunci Tambahan (Opsional)
              </label>
              <input
                id="story-angle-input"
                type="text"
                disabled={isLocked}
                value={customAngle}
                onChange={(e) => setCustomAngle(e.target.value)}
                placeholder="Mis. eksperimen psikologi 1970an, kasus nyata di Indonesia..."
                className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none disabled:opacity-50"
              />
            </div>
          </div>

          {/* Topic filter chips generated from analyzed videos */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-medium text-slate-300">
                Filter Topik dari Hasil Analisa ({knowledgeSummary.analyzedTopics.length}{' '}
                topik)
              </span>
              {knowledgeSummary.analyzedTopics.length > 0 && (
                <span className="text-xs text-slate-500">
                  Klik topik untuk memfilter pencarian cerita
                </span>
              )}
            </div>

            {knowledgeSummary.analyzedTopics.length === 0 ? (
              <p className="text-xs text-slate-500 rounded-lg border border-dashed border-slate-800 bg-[#0B0F17] px-3 py-2.5">
                Belum ada topik hasil analisa. Jalankan analisa video terlebih dahulu agar filter topik tersedia.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {knowledgeSummary.analyzedTopics.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setSelectedTopicFilter('ALL')}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
                      selectedTopicFilter === 'ALL'
                        ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                        : 'border-slate-700 bg-[#0B0F17] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Semua Topik Teranalisa ({knowledgeSummary.knowledgeAmount})
                  </button>
                )}
                {knowledgeSummary.analyzedTopics.map((t) => {
                  const active = selectedTopicFilter === t.topic;
                  return (
                    <button
                      key={t.topic}
                      type="button"
                      onClick={() => setSelectedTopicFilter(t.topic)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors tabular-nums ${
                        active
                          ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                          : 'border-slate-700 bg-[#0B0F17] text-slate-300 hover:bg-slate-800/70'
                      }`}
                    >
                      {t.topic} · {t.count} video · rata-rata{' '}
                      {formatCompactNumber(t.avgViews)}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={isLocked || findingStories}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {findingStories ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Globe className="h-4 w-4" />
              )}
              <span>
                {findingStories
                  ? 'Mencari 5 Cerita Terpercaya...'
                  : 'Cari 5 Cerita Detail'}
              </span>
            </button>
            {isLocked && (
              <span className="text-xs text-amber-300">
                Butuh Knowledge Amount minimal 1 analisa untuk mengaktifkan Story Finder.
              </span>
            )}
          </div>
        </form>

        {storyError && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
            <span>{storyError}</span>
          </div>
        )}

        {storyResult && storyResult.stories.length > 0 && (
          <div className="space-y-4 pt-2 border-t border-slate-800/80">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
              <span>
                Menampilkan{' '}
                <strong className="text-slate-100 tabular-nums">
                  {storyResult.stories.length}
                </strong>{' '}
                cerita detail · Niche: {storyResult.niche} · Topik:{' '}
                {storyResult.topic_filter}
              </span>
              <span className="font-mono text-slate-500">{storyResult.model}</span>
            </div>

            <div className="space-y-3">
              {storyResult.stories.map((story, idx) => {
                const isSelected = selectedStory?.id === story.id;
                return (
                  <article
                    key={story.id}
                    className={`rounded-xl border p-4 space-y-3 transition-colors ${
                      isSelected
                        ? 'border-blue-500/60 bg-blue-950/15'
                        : 'border-slate-800 bg-[#0B0F17]'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <p className="text-xs font-mono text-emerald-400 tabular-nums">
                          Cerita #{idx + 1} · {story.topic} · {story.niche}
                        </p>
                        <h3 className="text-sm font-semibold text-slate-100">
                          {story.title}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleAttachStoryToWriter(story)}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium shrink-0 transition-colors ${
                          isSelected
                            ? 'bg-blue-600 text-white'
                            : 'border border-blue-500/40 bg-blue-600/15 text-blue-300 hover:bg-blue-600/25'
                        }`}
                      >
                        <PenTool className="h-3.5 w-3.5" />
                        <span>
                          {isSelected ? 'Terpilih di Script Writer' : 'Pakai di Script Writer'}
                        </span>
                      </button>
                    </div>

                    <div className="rounded-lg border border-slate-800/90 bg-[#111622] px-3 py-2 text-xs text-slate-300">
                      <span className="font-semibold text-blue-300">Sudut Hook: </span>
                      {story.hook_angle}
                    </div>

                    <p className="text-sm text-slate-200 leading-relaxed whitespace-pre-line">
                      {story.detailed_story}
                    </p>

                    {story.key_facts.length > 0 && (
                      <div className="space-y-1">
                        <p className="text-xs font-medium text-slate-400">Fakta Kunci:</p>
                        <ul className="list-disc pl-4 space-y-0.5 text-xs text-slate-300">
                          {story.key_facts.map((fact, fIdx) => (
                            <li key={fIdx}>{fact}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-slate-800/80 text-xs">
                      <span className="text-slate-400">
                        <strong className="text-slate-300">Kredibilitas:</strong>{' '}
                        {story.credibility_note}
                      </span>
                    </div>

                    {story.sources.length > 0 && (
                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        <span className="text-xs text-slate-500">Sumber:</span>
                        {story.sources.map((src, sIdx) => (
                          <a
                            key={`${src.uri}-${sIdx}`}
                            href={src.uri}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 hover:underline"
                          >
                            <ExternalLink className="h-3 w-3 shrink-0" />
                            <span>{src.title || src.uri}</span>
                          </a>
                        ))}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>

            {storyResult.grounding_sources.length > 0 && (
              <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3.5 space-y-2">
                <p className="text-xs font-medium text-slate-400">
                  Indeks Sumber Google Search Grounding ({storyResult.grounding_sources.length}):
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                  {storyResult.grounding_sources.map((src, idx) => (
                    <a
                      key={`${src.uri}-${idx}`}
                      href={src.uri}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300 hover:underline"
                    >
                      <ExternalLink className="h-3 w-3 shrink-0" />
                      <span>{src.title || src.uri}</span>
                    </a>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Section 2: Script Writer */}
      <section
        ref={scriptWriterRef}
        className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-blue-400" />
              2. Script Writer — Berbasis {knowledgeSummary.knowledgeAmount} Hasil Analisa
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Menggabungkan seluruh pola hook, posisi reveal, open loop, frasa transisi, dan twist dari {knowledgeSummary.knowledgeAmount} video yang telah dibedah.
            </p>
          </div>
          {bibleDoc && (
            <span className="text-xs text-slate-400 font-mono shrink-0">
              {bibleDoc.rules.length} aturan YT Bible aktif
            </span>
          )}
        </div>

        {isLocked ? (
          <div className="rounded-xl border border-dashed border-slate-700 bg-[#0B0F17] p-8 text-center space-y-2">
            <Lock className="mx-auto h-8 w-8 text-amber-400" />
            <p className="text-sm font-semibold text-slate-100">
              Script Writer Terkunci (Knowledge Amount: 0)
            </p>
            <p className="text-xs text-slate-400 max-w-lg mx-auto">
              Belum ada hasil analisa video di workspace. Script Writer baru bisa menulis setelah minimal 1 video selesai dibedah sehingga semua pola retensi diambil dari data analisa Anda.
            </p>
          </div>
        ) : (
          <form onSubmit={handleWriteScript} className="space-y-4">
            {viralStats.totalCount > 0 && (
              <div className="rounded-lg border border-slate-800 bg-[#0B0F17] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <p className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
                    <Target className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                    Kriteria Topik Viral &amp; Guidelines Penulisan Skrip Aktif
                  </p>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    <span>
                      Durasi ideal {viralStats.recommendedDurationRange.min}–
                      {viralStats.recommendedDurationRange.max}d ·{' '}
                      {viralStats.avgWordsWinner > 0
                        ? `~${viralStats.avgWordsWinner} kata`
                        : `${viralStats.dissectedCount} video dibedah`}
                    </span>
                    {viralStats.topicLeaderboard[0]
                      ? ` · Top topik: ${viralStats.topicLeaderboard[0].topic} (${viralStats.topicLeaderboard[0].winnerRatePct}% menang)`
                      : ''}
                    {viralStats.hookLeaderboard[0]
                      ? ` · Hook top: ${viralStats.hookLeaderboard[0].type}`
                      : ''}
                    {viralStats.payoffLeaderboard[0]
                      ? ` · Payoff top: ${viralStats.payoffLeaderboard[0].type}`
                      : ''}
                    {cachedViralGuidelines
                      ? ` · ${cachedViralGuidelines.viral_topic_criteria.length} kriteria AI & ${cachedViralGuidelines.hook_formulas.length} formula hook diterapkan`
                      : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={openViralGuidelinesScreen}
                  className="text-xs font-medium text-emerald-300 hover:text-emerald-200 whitespace-nowrap shrink-0"
                >
                  Lihat Guidelines Skrip →
                </button>
              </div>
            )}

            <div className="rounded-lg border border-slate-800 bg-[#0B0F17] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <p className="text-xs font-semibold text-rose-300 flex items-center gap-1.5">
                  <ShieldAlert className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                  Guardrail Anti-FLOP &amp; Aturan NO-NO Payoff Aktif
                </p>
                <p className="text-xs text-slate-400 leading-relaxed">
                  <span>
                    Dilarang keras penutup kesimpulan/recap (&ldquo;Jadi...&rdquo;, &ldquo;Kesimpulannya...&rdquo;, &ldquo;Intinya...&rdquo;) MAUPUN pertanyaan penutup (&ldquo;?&rdquo;, &ldquo;Menurut kalian...?&rdquo;) — payoff wajib pernyataan fakta/konsekuensi terakhir atau ironi tajam.
                  </span>
                  {highRiskTopics.length > 0 && (
                    <span>
                      {' '}
                      · Topik rawan FLOP:{' '}
                      {highRiskTopics
                        .slice(0, 3)
                        .map((t) => `${t.topic} (${t.flopRatePct}%)`)
                        .join(' · ')}
                    </span>
                  )}
                  {cachedFlopAudit?.no_no_rules?.length ? (
                    <span>
                      {' '}
                      · {cachedFlopAudit.no_no_rules.length} aturan NO-NO Audit FLOP aktif
                    </span>
                  ) : null}
                </p>
              </div>
              <button
                type="button"
                onClick={openFlopAuditScreen}
                className="text-xs font-medium text-rose-300 hover:text-rose-200 whitespace-nowrap shrink-0"
              >
                Lihat Audit NO-NO →
              </button>
            </div>

            {selectedStory && (
              <div className="rounded-lg border border-blue-500/35 bg-blue-500/10 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-mono text-blue-300">
                    Cerita Referensi Aktif dari Story Finder
                  </p>
                  <p className="text-sm font-medium text-slate-100 truncate">
                    {selectedStory.title}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedStory(null)}
                  className="text-xs font-medium text-slate-300 hover:text-white border border-slate-700 bg-[#0B0F17] rounded-md px-2.5 py-1.5 shrink-0"
                >
                  Lepas Cerita
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label
                  htmlFor="writer-topic"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Topik Utama Skrip
                </label>
                <input
                  id="writer-topic"
                  type="text"
                  value={writerTopic}
                  onChange={(e) => setWriterTopic(e.target.value)}
                  placeholder="Pilih topik atau ketik topik khusus..."
                  className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="writer-style"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Gaya Penyampaian
                </label>
                <select
                  id="writer-style"
                  value={scriptStyle}
                  onChange={(e) => setScriptStyle(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                >
                  {SCRIPT_STYLES.map((style) => (
                    <option key={style} value={style}>
                      {style}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-300 mb-1.5">
                  Target Durasi Shorts
                </span>
                <div className="flex gap-2">
                  {DURATION_OPTIONS.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setDurationSec(sec)}
                      className={`flex-1 rounded-lg border py-2 text-xs font-mono tabular-nums font-medium transition-colors ${
                        durationSec === sec
                          ? 'border-blue-500/60 bg-blue-600/20 text-blue-200'
                          : 'border-slate-700 bg-[#0B0F17] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {sec} dtk
                    </button>
                  ))}
                </div>
                <p className="mt-1 text-[11px] font-mono text-slate-400 tabular-nums">
                  Target panjang: {Math.round(durationSec * 2.3)}–{Math.round(durationSec * 2.85)} kata (~
                  {Math.round(durationSec * 2.55)} kata)
                </p>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="writer-story-info"
                  className="block text-xs font-medium text-slate-300"
                >
                  Informasi Cerita (Referensi Fakta, Kronologi, Angka &amp; Twist)
                </label>
                {writerStoryInfo.trim() && (
                  <button
                    type="button"
                    onClick={() => setWriterStoryInfo('')}
                    className="text-[11px] text-slate-400 hover:text-slate-200"
                  >
                    Kosongkan info
                  </button>
                )}
              </div>
              <textarea
                id="writer-story-info"
                rows={4}
                value={writerStoryInfo}
                onChange={(e) => setWriterStoryInfo(e.target.value)}
                placeholder="Tempel detail cerita, kronologi kejadian, fakta unik, angka, tokoh, atau twist asli di sini agar penulis menjadikannya referensi utama tanpa mengarang fakta..."
                className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] p-3 text-sm text-slate-100 placeholder:text-slate-500 leading-relaxed focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="writer-prompt"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Catatan / Arahan Tambahan untuk Penulis (Opsional)
              </label>
              <textarea
                id="writer-prompt"
                rows={2}
                value={writerPrompt}
                onChange={(e) => setWriterPrompt(e.target.value)}
                placeholder="Mis. buat hook 2 detik pertama sangat kontras, bahasa Indonesia santai tapi tajam, akhiri dengan twist ironis bukan recap..."
                className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={writingScript}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 transition-colors"
            >
              {writingScript ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <PenTool className="h-4 w-4" />
              )}
              <span>
                {writingScript
                  ? 'Merangkai Skrip dari Hasil Analisa...'
                  : `Tulis Skrip (${knowledgeSummary.knowledgeAmount} Analisa)`}
              </span>
            </button>
          </form>
        )}

        {scriptError && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
            <span>{scriptError}</span>
          </div>
        )}

        {generatedScript && (
          <div className="space-y-5 pt-3 border-t border-slate-800/80">
            {/* Script Meta & Knowledge Summary */}
            <div className="rounded-xl border border-slate-800 bg-[#0B0F17] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-mono text-emerald-300 tabular-nums">
                  <FileCheck2 className="h-4 w-4 text-emerald-400" />
                  <span>
                    Dibuat dari Knowledge Amount: {generatedScript.knowledge_amount} analisa ·{' '}
                    {generatedScript.total_words} kata · ~
                    {generatedScript.estimated_duration_sec} dtk
                  </span>
                </div>
                <span className="text-xs font-mono text-slate-500">
                  {generatedScript.model}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="rounded-lg border border-blue-500/30 bg-blue-950/15 px-3 py-2">
                  <span className="text-[11px] font-mono text-blue-300 block">
                    Hook yang Dipakai
                  </span>
                  <span className="text-xs font-semibold text-slate-100">
                    {generatedScript.hook_type_used || 'Hook Pembuka'}
                  </span>
                </div>
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/15 px-3 py-2">
                  <span className="text-[11px] font-mono text-emerald-300 block">
                    Payoff yang Dipakai (Non-Recap)
                  </span>
                  <span className="text-xs font-semibold text-slate-100">
                    {generatedScript.payoff_type_used || 'Payoff Penutup Tajam'}
                  </span>
                </div>
              </div>

              <p className="text-xs text-slate-300 leading-relaxed">
                {generatedScript.knowledge_used_summary}
              </p>

              {generatedScript.applied_patterns.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-slate-400">
                    Pola Analisa yang Diterapkan:
                  </p>
                  <ul className="list-disc pl-4 space-y-0.5 text-xs text-slate-300">
                    {generatedScript.applied_patterns.map((p, idx) => (
                      <li key={idx}>{p}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* 3 Title Ideas */}
            {generatedScript.title_ideas.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-slate-400">
                  Opsi Judul Shorts (klik salin):
                </p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {generatedScript.title_ideas.map((title, idx) => {
                    const key = `title_${idx}`;
                    const copied = copiedKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleCopy(key, title)}
                        className="text-left rounded-lg border border-slate-800 bg-[#0B0F17] hover:border-slate-700 p-3 flex items-start justify-between gap-2 transition-colors"
                      >
                        <span className="text-xs font-medium text-slate-100 leading-snug">
                          {title}
                        </span>
                        {copied ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5 text-slate-500 shrink-0 mt-0.5" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Beat-by-Beat Sections */}
            <div className="space-y-2.5">
              <p className="text-xs font-medium text-slate-400">
                Struktur Beat-by-Beat:
              </p>
              <div className="space-y-2.5">
                {generatedScript.sections.map((sec, idx) => (
                  <div
                    key={`${sec.name}-${idx}`}
                    className="rounded-xl border border-slate-800 bg-[#0B0F17] p-4 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-blue-300">
                        {SECTION_LABELS[sec.name] || sec.name}
                      </span>
                      <span className="font-mono tabular-nums text-slate-500">
                        {sec.start_pct}% – {sec.end_pct}% · {sec.pacing_note}
                      </span>
                    </div>
                    <p className="text-sm text-slate-100 leading-relaxed whitespace-pre-line">
                      {sec.text}
                    </p>
                    {sec.visual_cue && (
                      <p className="text-xs text-slate-400">
                        <strong className="text-slate-300">Arahan Visual:</strong>{' '}
                        {sec.visual_cue}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* Full Voiceover Script */}
            <div className="rounded-xl border border-slate-800 bg-[#0B0F17] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-100">
                  Naskah Voiceover Lengkap (Siap Rekam)
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSendGeneratedToReviser}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-violet-500/45 bg-violet-600/15 px-3 py-1.5 text-xs font-medium text-violet-200 hover:bg-violet-600/25 transition-colors"
                  >
                    <Wand2 className="h-3.5 w-3.5" />
                    <span>Revisi Skrip Ini</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy('full_script', generatedScript.full_voiceover_script)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors"
                  >
                    {copiedKey === 'full_script' ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {copiedKey === 'full_script'
                        ? 'Tersalin!'
                        : 'Salin Naskah Lengkap'}
                    </span>
                  </button>
                </div>
              </div>
              <pre className="whitespace-pre-wrap font-sans text-sm text-slate-200 leading-relaxed">
                {generatedScript.full_voiceover_script}
              </pre>
            </div>

            {generatedScript.sources_cited.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="text-slate-400">Sumber Referensi Cerita:</span>
                {generatedScript.sources_cited.map((src, idx) => (
                  <a
                    key={`${src.uri}-${idx}`}
                    href={src.uri}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 hover:underline"
                  >
                    <ExternalLink className="h-3 w-3 shrink-0" />
                    <span>{src.title || src.uri}</span>
                  </a>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Section 3: Script Reviser */}
      <section
        ref={scriptReviserRef}
        className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-100 flex items-center gap-2">
              <Wand2 className="h-4 w-4 text-violet-400" />
              3. Revisi Skrip — Audit Kelemahan &amp; Tulis Ulang Agar Viral
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Tempel draft skrip Anda (atau kirim dari Library Skrip / Script Writer) untuk dibedah kelemahannya, dibersihkan dari pola FLOP, dan ditulis ulang sesuai standar pemenang workspace.
            </p>
          </div>
          <span className="text-xs font-mono text-violet-300 shrink-0 tabular-nums">
            {knowledgeSummary.knowledgeAmount > 0
              ? `Terhubung ${knowledgeSummary.knowledgeAmount} analisa workspace`
              : 'Standar Retensi Shorts Aktif'}
          </span>
        </div>

        {revSourceLabel && (
          <div className="rounded-lg border border-violet-500/35 bg-violet-500/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-violet-200">
              <strong>Sumber draft:</strong> {revSourceLabel}
            </span>
            <button
              type="button"
              onClick={() => setRevSourceLabel('')}
              className="text-violet-300 hover:text-white underline"
            >
              Tutup info sumber
            </button>
          </div>
        )}

        <form onSubmit={handleReviseScript} className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label
                htmlFor="rev-title-input"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Judul Rencana / Video (Opsional)
              </label>
              <input
                id="rev-title-input"
                type="text"
                value={revTitle}
                onChange={(e) => setRevTitle(e.target.value)}
                placeholder="Mis. Kenapa 90% Orang Gagal..."
                className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="rev-niche-select"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Niche Konten
              </label>
              <select
                id="rev-niche-select"
                value={revNiche}
                onChange={(e) => setRevNiche(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-100 focus:border-violet-500 focus:outline-none"
              >
                {availableNiches.map((niche) => (
                  <option key={niche} value={niche}>
                    {niche}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-300 mb-1.5">
                Target Durasi Revisi
              </span>
              <div className="flex gap-2">
                {DURATION_OPTIONS.map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => setRevDurationSec(sec)}
                    className={`flex-1 rounded-lg border py-2 text-xs font-mono tabular-nums font-medium transition-colors ${
                      revDurationSec === sec
                        ? 'border-violet-500/60 bg-violet-600/20 text-violet-200'
                        : 'border-slate-700 bg-[#0B0F17] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {sec} dtk
                  </button>
                ))}
              </div>
              <p className="mt-1 text-[11px] font-mono text-slate-400 tabular-nums">
                Target panjang: {Math.round(revDurationSec * 2.3)}–{Math.round(revDurationSec * 2.85)} kata (~
                {Math.round(revDurationSec * 2.55)} kata)
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="rev-topic-input"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Topik Spesifik (Opsional)
              </label>
              <input
                id="rev-topic-input"
                type="text"
                value={revTopic}
                onChange={(e) => setRevTopic(e.target.value)}
                placeholder="Mis. Psikologi Keputusan, Misteri Sejarah..."
                className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-500 focus:outline-none"
              />
            </div>

            <div>
              <span className="block text-xs font-medium text-slate-300 mb-1.5">
                Preset Fokus Revisi Cepat
              </span>
              <div className="flex flex-wrap gap-1.5">
                {REVISION_PRESETS.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => handleAppendRevisionPreset(preset.instruction)}
                    className="rounded-md border border-slate-700 bg-[#0B0F17] px-2.5 py-1.5 text-[11px] font-medium text-slate-300 hover:border-violet-500/50 hover:text-violet-200 transition-colors"
                  >
                    + {preset.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="rev-story-info-input"
                className="block text-xs font-medium text-slate-300"
              >
                Informasi Cerita (Referensi Fakta, Kronologi &amp; Detail Asli — Opsional)
              </label>
              {revStoryInfo.trim() && (
                <button
                  type="button"
                  onClick={() => setRevStoryInfo('')}
                  className="text-[11px] text-slate-400 hover:text-slate-200"
                >
                  Kosongkan info
                </button>
              )}
            </div>
            <textarea
              id="rev-story-info-input"
              rows={3}
              value={revStoryInfo}
              onChange={(e) => setRevStoryInfo(e.target.value)}
              placeholder="Tempel detail fakta, kronologi kejadian, angka, atau latar belakang cerita asli sebagai rujukan saat AI merevisi hook & payoff (agar tetap akurat dan tidak mengarang detail)..."
              className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] p-3 text-sm text-slate-100 placeholder:text-slate-500 leading-relaxed focus:border-violet-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="rev-goal-input"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              Fokus / Catatan Revisi (Opsional)
            </label>
            <textarea
              id="rev-goal-input"
              rows={2}
              value={revGoal}
              onChange={(e) => setRevGoal(e.target.value)}
              placeholder="Mis. buat hook 2 detik pertama jauh lebih nendang, hilangkan penutup 'Jadi...' yang mengulang cerita, pertahankan fakta utamanya..."
              className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-violet-500 focus:outline-none"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label
                htmlFor="rev-draft-textarea"
                className="block text-xs font-medium text-slate-300"
              >
                Draft Skrip yang Akan Direvisi
              </label>
              <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                {revDraftScript.trim()
                  ? `${revDraftScript.trim().split(/\s+/).length} kata (~${Math.max(
                      1,
                      Math.round(revDraftScript.trim().split(/\s+/).length / 2.6)
                    )} dtk)`
                  : '0 kata'}
              </span>
            </div>
            <textarea
              id="rev-draft-textarea"
              rows={6}
              value={revDraftScript}
              onChange={(e) => setRevDraftScript(e.target.value)}
              placeholder="Tempel draft naskah Shorts Anda di sini..."
              className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] p-3.5 text-sm text-slate-100 placeholder:text-slate-500 leading-relaxed focus:border-violet-500 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={!revDraftScript.trim() || revisingScript}
              className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-violet-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {revisingScript ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Wand2 className="h-4 w-4" />
              )}
              <span>
                {revisingScript
                  ? 'Mengaudit & Merevisi Skrip...'
                  : 'Audit & Revisi Skrip Sekarang'}
              </span>
            </button>
            {revDraftScript.trim() && (
              <button
                type="button"
                disabled={revisingScript}
                onClick={() => {
                  setRevDraftScript('');
                  setRevSourceLabel('');
                }}
                className="rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs font-medium text-slate-300 hover:text-white transition-colors"
              >
                Bersihkan Draft
              </button>
            )}
          </div>
        </form>

        {reviseError && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200 flex items-start gap-2">
            <AlertCircle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
            <span>{reviseError}</span>
          </div>
        )}

        {revisedResult && (
          <div className="space-y-5 pt-4 border-t border-slate-800/80">
            {/* Summary & Readiness Before */}
            <div className="rounded-xl border border-slate-800 bg-[#0B0F17] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${
                      revisedResult.readiness_before === 'Siap Viral'
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                        : revisedResult.readiness_before === 'Butuh Revisi Ringan'
                        ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                        : 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                    }`}
                  >
                    Draft Awal: {revisedResult.readiness_before}
                  </span>
                  <span className="text-xs font-mono text-slate-300 tabular-nums">
                    {revisedResult.original_words} kata{' '}
                    <ArrowRight className="inline h-3 w-3 text-violet-400 mx-0.5" />{' '}
                    <strong className="text-emerald-300">
                      {revisedResult.revised_words} kata
                    </strong>{' '}
                    (~{revisedResult.estimated_duration_sec} dtk)
                  </span>
                </div>
                <span className="text-xs font-mono text-slate-500">
                  {revisedResult.model} · {revisedResult.knowledge_amount} analisa
                </span>
              </div>

              {(revisedResult.hook_type_used || revisedResult.payoff_type_used) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div className="rounded-lg border border-violet-500/30 bg-violet-950/15 px-3 py-2">
                    <span className="text-[11px] font-mono text-violet-300 block">
                      Hook Hasil Revisi
                    </span>
                    <span className="text-xs font-semibold text-slate-100">
                      {revisedResult.hook_type_used || 'Hook Pembuka'}
                    </span>
                  </div>
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/15 px-3 py-2">
                    <span className="text-[11px] font-mono text-emerald-300 block">
                      Payoff Hasil Revisi (Non-Recap)
                    </span>
                    <span className="text-xs font-semibold text-slate-100">
                      {revisedResult.payoff_type_used || 'Payoff Penutup Tajam'}
                    </span>
                  </div>
                </div>
              )}

              <p className="text-sm text-slate-200 leading-relaxed">
                {revisedResult.diagnosis_summary}
              </p>

              {revisedResult.applied_guidelines.length > 0 && (
                <div className="space-y-1">
                  <p className="text-xs font-medium text-slate-400">
                    Standar &amp; Pola yang Diterapkan:
                  </p>
                  <ul className="list-disc pl-4 space-y-0.5 text-xs text-slate-300">
                    {revisedResult.applied_guidelines.map((g, i) => (
                      <li key={i}>{g}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* Issues Found */}
            {revisedResult.issues_found.length > 0 && (
              <div className="space-y-2.5">
                <p className="text-xs font-medium text-slate-400">
                  Kelemahan Draft Asli yang Diperbaiki ({revisedResult.issues_found.length}):
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {revisedResult.issues_found.map((issue, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-slate-100">{issue.area}</span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                            issue.severity === 'kritis'
                              ? 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                              : issue.severity === 'tinggi'
                              ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                              : 'border-slate-600 bg-slate-800 text-slate-300'
                          }`}
                        >
                          {issue.severity}
                        </span>
                      </div>
                      <p className="text-xs text-rose-200/90 leading-relaxed">
                        <strong>Masalah:</strong> {issue.problem}
                      </p>
                      <p className="text-xs text-slate-400 leading-relaxed">
                        <strong>Patokan Data:</strong> {issue.data_benchmark}
                      </p>
                      <p className="text-xs text-emerald-300 leading-relaxed">
                        <strong>Perbaikan:</strong> {issue.fix_applied}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Before vs After Changes */}
            {revisedResult.changes_made.length > 0 && (
              <div className="space-y-2.5">
                <p className="text-xs font-medium text-slate-400">
                  Perbandingan Sebelum vs Sesudah Revisi:
                </p>
                <div className="space-y-2.5">
                  {revisedResult.changes_made.map((ch, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3.5 space-y-2"
                    >
                      <p className="text-xs font-semibold text-violet-300">{ch.part}</p>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                        <div className="rounded border border-rose-500/25 bg-rose-950/15 p-2.5">
                          <span className="block text-[10px] font-semibold uppercase text-rose-300 mb-1">
                            Sebelum
                          </span>
                          <p className="text-slate-300 leading-relaxed">
                            {ch.before_excerpt}
                          </p>
                        </div>
                        <div className="rounded border border-emerald-500/25 bg-emerald-950/15 p-2.5">
                          <span className="block text-[10px] font-semibold uppercase text-emerald-300 mb-1">
                            Sesudah
                          </span>
                          <p className="text-slate-100 leading-relaxed">
                            {ch.after_excerpt}
                          </p>
                        </div>
                      </div>
                      <p className="text-xs text-slate-400">
                        <strong className="text-slate-300">Alasan:</strong> {ch.reason}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 3 Hook Alternatives */}
            {revisedResult.hook_alternatives.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-slate-400">
                  3 Opsi Hook 0–3 Detik Pengganti (klik untuk salin):
                </p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {revisedResult.hook_alternatives.map((h, idx) => {
                    const key = `rev_hook_${idx}`;
                    const copied = copiedKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleCopy(key, h.hook_line)}
                        className="text-left rounded-lg border border-slate-800 bg-[#0B0F17] hover:border-violet-500/50 p-3 space-y-1.5 transition-colors"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-violet-300">
                            {h.angle_name}
                          </span>
                          {copied ? (
                            <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                          ) : (
                            <Copy className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                          )}
                        </div>
                        <p className="text-xs font-medium text-slate-100 leading-snug">
                          &ldquo;{h.hook_line}&rdquo;
                        </p>
                        <p className="text-[11px] text-slate-400 leading-snug">
                          {h.why_better}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 3 Title Ideas */}
            {revisedResult.revised_title_ideas.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-slate-400">
                  Rekomendasi Judul Setelah Revisi (klik salin):
                </p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  {revisedResult.revised_title_ideas.map((title, idx) => {
                    const key = `rev_title_${idx}`;
                    const copied = copiedKey === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleCopy(key, title)}
                        className="text-left rounded-lg border border-slate-800 bg-[#0B0F17] hover:border-slate-700 p-3 flex items-start justify-between gap-2 transition-colors"
                      >
                        <span className="text-xs font-medium text-slate-100 leading-snug">
                          {title}
                        </span>
                        {copied ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />
                        ) : (
                          <Copy className="h-3.5 w-3.5 text-slate-500 shrink-0 mt-0.5" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Revised Beat-by-Beat */}
            {revisedResult.revised_sections.length > 0 && (
              <div className="space-y-2.5">
                <p className="text-xs font-medium text-slate-400">
                  Struktur Beat-by-Beat Hasil Revisi:
                </p>
                <div className="space-y-2.5">
                  {revisedResult.revised_sections.map((sec, idx) => (
                    <div
                      key={`rev-${sec.name}-${idx}`}
                      className="rounded-xl border border-slate-800 bg-[#0B0F17] p-4 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-violet-300">
                          {SECTION_LABELS[sec.name] || sec.name}
                        </span>
                        <span className="font-mono tabular-nums text-slate-500">
                          {sec.start_pct}% – {sec.end_pct}%
                          {sec.pacing_note ? ` · ${sec.pacing_note}` : ''}
                        </span>
                      </div>
                      <p className="text-sm text-slate-100 leading-relaxed whitespace-pre-line">
                        {sec.text}
                      </p>
                      {sec.visual_cue && (
                        <p className="text-xs text-slate-400">
                          <strong className="text-slate-300">Arahan Visual:</strong>{' '}
                          {sec.visual_cue}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Full Revised Voiceover Script */}
            <div className="rounded-xl border border-violet-500/30 bg-[#0B0F17] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-100">
                  Naskah Voiceover Lengkap Hasil Revisi (Siap Rekam)
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setRevDraftScript(revisedResult.revised_full_script);
                      setRevSourceLabel('Iterasi lanjutan dari hasil revisi sebelumnya');
                      scriptReviserRef.current?.scrollIntoView({
                        behavior: 'smooth',
                        block: 'start',
                      });
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors"
                  >
                    <Wand2 className="h-3.5 w-3.5 text-violet-400" />
                    <span>Revisi Skrip Hasil Ini Lagi</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleCopy('revised_full_script', revisedResult.revised_full_script)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-violet-500 transition-colors"
                  >
                    {copiedKey === 'revised_full_script' ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {copiedKey === 'revised_full_script'
                        ? 'Tersalin!'
                        : 'Salin Naskah Revisi'}
                    </span>
                  </button>
                </div>
              </div>
              <pre className="whitespace-pre-wrap font-sans text-sm text-slate-200 leading-relaxed">
                {revisedResult.revised_full_script}
              </pre>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
