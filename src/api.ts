import { doc, getDoc } from 'firebase/firestore';
import {
  STARTER_NICHE_SEED,
  VERIFIED_STARTER_CHANNELS,
  VERIFIED_STARTER_VIDEOS,
} from './data/verifiedStarterDataset';
import { auth, db, getAuthBearerToken } from './lib/firebase';
import {
  createJobDoc,
  deleteChannelAndVideosDoc,
  getAllUserVideosDoc,
  getAllVideoDetailsMap,
  getBibleDoc,
  getChannelDoc,
  getChannelVideosDoc,
  getVideoDetailDoc,
  saveBibleDoc,
  saveVideosBatch,
  updateChannelMetricsDoc,
  updateJobDoc,
  updateVideosBatch,
  upsertChannelDoc,
  upsertNicheDoc,
  upsertVideoDetailDoc,
} from './lib/firestoreStore';
import {
  AddChannelPayload,
  AppSettings,
  BibleResponse,
  BibleScope,
  Channel,
  CompareChannelStats,
  CompareStatsResponse,
  DecisionEvaluation,
  DeepResearchStatus,
  FlopAuditReport,
  FlopTopicRisk,
  GeminiQuotaSnapshot,
  GeneratedScriptResult,
  HookPerformanceStat,
  JobPollResponse,
  JobStatus,
  LocalFlopDiagnostics,
  LocalViralGuidelinesStats,
  NicheItem,
  PayoffPerformanceStat,
  RevisedScriptResult,
  SearchGroundingResponse,
  StartJobPayload,
  StartJobResponse,
  StoryFinderResponse,
  StoryFinderStory,
  UploadedVideoReviewReport,
  VerifyChannelResult,
  VideoDetailRecord,
  VideoDetailResponse,
  VideoDissection,
  VideoSummary,
  ViralGuidelinesReport,
  ViralTopicStat,
} from './types';
import {
  detectTopicFromText,
  formatChannelDisplayName,
  parseYouTubeChannelInput,
} from './utils/youtube';
import { classifyVideoLabelByViews, formatVideoLabel } from './utils/format';

export const DEFAULT_SETTINGS: AppSettings = {
  viralThreshold: 2.0,
  flopThreshold: 0.5,
};

const quotaListeners = new Set<() => void>();

export function subscribeGeminiQuotaRefresh(listener: () => void): () => void {
  quotaListeners.add(listener);
  return () => {
    quotaListeners.delete(listener);
  };
}

function notifyGeminiQuotaRefresh(): void {
  for (const listener of quotaListeners) {
    try {
      listener();
    } catch {
      // Ignore listener errors
    }
  }
}

function urlUsesGemini(url: string): boolean {
  return (
    (url.startsWith('/api/gemini/') && url !== '/api/gemini/quota') ||
    url === '/api/youtube/batch-transcripts' ||
    url === '/api/youtube/video-info'
  );
}

async function authFetch(
  url: string,
  options: RequestInit = {},
  timeoutMs = 30000
): Promise<Response> {
  const token = await getAuthBearerToken();
  const method = (options.method || 'GET').toUpperCase();
  const maxAttempts = method === 'GET' ? 2 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        ...options,
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          ...(options.headers || {}),
        },
      });
      const contentType = res.headers.get('content-type') || '';
      if (
        attempt + 1 < maxAttempts &&
        res.status === 200 &&
        contentType.toLowerCase().includes('text/html')
      ) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      return res;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error(
          `Permintaan ke server timeout setelah ${Math.round(timeoutMs / 1000)} detik. Silakan coba lagi.`
        );
      }
      throw err;
    } finally {
      window.clearTimeout(timer);
      if (urlUsesGemini(url)) {
        notifyGeminiQuotaRefresh();
      }
    }
  }
  throw new Error('Gagal menghubungi server.');
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const text = await res.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    if (res.status === 413) {
      throw new Error('Ukuran payload melebihi batas request server (HTTP 413).');
    }
    const trimmed = text.trimStart();
    if (trimmed.startsWith('<')) {
      const lower = trimmed.toLowerCase();
      if (lower.includes('warmup') || lower.includes('starting') || lower.includes('forbidden')) {
        throw new Error(
          `Server sedang memulai ulang atau proses melebihi batas waktu koneksi proxy (HTTP ${res.status}). Silakan coba ulangi.`
        );
      }
      throw new Error(
        `Server mengembalikan halaman HTML bukan data API (HTTP ${res.status}). Coba muat ulang halaman atau ulangi beberapa saat lagi.`
      );
    }
    throw new Error(`Server mengembalikan respons tidak valid (HTTP ${res.status}).`);
  }
  if (!res.ok) {
    throw new Error(json?.error || json?.detail || `HTTP ${res.status}`);
  }
  return json as T;
}

function getUidOrThrow(): string {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('Silakan masuk dengan akun Google terlebih dahulu.');
  }
  return uid;
}

// ---------------------------------------------------------------------------
// Channel Verification & CRUD (Real YouTube + Firestore)
// ---------------------------------------------------------------------------

