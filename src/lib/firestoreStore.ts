import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import {
  AppSettings,
  BibleResponse,
  BibleScope,
  Channel,
  DecisionEvaluation,
  NicheItem,
  TrackedJob,
  VideoDetailRecord,
  VideoDetailResponse,
  VideoDissection,
  VideoSnapshot,
  VideoSummary,
} from '../types';
import { db, handleFirestoreError, OperationType } from './firebase';
import { classifyVideoLabelByViews } from '../utils/format';

function toValidFirestoreId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_');
  return (cleaned || `id_${Date.now().toString(36)}`).slice(0, 120);
}

function timestampToIso(val: unknown, fallback = new Date().toISOString()): string {
  if (val instanceof Timestamp) {
    return val.toDate().toISOString();
  }
  if (typeof val === 'string' && val.trim()) return val;
  return fallback;
}

export async function syncPrivateUserProfile(user: User): Promise<void> {
  if (!user.email) return;
  const path = `users/${user.uid}/private/profile`;
  const ref = doc(db, 'users', user.uid, 'private', 'profile');
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        userId: user.uid,
        email: user.email,
        displayName: (user.displayName || '').slice(0, 120),
        photoUrl: (user.photoURL || '').slice(0, 1000),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName: (user.displayName || '').slice(0, 120),
        photoUrl: (user.photoURL || '').slice(0, 1000),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export function subscribeUserSettings(
  uid: string,
  onData: (settings: AppSettings) => void
): () => void {
  const path = `users/${uid}/settings/preferences`;
  const ref = doc(db, 'users', uid, 'settings', 'preferences');
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onData({ viralThreshold: 2.0, flopThreshold: 0.5 });
        return;
      }
      const d = snap.data();
      onData({
        viralThreshold: typeof d.viralThreshold === 'number' ? d.viralThreshold : 2.0,
        flopThreshold: typeof d.flopThreshold === 'number' ? d.flopThreshold : 0.5,
      });
    },
    (err) => {
      handleFirestoreError(err, OperationType.GET, path);
    }
  );
}