export async function verifyChannel(url: string): Promise<VerifyChannelResult> {
  const parsed = parseYouTubeChannelInput(url);
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch('/api/youtube/verify', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: parsed.normalizedUrl }),
    });
    const payload = await parseJsonOrThrow<Partial<VerifyChannelResult>>(res);
    if (!payload.exists) {
      throw new Error('Channel YouTube tidak ditemukan.');
    }

    const name = payload.name?.trim() || formatChannelDisplayName(parsed.slug);
    const description = payload.description?.trim() || '';
    const recentTitles = Array.isArray(payload.recent_titles) ? payload.recent_titles : [];
    const detectedNiche = detectTopicFromText(
      `${name} ${description} ${recentTitles.join(' ')} ${parsed.slug}`
    );

    return {
      exists: true,
      channel_id: payload.channel_id,
      url: payload.url || parsed.normalizedUrl,
      handle: payload.handle || parsed.handle,
      name,
      description,
      avatar_url: payload.avatar_url,
      niche: detectedNiche,
      subs: typeof payload.subs === 'number' ? payload.subs : 0,
      subscriber_text: payload.subscriber_text,
      video_count_text: payload.video_count_text,
      total_videos_on_channel: payload.total_videos_on_channel,
      recent_titles: recentTitles,
      language: payload.language || 'id',
      verified_from_backend: true,
      verified_from_youtube: true,
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function addChannel(
  input: string | AddChannelPayload,
  existingChannels: Channel[]
): Promise<Channel> {
  const uid = getUidOrThrow();
  const payload: AddChannelPayload =
    typeof input === 'string' ? { url: input.trim() } : { ...input, url: input.url.trim() };
  const parsed = parseYouTubeChannelInput(payload.url);

  const existing = existingChannels.find(
    (c) => c.handle.toLowerCase() === parsed.handle.toLowerCase()
  );

  const displayName = payload.name?.trim() || formatChannelDisplayName(parsed.slug);
  const description =
    payload.description?.trim() ||
    `Channel YouTube Shorts ${displayName} (${parsed.handle}).`;
  const niche =
    payload.niche?.trim() ||
    detectTopicFromText(`${displayName} ${description} ${parsed.slug}`);

  const channel: Channel = existing
    ? {
        ...existing,
        name: displayName,
        description,
        niche,
        url: parsed.normalizedUrl,
        avatar_url: payload.avatar_url || existing.avatar_url,
        subs: payload.subs && payload.subs > 0 ? payload.subs : existing.subs,
        subscriber_text: payload.subscriber_text || existing.subscriber_text,
        total_videos_on_channel:
          payload.total_videos_on_channel ?? existing.total_videos_on_channel,
      }
    : {
        id: `ch_${parsed.slug.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}_${Date.now().toString(36)}`,
        name: displayName,
        handle: parsed.handle,
        url: parsed.normalizedUrl,
        description,
        avatar_url: payload.avatar_url || '',
        subscriber_text: payload.subscriber_text || '',
        total_videos_on_channel: payload.total_videos_on_channel || 0,
        subs: payload.subs && payload.subs > 0 ? payload.subs : 0,
        niche,
        language: payload.language || 'id',
        video_count: 0,
        viral_count: 0,
        flop_count: 0,
        transcribed_count: 0,
        scored_count: 0,
        dissected_count: 0,
        last_scraped_at: null,
      };

  return upsertChannelDoc(uid, channel);
}

export async function updateChannel(
  channel: Channel,
  patch: Partial<Pick<Channel, 'name' | 'description' | 'niche'>>
): Promise<Channel> {
  const uid = getUidOrThrow();
  const next: Channel = {
    ...channel,
    ...(patch.name !== undefined ? { name: patch.name.trim() || channel.name } : {}),
    ...(patch.description !== undefined
      ? { description: patch.description.trim() }
      : {}),
    ...(patch.niche !== undefined ? { niche: patch.niche.trim() || channel.niche } : {}),
  };
  return upsertChannelDoc(uid, next);
}

export async function deleteChannel(
  channelId: string,
  allVideos: VideoSummary[]
): Promise<void> {
  const uid = getUidOrThrow();
  const videoIds = allVideos
    .filter((v) => v.channel_id === channelId)
    .map((v) => v.id);
  await deleteChannelAndVideosDoc(uid, channelId, videoIds);
}

export async function importVerifiedStarterDataset(): Promise<{
  channelsCount: number;
  videosCount: number;
}> {
  const uid = getUidOrThrow();
  // Create channels first (required by Firestore exists() rule on videos)
  for (const ch of VERIFIED_STARTER_CHANNELS) {
    await upsertChannelDoc(uid, ch);
  }
  await saveVideosBatch(uid, VERIFIED_STARTER_VIDEOS);
  for (const niche of STARTER_NICHE_SEED) {
    await upsertNicheDoc(uid, niche);
  }
  return {
    channelsCount: VERIFIED_STARTER_CHANNELS.length,
    videosCount: VERIFIED_STARTER_VIDEOS.length,
  };
}

// ---------------------------------------------------------------------------
// Real Pipeline Jobs (Scrape, Transcribe Captions, Score, Dissect with Gemini)
// ---------------------------------------------------------------------------

interface LiveJobRuntime {
  status: JobStatus;
  progress: number;
  log: string[];
}

const liveJobsMap = new Map<string, LiveJobRuntime>();

async function pushJobProgress(
  uid: string,
  jobId: string,
  status: JobStatus,
  progress: number,
  logLine: string
) {
  const current = liveJobsMap.get(jobId) || { status, progress, log: [] };
  const nextLog = [...current.log, logLine].slice(-100);
  const next: LiveJobRuntime = { status, progress, log: nextLog };
  liveJobsMap.set(jobId, next);
  try {
    await updateJobDoc(uid, jobId, next);
  } catch {
    // Do not crash worker if rapid status update races
  }
}

export async function startRealJob(
  payload: StartJobPayload,
  context: {
    channels: Channel[];
    videos: VideoSummary[];
    settings: AppSettings;
    channelOverride?: Channel;
  }
): Promise<StartJobResponse> {
  const uid = getUidOrThrow();
  const jobId = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  let channel =
    context.channelOverride ||
    context.channels.find((c) => c.id === payload.channel_id);
  if (!channel && payload.channel_id) {
    channel = (await getChannelDoc(uid, payload.channel_id)) ?? undefined;
  }
  const initialLog = [
    `Memulai job ${payload.type}${channel ? ` untuk ${channel.name}` : ''}...`,
  ];

  liveJobsMap.set(jobId, {
    status: 'queued',
    progress: 5,
    log: initialLog,
  });

  await createJobDoc(uid, {
    job_id: jobId,
    type: payload.type,
    channel_id: payload.channel_id,
    channel_name: channel?.name,
    niche: payload.niche,
    status: 'queued',
    progress: 5,
    log: initialLog,
  });

  // Execute real pipeline asynchronously
  void runJobPipeline(uid, jobId, payload, channel, context).catch(async (err) => {
    const msg = err instanceof Error ? err.message : 'Job gagal dijalankan.';
    await pushJobProgress(uid, jobId, 'failed', 100, `Error: ${msg}`);
  });

  return { job_id: jobId };
}

async function extractTranscriptsInChunks(params: {
  uid: string;
  jobId: string;
  targetVideos: VideoSummary[];
  startPct: number;
  endPct: number;
}) {
  const { uid, jobId, targetVideos, startPct, endPct } = params;
  const CHUNK_SIZE = 8;
  const totalChunks = Math.ceil(targetVideos.length / CHUNK_SIZE);
  let checkedTotal = 0;
  let transcriptsFound = 0;
  const allWarnings: string[] = [];

  for (let i = 0; i < targetVideos.length; i += CHUNK_SIZE) {
    const chunk = targetVideos.slice(i, i + CHUNK_SIZE);
    const batchNum = Math.floor(i / CHUNK_SIZE) + 1;
    const startPctChunk = Math.round(
      startPct + (i / Math.max(1, targetVideos.length)) * (endPct - startPct)
    );
    const endPctChunk = Math.round(
      startPct + ((i + chunk.length) / Math.max(1, targetVideos.length)) * (endPct - startPct)
    );

    await pushJobProgress(
      uid,
      jobId,
      'running',
      Math.min(99, Math.max(startPct, startPctChunk)),
      `Batch ${batchNum}/${totalChunks}: mengekstrak skrip & durasi (${i + 1}–${i + chunk.length} dari ${targetVideos.length} video)...`
    );

    const res = await authFetch(
      '/api/youtube/batch-transcripts',
      {
        method: 'POST',
        body: JSON.stringify({ videoIds: chunk.map((v) => v.id) }),
      },
      90000
    );

    const json = await parseJsonOrThrow<{
      results: Array<{
        videoId: string;
        duration: number;
        transcript: string;
        transcriptQuality: number;
      }>;
      warnings?: string[];
    }>(res);

    const videoUpdates: Array<{
      id: string;
      duration?: number;
      transcript_quality?: number;
    }> = [];
    const detailWrites: Promise<void>[] = [];
    let batchScripts = 0;

    for (const item of json.results) {
      checkedTotal += 1;
      const targetVideo = chunk.find((v) => v.id === item.videoId);
      if (!targetVideo) continue;
      if (item.transcript) {
        transcriptsFound += 1;
        batchScripts += 1;
      }
      videoUpdates.push({
        id: item.videoId,
        ...(item.duration > 0 ? { duration: item.duration } : {}),
        transcript_quality: item.transcriptQuality,
      });
      if (item.transcript) {
        detailWrites.push(
          upsertVideoDetailDoc(uid, targetVideo, {
            transcript: item.transcript,
          })
        );
      }
    }

    if (detailWrites.length > 0) {
      await Promise.all(detailWrites);
    }

    if (videoUpdates.length > 0) {
      await updateVideosBatch(uid, videoUpdates);
    }

    if (Array.isArray(json.warnings)) {
      for (const w of json.warnings) {
        if (w && !allWarnings.includes(w)) {
          allWarnings.push(w);
        }
      }
    }

    const warningSuffix =
      json.warnings && json.warnings.length > 0
        ? ` | Peringatan: ${json.warnings[0]}`
        : '';

    await pushJobProgress(
      uid,
      jobId,
      'running',
      Math.min(99, endPctChunk),
      `Batch ${batchNum}/${totalChunks} selesai: ${batchScripts}/${chunk.length} skrip tersimpan ke Library (total ${transcriptsFound}/${checkedTotal}).${warningSuffix}`
    );
  }

  if (checkedTotal > 0 && transcriptsFound === 0 && allWarnings.length > 0) {
    throw new Error(allWarnings[0]);
  }

  return { checkedTotal, transcriptsFound, warnings: allWarnings };
}

async function batchDissectVideosInChunks(params: {
  uid: string;
  videos: VideoSummary[];
  detailsMap: Map<string, { transcript: string; dissection?: VideoDissection }>;
  chunkSize?: number;
  onChunkStarted?: (info: {
    batchNum: number;
    totalBatches: number;
    startIdx: number;
    endIdx: number;
    total: number;
  }) => Promise<void> | void;
  onChunkFinished?: (info: {
    batchNum: number;
    totalBatches: number;
    batchSuccess: number;
    batchTotal: number;
    dissectedSoFar: number;
    total: number;
    endIdx: number;
    firstError?: string;
  }) => Promise<void> | void;
}): Promise<{ dissectedCount: number; failedCount: number; errors: string[] }> {
  const { uid, videos, detailsMap, chunkSize = 8 } = params;
  const total = videos.length;
  const totalBatches = Math.ceil(total / chunkSize);
  let dissectedCount = 0;
  let failedCount = 0;
  const errors: string[] = [];

  for (let i = 0; i < total; i += chunkSize) {
    const slice = videos.slice(i, i + chunkSize);
    const batchNum = Math.floor(i / chunkSize) + 1;
    const endIdx = i + slice.length;

    await params.onChunkStarted?.({
      batchNum,
      totalBatches,
      startIdx: i,
      endIdx,
      total,
    });

    let batchSuccess = 0;
    let firstError: string | undefined;

    try {
      const res = await authFetch(
        '/api/gemini/batch-dissect',
        {
          method: 'POST',
          body: JSON.stringify({
            items: slice.map((v) => ({
              id: v.id,
              title: v.title,
              transcript: detailsMap.get(v.id)?.transcript || '',
              duration: v.duration,
              views: v.views,
              label: v.label,
              topic: v.topic,
            })),
          }),
        },
        90000
      );

      const json = await parseJsonOrThrow<{
        results?: Array<{ id: string; dissection: VideoDissection }>;
        errors?: Array<{ id: string; error: string }>;
      }>(res);

      const results = Array.isArray(json.results) ? json.results : [];
      const sliceById = new Map(slice.map((v) => [v.id, v]));

      if (results.length > 0) {
        await Promise.all(
          results.map(async (item) => {
            const target = sliceById.get(item.id);
            if (!target) return;
            await upsertVideoDetailDoc(uid, target, { dissection: item.dissection });
            batchSuccess += 1;
            dissectedCount += 1;
          })
        );
      }

      if (Array.isArray(json.errors) && json.errors.length > 0) {
        for (const errItem of json.errors) {
          failedCount += 1;
          if (!firstError && errItem?.error) firstError = errItem.error;
          if (errItem?.error && !errors.includes(errItem.error)) {
            errors.push(errItem.error);
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Batch bedah gagal.';
      firstError = msg;
      failedCount += slice.length;
      if (!errors.includes(msg)) {
        errors.push(msg);
      }
    }

    await params.onChunkFinished?.({
      batchNum,
      totalBatches,
      batchSuccess,
      batchTotal: slice.length,
      dissectedSoFar: dissectedCount,
      total,
      endIdx,
      firstError,
    });
  }

  return { dissectedCount, failedCount, errors };
}

async function runJobPipeline(
  uid: string,
  jobId: string,
  payload: StartJobPayload,
  channel: Channel | undefined,
  context: {
    channels: Channel[];
    videos: VideoSummary[];
    settings: AppSettings;
    channelOverride?: Channel;
  }
) {
  if (payload.type === 'scrape') {
    if (!channel) throw new Error('Channel tidak ditemukan.');
    const limit = payload.max_videos ?? 30;
    const includeScripts = Boolean(payload.include_scripts);
    const channelUrl = channel.url || `https://www.youtube.com/${channel.handle}`;

    await pushJobProgress(
      uid,
      jobId,
      'running',
      15,
      `Mengambil maksimal ${limit} YouTube Shorts dari ${channelUrl}...`
    );

    const res = await authFetch(
      '/api/youtube/scrape',
      {
        method: 'POST',
        body: JSON.stringify({
          url: channelUrl,
          channel_id: channel.id,
          niche: channel.niche,
          max_videos: limit,
          viral_threshold: context.settings.viralThreshold,
          flop_threshold: context.settings.flopThreshold,
        }),
      },
      25000
    );

    const json = await parseJsonOrThrow<{
      total_found: number;
      median_views: number;
      videos: VideoSummary[];
    }>(res);

    const scraped = Array.isArray(json.videos) ? json.videos : [];
    await pushJobProgress(
      uid,
      jobId,
      'running',
      includeScripts ? 35 : 70,
      `Ditemukan ${json.total_found} Shorts; menyimpan ${scraped.length} video ke Firestore (median ${json.median_views.toLocaleString('id-ID')} views)...`
    );

    if (scraped.length > 0) {
      await saveVideosBatch(uid, scraped);
    }

    let scriptsFound = 0;
    if (includeScripts && scraped.length > 0) {
      const extracted = await extractTranscriptsInChunks({
        uid,
        jobId,
        targetVideos: scraped,
        startPct: 38,
        endPct: 95,
      });
      scriptsFound = extracted.transcriptsFound;
    }

    const merged = await getChannelVideosDoc(uid, channel.id);
    const viralCount = merged.filter((v) => v.label === 'viral').length;
    const semiViralCount = merged.filter((v) => v.label === 'semi_viral').length;
    const okCount = merged.filter((v) => v.label === 'ok').length;
    const flopCount = merged.filter((v) => v.label === 'flop').length;
    const transcribedCount = merged.filter((v) => v.transcript_quality > 0).length;

    await updateChannelMetricsDoc(uid, channel.id, {
      video_count: merged.length,
      viral_count: viralCount,
      flop_count: flopCount,
      scored_count: merged.length,
      transcribed_count: transcribedCount,
      last_scraped_at: new Date().toISOString(),
    });

    await pushJobProgress(
      uid,
      jobId,
      'done',
      100,
      includeScripts
        ? `Selesai! ${scraped.length} Shorts disimpan (${viralCount} Viral, ${semiViralCount} Semi-Viral, ${okCount} OK, ${flopCount} FLOP) & ${scriptsFound} skrip/transkrip ditarik ke Library.`
        : `Selesai! ${scraped.length} Shorts disimpan (${viralCount} Viral, ${semiViralCount} Semi-Viral, ${okCount} OK, ${flopCount} FLOP).`
    );
    return;
  }

  if (payload.type === 'transcribe') {
    const detailsMap = await getAllVideoDetailsMap(uid);

    if (channel) {
      const chVideos = await getChannelVideosDoc(uid, channel.id);
      if (chVideos.length === 0) {
        throw new Error('Belum ada video di channel ini. Jalankan Scrape terlebih dahulu.');
      }

      const missing = chVideos.filter(
        (v) => v.transcript_quality === 0 || !detailsMap.get(v.id)?.transcript?.trim()
      );
      const batchList = missing.length > 0 ? missing : chVideos;

      await pushJobProgress(
        uid,
        jobId,
        'running',
        12,
        `Menarik seluruh transkrip Shorts untuk ${batchList.length} video di ${channel.name}...`
      );

      const { checkedTotal, transcriptsFound } = await extractTranscriptsInChunks({
        uid,
        jobId,
        targetVideos: batchList,
        startPct: 15,
        endPct: 94,
      });

      const refreshed = await getChannelVideosDoc(uid, channel.id);
      const totalTranscribed = refreshed.filter((v) => v.transcript_quality > 0).length;

      await updateChannelMetricsDoc(uid, channel.id, {
        video_count: refreshed.length,
        viral_count: refreshed.filter((v) => v.label === 'viral').length,
        flop_count: refreshed.filter((v) => v.label === 'flop').length,
        transcribed_count: totalTranscribed,
      });

      await pushJobProgress(
        uid,
        jobId,
        'done',
        100,
        `Selesai! ${transcriptsFound} skrip/transkrip baru berhasil ditarik dari ${checkedTotal} video (total ${totalTranscribed}/${refreshed.length} video bertranskrip).`
      );
      return;
    }

    // Workspace-wide one-button pull across ALL channels
    const allVideos = await getAllUserVideosDoc(uid);
    if (allVideos.length === 0) {
      throw new Error('Belum ada video di workspace. Tambahkan channel dan jalankan Scrape terlebih dahulu.');
    }

    const missingAll = allVideos.filter(
      (v) => v.transcript_quality === 0 || !detailsMap.get(v.id)?.transcript?.trim()
    );
    const targets = missingAll.length > 0 ? missingAll : allVideos;

    await pushJobProgress(
      uid,
      jobId,
      'running',
      10,
      `Menarik semua skrip/transkrip Shorts di seluruh workspace (${targets.length} video)...`
    );

    const { checkedTotal, transcriptsFound } = await extractTranscriptsInChunks({
      uid,
      jobId,
      targetVideos: targets,
      startPct: 12,
      endPct: 92,
    });

    const refreshedAll = await getAllUserVideosDoc(uid);
    const affectedChannelIds = Array.from(new Set(targets.map((v) => v.channel_id)));
    for (const cid of affectedChannelIds) {
      const chList = refreshedAll.filter((v) => v.channel_id === cid);
      if (chList.length === 0) continue;
      try {
        await updateChannelMetricsDoc(uid, cid, {
          video_count: chList.length,
          viral_count: chList.filter((v) => v.label === 'viral').length,
          flop_count: chList.filter((v) => v.label === 'flop').length,
          transcribed_count: chList.filter((v) => v.transcript_quality > 0).length,
        });
      } catch {
        // Skip if channel doc was deleted mid-job
      }
    }

    const totalScripts = refreshedAll.filter((v) => v.transcript_quality > 0).length;
    await pushJobProgress(
      uid,
      jobId,
      'done',
      100,
      `Selesai! ${transcriptsFound} transkrip berhasil ditarik dari ${checkedTotal} video (total ${totalScripts}/${refreshedAll.length} video di Library).`
    );
    return;
  }

  if (payload.type === 'score') {
    if (!channel) throw new Error('Channel tidak ditemukan.');
    const chVideos = await getChannelVideosDoc(uid, channel.id);
    if (chVideos.length === 0) {
      throw new Error('Tidak ada video untuk dihitung skornya.');
    }

    await pushJobProgress(
      uid,
      jobId,
      'running',
      35,
      `Menghitung median baseline untuk ${chVideos.length} Shorts...`
    );

    const sortedViews = chVideos.map((v) => v.views).sort((a, b) => a - b);
    const mid = Math.floor(sortedViews.length / 2);
    const median =
      sortedViews.length % 2 === 0
        ? Math.round((sortedViews[mid - 1] + sortedViews[mid]) / 2)
        : sortedViews[mid];
    const safeMedian = Math.max(1, median);

    const updates = chVideos.map((v) => {
      const relScore = Number((v.views / safeMedian).toFixed(2));
      const label = classifyVideoLabelByViews(v.views);
      return { id: v.id, rel_score: relScore, label };
    });

    await updateVideosBatch(uid, updates);

    const viralCount = updates.filter((u) => u.label === 'viral').length;
    const semiViralCount = updates.filter((u) => u.label === 'semi_viral').length;
    const okCount = updates.filter((u) => u.label === 'ok').length;
    const flopCount = updates.filter((u) => u.label === 'flop').length;

    await updateChannelMetricsDoc(uid, channel.id, {
      video_count: chVideos.length,
      viral_count: viralCount,
      flop_count: flopCount,
      scored_count: chVideos.length,
    });

    await pushJobProgress(
      uid,
      jobId,
      'done',
      100,
      `Scoring selesai (median ${median.toLocaleString('id-ID')} views): ${viralCount} Viral, ${semiViralCount} Semi-Viral, ${okCount} OK, ${flopCount} FLOP.`
    );
    return;
  }

  if (payload.type === 'dissect') {
    const detailsMap = await getAllVideoDetailsMap(uid);
    const allUserVideos = channel
      ? await getChannelVideosDoc(uid, channel.id)
      : await getAllUserVideosDoc(uid);

    if (allUserVideos.length === 0) {
      throw new Error('Belum ada video untuk dibedah. Jalankan Scrape terlebih dahulu.');
    }

    let scopeVideos = allUserVideos;
    if (Array.isArray(payload.video_ids) && payload.video_ids.length > 0) {
      const wanted = new Set(payload.video_ids);
      scopeVideos = allUserVideos.filter((v) => wanted.has(v.id));
    }

    if (scopeVideos.length === 0) {
      throw new Error('Video yang dipilih untuk dibedah tidak ditemukan.');
    }

    const sortedScope = [...scopeVideos].sort((a, b) => {
      const hasTa = detailsMap.get(a.id)?.transcript?.trim() ? 1 : 0;
      const hasTb = detailsMap.get(b.id)?.transcript?.trim() ? 1 : 0;
      if (hasTa !== hasTb) return hasTb - hasTa;
      return b.rel_score - a.rel_score || b.views - a.views;
    });

    const unanalyzed = sortedScope.filter((v) => !detailsMap.get(v.id)?.dissection);
    const useForce = Boolean(payload.force_redissect);
    let targetVideos =
      useForce || unanalyzed.length === 0 ? sortedScope : unanalyzed;

    if (payload.max_videos && payload.max_videos > 0) {
      targetVideos = targetVideos.slice(0, payload.max_videos);
    }

    const reDissectNote =
      !useForce && unanalyzed.length === 0
        ? ' (semua video target sudah terbedah; melakukan bedah ulang)'
        : '';

    await pushJobProgress(
      uid,
      jobId,
      'running',
      10,
      `Menyiapkan batch bedah struktur untuk ${targetVideos.length} video${
        channel ? ` di ${channel.name}` : ''
      }${reDissectNote}...`
    );

    const { dissectedCount, failedCount, errors } = await batchDissectVideosInChunks({
      uid,
      videos: targetVideos,
      detailsMap,
      chunkSize: 8,
      onChunkStarted: async ({ batchNum, totalBatches, startIdx, endIdx, total }) => {
        const pct = Math.round(12 + (startIdx / Math.max(1, total)) * 78);
        await pushJobProgress(
          uid,
          jobId,
          'running',
          pct,
          `Batch ${batchNum}/${totalBatches}: membedah video ${startIdx + 1}–${endIdx} dari ${total} via Gemini...`
        );
      },
      onChunkFinished: async ({
        batchNum,
        totalBatches,
        batchSuccess,
        batchTotal,
        dissectedSoFar,
        total,
        endIdx,
        firstError,
      }) => {
        const pct = Math.round(12 + (endIdx / Math.max(1, total)) * 82);
        const warnSuffix = firstError ? ` | Peringatan: ${firstError}` : '';
        await pushJobProgress(
          uid,
          jobId,
          'running',
          Math.min(96, pct),
          `Batch ${batchNum}/${totalBatches} selesai: ${batchSuccess}/${batchTotal} skrip dibedah (total ${dissectedSoFar}/${total}).${warnSuffix}`
        );
      },
    });

    if (dissectedCount === 0 && errors.length > 0) {
      throw new Error(errors[0]);
    }

    const refreshedDetails = await getAllVideoDetailsMap(uid);
    const refreshedAllVideos = await getAllUserVideosDoc(uid);
    const affectedChannelIds = Array.from(new Set(targetVideos.map((v) => v.channel_id)));
    for (const cid of affectedChannelIds) {
      const chList = refreshedAllVideos.filter((v) => v.channel_id === cid);
      if (chList.length === 0) continue;
      const exactDissected = chList.filter((v) =>
        Boolean(refreshedDetails.get(v.id)?.dissection)
      ).length;
      try {
        await updateChannelMetricsDoc(uid, cid, {
          video_count: chList.length,
          viral_count: chList.filter((v) => v.label === 'viral').length,
          flop_count: chList.filter((v) => v.label === 'flop').length,
          dissected_count: exactDissected,
        });
      } catch {
        // Ignore if channel doc removed mid-job
      }
    }

    await pushJobProgress(
      uid,
      jobId,
      'done',
      100,
      failedCount > 0
        ? `Selesai! ${dissectedCount} video berhasil dibedah, ${failedCount} video gagal (${errors[0] || 'periksa log'}).`
        : `Selesai! ${dissectedCount} video berhasil dibedah & disimpan ke Knowledge Base.`
    );
    return;
  }

  throw new Error(`Tipe job ${payload.type} dijalankan langsung dari halamannya.`);
}

export async function getJob(jobId: string): Promise<JobPollResponse> {
  const mem = liveJobsMap.get(jobId);
  if (mem) return mem;

  const uid = auth.currentUser?.uid;
  if (uid) {
    const snap = await getDoc(doc(db, 'users', uid, 'jobs', jobId));
    if (snap.exists()) {
      const d = snap.data();
      return {
        status: d.status,
        progress: Number(d.progress || 0),
        log: Array.isArray(d.log) ? d.log.map(String) : [],
      };
    }
  }
  return { status: 'done', progress: 100, log: ['Job selesai.'] };
}

// ---------------------------------------------------------------------------
// Video Detail, Compare, Bible, Niches & All Gemini Endpoints
// ---------------------------------------------------------------------------

export async function getVideoDetail(video: VideoSummary): Promise<VideoDetailResponse> {
  const uid = getUidOrThrow();
  return getVideoDetailDoc(uid, video);
}

export async function fetchYouTubeVideoTranscript(
  video: VideoSummary
): Promise<VideoDetailResponse> {
  const uid = getUidOrThrow();
  const res = await authFetch(
    '/api/youtube/video-info',
    {
      method: 'POST',
      body: JSON.stringify({ videoId: video.id }),
    },
    45000
  );
  const info = await parseJsonOrThrow<{
    duration: number;
    transcript: string;
    transcriptQuality: number;
    error?: string;
  }>(res);

  if (info.duration > 0 || info.transcriptQuality > 0) {
    await updateVideosBatch(uid, [
      {
        id: video.id,
        ...(info.duration > 0 ? { duration: info.duration } : {}),
        transcript_quality: info.transcriptQuality,
      },
    ]);
  }

  if (info.transcript) {
    await upsertVideoDetailDoc(uid, video, { transcript: info.transcript });
  } else if (info.error) {
    throw new Error(info.error);
  }

  return getVideoDetailDoc(uid, {
    ...video,
    duration: info.duration > 0 ? info.duration : video.duration,
    transcript_quality: info.transcriptQuality,
  });
}

export async function saveVideoTranscriptAndDissect(
  video: VideoSummary,
  transcript: string
): Promise<{ dissection: VideoDissection }> {
  const uid = getUidOrThrow();
  if (transcript.trim()) {
    await upsertVideoDetailDoc(uid, video, { transcript: transcript.trim() });
    await updateVideosBatch(uid, [{ id: video.id, transcript_quality: 0.92 }]);
  }

  const res = await authFetch(
    '/api/gemini/dissect',
    {
      method: 'POST',
      body: JSON.stringify({
        title: video.title,
        transcript: transcript.trim(),
        duration: video.duration,
        views: video.views,
        label: video.label,
        topic: video.topic,
      }),
    },
    60000
  );
  const json = await parseJsonOrThrow<{ dissection: VideoDissection }>(res);
  await upsertVideoDetailDoc(uid, video, { dissection: json.dissection });
  return json;
}

export async function evaluateVideoWithDecisionApi(
  video: VideoSummary,
  transcript: string
): Promise<DecisionEvaluation> {
  const uid = getUidOrThrow();
  const res = await authFetch(
    '/api/gemini/decide',
    {
      method: 'POST',
      body: JSON.stringify({
        mode: 'script',
        title: video.title,
        transcript,
        topic: video.topic,
      }),
    },
    60000
  );
  const evaluation = await parseJsonOrThrow<DecisionEvaluation>(res);
  await upsertVideoDetailDoc(uid, video, { decisionScore: evaluation });
  return evaluation;
}

export async function transcribeUploadedAudio(
  audioBase64: string,
  mimeType: string
): Promise<string> {
  const res = await authFetch(
    '/api/gemini/transcribe',
    {
      method: 'POST',
      body: JSON.stringify({ audioBase64, mimeType }),
    },
    60000
  );
  const json = await parseJsonOrThrow<{ transcript: string }>(res);
  return json.transcript;
}

export async function semanticSearchVideos(
  query: string,
  videos: VideoSummary[]
): Promise<Array<{ id: string; similarity: number }>> {
  const candidates = videos.slice(0, 80).map((v) => ({
    id: v.id,
    text: `${v.title} | Topik: ${v.topic} | Label: ${v.label}`,
  }));
  const res = await authFetch(
    '/api/gemini/embed-search',
    {
      method: 'POST',
      body: JSON.stringify({ query, candidates }),
    },
    45000
  );
  const json = await parseJsonOrThrow<{
    results: Array<{ id: string; similarity: number }>;
  }>(res);
  return json.results;
}

export async function searchGroundingWithGoogle(
  query: string
): Promise<SearchGroundingResponse> {
  const res = await authFetch(
    '/api/gemini/search-grounding',
    {
      method: 'POST',
      body: JSON.stringify({ query }),
    },
    60000
  );
  return parseJsonOrThrow<SearchGroundingResponse>(res);
}

export async function startDeepResearch(params: {
  query: string;
  collaborativePlanning?: boolean;
  previousInteractionId?: string;
}): Promise<{ interactionId: string; status: string }> {
  const res = await authFetch('/api/gemini/research', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow<{ interactionId: string; status: string }>(res);
}

export async function pollDeepResearch(
  interactionId: string
): Promise<DeepResearchStatus> {
  const res = await authFetch(`/api/gemini/research/${encodeURIComponent(interactionId)}`, {
    method: 'GET',
  });
  return parseJsonOrThrow<DeepResearchStatus>(res);
}

export async function analyzeDocumentWithGemini(params: {
  fileName: string;
  mimeType: string;
  fileBase64: string;
  question?: string;
}): Promise<{ fileName: string; analysis: string }> {
  const res = await authFetch(
    '/api/gemini/analyze-doc',
    {
      method: 'POST',
      body: JSON.stringify(params),
    },
    95000
  );
  return parseJsonOrThrow<{ fileName: string; analysis: string }>(res);
}

export async function getBible(
  scope: BibleScope,
  targetId?: string
): Promise<BibleResponse | null> {
  const uid = getUidOrThrow();
  return getBibleDoc(uid, scope, targetId);
}

export async function generateBibleWithGemini(params: {
  scope: BibleScope;
  targetId?: string;
  scopeLabel: string;
  videos: VideoSummary[];
}): Promise<BibleResponse> {
  const uid = getUidOrThrow();
  const detailsMap = await getAllVideoDetailsMap(uid);

  const viralSamples = params.videos
    .filter((v) => v.label === 'viral' || v.label === 'semi_viral')
    .sort((a, b) => b.views - a.views)
    .slice(0, 30)
    .map((v) => ({
      title: v.title,
      label: formatVideoLabel(v.label),
      views: v.views,
      rel_score: v.rel_score,
      duration: v.duration,
      topic: v.topic,
      transcript_excerpt: (detailsMap.get(v.id)?.transcript || '').slice(0, 260),
    }));

  const flopSamples = params.videos
    .filter((v) => v.label === 'flop')
    .sort((a, b) => a.rel_score - b.rel_score)
    .slice(0, 20)
    .map((v) => ({
      title: v.title,
      views: v.views,
      rel_score: v.rel_score,
      duration: v.duration,
      topic: v.topic,
      transcript_excerpt: (detailsMap.get(v.id)?.transcript || '').slice(0, 200),
    }));

  const fallbackSamples =
    viralSamples.length === 0 && flopSamples.length === 0
      ? [...params.videos]
          .sort((a, b) => b.views - a.views)
          .slice(0, 25)
          .map((v) => ({
            title: v.title,
            label: formatVideoLabel(v.label),
            views: v.views,
            rel_score: v.rel_score,
            duration: v.duration,
            topic: v.topic,
            transcript_excerpt: (detailsMap.get(v.id)?.transcript || '').slice(0, 240),
          }))
      : [];

  const res = await authFetch(
    '/api/gemini/build-bible',
    {
      method: 'POST',
      body: JSON.stringify({
        scope: params.scope,
        scopeLabel: params.scopeLabel,
        viralSamples,
        flopSamples,
        fallbackSamples,
      }),
    },
    95000
  );

  const bible = await parseJsonOrThrow<BibleResponse>(res);
  await saveBibleDoc(uid, params.scope, bible, params.targetId);
  return bible;
}

export async function evaluateNicheWithDecisionApi(
  nicheItem: NicheItem
): Promise<DecisionEvaluation> {
  const uid = getUidOrThrow();
  const res = await authFetch(
    '/api/gemini/decide',
    {
      method: 'POST',
      body: JSON.stringify({
        mode: 'niche',
        niche: nicheItem.niche,
        metrics: {
          demand: nicheItem.demand,
          hit_rate: nicheItem.hit_rate,
          saturation: nicheItem.saturation,
          fit: nicheItem.fit,
          score: nicheItem.score,
          top_topics: nicheItem.top_topics,
        },
      }),
    },
    60000
  );
  const evaluation = await parseJsonOrThrow<DecisionEvaluation>(res);
  await upsertNicheDoc(uid, {
    ...nicheItem,
    decisionSummary: evaluation,
  });
  return evaluation;
}

export async function saveNicheItem(nicheItem: NicheItem): Promise<void> {
  const uid = getUidOrThrow();
  await upsertNicheDoc(uid, nicheItem);
}

export async function buildCompareStatsFromWorkspace(
  channels: Channel[],
  videos: VideoSummary[],
  selectedIds: string[]
): Promise<CompareStatsResponse> {
  const uid = getUidOrThrow();
  const detailsMap = await getAllVideoDetailsMap(uid);

  const chosen =
    selectedIds.length > 0
      ? channels.filter((c) => selectedIds.includes(c.id))
      : channels.slice(0, 4);

  const resultChannels: CompareChannelStats[] = chosen.map((ch) => {
    const chVideos = videos.filter((v) => v.channel_id === ch.id);
    const viralVideos = chVideos.filter(
      (v) => v.label === 'viral' || v.label === 'semi_viral'
    );
    const flopVideos = chVideos.filter((v) => v.label === 'flop');

    const computeBucket = (list: VideoSummary[], rate: number) => {
      const hookCounts: Record<string, number> = {};
      const transCounts: Record<string, number> = {};
      const sectionWordTotals: Record<string, number> = {
        hook: 0,
        context: 0,
        story: 0,
        twist: 0,
        payoff: 0,
      };
      let dissectedCount = 0;
      let durSum = 0;
      let durCount = 0;

      for (const v of list) {
        if (v.duration > 0) {
          durSum += v.duration;
          durCount += 1;
        }
        const detail = detailsMap.get(v.id);
        const dis = detail?.dissection;
        if (dis) {
          dissectedCount += 1;
          const hType = dis.hook?.type || 'Lainnya';
          hookCounts[hType] = (hookCounts[hType] || 0) + 1;
          for (const tr of dis.transitions || []) {
            transCounts[tr] = (transCounts[tr] || 0) + 1;
          }
          for (const sec of dis.sections || []) {
            if (sec.name in sectionWordTotals) {
              const wc = sec.text.trim().split(/\s+/).filter(Boolean).length;
              sectionWordTotals[sec.name] += wc;
            }
          }
        } else {
          // Classify title hook patterns directly from real titles when dissection not yet run
          const t = v.title;
          const hType = /\?|kenapa|mengapa|apa|bagaimana/i.test(t)
            ? 'Pertanyaan Misteri'
            : /jangan|ternyata|bukan|rahasia|salah/i.test(t)
            ? 'Kontradiksi / Larangan'
            : /\d+/.test(t)
            ? 'Angka Spesifik'
            : 'Naratif Langsung';
          hookCounts[hType] = (hookCounts[hType] || 0) + 1;
        }
      }

      const avgWords: Record<string, number> = {};
      for (const [k, total] of Object.entries(sectionWordTotals)) {
        avgWords[k] = dissectedCount > 0 ? Math.round(total / dissectedCount) : 0;
      }

      const topTransitions = Object.entries(transCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 4)
        .map(([phrase, count]) => ({ phrase, count }));

      return {
        hook_types: hookCounts,
        avg_words_per_section: avgWords,
        avg_duration: durCount > 0 ? Math.round(durSum / durCount) : 0,
        top_transitions: topTransitions,
        viral_rate: rate,
      };
    };

    const vRate = Number(
      (viralVideos.length / Math.max(1, chVideos.length)).toFixed(2)
    );

    return {
      channel_id: ch.id,
      channel_name: ch.name,
      handle: ch.handle,
      viral_rate: vRate,
      viral: computeBucket(viralVideos, vRate),
      flop: computeBucket(flopVideos, 0),
    };
  });

  return { channels: resultChannels };
}

// ---------------------------------------------------------------------------
// Knowledge Base Aggregation, Story Finder & Script Writer
// ---------------------------------------------------------------------------

export interface AnalyzedTopicStat {
  topic: string;
  count: number;
  viralHits: number;
  avgViews: number;
}

export interface KnowledgeSummary {
  knowledgeAmount: number;
  viralAndSemiViralAnalyzed: number;
  flopAnalyzed: number;
  analyzedTopics: AnalyzedTopicStat[];
  hookDistribution: Array<{ type: string; count: number }>;
  topTransitions: Array<{ phrase: string; count: number }>;
  topRetentionDevices: Array<{ device: string; count: number }>;
  twistTypes: Array<{ type: string; count: number }>;
  payoffTypes: Array<{ type: string; count: number }>;
  avgWordsPerSection: Record<string, number>;
  avgRevealPositionPct: number;
  avgOpenLoops: number;
  topExamples: Array<{
    title: string;
    views: number;
    label: string;
    topic: string;
    hookType: string;
    twistType: string;
    payoffType: string;
    hookText: string;
    payoffText: string;
  }>;
}

export function buildKnowledgeSummary(
  videos: VideoSummary[],
  videoDetailsMap: Map<string, VideoDetailRecord>
): KnowledgeSummary {
  const videoById = new Map(videos.map((v) => [v.id, v]));
  const dissectedEntries: Array<{
    video: VideoSummary;
    dissection: VideoDissection;
  }> = [];

  for (const [vid, detail] of videoDetailsMap.entries()) {
    if (!detail.dissection) continue;
    const video = videoById.get(vid);
    if (!video) continue;
    dissectedEntries.push({ video, dissection: detail.dissection });
  }

  const knowledgeAmount = dissectedEntries.length;
  const topicMap = new Map<
    string,
    { count: number; viralHits: number; viewsSum: number }
  >();
  const hookCounts = new Map<string, number>();
  const transitionCounts = new Map<string, number>();
  const retentionCounts = new Map<string, number>();
  const twistCounts = new Map<string, number>();
  const payoffCounts = new Map<string, number>();
  const sectionWordTotals: Record<string, number> = {
    hook: 0,
    context: 0,
    story: 0,
    twist: 0,
    payoff: 0,
  };

  let revealSum = 0;
  let openLoopsSum = 0;
  let viralAndSemiViralAnalyzed = 0;
  let flopAnalyzed = 0;

  for (const { video, dissection } of dissectedEntries) {
    if (video.label === 'viral' || video.label === 'semi_viral') {
      viralAndSemiViralAnalyzed += 1;
    } else if (video.label === 'flop') {
      flopAnalyzed += 1;
    }

    const topicName = (dissection.topic || video.topic || 'Umum / Lainnya').trim();
    const curTopic = topicMap.get(topicName) || {
      count: 0,
      viralHits: 0,
      viewsSum: 0,
    };
    curTopic.count += 1;
    if (video.label === 'viral' || video.label === 'semi_viral') {
      curTopic.viralHits += 1;
    }
    curTopic.viewsSum += video.views;
    topicMap.set(topicName, curTopic);

    const hType = (dissection.hook?.type || 'Lainnya').trim();
    hookCounts.set(hType, (hookCounts.get(hType) || 0) + 1);
    openLoopsSum += Number(dissection.hook?.open_loops || 0);
    revealSum += Number(dissection.reveal_position_pct || 0);

    for (const tr of dissection.transitions || []) {
      const cleaned = tr.trim();
      if (cleaned) {
        transitionCounts.set(cleaned, (transitionCounts.get(cleaned) || 0) + 1);
      }
    }
    for (const rd of dissection.retention_devices || []) {
      const cleaned = rd.trim();
      if (cleaned) {
        retentionCounts.set(cleaned, (retentionCounts.get(cleaned) || 0) + 1);
      }
    }

    if (dissection.twist_type?.trim()) {
      const t = dissection.twist_type.trim();
      twistCounts.set(t, (twistCounts.get(t) || 0) + 1);
    }
    if (dissection.payoff_type?.trim()) {
      const p = dissection.payoff_type.trim();
      payoffCounts.set(p, (payoffCounts.get(p) || 0) + 1);
    }

    for (const sec of dissection.sections || []) {
      if (sec.name in sectionWordTotals) {
        const wc = sec.text.trim().split(/\s+/).filter(Boolean).length;
        sectionWordTotals[sec.name] += wc;
      }
    }
  }

  const sortMap = (m: Map<string, number>, limit = 8) =>
    Array.from(m.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit);

  const avgWordsPerSection: Record<string, number> = {};
  for (const [k, total] of Object.entries(sectionWordTotals)) {
    avgWordsPerSection[k] =
      knowledgeAmount > 0 ? Math.round(total / knowledgeAmount) : 0;
  }

  const analyzedTopics: AnalyzedTopicStat[] = Array.from(topicMap.entries())
    .map(([topic, stat]) => ({
      topic,
      count: stat.count,
      viralHits: stat.viralHits,
      avgViews: Math.round(stat.viewsSum / Math.max(1, stat.count)),
    }))
    .sort((a, b) => b.count - a.count || b.avgViews - a.avgViews);

  const topExamples = [...dissectedEntries]
    .sort((a, b) => b.video.views - a.video.views)
    .slice(0, 12)
    .map(({ video, dissection }) => {
      const hookSec = dissection.sections?.find((s) => s.name === 'hook');
      const payoffSec = dissection.sections?.find((s) => s.name === 'payoff');
      return {
        title: video.title,
        views: video.views,
        label: formatVideoLabel(video.label),
        topic: dissection.topic || video.topic,
        hookType: dissection.hook?.type || '',
        twistType: dissection.twist_type || '',
        payoffType: dissection.payoff_type || '',
        hookText: (hookSec?.text || '').slice(0, 180),
        payoffText: (payoffSec?.text || '').slice(0, 180),
      };
    });

  return {
    knowledgeAmount,
    viralAndSemiViralAnalyzed,
    flopAnalyzed,
    analyzedTopics,
    hookDistribution: sortMap(hookCounts, 8).map(([type, count]) => ({ type, count })),
    topTransitions: sortMap(transitionCounts, 10).map(([phrase, count]) => ({
      phrase,
      count,
    })),
    topRetentionDevices: sortMap(retentionCounts, 8).map(([device, count]) => ({
      device,
      count,
    })),
    twistTypes: sortMap(twistCounts, 6).map(([type, count]) => ({ type, count })),
    payoffTypes: sortMap(payoffCounts, 6).map(([type, count]) => ({ type, count })),
    avgWordsPerSection,
    avgRevealPositionPct:
      knowledgeAmount > 0 ? Math.round(revealSum / knowledgeAmount) : 0,
    avgOpenLoops:
      knowledgeAmount > 0 ? Number((openLoopsSum / knowledgeAmount).toFixed(1)) : 0,
    topExamples,
  };
}

export async function findStoriesWithGemini(params: {
  niche: string;
  topicFilter: string;
  customAngle?: string;
  knowledgeAmount: number;
  analyzedTopics: AnalyzedTopicStat[];
}): Promise<StoryFinderResponse> {
  const res = await authFetch(
    '/api/gemini/story-finder',
    {
      method: 'POST',
      body: JSON.stringify(params),
    },
    95000
  );
  return parseJsonOrThrow<StoryFinderResponse>(res);
}

export async function writeScriptWithKnowledge(params: {
  niche: string;
  topic: string;
  storyInfo?: string;
  customPrompt?: string;
  durationSec: number;
  style: string;
  story: StoryFinderStory | null;
  knowledgeSummary: KnowledgeSummary;
  bibleSummary?: Pick<BibleResponse, 'markdown' | 'rules' | 'blueprint'> | null;
  flopGuardrails?: {
    weakTopics: string[];
    noNoRules: Array<{ dont: string; do_instead: string }>;
    noNoTopics: Array<{ topic_angle: string; safe_viral_pivot: string }>;
  } | null;
  viralGuidelines?: {
    viralCriteria: Array<{ criterion_name: string; requirement: string }>;
    hookFormulas: Array<{ formula_name: string; template: string }>;
    scriptBlueprint: Array<{
      beat: string;
      word_target: string;
      writing_instruction: string;
    }>;
    pacingRules: string[];
  } | null;
}): Promise<GeneratedScriptResult> {
  const res = await authFetch(
    '/api/gemini/write-script',
    {
      method: 'POST',
      body: JSON.stringify(params),
    },
    95000
  );
  return parseJsonOrThrow<GeneratedScriptResult>(res);
}

export async function getGeminiQuotaStatus(): Promise<GeminiQuotaSnapshot> {
  const res = await authFetch('/api/gemini/quota', { method: 'GET' }, 10000);
  return parseJsonOrThrow<GeminiQuotaSnapshot>(res);
}

export async function reviseScriptWithKnowledge(params: {
  draftScript: string;
  workingTitle?: string;
  niche?: string;
  topic?: string;
  storyInfo?: string;
  targetDurationSec: number;
  revisionGoal?: string;
  knowledgeSummary: KnowledgeSummary;
  bibleSummary?: Pick<BibleResponse, 'markdown' | 'rules' | 'blueprint'> | null;
  flopGuardrails?: {
    weakTopics: string[];
    noNoRules: Array<{ dont: string; do_instead: string }>;
    noNoTopics: Array<{ topic_angle: string; safe_viral_pivot: string }>;
  } | null;
  viralGuidelines?: {
    viralCriteria: Array<{ criterion_name: string; requirement: string }>;
    hookFormulas: Array<{ formula_name: string; template: string }>;
    scriptBlueprint: Array<{
      beat: string;
      word_target: string;
      writing_instruction: string;
    }>;
    pacingRules: string[];
  } | null;
}): Promise<RevisedScriptResult> {
  const res = await authFetch(
    '/api/gemini/revise-script',
    {
      method: 'POST',
      body: JSON.stringify(params),
    },
    95000
  );
  return parseJsonOrThrow<RevisedScriptResult>(res);
}

// ---------------------------------------------------------------------------
// FLOP Diagnostics & Gemini NO-NO Audit
// ---------------------------------------------------------------------------

function inferFallbackHookCategory(title: string): string {
  if (/\?|kenapa|mengapa|apa|bagaimana|kok/i.test(title)) return 'Pertanyaan Misteri';
  if (/jangan|ternyata|bukan|rahasia|salah|bahaya|awas/i.test(title)) {
    return 'Kontradiksi / Larangan';
  }
  if (/\d+/.test(title)) return 'Angka Spesifik';
  return 'Naratif Langsung / Datar';
}

function detectRecapEnding(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const tail = trimmed.slice(-260).toLowerCase();
  return /\b(jadi[, ]|jadi intinya|intinya[, ]|intinya adalah|kesimpulannya|dapat disimpulkan|itulah kenapa|itulah mengapa|itulah sebabnya|oleh karena itu|maka dari itu|singkatnya|ringkasnya|nah itu dia|dari cerita ini|dari kisah ini|dari kejadian ini|dari kasus ini|dari sini kita|hal ini membuktikan|hal ini menunjukkan|pelajaran yang bisa|pada akhirnya dapat disimpulkan|so in conclusion|that's why)\b/i.test(
    tail
  );
}

function extractHookSnippet(transcript: string, dissection?: VideoDissection): string {
  const hookSec = dissection?.sections?.find((s) => s.name === 'hook')?.text?.trim();
  if (hookSec) return hookSec.slice(0, 180);
  const tr = transcript.trim();
  if (!tr) return '';
  return tr.slice(0, 160);
}

function extractPayoffSnippet(transcript: string, dissection?: VideoDissection): string {
  const payoffSec = dissection?.sections?.find((s) => s.name === 'payoff')?.text?.trim();
  if (payoffSec) return payoffSec.slice(0, 200);
  const tr = transcript.trim();
  if (!tr) return '';
  return tr.length > 200 ? `...${tr.slice(-190)}` : tr;
}

function inferPayoffCategory(transcript: string, dissection?: VideoDissection): string {
  if (dissection?.payoff_type?.trim()) return dissection.payoff_type.trim();
  const ending = extractPayoffSnippet(transcript, dissection);
  if (!ending) return '';
  if (detectRecapEnding(ending)) return "Kesimpulan / Recap ('Jadi...')";
  if (/\?/.test(ending.slice(-90))) return 'Pertanyaan / Pemancing Komentar';
  if (/ternyata|bukan|ironis|padahal|sebenarnya/i.test(ending)) {
    return 'Ironi / Reveal Akhir';
  }
  return 'Penutup Naratif';
}

export function computeLocalFlopDiagnostics(
  videos: VideoSummary[],
  videoDetailsMap: Map<string, VideoDetailRecord>
): LocalFlopDiagnostics {
  const totalCount = videos.length;
  const flopVideos = videos.filter((v) => v.label === 'flop');
  const okVideos = videos.filter((v) => v.label === 'ok');
  const semiViralVideos = videos.filter((v) => v.label === 'semi_viral');
  const viralVideos = videos.filter((v) => v.label === 'viral');
  const winnerVideos = [...viralVideos, ...semiViralVideos];

  const flopCount = flopVideos.length;
  const okCount = okVideos.length;
  const semiViralCount = semiViralVideos.length;
  const viralCount = viralVideos.length;
  const winnerCount = winnerVideos.length;
  const flopRatePct = totalCount > 0 ? Math.round((flopCount / totalCount) * 100) : 0;

  const avgDuration = (list: VideoSummary[]) => {
    const valid = list.filter((v) => v.duration > 0);
    if (valid.length === 0) return 0;
    return Math.round(valid.reduce((acc, v) => acc + v.duration, 0) / valid.length);
  };

  const computeDissectionAverages = (list: VideoSummary[]) => {
    let dissected = 0;
    let openLoopsSum = 0;
    let revealSum = 0;
    let wordsCounted = 0;
    let wordsSum = 0;

    for (const v of list) {
      const detail = videoDetailsMap.get(v.id);
      const tr = detail?.transcript?.trim() || '';
      if (tr) {
        wordsSum += tr.split(/\s+/).filter(Boolean).length;
        wordsCounted += 1;
      }
      const dis = detail?.dissection;
      if (dis) {
        dissected += 1;
        openLoopsSum += Number(dis.hook?.open_loops || 0);
        revealSum += Number(dis.reveal_position_pct || 0);
      }
    }

    return {
      avgOpenLoops:
        dissected > 0 ? Number((openLoopsSum / dissected).toFixed(1)) : 0,
      avgRevealPct: dissected > 0 ? Math.round(revealSum / dissected) : 0,
      avgWords: wordsCounted > 0 ? Math.round(wordsSum / wordsCounted) : 0,
    };
  };

  const flopDis = computeDissectionAverages(flopVideos);
  const winDis = computeDissectionAverages(winnerVideos);

  // Compare hook types between FLOP and Winner videos
  const hookStats = new Map<string, { flopCount: number; winnerCount: number }>();
  const addHook = (v: VideoSummary, bucket: 'flop' | 'winner') => {
    const dis = videoDetailsMap.get(v.id)?.dissection;
    const hType = (dis?.hook?.type || inferFallbackHookCategory(v.title)).trim();
    const cur = hookStats.get(hType) || { flopCount: 0, winnerCount: 0 };
    if (bucket === 'flop') cur.flopCount += 1;
    else cur.winnerCount += 1;
    hookStats.set(hType, cur);
  };
  for (const v of flopVideos) addHook(v, 'flop');
  for (const v of winnerVideos) addHook(v, 'winner');

  const weakestHooks = Array.from(hookStats.entries())
    .map(([type, stat]) => {
      const totalHook = stat.flopCount + stat.winnerCount;
      return {
        type,
        flopCount: stat.flopCount,
        winnerCount: stat.winnerCount,
        flopSharePct: totalHook > 0 ? Math.round((stat.flopCount / totalHook) * 100) : 0,
      };
    })
    .filter((h) => h.flopCount > 0)
    .sort((a, b) => b.flopSharePct - a.flopSharePct || b.flopCount - a.flopCount)
    .slice(0, 6);

  // Compare payoff types & recap/conclusion endings between FLOP and Winner videos
  const payoffStats = new Map<
    string,
    { flopCount: number; winnerCount: number; exampleTitle?: string; examplePayoff?: string }
  >();
  let flopRecapCount = 0;
  let flopWithTranscriptCount = 0;
  let winnerRecapCount = 0;
  let winnerWithTranscriptCount = 0;

  const trackPayoff = (v: VideoSummary, bucket: 'flop' | 'winner') => {
    const detail = videoDetailsMap.get(v.id);
    const tr = detail?.transcript?.trim() || '';
    const dis = detail?.dissection;
    const payoffText = extractPayoffSnippet(tr, dis);
    const hasRecap = detectRecapEnding(payoffText || tr);

    if (tr || payoffText) {
      if (bucket === 'flop') {
        flopWithTranscriptCount += 1;
        if (hasRecap) flopRecapCount += 1;
      } else {
        winnerWithTranscriptCount += 1;
        if (hasRecap) winnerRecapCount += 1;
      }
    }

    const pType = inferPayoffCategory(tr, dis);
    if (!pType) return;
    const cur = payoffStats.get(pType) || { flopCount: 0, winnerCount: 0 };
    if (bucket === 'flop') {
      cur.flopCount += 1;
      if (!cur.examplePayoff && payoffText) {
        cur.exampleTitle = v.title;
        cur.examplePayoff = payoffText;
      }
    } else {
      cur.winnerCount += 1;
    }
    payoffStats.set(pType, cur);
  };
  for (const v of flopVideos) trackPayoff(v, 'flop');
  for (const v of winnerVideos) trackPayoff(v, 'winner');

  const weakestPayoffs = Array.from(payoffStats.entries())
    .map(([type, stat]) => {
      const totalPayoff = stat.flopCount + stat.winnerCount;
      return {
        type,
        flopCount: stat.flopCount,
        winnerCount: stat.winnerCount,
        flopSharePct: totalPayoff > 0 ? Math.round((stat.flopCount / totalPayoff) * 100) : 0,
        exampleTitle: stat.exampleTitle,
        examplePayoff: stat.examplePayoff,
      };
    })
    .filter((p) => p.flopCount > 0)
    .sort((a, b) => b.flopSharePct - a.flopSharePct || b.flopCount - a.flopCount)
    .slice(0, 6);

  const recapEndingStats = {
    flopRecapCount,
    flopWithTranscriptCount,
    winnerRecapCount,
    winnerWithTranscriptCount,
    flopRecapPct:
      flopWithTranscriptCount > 0
        ? Math.round((flopRecapCount / flopWithTranscriptCount) * 100)
        : 0,
    winnerRecapPct:
      winnerWithTranscriptCount > 0
        ? Math.round((winnerRecapCount / winnerWithTranscriptCount) * 100)
        : 0,
  };

  // Per-topic FLOP risk breakdown
  const topicMap = new Map<
    string,
    {
      total: number;
      flopCount: number;
      okCount: number;
      winnerCount: number;
      viewsSum: number;
    }
  >();

  for (const v of videos) {
    const disTopic = videoDetailsMap.get(v.id)?.dissection?.topic?.trim();
    const topicName = disTopic || v.topic?.trim() || 'Umum / Lainnya';
    const cur = topicMap.get(topicName) || {
      total: 0,
      flopCount: 0,
      okCount: 0,
      winnerCount: 0,
      viewsSum: 0,
    };
    cur.total += 1;
    cur.viewsSum += v.views;
    if (v.label === 'flop') cur.flopCount += 1;
    else if (v.label === 'ok') cur.okCount += 1;
    else cur.winnerCount += 1;
    topicMap.set(topicName, cur);
  }

  const topicRisks: FlopTopicRisk[] = Array.from(topicMap.entries())
    .map(([topic, stat]) => ({
      topic,
      total: stat.total,
      flopCount: stat.flopCount,
      okCount: stat.okCount,
      winnerCount: stat.winnerCount,
      flopRatePct: stat.total > 0 ? Math.round((stat.flopCount / stat.total) * 100) : 0,
      avgViews: stat.total > 0 ? Math.round(stat.viewsSum / stat.total) : 0,
    }))
    .sort(
      (a, b) =>
        b.flopRatePct - a.flopRatePct ||
        b.flopCount - a.flopCount ||
        a.avgViews - b.avgViews
    );

  // Worst performing videos (FLOPs first, fallback to lowest OK if dataset has 0 FLOPs)
  const underperformers =
    flopVideos.length > 0
      ? flopVideos
      : [...videos].sort((a, b) => a.views - b.views).slice(0, 12);

  const sortedUnderperformers = [...underperformers].sort(
    (a, b) => a.rel_score - b.rel_score || a.views - b.views
  );

  const flopHookPayoffExamples = sortedUnderperformers
    .filter((v) => {
      const d = videoDetailsMap.get(v.id);
      return Boolean(d?.dissection || d?.transcript?.trim());
    })
    .slice(0, 6)
    .map((v) => {
      const detail = videoDetailsMap.get(v.id);
      const tr = detail?.transcript?.trim() || '';
      const dis = detail?.dissection;
      const hookText = extractHookSnippet(tr, dis);
      const payoffText = extractPayoffSnippet(tr, dis);
      return {
        id: v.id,
        title: v.title,
        views: v.views,
        hookType: dis?.hook?.type || inferFallbackHookCategory(v.title),
        hookText,
        payoffType: inferPayoffCategory(tr, dis) || 'Belum dibedah',
        payoffText,
        hasRecapEnding: detectRecapEnding(payoffText || tr),
      };
    });

  const worstFlopVideos = sortedUnderperformers
    .slice(0, 15)
    .map((v) => {
      const detail = videoDetailsMap.get(v.id);
      return {
        id: v.id,
        title: v.title,
        views: v.views,
        rel_score: v.rel_score,
        duration: v.duration,
        topic: detail?.dissection?.topic || v.topic || 'Umum',
        label: v.label,
        hasTranscript: Boolean(detail?.transcript?.trim()),
        hasDissection: Boolean(detail?.dissection),
      };
    });

  return {
    totalCount,
    flopCount,
    okCount,
    semiViralCount,
    viralCount,
    winnerCount,
    flopRatePct,
    avgDurationFlop: avgDuration(flopVideos),
    avgDurationWinner: avgDuration(winnerVideos),
    avgOpenLoopsFlop: flopDis.avgOpenLoops,
    avgOpenLoopsWinner: winDis.avgOpenLoops,
    avgRevealPctFlop: flopDis.avgRevealPct,
    avgRevealPctWinner: winDis.avgRevealPct,
    avgWordsFlop: flopDis.avgWords,
    avgWordsWinner: winDis.avgWords,
    weakestHooks,
    weakestPayoffs,
    recapEndingStats,
    flopHookPayoffExamples,
    topicRisks,
    worstFlopVideos,
  };
}

function flopAuditCacheKey(scope: BibleScope, targetId?: string): string {
  const uid = auth.currentUser?.uid || 'anon';
  const suffix = scope === 'global' ? 'global' : `${scope}_${targetId || 'default'}`;
  return `yt_bible_flop_audit_v1_${uid}_${suffix}`;
}

export function getCachedFlopAudit(
  scope: BibleScope,
  targetId?: string
): FlopAuditReport | null {
  try {
    const raw = localStorage.getItem(flopAuditCacheKey(scope, targetId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as FlopAuditReport;
    if (!parsed || typeof parsed.diagnosis_summary !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveCachedFlopAudit(
  scope: BibleScope,
  targetId: string | undefined,
  report: FlopAuditReport
): void {
  try {
    localStorage.setItem(flopAuditCacheKey(scope, targetId), JSON.stringify(report));
  } catch {
    // Ignore storage quota issues
  }
}

export async function generateFlopAuditWithGemini(params: {
  scope: BibleScope;
  targetId?: string;
  scopeLabel: string;
  videos: VideoSummary[];
  videoDetailsMap: Map<string, VideoDetailRecord>;
}): Promise<FlopAuditReport> {
  getUidOrThrow();
  const diagnostics = computeLocalFlopDiagnostics(params.videos, params.videoDetailsMap);

  const mapSample = (v: VideoSummary) => {
    const detail = params.videoDetailsMap.get(v.id);
    const dis = detail?.dissection;
    const tr = detail?.transcript || '';
    return {
      title: v.title,
      label: formatVideoLabel(v.label),
      views: v.views,
      rel_score: v.rel_score,
      duration: v.duration,
      topic: dis?.topic || v.topic,
      hook_type: dis?.hook?.type || inferFallbackHookCategory(v.title),
      hook_excerpt: extractHookSnippet(tr, dis),
      payoff_type: inferPayoffCategory(tr, dis) || null,
      payoff_excerpt: extractPayoffSnippet(tr, dis),
      open_loops: dis?.hook?.open_loops ?? null,
      reveal_position_pct: dis?.reveal_position_pct ?? null,
      transcript_excerpt: tr.slice(0, 220),
    };
  };

  const flopList = params.videos
    .filter((v) => v.label === 'flop')
    .sort((a, b) => a.rel_score - b.rel_score || a.views - b.views);

  const fallbackWeakList =
    flopList.length > 0
      ? flopList
      : [...params.videos].sort((a, b) => a.views - b.views).slice(0, 12);

  const winnerList = params.videos
    .filter((v) => v.label === 'viral' || v.label === 'semi_viral')
    .sort((a, b) => b.views - a.views);

  const fallbackTopList =
    winnerList.length > 0
      ? winnerList
      : [...params.videos].sort((a, b) => b.views - a.views).slice(0, 12);

  const okList = params.videos
    .filter((v) => v.label === 'ok')
    .sort((a, b) => a.views - b.views)
    .slice(0, 12);

  const res = await authFetch(
    '/api/gemini/flop-audit',
    {
      method: 'POST',
      body: JSON.stringify({
        scope: params.scope,
        scopeLabel: params.scopeLabel,
        flopSamples: fallbackWeakList.slice(0, 25).map(mapSample),
        viralSamples: fallbackTopList.slice(0, 20).map(mapSample),
        okSamples: okList.map(mapSample),
        topicBreakdown: diagnostics.topicRisks.slice(0, 15),
        localMetrics: {
          total_videos: diagnostics.totalCount,
          flop_count: diagnostics.flopCount,
          flop_rate_pct: diagnostics.flopRatePct,
          winner_count: diagnostics.winnerCount,
          avg_duration_flop_sec: diagnostics.avgDurationFlop,
          avg_duration_winner_sec: diagnostics.avgDurationWinner,
          avg_open_loops_flop: diagnostics.avgOpenLoopsFlop,
          avg_open_loops_winner: diagnostics.avgOpenLoopsWinner,
          avg_reveal_pct_flop: diagnostics.avgRevealPctFlop,
          avg_reveal_pct_winner: diagnostics.avgRevealPctWinner,
          avg_words_flop: diagnostics.avgWordsFlop,
          avg_words_winner: diagnostics.avgWordsWinner,
          weakest_hooks: diagnostics.weakestHooks,
          weakest_payoffs: diagnostics.weakestPayoffs,
          recap_ending_stats: diagnostics.recapEndingStats,
        },
      }),
    },
    95000
  );

  const report = await parseJsonOrThrow<FlopAuditReport>(res);
  const fullReport: FlopAuditReport = {
    ...report,
    scope: params.scope,
    target_id: params.targetId,
    scope_label: params.scopeLabel,
  };
  saveCachedFlopAudit(params.scope, params.targetId, fullReport);
  return fullReport;
}

// ---------------------------------------------------------------------------
// Viral Topic Criteria & Script Guidelines (All Workspace Data)
// ---------------------------------------------------------------------------

export function computeLocalViralGuidelinesStats(
  videos: VideoSummary[],
  videoDetailsMap: Map<string, VideoDetailRecord>
): LocalViralGuidelinesStats {
  const totalCount = videos.length;
  const viralVideos = videos.filter((v) => v.label === 'viral');
  const semiViralVideos = videos.filter((v) => v.label === 'semi_viral');
  const winnerVideos = [...viralVideos, ...semiViralVideos];
  const okVideos = videos.filter((v) => v.label === 'ok');
  const flopVideos = videos.filter((v) => v.label === 'flop');

  const viralCount = viralVideos.length;
  const semiViralCount = semiViralVideos.length;
  const winnerCount = winnerVideos.length;
  const okCount = okVideos.length;
  const flopCount = flopVideos.length;
  const winnerRatePct = totalCount > 0 ? Math.round((winnerCount / totalCount) * 100) : 0;

  let dissectedCount = 0;
  let transcribedCount = 0;
  for (const v of videos) {
    const detail = videoDetailsMap.get(v.id);
    if (detail?.dissection) dissectedCount += 1;
    if (detail?.transcript?.trim()) transcribedCount += 1;
  }

  const avgDur = (list: VideoSummary[]) => {
    const valid = list.filter((v) => v.duration > 0);
    if (valid.length === 0) return 0;
    return Math.round(valid.reduce((acc, v) => acc + v.duration, 0) / valid.length);
  };

  const benchmarkPool = winnerVideos.length > 0 ? winnerVideos : okVideos.length > 0 ? okVideos : videos;
  const validWinnerDurs = benchmarkPool
    .map((v) => v.duration)
    .filter((d) => d > 0)
    .sort((a, b) => a - b);

  let recommendedDurationRange = { min: 30, max: 52 };
  if (validWinnerDurs.length >= 4) {
    const q1 = validWinnerDurs[Math.floor(validWinnerDurs.length * 0.25)];
    const q3 = validWinnerDurs[Math.floor(validWinnerDurs.length * 0.75)];
    recommendedDurationRange = {
      min: Math.max(15, q1),
      max: Math.max(q1 + 5, q3),
    };
  } else if (validWinnerDurs.length > 0) {
    const avg = avgDur(benchmarkPool);
    recommendedDurationRange = {
      min: Math.max(15, avg - 8),
      max: avg + 8,
    };
  }

  const avgWords = (list: VideoSummary[]) => {
    let sum = 0;
    let cnt = 0;
    for (const v of list) {
      const tr = videoDetailsMap.get(v.id)?.transcript?.trim() || '';
      if (tr) {
        sum += tr.split(/\s+/).filter(Boolean).length;
        cnt += 1;
      }
    }
    return cnt > 0 ? Math.round(sum / cnt) : 0;
  };

  // Dissection pattern aggregation across winners (fallback to all dissected if 0 winners)
  const dissectedAll = videos.filter((v) => Boolean(videoDetailsMap.get(v.id)?.dissection));
  const dissectedWinners = winnerVideos.filter((v) =>
    Boolean(videoDetailsMap.get(v.id)?.dissection)
  );
  const disPool = dissectedWinners.length > 0 ? dissectedWinners : dissectedAll;

  const sectionTotals: Record<string, number> = {
    hook: 0,
    context: 0,
    story: 0,
    twist: 0,
    payoff: 0,
  };
  const transMap = new Map<string, number>();
  const retMap = new Map<string, number>();
  const twistMap = new Map<string, number>();
  const payoffMap = new Map<string, number>();
  let openLoopsSum = 0;
  let revealSum = 0;

  for (const v of disPool) {
    const dis = videoDetailsMap.get(v.id)?.dissection;
    if (!dis) continue;
    openLoopsSum += Number(dis.hook?.open_loops || 0);
    revealSum += Number(dis.reveal_position_pct || 0);

    for (const tr of dis.transitions || []) {
      const c = tr.trim();
      if (c) transMap.set(c, (transMap.get(c) || 0) + 1);
    }
    for (const rd of dis.retention_devices || []) {
      const c = rd.trim();
      if (c) retMap.set(c, (retMap.get(c) || 0) + 1);
    }
    if (dis.twist_type?.trim()) {
      const c = dis.twist_type.trim();
      twistMap.set(c, (twistMap.get(c) || 0) + 1);
    }
    if (dis.payoff_type?.trim()) {
      const c = dis.payoff_type.trim();
      payoffMap.set(c, (payoffMap.get(c) || 0) + 1);
    }
    for (const sec of dis.sections || []) {
      if (sec.name in sectionTotals) {
        sectionTotals[sec.name] += sec.text.trim().split(/\s+/).filter(Boolean).length;
      }
    }
  }

  const avgWordsPerSectionWinner: Record<string, number> = {};
  for (const [k, val] of Object.entries(sectionTotals)) {
    avgWordsPerSectionWinner[k] = disPool.length > 0 ? Math.round(val / disPool.length) : 0;
  }

  const topMapEntries = (m: Map<string, number>, limit = 6) =>
    Array.from(m.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit);

  // Per-topic viral performance leaderboard
  const topicBuckets = new Map<
    string,
    {
      viewsList: number[];
      viralCount: number;
      semiViralCount: number;
      okCount: number;
      flopCount: number;
      bestTitle: string;
      bestViews: number;
    }
  >();

  for (const v of videos) {
    const disTopic = videoDetailsMap.get(v.id)?.dissection?.topic?.trim();
    const topicName = disTopic || v.topic?.trim() || 'Umum / Lainnya';
    const cur = topicBuckets.get(topicName) || {
      viewsList: [],
      viralCount: 0,
      semiViralCount: 0,
      okCount: 0,
      flopCount: 0,
      bestTitle: v.title,
      bestViews: v.views,
    };
    cur.viewsList.push(v.views);
    if (v.label === 'viral') cur.viralCount += 1;
    else if (v.label === 'semi_viral') cur.semiViralCount += 1;
    else if (v.label === 'ok') cur.okCount += 1;
    else cur.flopCount += 1;

    if (v.views > cur.bestViews) {
      cur.bestViews = v.views;
      cur.bestTitle = v.title;
    }
    topicBuckets.set(topicName, cur);
  }

  const topicLeaderboard: ViralTopicStat[] = Array.from(topicBuckets.entries())
    .map(([topic, stat]) => {
      const total = stat.viewsList.length;
      const wCount = stat.viralCount + stat.semiViralCount;
      const sorted = [...stat.viewsList].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const medianViews =
        sorted.length === 0
          ? 0
          : sorted.length % 2 === 0
          ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
          : sorted[mid];
      const avgViews =
        total > 0
          ? Math.round(stat.viewsList.reduce((acc, n) => acc + n, 0) / total)
          : 0;
      return {
        topic,
        total,
        viralCount: stat.viralCount,
        semiViralCount: stat.semiViralCount,
        winnerCount: wCount,
        okCount: stat.okCount,
        flopCount: stat.flopCount,
        winnerRatePct: total > 0 ? Math.round((wCount / total) * 100) : 0,
        avgViews,
        medianViews,
        bestTitle: stat.bestTitle,
        bestViews: stat.bestViews,
      };
    })
    .sort(
      (a, b) =>
        b.winnerRatePct - a.winnerRatePct ||
        b.avgViews - a.avgViews ||
        b.winnerCount - a.winnerCount
    );

  // Hook leaderboard across all videos (with real top winner hook example)
  const hookBuckets = new Map<
    string,
    {
      total: number;
      winnerCount: number;
      flopCount: number;
      viewsSum: number;
      bestViews: number;
      exampleTitle?: string;
      exampleHook?: string;
    }
  >();
  for (const v of videos) {
    const detail = videoDetailsMap.get(v.id);
    const dis = detail?.dissection;
    const tr = detail?.transcript || '';
    const hType = (dis?.hook?.type || inferFallbackHookCategory(v.title)).trim();
    const cur = hookBuckets.get(hType) || {
      total: 0,
      winnerCount: 0,
      flopCount: 0,
      viewsSum: 0,
      bestViews: -1,
    };
    cur.total += 1;
    cur.viewsSum += v.views;
    if (v.label === 'viral' || v.label === 'semi_viral') cur.winnerCount += 1;
    else if (v.label === 'flop') cur.flopCount += 1;

    const hookEx = extractHookSnippet(tr, dis);
    if (hookEx && v.views >= cur.bestViews) {
      cur.bestViews = v.views;
      cur.exampleTitle = v.title;
      cur.exampleHook = hookEx;
    }
    hookBuckets.set(hType, cur);
  }

  const hookLeaderboard: HookPerformanceStat[] = Array.from(hookBuckets.entries())
    .map(([type, stat]) => ({
      type,
      total: stat.total,
      winnerCount: stat.winnerCount,
      flopCount: stat.flopCount,
      winnerRatePct:
        stat.total > 0 ? Math.round((stat.winnerCount / stat.total) * 100) : 0,
      avgViews: stat.total > 0 ? Math.round(stat.viewsSum / stat.total) : 0,
      exampleTitle: stat.exampleTitle,
      exampleHook: stat.exampleHook,
    }))
    .sort((a, b) => b.winnerRatePct - a.winnerRatePct || b.avgViews - a.avgViews)
    .slice(0, 10);

  // Payoff leaderboard across dissected & transcribed videos
  const payoffBuckets = new Map<
    string,
    {
      total: number;
      winnerCount: number;
      flopCount: number;
      viewsSum: number;
      bestViews: number;
      exampleTitle?: string;
      examplePayoff?: string;
    }
  >();
  for (const v of videos) {
    const detail = videoDetailsMap.get(v.id);
    const dis = detail?.dissection;
    const tr = detail?.transcript || '';
    const pType = inferPayoffCategory(tr, dis);
    if (!pType) continue;
    const cur = payoffBuckets.get(pType) || {
      total: 0,
      winnerCount: 0,
      flopCount: 0,
      viewsSum: 0,
      bestViews: -1,
    };
    cur.total += 1;
    cur.viewsSum += v.views;
    if (v.label === 'viral' || v.label === 'semi_viral') cur.winnerCount += 1;
    else if (v.label === 'flop') cur.flopCount += 1;

    const payoffEx = extractPayoffSnippet(tr, dis);
    if (payoffEx && v.views >= cur.bestViews) {
      cur.bestViews = v.views;
      cur.exampleTitle = v.title;
      cur.examplePayoff = payoffEx;
    }
    payoffBuckets.set(pType, cur);
  }

  const payoffLeaderboard: PayoffPerformanceStat[] = Array.from(payoffBuckets.entries())
    .map(([type, stat]) => ({
      type,
      total: stat.total,
      winnerCount: stat.winnerCount,
      flopCount: stat.flopCount,
      winnerRatePct:
        stat.total > 0 ? Math.round((stat.winnerCount / stat.total) * 100) : 0,
      avgViews: stat.total > 0 ? Math.round(stat.viewsSum / stat.total) : 0,
      exampleTitle: stat.exampleTitle,
      examplePayoff: stat.examplePayoff,
    }))
    .sort((a, b) => b.winnerRatePct - a.winnerRatePct || b.avgViews - a.avgViews)
    .slice(0, 10);

  const topPool = winnerVideos.length > 0 ? winnerVideos : videos;

  const winnerHookPayoffPairs = [...topPool]
    .filter((v) => {
      const detail = videoDetailsMap.get(v.id);
      return Boolean(detail?.dissection || detail?.transcript?.trim());
    })
    .sort((a, b) => b.views - a.views || b.rel_score - a.rel_score)
    .slice(0, 8)
    .map((v) => {
      const detail = videoDetailsMap.get(v.id);
      const tr = detail?.transcript || '';
      const dis = detail?.dissection;
      return {
        id: v.id,
        title: v.title,
        views: v.views,
        label: v.label,
        hookType: dis?.hook?.type || inferFallbackHookCategory(v.title),
        hookText: extractHookSnippet(tr, dis),
        twistType: dis?.twist_type || '',
        payoffType: inferPayoffCategory(tr, dis) || 'Belum dibedah',
        payoffText: extractPayoffSnippet(tr, dis),
      };
    });

  const topWinnerVideos = [...topPool]
    .sort((a, b) => b.views - a.views || b.rel_score - a.rel_score)
    .slice(0, 12)
    .map((v) => {
      const detail = videoDetailsMap.get(v.id);
      return {
        id: v.id,
        title: v.title,
        views: v.views,
        rel_score: v.rel_score,
        duration: v.duration,
        topic: detail?.dissection?.topic || v.topic || 'Umum',
        label: v.label,
        hookType: detail?.dissection?.hook?.type || inferFallbackHookCategory(v.title),
        payoffType: inferPayoffCategory(detail?.transcript || '', detail?.dissection) || undefined,
        hasTranscript: Boolean(detail?.transcript?.trim()),
        hasDissection: Boolean(detail?.dissection),
      };
    });

  return {
    totalCount,
    viralCount,
    semiViralCount,
    winnerCount,
    okCount,
    flopCount,
    winnerRatePct,
    dissectedCount,
    transcribedCount,
    avgDurationWinner: avgDur(benchmarkPool),
    recommendedDurationRange,
    avgDurationAll: avgDur(videos),
    avgWordsWinner: avgWords(benchmarkPool),
    avgWordsAll: avgWords(videos),
    avgOpenLoopsWinner:
      disPool.length > 0 ? Number((openLoopsSum / disPool.length).toFixed(1)) : 0,
    avgRevealPctWinner:
      disPool.length > 0 ? Math.round(revealSum / disPool.length) : 0,
    avgWordsPerSectionWinner,
    topTransitionsWinner: topMapEntries(transMap, 8).map(([phrase, count]) => ({
      phrase,
      count,
    })),
    topRetentionDevicesWinner: topMapEntries(retMap, 6).map(([device, count]) => ({
      device,
      count,
    })),
    topTwistTypesWinner: topMapEntries(twistMap, 5).map(([type, count]) => ({
      type,
      count,
    })),
    topPayoffTypesWinner: topMapEntries(payoffMap, 5).map(([type, count]) => ({
      type,
      count,
    })),
    topicLeaderboard,
    hookLeaderboard,
    payoffLeaderboard,
    winnerHookPayoffPairs,
    topWinnerVideos,
  };
}

function viralGuidelinesCacheKey(scope: BibleScope, targetId?: string): string {
  const uid = auth.currentUser?.uid || 'anon';
  const suffix = scope === 'global' ? 'global' : `${scope}_${targetId || 'default'}`;
  return `yt_bible_viral_guidelines_v1_${uid}_${suffix}`;
}

export function getCachedViralGuidelines(
  scope: BibleScope,
  targetId?: string
): ViralGuidelinesReport | null {
  try {
    const raw = localStorage.getItem(viralGuidelinesCacheKey(scope, targetId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ViralGuidelinesReport;
    if (!parsed || typeof parsed.executive_summary !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveCachedViralGuidelines(
  scope: BibleScope,
  targetId: string | undefined,
  report: ViralGuidelinesReport
): void {
  try {
    localStorage.setItem(viralGuidelinesCacheKey(scope, targetId), JSON.stringify(report));
  } catch {
    // Ignore storage quota issues
  }
}

export async function generateViralGuidelinesWithGemini(params: {
  scope: BibleScope;
  targetId?: string;
  scopeLabel: string;
  videos: VideoSummary[];
  videoDetailsMap: Map<string, VideoDetailRecord>;
}): Promise<ViralGuidelinesReport> {
  getUidOrThrow();
  const stats = computeLocalViralGuidelinesStats(params.videos, params.videoDetailsMap);

  const mapRichSample = (v: VideoSummary) => {
    const detail = params.videoDetailsMap.get(v.id);
    const dis = detail?.dissection;
    const tr = detail?.transcript || '';
    return {
      title: v.title,
      label: formatVideoLabel(v.label),
      views: v.views,
      rel_score: v.rel_score,
      duration: v.duration,
      topic: dis?.topic || v.topic,
      hook_type: dis?.hook?.type || inferFallbackHookCategory(v.title),
      hook_excerpt: extractHookSnippet(tr, dis),
      open_loops: dis?.hook?.open_loops ?? null,
      reveal_position_pct: dis?.reveal_position_pct ?? null,
      twist_type: dis?.twist_type ?? null,
      payoff_type: inferPayoffCategory(tr, dis) || null,
      payoff_excerpt: extractPayoffSnippet(tr, dis),
      transitions: dis?.transitions?.slice(0, 4) ?? [],
      transcript_excerpt: tr.slice(0, 260),
    };
  };

  const winners = params.videos
    .filter((v) => v.label === 'viral' || v.label === 'semi_viral')
    .sort((a, b) => b.views - a.views);

  const fallbackWinners =
    winners.length > 0
      ? winners
      : [...params.videos].sort((a, b) => b.views - a.views).slice(0, 20);

  const okPool = params.videos
    .filter((v) => v.label === 'ok')
    .sort((a, b) => b.views - a.views)
    .slice(0, 12);

  const flopContrast = params.videos
    .filter((v) => v.label === 'flop')
    .sort((a, b) => a.rel_score - b.rel_score || a.views - b.views)
    .slice(0, 12);

  const res = await authFetch(
    '/api/gemini/viral-guidelines',
    {
      method: 'POST',
      body: JSON.stringify({
        scope: params.scope,
        scopeLabel: params.scopeLabel,
        winnerSamples: fallbackWinners.slice(0, 30).map(mapRichSample),
        okSamples: okPool.map(mapRichSample),
        flopContrastSamples: flopContrast.map(mapRichSample),
        topicLeaderboard: stats.topicLeaderboard.slice(0, 20),
        hookLeaderboard: stats.hookLeaderboard.slice(0, 10),
        payoffLeaderboard: stats.payoffLeaderboard.slice(0, 10),
        localMetrics: {
          total_videos: stats.totalCount,
          viral_count: stats.viralCount,
          semi_viral_count: stats.semiViralCount,
          ok_count: stats.okCount,
          flop_count: stats.flopCount,
          winner_rate_pct: stats.winnerRatePct,
          dissected_count: stats.dissectedCount,
          transcribed_count: stats.transcribedCount,
          avg_duration_winner_sec: stats.avgDurationWinner,
          recommended_duration_range_sec: stats.recommendedDurationRange,
          avg_words_winner: stats.avgWordsWinner,
          avg_open_loops_winner: stats.avgOpenLoopsWinner,
          avg_reveal_pct_winner: stats.avgRevealPctWinner,
          avg_words_per_section_winner: stats.avgWordsPerSectionWinner,
          top_transitions_winner: stats.topTransitionsWinner,
          top_retention_devices_winner: stats.topRetentionDevicesWinner,
          top_twist_types_winner: stats.topTwistTypesWinner,
          top_payoff_types_winner: stats.topPayoffTypesWinner,
        },
      }),
    },
    95000
  );

  const report = await parseJsonOrThrow<ViralGuidelinesReport>(res);
  const fullReport: ViralGuidelinesReport = {
    ...report,
    scope: params.scope,
    target_id: params.targetId,
    scope_label: params.scopeLabel,
  };
  saveCachedViralGuidelines(params.scope, params.targetId, fullReport);
  return fullReport;
}

export async function quickDissectTopVideos(params: {
  videos: VideoSummary[];
  videoDetailsMap: Map<string, VideoDetailRecord>;
  maxCount?: number;
  onProgress?: (done: number, total: number, currentTitle: string) => void;
}): Promise<number> {
  const uid = getUidOrThrow();
  const limit = params.maxCount ?? 10;
  const sortedUnanalyzed = [...params.videos]
    .filter((v) => !params.videoDetailsMap.get(v.id)?.dissection)
    .sort((a, b) => {
      const hasTa = params.videoDetailsMap.get(a.id)?.transcript?.trim() ? 1 : 0;
      const hasTb = params.videoDetailsMap.get(b.id)?.transcript?.trim() ? 1 : 0;
      if (hasTa !== hasTb) return hasTb - hasTa;
      return b.views - a.views;
    });

  const unanalyzed =
    limit > 0 ? sortedUnanalyzed.slice(0, limit) : sortedUnanalyzed;

  if (unanalyzed.length === 0) {
    return 0;
  }

  const detailsMap = new Map<string, { transcript: string; dissection?: VideoDissection }>();
  for (const [k, val] of params.videoDetailsMap.entries()) {
    detailsMap.set(k, { transcript: val.transcript, dissection: val.dissection });
  }

  const { dissectedCount, errors } = await batchDissectVideosInChunks({
    uid,
    videos: unanalyzed,
    detailsMap,
    chunkSize: 8,
    onChunkStarted: ({ startIdx, endIdx, total }) => {
      const sampleTitle = unanalyzed[startIdx]?.title || `${startIdx + 1}–${endIdx}`;
      params.onProgress?.(startIdx, total, `Batch ${startIdx + 1}–${endIdx}: ${sampleTitle}`);
    },
    onChunkFinished: ({ dissectedSoFar, total, endIdx }) => {
      const sampleTitle = unanalyzed[Math.max(0, endIdx - 1)]?.title || '';
      params.onProgress?.(dissectedSoFar, total, sampleTitle);
    },
  });

  if (dissectedCount === 0 && errors.length > 0) {
    throw new Error(errors[0]);
  }

  return dissectedCount;
}

// ---------------------------------------------------------------------------
// Uploaded Video Review & Data-Grounded Revision Analysis
// ---------------------------------------------------------------------------

function videoReviewHistoryKey(): string {
  const uid = auth.currentUser?.uid || 'anon';
  return `yt_bible_video_reviews_v1_${uid}`;
}

export function getVideoReviewHistory(): UploadedVideoReviewReport[] {
  try {
    const raw = localStorage.getItem(videoReviewHistoryKey());
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as UploadedVideoReviewReport[]) : [];
  } catch {
    return [];
  }
}

export function saveVideoReviewToHistory(
  report: UploadedVideoReviewReport
): UploadedVideoReviewReport[] {
  const current = getVideoReviewHistory().filter((r) => r.id !== report.id);
  const next = [report, ...current].slice(0, 10);
  try {
    localStorage.setItem(videoReviewHistoryKey(), JSON.stringify(next));
  } catch {
    // Ignore storage quota issues
  }
  return next;
}

export function deleteVideoReviewFromHistory(id: string): UploadedVideoReviewReport[] {
  const next = getVideoReviewHistory().filter((r) => r.id !== id);
  try {
    localStorage.setItem(videoReviewHistoryKey(), JSON.stringify(next));
  } catch {
    // Ignore storage quota issues
  }
  return next;
}

export async function uploadAndAnalyzeVideoWithGemini(params: {
  file: File;
  durationSec: number;
  videoWidth: number;
  videoHeight: number;
  workingTitle?: string;
  creatorNote?: string;
  scope: BibleScope;
  targetId?: string;
  scopeLabel: string;
  scopedVideos: VideoSummary[];
  videoDetailsMap: Map<string, VideoDetailRecord>;
  onStageChange?: (stage: 'uploading' | 'processing' | 'analyzing') => void;
  onProgress?: (pct: number) => void;
}): Promise<UploadedVideoReviewReport> {
  getUidOrThrow();

  const resolvedMime =
    params.file.type && params.file.type.startsWith('video/')
      ? params.file.type
      : params.file.name.toLowerCase().endsWith('.mov')
      ? 'video/quicktime'
      : params.file.name.toLowerCase().endsWith('.webm')
      ? 'video/webm'
      : params.file.name.toLowerCase().endsWith('.mkv')
      ? 'video/x-matroska'
      : 'video/mp4';

  const CHUNK_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB per chunk (safe under Cloud Run 32 MiB limit)
  const totalChunks = Math.max(1, Math.ceil(params.file.size / CHUNK_SIZE_BYTES));

  params.onStageChange?.('uploading');
  params.onProgress?.(0);

  const initRes = await authFetch(
    '/api/gemini/upload-video/init',
    {
      method: 'POST',
      body: JSON.stringify({
        fileName: params.file.name || 'short.mp4',
        mimeType: resolvedMime,
        fileSizeBytes: params.file.size,
        totalChunks,
      }),
    },
    30000
  );
  const { uploadId, chunkSizeBytes } = await parseJsonOrThrow<{
    uploadId: string;
    chunkSizeBytes: number;
  }>(initRes);

  const effectiveChunkSize = chunkSizeBytes || CHUNK_SIZE_BYTES;
  const computedTotalChunks = Math.max(
    1,
    Math.ceil(params.file.size / effectiveChunkSize)
  );

  for (let chunkIndex = 0; chunkIndex < computedTotalChunks; chunkIndex += 1) {
    const start = chunkIndex * effectiveChunkSize;
    const end = Math.min(params.file.size, start + effectiveChunkSize);
    const chunkBlob = params.file.slice(start, end);

    let lastErr: unknown = null;
    let uploadedChunk = false;
    for (let attempt = 0; attempt < 2 && !uploadedChunk; attempt += 1) {
      const token = await getAuthBearerToken();
      const chunkController = new AbortController();
      const chunkTimer = window.setTimeout(() => chunkController.abort(), 90000);
      try {
        const chunkRes = await fetch('/api/gemini/upload-video/chunk', {
          method: 'POST',
          signal: chunkController.signal,
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/octet-stream',
            'X-Upload-Id': uploadId,
            'X-Chunk-Index': String(chunkIndex),
          },
          body: chunkBlob,
        });
        await parseJsonOrThrow<{ ok: boolean }>(chunkRes);
        uploadedChunk = true;
      } catch (err) {
        lastErr = err;
        if (err instanceof DOMException && err.name === 'AbortError') {
          lastErr = new Error(
            `Timeout saat mengunggah bagian ${chunkIndex + 1}/${computedTotalChunks}.`
          );
        }
      } finally {
        window.clearTimeout(chunkTimer);
      }
    }

    if (!uploadedChunk) {
      throw lastErr instanceof Error
        ? lastErr
        : new Error('Gagal mengunggah potongan file video.');
    }

    params.onProgress?.(
      Math.min(100, Math.round(((chunkIndex + 1) / computedTotalChunks) * 100))
    );
  }

  params.onStageChange?.('processing');
  const completeRes = await authFetch(
    '/api/gemini/upload-video/complete',
    {
      method: 'POST',
      body: JSON.stringify({ uploadId }),
    },
    55000
  );
  let uploadMeta = await parseJsonOrThrow<{
    status?: 'ACTIVE' | 'PROCESSING';
    fileUri: string;
    geminiFileName: string;
    mimeType: string;
  }>(completeRes);

  const pollStart = Date.now();
  while (uploadMeta.status === 'PROCESSING') {
    if (Date.now() - pollStart > 110000) {
      throw new Error(
        'Pemrosesan video oleh Gemini melebihi batas waktu. Coba kompres video atau potong di bawah 60 detik.'
      );
    }
    await new Promise((r) => setTimeout(r, 2500));
    const statusRes = await authFetch(
      '/api/gemini/upload-video/status',
      {
        method: 'POST',
        body: JSON.stringify({
          geminiFileName: uploadMeta.geminiFileName,
          mimeType: uploadMeta.mimeType,
        }),
      },
      20000
    );
    uploadMeta = await parseJsonOrThrow<{
      status?: 'ACTIVE' | 'PROCESSING';
      fileUri: string;
      geminiFileName: string;
      mimeType: string;
    }>(statusRes);
  }

  params.onStageChange?.('analyzing');

  const viralStats = computeLocalViralGuidelinesStats(
    params.scopedVideos,
    params.videoDetailsMap
  );
  const flopStats = computeLocalFlopDiagnostics(
    params.scopedVideos,
    params.videoDetailsMap
  );
  const knowledgeSummary = buildKnowledgeSummary(
    params.scopedVideos,
    params.videoDetailsMap
  );

  const cachedViral =
    getCachedViralGuidelines(params.scope, params.targetId) ||
    getCachedViralGuidelines('global');
  const cachedFlop =
    getCachedFlopAudit(params.scope, params.targetId) || getCachedFlopAudit('global');

  const mapSample = (v: VideoSummary) => {
    const detail = params.videoDetailsMap.get(v.id);
    const dis = detail?.dissection;
    return {
      title: v.title,
      label: formatVideoLabel(v.label),
      views: v.views,
      rel_score: v.rel_score,
      duration: v.duration,
      topic: dis?.topic || v.topic,
      hook_type: dis?.hook?.type || inferFallbackHookCategory(v.title),
      open_loops: dis?.hook?.open_loops ?? null,
      reveal_position_pct: dis?.reveal_position_pct ?? null,
      transitions: dis?.transitions?.slice(0, 3) ?? [],
      transcript_excerpt: (detail?.transcript || '').slice(0, 220),
    };
  };

  const winners = [...params.scopedVideos]
    .filter((v) => v.label === 'viral' || v.label === 'semi_viral')
    .sort((a, b) => b.views - a.views)
    .slice(0, 12)
    .map(mapSample);

  const flops = [...params.scopedVideos]
    .filter((v) => v.label === 'flop')
    .sort((a, b) => a.rel_score - b.rel_score || a.views - b.views)
    .slice(0, 8)
    .map(mapSample);

  const analyzeRes = await authFetch(
    '/api/gemini/analyze-uploaded-video',
    {
      method: 'POST',
      body: JSON.stringify({
        fileUri: uploadMeta.fileUri,
        geminiFileName: uploadMeta.geminiFileName,
        mimeType: uploadMeta.mimeType || resolvedMime,
        originalFileName: params.file.name,
        fileSizeBytes: params.file.size,
        durationSec: params.durationSec,
        videoWidth: params.videoWidth,
        videoHeight: params.videoHeight,
        workingTitle: params.workingTitle?.trim() || '',
        creatorNote: params.creatorNote?.trim() || '',
        scopeLabel: params.scopeLabel,
        localBenchmarks: {
          totalCount: viralStats.totalCount,
          viralCount: viralStats.viralCount,
          semiViralCount: viralStats.semiViralCount,
          okCount: viralStats.okCount,
          flopCount: viralStats.flopCount,
          winnerRatePct: viralStats.winnerRatePct,
          flopRatePct: flopStats.flopRatePct,
          dissectedCount: viralStats.dissectedCount,
          avgDurationWinner: viralStats.avgDurationWinner,
          recommendedDurationRange: viralStats.recommendedDurationRange,
          avgDurationFlop: flopStats.avgDurationFlop,
          avgWordsWinner: viralStats.avgWordsWinner,
          avgOpenLoopsWinner: viralStats.avgOpenLoopsWinner,
          avgRevealPctWinner: viralStats.avgRevealPctWinner,
          avgWordsPerSectionWinner: viralStats.avgWordsPerSectionWinner,
          topTransitionsWinner: viralStats.topTransitionsWinner.slice(0, 6),
          topHooksWinner: viralStats.hookLeaderboard.slice(0, 5),
          weakestHooksFlop: flopStats.weakestHooks.slice(0, 4),
          topTopicsWinner: viralStats.topicLeaderboard.slice(0, 6),
          riskTopicsFlop: flopStats.topicRisks
            .filter((t) => t.flopCount > 0)
            .slice(0, 5),
        },
        knowledgeSummary,
        viralGuidelines: cachedViral
          ? {
              viral_topic_criteria: cachedViral.viral_topic_criteria.slice(0, 5),
              hook_formulas: cachedViral.hook_formulas.slice(0, 5),
              script_structure_blueprint:
                cachedViral.script_structure_blueprint.slice(0, 5),
              pacing_and_style_rules: cachedViral.pacing_and_style_rules.slice(0, 6),
            }
          : null,
        flopGuardrails: cachedFlop
          ? {
              why_flop_reasons: cachedFlop.why_flop_reasons.slice(0, 4),
              no_no_rules: cachedFlop.no_no_rules.slice(0, 6),
              no_no_topics: cachedFlop.no_no_topics.slice(0, 5),
            }
          : null,
        winnerSamples: winners,
        flopSamples: flops,
      }),
    },
    115000
  );

  const report = await parseJsonOrThrow<UploadedVideoReviewReport>(analyzeRes);
  saveVideoReviewToHistory(report);
  return report;
}