export async function saveUserSettings(
  uid: string,
  settings: AppSettings
): Promise<void> {
  const path = `users/${uid}/settings/preferences`;
  const ref = doc(db, 'users', uid, 'settings', 'preferences');
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        viralThreshold: settings.viralThreshold,
        flopThreshold: settings.flopThreshold,
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        viralThreshold: settings.viralThreshold,
        flopThreshold: settings.flopThreshold,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export function subscribeChannels(
  uid: string,
  onData: (channels: Channel[]) => void
): () => void {
  const path = `users/${uid}/channels`;
  return onSnapshot(
    query(collection(db, 'users', uid, 'channels'), where('ownerId', '==', uid)),
    (snap) => {
      const items: Channel[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          name: String(data.name || ''),
          handle: String(data.handle || ''),
          description: data.description || '',
          url: data.url || '',
          avatar_url: data.avatarUrl || '',
          subscriber_text: data.subscriberText || '',
          total_videos_on_channel:
            typeof data.totalVideosOnChannel === 'number'
              ? data.totalVideosOnChannel
              : undefined,
          subs: Number(data.subs || 0),
          niche: String(data.niche || 'Umum / Lainnya'),
          language: String(data.language || 'id'),
          video_count: Number(data.videoCount || 0),
          viral_count: Number(data.viralCount || 0),
          flop_count: Number(data.flopCount || 0),
          transcribed_count: Number(data.transcribedCount || 0),
          scored_count: Number(data.scoredCount || 0),
          dissected_count: Number(data.dissectedCount || 0),
          last_scraped_at: data.lastScrapedAt || null,
        };
      });
      items.sort((a, b) => (b.last_scraped_at || '').localeCompare(a.last_scraped_at || ''));
      onData(items);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export function subscribeVideos(
  uid: string,
  onData: (videos: VideoSummary[]) => void
): () => void {
  const path = `users/${uid}/videos`;
  return onSnapshot(
    query(collection(db, 'users', uid, 'videos'), where('ownerId', '==', uid)),
    (snap) => {
      const items: VideoSummary[] = snap.docs.map((d) => {
        const data = d.data();
        const views = Number(data.views || 0);
        return {
          id: d.id,
          channel_id: String(data.channelId || ''),
          title: String(data.title || ''),
          views,
          duration: Number(data.duration || 0),
          published_at: String(data.publishedAt || new Date().toISOString()),
          rel_score: Number(data.relScore || 0),
          label: classifyVideoLabelByViews(views),
          topic: String(data.topic || 'Umum / Lainnya'),
          transcript_quality: Number(data.transcriptQuality || 0),
        };
      });
      onData(items);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

function jobCreatedIsoFallback(jobId: string, createdAt: unknown): string {
  if (createdAt instanceof Timestamp) {
    return createdAt.toDate().toISOString();
  }
  if (typeof createdAt === 'string' && createdAt.trim()) return createdAt;
  const parts = jobId.split('_');
  if (parts.length >= 2) {
    const parsedMs = parseInt(parts[1], 36);
    if (Number.isFinite(parsedMs) && parsedMs > 1_600_000_000_000) {
      return new Date(parsedMs).toISOString();
    }
  }
  return new Date(0).toISOString();
}

export function subscribeJobs(
  uid: string,
  onData: (jobs: TrackedJob[]) => void
): () => void {
  const path = `users/${uid}/jobs`;
  return onSnapshot(
    query(collection(db, 'users', uid, 'jobs'), where('ownerId', '==', uid)),
    (snap) => {
      const items: TrackedJob[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          job_id: d.id,
          type: data.type,
          channel_id: data.channelId || undefined,
          channel_name: data.channelName || undefined,
          niche: data.niche || undefined,
          status: data.status,
          progress: Number(data.progress || 0),
          log: Array.isArray(data.log) ? data.log.map(String) : [],
          created_at: jobCreatedIsoFallback(d.id, data.createdAt),
          updated_at: timestampToIso(data.updatedAt),
        };
      });
      items.sort((a, b) => b.created_at.localeCompare(a.created_at));
      onData(items.slice(0, 30));
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export function subscribeNiches(
  uid: string,
  onData: (niches: NicheItem[]) => void
): () => void {
  const path = `users/${uid}/niches`;
  return onSnapshot(
    query(collection(db, 'users', uid, 'niches'), where('ownerId', '==', uid)),
    (snap) => {
      const items: NicheItem[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          niche: String(data.niche || ''),
          demand: Number(data.demand || 0),
          hit_rate: Number(data.hitRate || 0),
          saturation: Number(data.saturation || 0),
          fit: Number(data.fit || 0),
          score: Number(data.score || 0),
          top_topics: Array.isArray(data.topTopics) ? data.topTopics : [],
          decisionSummary: data.decisionSummary || undefined,
        };
      });
      items.sort((a, b) => b.score - a.score);
      onData(items);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export function subscribeVideoDetails(
  uid: string,
  onData: (details: Map<string, VideoDetailRecord>) => void
): () => void {
  const path = `users/${uid}/videoDetails`;
  return onSnapshot(
    query(collection(db, 'users', uid, 'videoDetails'), where('ownerId', '==', uid)),
    (snap) => {
      const map = new Map<string, VideoDetailRecord>();
      for (const d of snap.docs) {
        const data = d.data();
        map.set(d.id, {
          videoId: d.id,
          channelId: String(data.channelId || ''),
          transcript: String(data.transcript || ''),
          snapshots: Array.isArray(data.snapshots)
            ? (data.snapshots as VideoSnapshot[])
            : [],
          dissection: (data.dissection as VideoDissection | undefined) || undefined,
          decisionScore:
            (data.decisionScore as DecisionEvaluation | undefined) || undefined,
        });
      }
      onData(map);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, path);
    }
  );
}

export async function getChannelDoc(
  uid: string,
  channelId: string
): Promise<Channel | null> {
  const id = toValidFirestoreId(channelId);
  const path = `users/${uid}/channels/${id}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'channels', id));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      id: snap.id,
      name: String(data.name || ''),
      handle: String(data.handle || ''),
      description: data.description || '',
      url: data.url || '',
      avatar_url: data.avatarUrl || '',
      subscriber_text: data.subscriberText || '',
      total_videos_on_channel:
        typeof data.totalVideosOnChannel === 'number'
          ? data.totalVideosOnChannel
          : undefined,
      subs: Number(data.subs || 0),
      niche: String(data.niche || 'Umum / Lainnya'),
      language: String(data.language || 'id'),
      video_count: Number(data.videoCount || 0),
      viral_count: Number(data.viralCount || 0),
      flop_count: Number(data.flopCount || 0),
      transcribed_count: Number(data.transcribedCount || 0),
      scored_count: Number(data.scoredCount || 0),
      dissected_count: Number(data.dissectedCount || 0),
      last_scraped_at: data.lastScrapedAt || null,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function getChannelVideosDoc(
  uid: string,
  channelId: string
): Promise<VideoSummary[]> {
  const cid = toValidFirestoreId(channelId);
  const path = `users/${uid}/videos`;
  try {
    const snap = await getDocs(
      query(collection(db, 'users', uid, 'videos'), where('ownerId', '==', uid))
    );
    const list: VideoSummary[] = [];
    for (const d of snap.docs) {
      const data = d.data();
      if (String(data.channelId || '') !== cid) continue;
      const views = Number(data.views || 0);
      list.push({
        id: d.id,
        channel_id: cid,
        title: String(data.title || ''),
        views,
        duration: Number(data.duration || 0),
        published_at: String(data.publishedAt || new Date().toISOString()),
        rel_score: Number(data.relScore || 0),
        label: classifyVideoLabelByViews(views),
        topic: String(data.topic || 'Umum / Lainnya'),
        transcript_quality: Number(data.transcriptQuality || 0),
      });
    }
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function getAllUserVideosDoc(uid: string): Promise<VideoSummary[]> {
  const path = `users/${uid}/videos`;
  try {
    const snap = await getDocs(
      query(collection(db, 'users', uid, 'videos'), where('ownerId', '==', uid))
    );
    const list: VideoSummary[] = [];
    for (const d of snap.docs) {
      const data = d.data();
      const views = Number(data.views || 0);
      list.push({
        id: d.id,
        channel_id: String(data.channelId || ''),
        title: String(data.title || ''),
        views,
        duration: Number(data.duration || 0),
        published_at: String(data.publishedAt || new Date().toISOString()),
        rel_score: Number(data.relScore || 0),
        label: classifyVideoLabelByViews(views),
        topic: String(data.topic || 'Umum / Lainnya'),
        transcript_quality: Number(data.transcriptQuality || 0),
      });
    }
    return list;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function upsertChannelDoc(uid: string, channel: Channel): Promise<Channel> {
  const id = toValidFirestoreId(channel.id);
  const path = `users/${uid}/channels/${id}`;
  const ref = doc(db, 'users', uid, 'channels', id);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        name: (channel.name || channel.handle || 'Channel').slice(0, 160),
        handle: (channel.handle || id).slice(0, 120),
        description: (channel.description || '').slice(0, 2000),
        url: (channel.url || '').slice(0, 500),
        avatarUrl: (channel.avatar_url || '').slice(0, 1000),
        subscriberText: (channel.subscriber_text || '').slice(0, 80),
        totalVideosOnChannel: Math.max(0, Math.round(channel.total_videos_on_channel || 0)),
        subs: Math.max(0, Math.round(channel.subs || 0)),
        niche: (channel.niche || 'Umum / Lainnya').slice(0, 120),
        language: (channel.language || 'id').slice(0, 16),
        videoCount: Math.max(0, Math.round(channel.video_count || 0)),
        viralCount: Math.max(0, Math.round(channel.viral_count || 0)),
        flopCount: Math.max(0, Math.round(channel.flop_count || 0)),
        transcribedCount: Math.max(0, Math.round(channel.transcribed_count || 0)),
        scoredCount: Math.max(0, Math.round(channel.scored_count || 0)),
        dissectedCount: Math.max(0, Math.round(channel.dissected_count || 0)),
        lastScrapedAt: channel.last_scraped_at || null,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        name: (channel.name || channel.handle || 'Channel').slice(0, 160),
        description: (channel.description || '').slice(0, 2000),
        niche: (channel.niche || 'Umum / Lainnya').slice(0, 120),
        avatarUrl: (channel.avatar_url || '').slice(0, 1000),
        subscriberText: (channel.subscriber_text || '').slice(0, 80),
        subs: Math.max(0, Math.round(channel.subs || 0)),
        totalVideosOnChannel: Math.max(0, Math.round(channel.total_videos_on_channel || 0)),
        updatedAt: serverTimestamp(),
      });
    }
    return { ...channel, id };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateChannelMetricsDoc(
  uid: string,
  channelId: string,
  metrics: {
    video_count: number;
    viral_count: number;
    flop_count: number;
    transcribed_count?: number;
    scored_count?: number;
    dissected_count?: number;
    last_scraped_at?: string | null;
  }
): Promise<void> {
  const id = toValidFirestoreId(channelId);
  const path = `users/${uid}/channels/${id}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'channels', id), {
      videoCount: Math.max(0, Math.round(metrics.video_count)),
      viralCount: Math.max(0, Math.round(metrics.viral_count)),
      flopCount: Math.max(0, Math.round(metrics.flop_count)),
      ...(metrics.transcribed_count !== undefined
        ? { transcribedCount: Math.max(0, Math.round(metrics.transcribed_count)) }
        : {}),
      ...(metrics.scored_count !== undefined
        ? { scoredCount: Math.max(0, Math.round(metrics.scored_count)) }
        : {}),
      ...(metrics.dissected_count !== undefined
        ? { dissectedCount: Math.max(0, Math.round(metrics.dissected_count)) }
        : {}),
      ...(metrics.last_scraped_at !== undefined
        ? { lastScrapedAt: metrics.last_scraped_at }
        : {}),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteChannelAndVideosDoc(
  uid: string,
  channelId: string,
  channelVideoIds: string[]
): Promise<void> {
  const id = toValidFirestoreId(channelId);
  try {
    for (let i = 0; i < channelVideoIds.length; i += 200) {
      const slice = channelVideoIds.slice(i, i + 200);
      const batch = writeBatch(db);
      for (const vid of slice) {
        const cleanVid = toValidFirestoreId(vid);
        batch.delete(doc(db, 'users', uid, 'videos', cleanVid));
        batch.delete(doc(db, 'users', uid, 'videoDetails', cleanVid));
      }
      await batch.commit();
    }
    await deleteDoc(doc(db, 'users', uid, 'channels', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `users/${uid}/channels/${id}`);
  }
}

export async function saveVideosBatch(
  uid: string,
  videos: VideoSummary[]
): Promise<void> {
  const path = `users/${uid}/videos`;
  try {
    const existingSnap = await getDocs(
      query(collection(db, 'users', uid, 'videos'), where('ownerId', '==', uid))
    );
    const existingMap = new Map<string, { duration: number; transcriptQuality: number }>();
    for (const d of existingSnap.docs) {
      const data = d.data();
      existingMap.set(d.id, {
        duration: Number(data.duration || 0),
        transcriptQuality: Number(data.transcriptQuality || 0),
      });
    }

    for (let i = 0; i < videos.length; i += 400) {
      const chunk = videos.slice(i, i + 400);
      const batch = writeBatch(db);
      for (const v of chunk) {
        const vid = toValidFirestoreId(v.id);
        const cid = toValidFirestoreId(v.channel_id);
        const ref = doc(db, 'users', uid, 'videos', vid);
        const views = Math.max(0, Math.round(v.views || 0));
        const duration = Math.max(0, Math.round(v.duration || 0));
        const relScore = Math.max(0, Number(v.rel_score || 0));
        const topic = (v.topic || 'Umum / Lainnya').slice(0, 120);
        const transcriptQuality = Math.min(
          1,
          Math.max(0, Number(v.transcript_quality || 0))
        );

        const prev = existingMap.get(vid);
        const normalizedLabel = classifyVideoLabelByViews(views);
        if (prev) {
          batch.update(ref, {
            views,
            duration: duration > 0 ? duration : prev.duration,
            relScore,
            label: normalizedLabel,
            topic,
            transcriptQuality:
              transcriptQuality > 0 ? transcriptQuality : prev.transcriptQuality,
            updatedAt: serverTimestamp(),
          });
        } else {
          existingMap.set(vid, { duration, transcriptQuality });
          batch.set(ref, {
            ownerId: uid,
            channelId: cid,
            title: (v.title || 'Shorts Tanpa Judul').slice(0, 300),
            views,
            duration,
            publishedAt: (v.published_at || new Date().toISOString()).slice(0, 64),
            relScore,
            label: normalizedLabel,
            topic,
            transcriptQuality,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateVideosBatch(
  uid: string,
  updates: Array<{
    id: string;
    views?: number;
    duration?: number;
    rel_score?: number;
    label?: VideoSummary['label'];
    topic?: string;
    transcript_quality?: number;
  }>
): Promise<void> {
  const path = `users/${uid}/videos`;
  try {
    for (let i = 0; i < updates.length; i += 400) {
      const chunk = updates.slice(i, i + 400);
      const batch = writeBatch(db);
      for (const item of chunk) {
        const vid = toValidFirestoreId(item.id);
        const ref = doc(db, 'users', uid, 'videos', vid);
        batch.update(ref, {
          ...(item.views !== undefined ? { views: Math.max(0, Math.round(item.views)) } : {}),
          ...(item.duration !== undefined
            ? { duration: Math.max(0, Math.round(item.duration)) }
            : {}),
          ...(item.rel_score !== undefined ? { relScore: Number(item.rel_score) } : {}),
          ...(item.label !== undefined ? { label: item.label } : {}),
          ...(item.topic !== undefined ? { topic: item.topic.slice(0, 120) } : {}),
          ...(item.transcript_quality !== undefined
            ? {
                transcriptQuality: Math.min(
                  1,
                  Math.max(0, Number(item.transcript_quality))
                ),
              }
            : {}),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function getVideoDetailDoc(
  uid: string,
  video: VideoSummary
): Promise<VideoDetailResponse> {
  const vid = toValidFirestoreId(video.id);
  const path = `users/${uid}/videoDetails/${vid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'videoDetails', vid));
    if (!snap.exists()) {
      return {
        video,
        transcript: '',
        snapshots: [{ views: video.views, scraped_at: video.published_at }],
      };
    }
    const data = snap.data();
    return {
      video,
      transcript: String(data.transcript || ''),
      snapshots: Array.isArray(data.snapshots)
        ? (data.snapshots as VideoSnapshot[])
        : [{ views: video.views, scraped_at: video.published_at }],
      dissection: (data.dissection as VideoDissection | undefined) || undefined,
      decisionScore: (data.decisionScore as DecisionEvaluation | undefined) || undefined,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function upsertVideoDetailDoc(
  uid: string,
  video: VideoSummary,
  patch: {
    transcript?: string;
    snapshots?: VideoSnapshot[];
    dissection?: VideoDissection;
    decisionScore?: DecisionEvaluation;
  }
): Promise<void> {
  const vid = toValidFirestoreId(video.id);
  const cid = toValidFirestoreId(video.channel_id);
  const path = `users/${uid}/videoDetails/${vid}`;
  const ref = doc(db, 'users', uid, 'videoDetails', vid);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        videoId: vid,
        channelId: cid,
        transcript: (patch.transcript || '').slice(0, 20000),
        snapshots: (
          patch.snapshots || [{ views: video.views, scraped_at: video.published_at }]
        ).slice(0, 60),
        ...(patch.dissection ? { dissection: patch.dissection } : {}),
        ...(patch.decisionScore ? { decisionScore: patch.decisionScore } : {}),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        ...(patch.transcript !== undefined
          ? { transcript: patch.transcript.slice(0, 20000) }
          : {}),
        ...(patch.snapshots !== undefined
          ? { snapshots: patch.snapshots.slice(0, 60) }
          : {}),
        ...(patch.dissection !== undefined ? { dissection: patch.dissection } : {}),
        ...(patch.decisionScore !== undefined
          ? { decisionScore: patch.decisionScore }
          : {}),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function getAllVideoDetailsMap(
  uid: string
): Promise<Map<string, { transcript: string; dissection?: VideoDissection }>> {
  const path = `users/${uid}/videoDetails`;
  try {
    const snap = await getDocs(
      query(collection(db, 'users', uid, 'videoDetails'), where('ownerId', '==', uid))
    );
    const map = new Map<string, { transcript: string; dissection?: VideoDissection }>();
    for (const d of snap.docs) {
      const data = d.data();
      map.set(d.id, {
        transcript: String(data.transcript || ''),
        dissection: data.dissection as VideoDissection | undefined,
      });
    }
    return map;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function getBibleDoc(
  uid: string,
  scope: BibleScope,
  targetId?: string
): Promise<BibleResponse | null> {
  const bibleId = toValidFirestoreId(`${scope}_${targetId || 'all'}`);
  const path = `users/${uid}/bibles/${bibleId}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'bibles', bibleId));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      scope: data.scope,
      target_id: data.targetId,
      markdown: String(data.markdown || ''),
      rules: Array.isArray(data.rules) ? data.rules : [],
      blueprint: Array.isArray(data.blueprint) ? data.blueprint : [],
      generated_at: String(data.generatedAt || new Date().toISOString()),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function saveBibleDoc(
  uid: string,
  scope: BibleScope,
  bible: BibleResponse,
  targetId?: string
): Promise<void> {
  const bibleId = toValidFirestoreId(`${scope}_${targetId || 'all'}`);
  const path = `users/${uid}/bibles/${bibleId}`;
  const ref = doc(db, 'users', uid, 'bibles', bibleId);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        scope,
        ...(targetId ? { targetId: toValidFirestoreId(targetId) } : {}),
        markdown: bible.markdown.slice(0, 50000),
        rules: bible.rules.slice(0, 50),
        blueprint: bible.blueprint.slice(0, 20),
        generatedAt: bible.generated_at.slice(0, 64),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        markdown: bible.markdown.slice(0, 50000),
        rules: bible.rules.slice(0, 50),
        blueprint: bible.blueprint.slice(0, 20),
        generatedAt: bible.generated_at.slice(0, 64),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function upsertNicheDoc(uid: string, item: NicheItem): Promise<void> {
  const nicheId = toValidFirestoreId(item.id || item.niche.toLowerCase());
  const path = `users/${uid}/niches/${nicheId}`;
  const ref = doc(db, 'users', uid, 'niches', nicheId);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        ownerId: uid,
        niche: item.niche.slice(0, 120),
        demand: item.demand,
        hitRate: item.hit_rate,
        saturation: item.saturation,
        fit: item.fit,
        score: item.score,
        topTopics: item.top_topics.slice(0, 20),
        ...(item.decisionSummary ? { decisionSummary: item.decisionSummary } : {}),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        demand: item.demand,
        hitRate: item.hit_rate,
        saturation: item.saturation,
        fit: item.fit,
        score: item.score,
        topTopics: item.top_topics.slice(0, 20),
        ...(item.decisionSummary ? { decisionSummary: item.decisionSummary } : {}),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function createJobDoc(
  uid: string,
  job: Omit<TrackedJob, 'created_at' | 'updated_at'>
): Promise<void> {
  const jobId = toValidFirestoreId(job.job_id);
  const path = `users/${uid}/jobs/${jobId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'jobs', jobId), {
      ownerId: uid,
      type: job.type,
      ...(job.channel_id ? { channelId: toValidFirestoreId(job.channel_id) } : {}),
      ...(job.channel_name ? { channelName: job.channel_name.slice(0, 160) } : {}),
      ...(job.niche ? { niche: job.niche.slice(0, 120) } : {}),
      status: job.status,
      progress: job.progress,
      log: job.log.slice(0, 100),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateJobDoc(
  uid: string,
  jobId: string,
  patch: Pick<TrackedJob, 'status' | 'progress' | 'log'>
): Promise<void> {
  const cleanId = toValidFirestoreId(jobId);
  const path = `users/${uid}/jobs/${cleanId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'jobs', cleanId), {
      status: patch.status,
      progress: Math.min(100, Math.max(0, Math.round(patch.progress))),
      log: patch.log.slice(0, 100),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}
