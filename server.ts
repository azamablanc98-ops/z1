import 'dotenv/config';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import JSZip from 'jszip';
import { WebSocket, WebSocketServer } from 'ws';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { type DecodedIdToken, getAuth } from 'firebase-admin/auth';
import {
  GoogleGenAI,
  type LiveServerMessage,
  Modality,
  ThinkingLevel,
  Type,
} from '@google/genai';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;

// ---------------------------------------------------------------------------
// Firebase Admin (ID token verification only — works on any project without IAM)
// ---------------------------------------------------------------------------
const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

interface AuthenticatedRequest extends Request {
  user?: DecodedIdToken;
}

async function verifyBearerToken(authHeader?: string): Promise<DecodedIdToken> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new Error('Autentikasi diperlukan. Silakan masuk dengan akun Google.');
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    throw new Error('Token autentikasi tidak ditemukan.');
  }
  const decoded = await adminAuth.verifyIdToken(token);
  if (decoded.email_verified === false) {
    throw new Error('Email akun Google belum terverifikasi.');
  }
  return decoded;
}

async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    req.user = await verifyBearerToken(req.headers.authorization);
    next();
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Sesi login tidak valid atau kedaluwarsa.';
    res.status(401).json({ error: message });
  }
}

// ---------------------------------------------------------------------------
// Shared Server-Side Gemini Clients
// ---------------------------------------------------------------------------
function getGeminiApiKey(): string {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    throw new Error(
      'GEMINI_API_KEY belum tersedia di environment server. Periksa panel Settings > Secrets.'
    );
  }
  return key;
}

let cachedAiKey = '';
let cachedAi: GoogleGenAI | null = null;
let cachedDecisionsAi: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI {
  const key = getGeminiApiKey();
  if (!cachedAi || cachedAiKey !== key) {
    cachedAiKey = key;
    cachedAi = new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedDecisionsAi = new GoogleGenAI({
      apiKey: key,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAi;
}

function getDecisionsAiClient(): GoogleGenAI {
  getAiClient();
  if (!cachedDecisionsAi) {
    throw new Error('Decisions API client gagal diinisialisasi.');
  }
  return cachedDecisionsAi;
}

function extractGeminiError(err: unknown): { status: number; message: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();
  // Note: Nginx proxy_intercept_errors intercepts 403, 502, 503, 504 and replaces JSON with HTML 200.
  // Use 500 / 429 / 400 so API JSON error payloads always reach the frontend intact.
  if (rawMessage.includes('GEMINI_API_KEY')) {
    return { status: 500, message: rawMessage };
  }
  if (lower.includes('403') || lower.includes('permission_denied')) {
    return {
      status: 500,
      message: `Akses model ditolak (${rawMessage}). Pastikan API key valid atau aktifkan API key berbayar di Settings > Secrets jika model memerlukannya.`,
    };
  }
  if (lower.includes('429') || lower.includes('resource_exhausted')) {
    return {
      status: 429,
      message: `Kuota API Gemini tercapai (${rawMessage}). Coba lagi beberapa saat atau gunakan API key berbayar di Settings > Secrets.`,
    };
  }
  if (lower.includes('400') || lower.includes('invalid_argument')) {
    return { status: 400, message: rawMessage };
  }
  return { status: 500, message: rawMessage || 'Gagal menghubungi layanan Gemini AI.' };
}

// ---------------------------------------------------------------------------
// YouTube Helpers
// ---------------------------------------------------------------------------
function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/\\n/g, '\n');
}

function parseCompactCount(text?: string): number {
  if (!text) return 0;
  const cleaned = text.replace(/,/g, '.').trim();
  const match = cleaned.match(/([0-9]+(?:\.[0-9]+)?)\s*(K|M|B|rb|jt|miliar)?/i);
  if (!match) return 0;
  const value = parseFloat(match[1]);
  if (Number.isNaN(value)) return 0;
  const unit = (match[2] || '').toLowerCase();
  if (unit === 'k' || unit === 'rb') return Math.round(value * 1_000);
  if (unit === 'm' || unit === 'jt') return Math.round(value * 1_000_000);
  if (unit === 'b' || unit === 'miliar') return Math.round(value * 1_000_000_000);
  return Math.round(value);
}

type ServerVideoLabel = 'viral' | 'semi_viral' | 'ok' | 'flop';

function classifyVideoLabelByViews(views: number): ServerVideoLabel {
  const safe = Number.isFinite(views) ? Math.max(0, views) : 0;
  if (safe > 1_000_000) return 'viral';
  if (safe >= 500_000) return 'semi_viral';
  if (safe >= 100_000) return 'ok';
  return 'flop';
}

function parseLooseJsonObject<T>(rawText: string): T | null {
  const cleaned = rawText.trim();
  if (!cleaned) return null;
  const fencedMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : cleaned;
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(candidate.slice(firstBrace, lastBrace + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function normalizeYouTubeChannelUrl(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('URL atau handle channel YouTube wajib diisi.');
  }

  if (!trimmed.includes('/') && !trimmed.includes('.')) {
    const slug = trimmed.replace(/^@/, '').replace(/[^a-zA-Z0-9._-]/g, '');
    if (!slug) {
      throw new Error('Format handle channel tidak valid.');
    }
    return `https://www.youtube.com/@${slug}`;
  }

  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withProto);
  } catch {
    throw new Error('Format URL tidak valid.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  if (host !== 'youtube.com') {
    throw new Error('Gunakan URL youtube.com yang mengarah ke halaman channel.');
  }

  const segments = parsed.pathname
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    throw new Error('URL harus mengarah ke profil channel (contoh: youtube.com/@handle).');
  }

  const atSeg = segments.find((s) => s.startsWith('@'));
  if (atSeg) {
    const clean = atSeg.slice(1).replace(/[^a-zA-Z0-9._-]/g, '');
    if (!clean) throw new Error('Handle channel tidak valid.');
    return `https://www.youtube.com/@${clean}`;
  }

  const first = segments[0].toLowerCase();
  if (first === 'channel' && segments[1]) {
    const cid = segments[1].replace(/[^a-zA-Z0-9_-]/g, '');
    return `https://www.youtube.com/channel/${cid}`;
  }

  if ((first === 'c' || first === 'user') && segments[1]) {
    const name = decodeURIComponent(segments[1]).replace(/[^a-zA-Z0-9._-]/g, '');
    return `https://www.youtube.com/${first}/${name}`;
  }

  if (['watch', 'shorts', 'playlist', 'feed', 'results'].includes(first)) {
    throw new Error('URL tersebut mengarah ke video/daftar, bukan halaman profil channel.');
  }

  const custom = decodeURIComponent(segments[0]).replace(/[^a-zA-Z0-9._-]/g, '');
  return `https://www.youtube.com/@${custom}`;
}

async function fetchYouTubeChannelProfile(rawUrl: string) {
  const targetUrl = normalizeYouTubeChannelUrl(rawUrl);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);

  let response: globalThis.Response;
  try {
    response = await fetch(targetUrl, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9,id;q=0.8',
      },
    });
  } finally {
    clearTimeout(timeout);
  }

  if (response.status === 404) {
    return { exists: false as const, status: 404, targetUrl };
  }

  if (!response.ok) {
    throw new Error(`YouTube mengembalikan status HTTP ${response.status}.`);
  }

  const html = await response.text();
  const ogTitle = html.match(/<meta property="og:title" content="([^"]*)"/)?.[1];
  const ogDesc = html.match(/<meta property="og:description" content="([^"]*)"/)?.[1];
  const ogImage = html.match(/<meta property="og:image" content="([^"]*)"/)?.[1];
  const channelId =
    html.match(/"channelId":"(UC[a-zA-Z0-9_-]{22})"/)?.[1] ||
    html.match(/<meta itemprop="identifier" content="([^"]*)"/)?.[1];

  if (!ogTitle || !channelId) {
    return { exists: false as const, status: 404, targetUrl };
  }

  const vanityUrl = html.match(/"vanityChannelUrl":"([^"]*)"/)?.[1];
  const handleFromVanity = vanityUrl?.match(/@([a-zA-Z0-9._-]+)/)?.[1];
  const handleFromTarget = targetUrl.match(/@([a-zA-Z0-9._-]+)/)?.[1];
  const handle = handleFromVanity
    ? `@${handleFromVanity}`
    : handleFromTarget
    ? `@${handleFromTarget}`
    : channelId;

  const canonicalUrl = handle.startsWith('@')
    ? `https://www.youtube.com/${handle}`
    : `https://www.youtube.com/channel/${channelId}`;

  const subscriberText =
    html.match(/"content":"([0-9.,]+\s*[KMB]?\s+subscribers?)"/i)?.[1] ||
    html.match(/"subscriberCountText":\{"simpleText":"([^"]*)"\}/)?.[1] ||
    '';

  const videoCountText =
    html.match(/"content":"([0-9.,]+\s*[KMB]?\s+videos?)"/i)?.[1] ||
    html.match(/"videosCountText":\{"runs":\[\{"text":"([^"]*)"\}/)?.[1] ||
    '';

  let recentTitles: string[] = [];
  try {
    const rssController = new AbortController();
    const rssTimeout = setTimeout(() => rssController.abort(), 3500);
    try {
      const rssRes = await fetch(
        `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
        { signal: rssController.signal }
      );
      if (rssRes.ok) {
        const xml = await rssRes.text();
        recentTitles = [...xml.matchAll(/<title>([^<]+)<\/title>/g)]
          .slice(1, 9)
          .map((m) => decodeHtmlEntities(m[1]));
      }
    } finally {
      clearTimeout(rssTimeout);
    }
  } catch {
    // Optional RSS enrichment
  }

  return {
    exists: true as const,
    verified_from_youtube: true,
    channel_id: channelId,
    url: canonicalUrl,
    handle,
    name: decodeHtmlEntities(ogTitle).trim(),
    description: decodeHtmlEntities(ogDesc || '').trim(),
    avatar_url: ogImage || '',
    subscriber_text: subscriberText,
    subs: parseCompactCount(subscriberText),
    video_count_text: videoCountText,
    total_videos_on_channel: parseCompactCount(videoCountText),
    recent_titles: recentTitles,
    language: 'id',
  };
}

function extractShortsFromInitialData(data: unknown): Array<{
  videoId: string;
  title: string;
  viewsText: string;
}> {
  const seen = new Set<string>();
  const results: Array<{ videoId: string; title: string; viewsText: string }> = [];

  function walk(node: unknown) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }

    const record = node as Record<string, unknown>;
    if (record.shortsLockupViewModel && typeof record.shortsLockupViewModel === 'object') {
      const m = record.shortsLockupViewModel as Record<string, any>;
      const videoId: string | undefined =
        m.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId;
      const title: string | undefined = m.overlayMetadata?.primaryText?.content;
      const viewsText: string = m.overlayMetadata?.secondaryText?.content || '0 views';
      if (videoId && title && !seen.has(videoId)) {
        seen.add(videoId);
        results.push({ videoId, title, viewsText });
      }
    } else if (record.reelItemRenderer && typeof record.reelItemRenderer === 'object') {
      const r = record.reelItemRenderer as Record<string, any>;
      const videoId: string | undefined = r.videoId;
      const title: string | undefined = r.headline?.simpleText;
      const viewsText: string = r.viewCountText?.simpleText || '0 views';
      if (videoId && title && !seen.has(videoId)) {
        seen.add(videoId);
        results.push({ videoId, title, viewsText });
      }
    }

    for (const val of Object.values(record)) {
      walk(val);
    }
  }

  walk(data);
  return results;
}

function findContinuationToken(node: unknown): string | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const token = findContinuationToken(item);
      if (token) return token;
    }
    return null;
  }
  const record = node as Record<string, any>;
  if (typeof record.continuationCommand?.token === 'string') {
    return record.continuationCommand.token;
  }
  for (const val of Object.values(record)) {
    const token = findContinuationToken(val);
    if (token) return token;
  }
  return null;
}

async function scrapeYouTubeChannelShorts(params: {
  url: string;
  channelId: string;
  niche: string;
  maxVideos: number;
  viralThreshold: number;
  flopThreshold: number;
}) {
  const baseChannelUrl = normalizeYouTubeChannelUrl(params.url);
  const shortsUrl = `${baseChannelUrl.replace(/\/+$/, '')}/shorts`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  let html = '';
  try {
    const res = await fetch(shortsUrl, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9,id;q=0.8',
      },
    });
    if (res.status === 404) {
      throw new Error('Halaman Shorts channel tidak ditemukan di YouTube (404).');
    }
    if (!res.ok) {
      throw new Error(`YouTube mengembalikan status HTTP ${res.status}.`);
    }
    html = await res.text();
  } finally {
    clearTimeout(timeout);
  }

  const ytChannelId =
    html.match(/"channelId":"(UC[a-zA-Z0-9_-]{22})"/)?.[1] ||
    html.match(/<meta itemprop="identifier" content="([^"]*)"/)?.[1];

  const apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
  const clientVersion =
    html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)?.[1] || '2.20261202.00.00';

  const dataMatch = html.match(/var ytInitialData = (\{.*?\});<\/script>/);
  if (!dataMatch) {
    throw new Error('Tidak dapat membaca daftar Shorts dari halaman YouTube channel.');
  }

  const ytInitialData = JSON.parse(dataMatch[1]);
  const limit = Math.max(1, Math.min(200, params.maxVideos || 30));

  const seenIds = new Set<string>();
  const extracted: Array<{ videoId: string; title: string; viewsText: string }> = [];

  for (const item of extractShortsFromInitialData(ytInitialData)) {
    if (!seenIds.has(item.videoId)) {
      seenIds.add(item.videoId);
      extracted.push(item);
    }
  }

  let continuationToken = findContinuationToken(ytInitialData);
  let pageCount = 1;
  while (extracted.length < limit && continuationToken && apiKey && pageCount < 6) {
    pageCount += 1;
    try {
      const pageController = new AbortController();
      const pageTimer = setTimeout(() => pageController.abort(), 7000);
      try {
        const nextRes = await fetch(
          `https://www.youtube.com/youtubei/v1/browse?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            signal: pageController.signal,
            headers: {
              'Content-Type': 'application/json',
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            },
            body: JSON.stringify({
              context: {
                client: {
                  clientName: 'WEB',
                  clientVersion,
                },
              },
              continuation: continuationToken,
            }),
          }
        );
        if (!nextRes.ok) break;
        const nextJson = await nextRes.json();
        const pageItems = extractShortsFromInitialData(nextJson);
        if (pageItems.length === 0) break;
        for (const item of pageItems) {
          if (!seenIds.has(item.videoId)) {
            seenIds.add(item.videoId);
            extracted.push(item);
          }
        }
        continuationToken = findContinuationToken(nextJson);
      } finally {
        clearTimeout(pageTimer);
      }
    } catch {
      break;
    }
  }

  const publishedMap = new Map<string, string>();
  if (ytChannelId) {
    try {
      const rssController = new AbortController();
      const rssTimer = setTimeout(() => rssController.abort(), 3500);
      try {
        const rssRes = await fetch(
          `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(ytChannelId)}`,
          { signal: rssController.signal }
        );
        if (rssRes.ok) {
          const xml = await rssRes.text();
          const entries = xml.split('<entry>').slice(1);
          for (const entry of entries) {
            const vid = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1];
            const pub = entry.match(/<published>([^<]+)<\/published>/)?.[1];
            if (vid && pub) {
              publishedMap.set(vid, pub);
            }
          }
        }
      } finally {
        clearTimeout(rssTimer);
      }
    } catch {
      // Non-fatal
    }
  }

  const sliced = extracted.slice(0, limit);

  if (sliced.length === 0) {
    return {
      scraped_from_youtube: true,
      total_found: 0,
      median_views: 0,
      videos: [],
    };
  }

  const rawViews = sliced.map((item) => parseCompactCount(item.viewsText));
  const sortedViews = [...rawViews].sort((a, b) => a - b);
  const mid = Math.floor(sortedViews.length / 2);
  const medianViews =
    sortedViews.length % 2 === 0
      ? Math.round((sortedViews[mid - 1] + sortedViews[mid]) / 2)
      : sortedViews[mid];
  const safeMedian = Math.max(1, medianViews);

  const videos = sliced.map((item, idx) => {
    const views = rawViews[idx];
    const relScore = Number((views / safeMedian).toFixed(2));
    const label = classifyVideoLabelByViews(views);

    return {
      id: item.videoId,
      channel_id: params.channelId,
      title: decodeHtmlEntities(item.title),
      views,
      duration: 0,
      published_at:
        publishedMap.get(item.videoId) ||
        new Date(Date.now() - idx * 86400000 * 2).toISOString(),
      rel_score: relScore,
      label,
      topic: params.niche || 'Umum / Lainnya',
      transcript_quality: 0,
    };
  });

  return {
    scraped_from_youtube: true,
    total_found: extracted.length,
    median_views: medianViews,
    videos,
  };
}

function extractBalancedJsonObject(source: string, marker: string): string | null {
  const idx = source.indexOf(marker);
  if (idx === -1) return null;
  const start = source.indexOf('{', idx + marker.length);
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(start, i + 1);
      }
    }
  }
  return null;
}

async function fetchInnertubeDuration(videoId: string): Promise<{
  duration: number;
  views: number | null;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/player', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'Mozilla/5.0',
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: 'WEB_REMIX',
            clientVersion: '1.20241201.01.00',
            hl: 'id',
            gl: 'ID',
          },
        },
      }),
    });
    if (!res.ok) return { duration: 0, views: null };
    const data = (await res.json()) as Record<string, any>;
    const len = Number(data?.videoDetails?.lengthSeconds || 0);
    const views = data?.videoDetails?.viewCount ? Number(data.videoDetails.viewCount) : null;
    return {
      duration: Number.isFinite(len) ? len : 0,
      views: Number.isFinite(views ?? NaN) ? views : null,
    };
  } catch {
    return { duration: 0, views: null };
  } finally {
    clearTimeout(timer);
  }
}

const TRANSCRIBE_MODEL_POOL = [
  'gemini-3.1-flash-lite',
  'gemini-4-hydrogen',
] as const;

const ANALYSIS_MODEL_POOL = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
] as const;

const modelCooldownUntil = new Map<string, number>();

// ---------------------------------------------------------------------------
// Real Gemini Usage & Free Tier Quota Tracker (Resets Midnight Pacific Time)
// ---------------------------------------------------------------------------
const GEMINI_MODEL_QUOTA_DEFAULTS: Record<
  string,
  { label: string; dailyLimit: number; rpmLimit: number }
> = {
  'gemini-4-hydrogen': {
    label: 'Gemini 4 Hydrogen (Utama)',
    dailyLimit: 250,
    rpmLimit: 15,
  },
  'gemini-3.1-flash-lite': {
    label: 'Gemini 3.1 Flash Lite (Cadangan)',
    dailyLimit: 1000,
    rpmLimit: 15,
  },
  'gemini-decision-1': {
    label: 'Gemini Decision 1',
    dailyLimit: 500,
    rpmLimit: 15,
  },
  'gemini-embedding-2': {
    label: 'Gemini Embedding 2',
    dailyLimit: 1500,
    rpmLimit: 100,
  },
  'gemini-3.5-transcribe': {
    label: 'Gemini 3.5 Transcribe',
    dailyLimit: 250,
    rpmLimit: 15,
  },
  'gemini-3.5-transcribe-live': {
    label: 'Live Transcribe Audio',
    dailyLimit: 250,
    rpmLimit: 15,
  },
  'gemini-3.5-live-translate-preview': {
    label: 'Live Speech Translate',
    dailyLimit: 250,
    rpmLimit: 15,
  },
  'deep-research-preview-04-2026': {
    label: 'Deep Research Agent',
    dailyLimit: 50,
    rpmLimit: 5,
  },
};

const PACIFIC_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const PACIFIC_TIME_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  hour12: false,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

function getPacificDateKey(date = new Date()): string {
  return PACIFIC_DATE_FMT.format(date);
}

function getSecondsUntilPacificMidnight(date = new Date()): number {
  const parts = PACIFIC_TIME_FMT.formatToParts(date);
  const getNum = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value || '0') || 0;
  const h = getNum('hour') % 24;
  const m = getNum('minute');
  const s = getNum('second');
  const elapsed = h * 3600 + m * 60 + s;
  return Math.max(60, 86400 - elapsed);
}

interface PersistedQuotaState {
  pacificDate: string;
  requestsByModel: Record<string, number>;
  tokensByModel: Record<string, number>;
  errors429ByModel: Record<string, number>;
  lastQuotaError: { model: string; message: string; at: string } | null;
}

const QUOTA_STATE_PATH = path.resolve(os.tmpdir(), 'ytbible_gemini_quota_v1.json');
const recentTimestampsByModel = new Map<string, number[]>();

function createEmptyQuotaState(pacificDate: string): PersistedQuotaState {
  return {
    pacificDate,
    requestsByModel: {},
    tokensByModel: {},
    errors429ByModel: {},
    lastQuotaError: null,
  };
}

function loadInitialQuotaState(): PersistedQuotaState {
  const today = getPacificDateKey();
  try {
    if (fs.existsSync(QUOTA_STATE_PATH)) {
      const raw = fs.readFileSync(QUOTA_STATE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedQuotaState>;
      if (parsed && parsed.pacificDate === today) {
        return {
          pacificDate: today,
          requestsByModel:
            parsed.requestsByModel && typeof parsed.requestsByModel === 'object'
              ? parsed.requestsByModel
              : {},
          tokensByModel:
            parsed.tokensByModel && typeof parsed.tokensByModel === 'object'
              ? parsed.tokensByModel
              : {},
          errors429ByModel:
            parsed.errors429ByModel && typeof parsed.errors429ByModel === 'object'
              ? parsed.errors429ByModel
              : {},
          lastQuotaError: parsed.lastQuotaError || null,
        };
      }
    }
  } catch {
    // Start fresh if file unreadable or invalid
  }
  return createEmptyQuotaState(today);
}

let quotaState: PersistedQuotaState = loadInitialQuotaState();
let quotaSaveTimer: ReturnType<typeof setTimeout> | null = null;

function ensureQuotaDateCurrent(): void {
  const today = getPacificDateKey();
  if (quotaState.pacificDate !== today) {
    quotaState = createEmptyQuotaState(today);
    recentTimestampsByModel.clear();
  }
}

function scheduleQuotaPersist(): void {
  if (quotaSaveTimer) return;
  quotaSaveTimer = setTimeout(() => {
    quotaSaveTimer = null;
    fs.promises
      .writeFile(QUOTA_STATE_PATH, JSON.stringify(quotaState), 'utf8')
      .catch(() => {});
  }, 500);
}

function pruneTimestamps(model: string, now: number): number[] {
  const arr = recentTimestampsByModel.get(model);
  if (!arr || arr.length === 0) return [];
  const cutoff = now - 60_000;
  const fresh = arr.filter((ts) => ts >= cutoff);
  if (fresh.length !== arr.length) {
    recentTimestampsByModel.set(model, fresh);
  }
  return fresh;
}

function recordGeminiApiCall(
  model: string,
  opts: { tokens?: number; isQuota429?: boolean; errorMessage?: string } = {}
): void {
  ensureQuotaDateCurrent();
  const now = Date.now();
  quotaState.requestsByModel[model] = (quotaState.requestsByModel[model] || 0) + 1;

  if (typeof opts.tokens === 'number' && Number.isFinite(opts.tokens) && opts.tokens > 0) {
    quotaState.tokensByModel[model] =
      (quotaState.tokensByModel[model] || 0) + Math.round(opts.tokens);
  }

  const recent = pruneTimestamps(model, now);
  recent.push(now);
  recentTimestampsByModel.set(model, recent);

  if (opts.isQuota429) {
    quotaState.errors429ByModel[model] = (quotaState.errors429ByModel[model] || 0) + 1;
    quotaState.lastQuotaError = {
      model,
      message: (opts.errorMessage || 'Kuota API 429 tercapai.').slice(0, 220),
      at: new Date(now).toISOString(),
    };
  }

  scheduleQuotaPersist();
}

function getGeminiQuotaSnapshot() {
  ensureQuotaDateCurrent();
  const now = Date.now();
  const knownModels = new Set<string>([
    ...Object.keys(GEMINI_MODEL_QUOTA_DEFAULTS),
    ...Object.keys(quotaState.requestsByModel),
  ]);

  let requestsToday = 0;
  let tokensToday = 0;
  let requestsLastMinute = 0;
  let errors429Today = 0;
  let activeCooldownCount = 0;

  const models = Array.from(knownModels)
    .map((model) => {
      const def = GEMINI_MODEL_QUOTA_DEFAULTS[model] || {
        label: model,
        dailyLimit: 250,
        rpmLimit: 15,
      };
      const reqCount = Number(quotaState.requestsByModel[model] || 0);
      const tokCount = Number(quotaState.tokensByModel[model] || 0);
      const err429 = Number(quotaState.errors429ByModel[model] || 0);
      const rpmNow = pruneTimestamps(model, now).length;
      const cooldownUntil = modelCooldownUntil.get(model) || 0;
      const cooldownRemainingSec =
        cooldownUntil > now ? Math.ceil((cooldownUntil - now) / 1000) : 0;

      requestsToday += reqCount;
      tokensToday += tokCount;
      requestsLastMinute += rpmNow;
      errors429Today += err429;
      if (cooldownRemainingSec > 0) activeCooldownCount += 1;

      return {
        model,
        label: def.label,
        requestsToday: reqCount,
        tokensToday: tokCount,
        requestsLastMinute: rpmNow,
        errors429Today: err429,
        cooldownRemainingSec,
        defaultDailyLimit: def.dailyLimit,
        defaultRpmLimit: def.rpmLimit,
      };
    })
    .filter(
      (m) =>
        m.model === 'gemini-4-hydrogen' ||
        m.model === 'gemini-3.1-flash-lite' ||
        m.model === 'gemini-decision-1' ||
        m.model === 'gemini-embedding-2' ||
        m.model === 'gemini-3.5-transcribe' ||
        m.requestsToday > 0 ||
        m.cooldownRemainingSec > 0
    );

  return {
    pacificDate: quotaState.pacificDate,
    resetsInSec: getSecondsUntilPacificMidnight(),
    keyConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    totals: {
      requestsToday,
      tokensToday,
      requestsLastMinute,
      errors429Today,
      activeCooldownCount,
    },
    primaryModel: 'gemini-4-hydrogen',
    models,
    lastQuotaError: quotaState.lastQuotaError,
    updatedAt: new Date(now).toISOString(),
  };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableModelError(err: unknown): {
  retryable: boolean;
  isQuota: boolean;
  isNotFound: boolean;
  isTimeout: boolean;
  message: string;
} {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  const isQuota =
    lower.includes('429') ||
    lower.includes('resource_exhausted') ||
    lower.includes('quota');
  const isNotFound = lower.includes('404') || lower.includes('not_found');
  const isTimeout =
    lower.includes('model_attempt_timeout') ||
    lower.includes('abort') ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('deadline');
  const isBusy =
    lower.includes('503') ||
    lower.includes('502') ||
    lower.includes('500') ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('econnreset') ||
    lower.includes('fetch failed');
  return {
    retryable: isQuota || isBusy || isNotFound || isTimeout,
    isQuota,
    isNotFound,
    isTimeout,
    message: msg,
  };
}

function getFastThinkingConfig(model: string) {
  if (model === 'gemini-4-hydrogen') {
    return { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } };
  }
  return {};
}

function getBalancedThinkingConfig(model: string) {
  if (model === 'gemini-4-hydrogen') {
    // Use LOW thinking level so structured JSON calls stay well below proxy 60s read timeouts
    return { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } };
  }
  return {};
}

async function generateWithModelFallback(
  modelPool: readonly string[],
  buildRequest: (model: string) => Parameters<GoogleGenAI['models']['generateContent']>[0],
  onModelUsed?: (model: string) => void,
  options?: { primaryTimeoutMs?: number; fallbackTimeoutMs?: number }
) {
  const ai = getAiClient();
  const now = Date.now();
  const ordered = [
    ...modelPool.filter((m) => (modelCooldownUntil.get(m) || 0) <= now),
    ...modelPool.filter((m) => (modelCooldownUntil.get(m) || 0) > now),
  ];

  const primaryTimeoutMs = options?.primaryTimeoutMs ?? 28000;
  const fallbackTimeoutMs = options?.fallbackTimeoutMs ?? 38000;

  let lastErr: unknown = new Error('Tidak ada model Gemini yang tersedia.');
  for (let modelIdx = 0; modelIdx < ordered.length; modelIdx++) {
    const model = ordered[modelIdx];
    const hasNextModel = modelIdx < ordered.length - 1;
    const attemptTimeoutMs = hasNextModel ? primaryTimeoutMs : fallbackTimeoutMs;

    // Allow 1 quick retry ONLY for fast (<10s) transient errors, never after slow timeouts
    for (let attempt = 0; attempt < 2; attempt++) {
      const startedAt = Date.now();
      const controller = new AbortController();
      let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
      try {
        const reqParams = buildRequest(model);
        const mergedReq: Parameters<GoogleGenAI['models']['generateContent']>[0] = {
          ...reqParams,
          config: {
            ...(reqParams.config || {}),
            abortSignal: controller.signal,
          },
        };
        const response = await Promise.race([
          ai.models.generateContent(mergedReq),
          new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(() => {
              controller.abort();
              reject(
                new Error(
                  `MODEL_ATTEMPT_TIMEOUT: ${model} melebihi ${Math.round(attemptTimeoutMs / 1000)} detik.`
                )
              );
            }, attemptTimeoutMs);
          }),
        ]);
        const totalTokens = Number((response as any)?.usageMetadata?.totalTokenCount) || 0;
        recordGeminiApiCall(model, { tokens: totalTokens });
        onModelUsed?.(model);
        return response;
      } catch (err) {
        const elapsedMs = Date.now() - startedAt;
        lastErr = err;
        const info = isRetryableModelError(err);
        recordGeminiApiCall(model, {
          isQuota429: info.isQuota,
          errorMessage: info.isQuota ? info.message : undefined,
        });
        if (!info.retryable) {
          throw err;
        }
        if (attempt === 0 && !info.isNotFound && !info.isTimeout && elapsedMs < 10000) {
          const jitter = Math.floor(Math.random() * 400);
          await sleepMs((info.isQuota ? 1200 : 600) + jitter);
          continue;
        }
        modelCooldownUntil.set(
          model,
          Date.now() +
            (info.isNotFound
              ? 10 * 60 * 1000
              : info.isQuota
              ? 45 * 1000
              : info.isTimeout
              ? 20 * 1000
              : 15 * 1000)
        );
        break;
      } finally {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
        }
      }
    }
  }
  throw lastErr;
}

async function runTrackedGeminiCall<T>(
  model: string,
  fn: () => Promise<T>,
  getTokens?: (res: T) => number
): Promise<T> {
  try {
    const res = await fn();
    const tokens = getTokens ? getTokens(res) : 0;
    recordGeminiApiCall(model, { tokens });
    return res;
  } catch (err) {
    const info = isRetryableModelError(err);
    recordGeminiApiCall(model, {
      isQuota429: info.isQuota,
      errorMessage: info.isQuota ? info.message : undefined,
    });
    if (info.isQuota) {
      modelCooldownUntil.set(model, Date.now() + 45 * 1000);
    }
    throw err;
  }
}

async function runWithTransientRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const info = isRetryableModelError(err);
      if (!info.retryable || info.isNotFound || attempt === 1) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 400);
      await sleepMs((info.isQuota ? 1400 : 700) + jitter);
    }
  }
  throw lastErr;
}

const VALID_SECTION_NAMES = new Set([
  'hook',
  'context',
  'story',
  'twist',
  'payoff',
  'other',
]);

interface NormalizedDissection {
  sections: Array<{
    name: 'hook' | 'context' | 'story' | 'twist' | 'payoff' | 'other';
    text: string;
    start_pct: number;
    end_pct: number;
  }>;
  hook: {
    type: string;
    withholds: string[];
    open_loops: number;
  };
  transitions: string[];
  reveal_position_pct: number;
  retention_devices: string[];
  twist_type: string;
  payoff_type: string;
  topic: string;
  emotion: string;
}

function clampPct(n: unknown, fallback: number): number {
  const val = Number(n);
  if (!Number.isFinite(val)) return fallback;
  return Math.max(0, Math.min(100, Math.round(val)));
}

function normalizeDissectionPayload(
  raw: unknown,
  fallbackTitle: string,
  fallbackTopic: string
): NormalizedDissection | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, any>;
  const rawSections = Array.isArray(obj.sections) ? obj.sections : [];

  const sections = rawSections
    .filter((s) => s && typeof s === 'object' && typeof s.text === 'string' && s.text.trim())
    .map((s, idx, arr) => {
      const rawName = String(s.name || 'other').toLowerCase().trim();
      const mappedName = VALID_SECTION_NAMES.has(rawName)
        ? (rawName as NormalizedDissection['sections'][number]['name'])
        : 'other';
      const defaultStart = Math.round((idx / Math.max(1, arr.length)) * 100);
      const defaultEnd = Math.round(((idx + 1) / Math.max(1, arr.length)) * 100);
      return {
        name: mappedName,
        text: String(s.text).trim().slice(0, 4000),
        start_pct: clampPct(s.start_pct, defaultStart),
        end_pct: clampPct(s.end_pct, defaultEnd),
      };
    });

  if (sections.length === 0) {
    return null;
  }

  const rawHook = obj.hook && typeof obj.hook === 'object' ? obj.hook : {};
  const openLoops = Math.max(0, Math.min(20, Math.round(Number(rawHook.open_loops) || 0)));

  return {
    sections,
    hook: {
      type: String(rawHook.type || 'Pernyataan Kontras').trim().slice(0, 120) || 'Pernyataan Kontras',
      withholds: Array.isArray(rawHook.withholds)
        ? rawHook.withholds.map((w: unknown) => String(w || '').trim()).filter(Boolean).slice(0, 10)
        : [],
      open_loops: openLoops,
    },
    transitions: Array.isArray(obj.transitions)
      ? obj.transitions.map((t: unknown) => String(t || '').trim()).filter(Boolean).slice(0, 12)
      : [],
    reveal_position_pct: clampPct(obj.reveal_position_pct, 75),
    retention_devices: Array.isArray(obj.retention_devices)
      ? obj.retention_devices.map((r: unknown) => String(r || '').trim()).filter(Boolean).slice(0, 10)
      : [],
    twist_type: String(obj.twist_type || 'Tidak ada').trim().slice(0, 120) || 'Tidak ada',
    payoff_type: String(obj.payoff_type || 'Kesimpulan langsung').trim().slice(0, 120) || 'Kesimpulan langsung',
    topic: String(obj.topic || fallbackTopic || fallbackTitle || 'Umum / Lainnya').trim().slice(0, 120),
    emotion: String(obj.emotion || 'Penasaran').trim().slice(0, 120) || 'Penasaran',
  };
}

interface DissectInputItem {
  id?: string;
  title: string;
  transcript?: string;
  duration?: number;
  views?: number;
  label?: string;
  topic?: string;
}

const DISSECTION_SCHEMA_PROPERTIES = {
  sections: {
    type: Type.ARRAY,
    items: {
      type: Type.OBJECT,
      properties: {
        name: {
          type: Type.STRING,
          description: 'Salah satu dari: hook, context, story, twist, payoff, other',
        },
        text: { type: Type.STRING },
        start_pct: { type: Type.NUMBER },
        end_pct: { type: Type.NUMBER },
      },
      required: ['name', 'text', 'start_pct', 'end_pct'],
    },
  },
  hook: {
    type: Type.OBJECT,
    properties: {
      type: { type: Type.STRING },
      withholds: { type: Type.ARRAY, items: { type: Type.STRING } },
      open_loops: { type: Type.INTEGER },
    },
    required: ['type', 'withholds', 'open_loops'],
  },
  transitions: { type: Type.ARRAY, items: { type: Type.STRING } },
  reveal_position_pct: { type: Type.NUMBER },
  retention_devices: { type: Type.ARRAY, items: { type: Type.STRING } },
  twist_type: { type: Type.STRING },
  payoff_type: { type: Type.STRING },
  topic: { type: Type.STRING },
  emotion: { type: Type.STRING },
};

async function dissectSingleVideoWithGemini(item: DissectInputItem): Promise<NormalizedDissection> {
  const title = item.title.trim();
  const transcript = (item.transcript || '').trim().slice(0, 12000);
  const duration = Number(item.duration) || 0;
  const views = Number(item.views) || 0;
  const label = item.label || 'ok';
  const topicHint = (item.topic || '').trim();

  const sourceText = transcript
    ? `Judul: ${title}\nDurasi: ${duration} detik | Views: ${views} | Label performa: ${label}\nTopik awal: ${topicHint}\n\nTranskrip lengkap:\n${transcript}`
    : `Judul: ${title}\nDurasi: ${duration} detik | Views: ${views} | Label performa: ${label}\nTopik awal: ${topicHint}\nCatatan: Transkrip belum tersedia, bedah berdasarkan struktur judul & premis konten Shorts.`;

  const response = await generateWithModelFallback(ANALYSIS_MODEL_POOL, (model) => ({
    model,
    contents: `Analisis dan bedah struktur skrip YouTube Shorts berikut ke dalam segmen naratif (hook, context, story, twist, payoff, other) secara akurat dalam Bahasa Indonesia.\n\n${sourceText}`,
    config: {
      ...getFastThinkingConfig(model),
      systemInstruction:
        'Kamu adalah editor dan analis naskah YouTube Shorts. Bagi teks transkrip/premis secara berurutan dari 0% hingga 100% tanpa mengarang klaim palsu. Selalu keluarkan JSON valid sesuai skema.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: DISSECTION_SCHEMA_PROPERTIES,
        required: [
          'sections',
          'hook',
          'transitions',
          'reveal_position_pct',
          'retention_devices',
          'twist_type',
          'payoff_type',
          'topic',
          'emotion',
        ],
      },
    },
  }));

  const rawParsed = parseLooseJsonObject<Record<string, unknown>>(response.text ?? '');
  const normalized = normalizeDissectionPayload(rawParsed, title, topicHint);
  if (!normalized) {
    throw new Error('Hasil pembedahan Gemini tidak memiliki struktur segmen yang valid.');
  }
  return normalized;
}

async function dissectBatchWithGemini(items: Array<DissectInputItem & { id: string }>): Promise<{
  results: Array<{ id: string; dissection: NormalizedDissection }>;
  errors: Array<{ id: string; error: string }>;
}> {
  const resultsMap = new Map<string, NormalizedDissection>();
  const errorsMap = new Map<string, string>();

  const GROUP_SIZE = 4;
  for (let i = 0; i < items.length; i += GROUP_SIZE) {
    const group = items.slice(i, i + GROUP_SIZE);
    const missingInGroup: Array<DissectInputItem & { id: string }> = [];

    if (group.length > 1) {
      try {
        const promptBlocks = group
          .map((item, idx) => {
            const tr = (item.transcript || '').trim().slice(0, 3200);
            return `[ITEM index=${idx} id="${item.id}"]
Judul: ${item.title.trim()}
Durasi: ${Number(item.duration) || 0} detik | Views: ${Number(item.views) || 0} | Label: ${item.label || 'ok'} | Topik: ${item.topic || 'Umum'}
${tr ? `Transkrip:\n${tr}` : 'Catatan: Transkrip belum tersedia, bedah dari judul & premis.'}`;
          })
          .join('\n\n---\n\n');

        const response = await generateWithModelFallback(ANALYSIS_MODEL_POOL, (model) => ({
          model,
          contents: `Bedah struktur skrip untuk ${group.length} video YouTube Shorts berikut dalam Bahasa Indonesia. Kembalikan array "items" dengan tepat 1 objek hasil bedah untuk setiap video, mempertahankan "index" (0..${group.length - 1}) dan "id" persis seperti input.\n\n${promptBlocks}`,
          config: {
            ...getFastThinkingConfig(model),
            systemInstruction:
              'Kamu adalah editor dan analis naskah YouTube Shorts. Bedah setiap video secara mandiri ke segmen hook, context, story, twist, payoff, other dari 0% hingga 100% dalam JSON valid.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      index: { type: Type.INTEGER },
                      id: { type: Type.STRING },
                      dissection: {
                        type: Type.OBJECT,
                        properties: DISSECTION_SCHEMA_PROPERTIES,
                        required: [
                          'sections',
                          'hook',
                          'transitions',
                          'reveal_position_pct',
                          'retention_devices',
                          'twist_type',
                          'payoff_type',
                          'topic',
                          'emotion',
                        ],
                      },
                    },
                    required: ['index', 'id', 'dissection'],
                  },
                },
              },
              required: ['items'],
            },
          },
        }));

        const parsed = parseLooseJsonObject<{
          items?: Array<{ index?: number; id?: string; dissection?: unknown }>;
        }>(response.text ?? '');
        const returnedItems = Array.isArray(parsed?.items) ? parsed.items : [];
        const matchedIdx = new Set<number>();

        for (let pos = 0; pos < returnedItems.length; pos++) {
          const entry = returnedItems[pos];
          let targetIdx =
            typeof entry?.index === 'number' &&
            Number.isInteger(entry.index) &&
            entry.index >= 0 &&
            entry.index < group.length
              ? entry.index
              : -1;
          if (targetIdx === -1 && entry?.id) {
            targetIdx = group.findIndex((g) => g.id === String(entry.id).trim());
          }
          if (targetIdx === -1 && returnedItems.length === group.length && !matchedIdx.has(pos)) {
            targetIdx = pos;
          }
          if (targetIdx !== -1 && !matchedIdx.has(targetIdx)) {
            const targetItem = group[targetIdx];
            const normalized = normalizeDissectionPayload(
              entry?.dissection,
              targetItem.title,
              targetItem.topic || ''
            );
            if (normalized) {
              matchedIdx.add(targetIdx);
              resultsMap.set(targetItem.id, normalized);
            }
          }
        }

        for (let idx = 0; idx < group.length; idx++) {
          if (!matchedIdx.has(idx)) {
            missingInGroup.push(group[idx]);
          }
        }
      } catch {
        missingInGroup.push(...group);
      }
    } else {
      missingInGroup.push(...group);
    }

    // Individual fallback for any item missed or failed in the multi-video call
    if (missingInGroup.length > 0) {
      const CONCURRENCY = 2;
      for (let j = 0; j < missingInGroup.length; j += CONCURRENCY) {
        const slice = missingInGroup.slice(j, j + CONCURRENCY);
        await Promise.all(
          slice.map(async (item) => {
            try {
              const dissection = await dissectSingleVideoWithGemini(item);
              resultsMap.set(item.id, dissection);
            } catch (err) {
              const { message } = extractGeminiError(err);
              errorsMap.set(item.id, message);
            }
          })
        );
      }
    }
  }

  return {
    results: Array.from(resultsMap.entries()).map(([id, dissection]) => ({ id, dissection })),
    errors: Array.from(errorsMap.entries()).map(([id, error]) => ({ id, error })),
  };
}

function cleanGeminiTranscriptText(raw: string): string {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.includes('[NO_SPEECH]') ||
    /^\[?(no[\s_-]?speech|silent|music only|none)\]?$/i.test(trimmed)
  ) {
    return '';
  }
  return trimmed.replace(/\s+/g, ' ').trim();
}

async function transcribeYouTubeWithGeminiSingle(videoId: string): Promise<{
  transcript: string;
  transcriptQuality: number;
  source: 'gemini_video' | 'none';
  error?: string;
}> {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return { transcript: '', transcriptQuality: 0, source: 'none' };
  }
  if (!process.env.GEMINI_API_KEY?.trim()) {
    return {
      transcript: '',
      transcriptQuality: 0,
      source: 'none',
      error: 'GEMINI_API_KEY belum tersedia di server.',
    };
  }

  try {
    const response = await generateWithModelFallback(TRANSCRIBE_MODEL_POOL, (model) => ({
      model,
      contents: [
        {
          fileData: {
            fileUri: `https://www.youtube.com/watch?v=${videoId}`,
          },
        },
        {
          text: 'Transcribe verbatim all spoken narration and dialogue in this YouTube Short in its original spoken language (Indonesian, English, etc.). If there is no spoken words or narration at all (only music or silent), reply with exact token [NO_SPEECH]. Otherwise output ONLY the clean verbatim spoken transcript text without timestamps, labels, or extra commentary.',
        },
      ],
    }));

    const cleaned = cleanGeminiTranscriptText(response.text || '');
    return {
      transcript: cleaned,
      transcriptQuality: cleaned.length > 0 ? 0.91 : 0,
      source: cleaned.length > 0 ? 'gemini_video' : 'none',
    };
  } catch (err) {
    const { message } = extractGeminiError(err);
    return { transcript: '', transcriptQuality: 0, source: 'none', error: message };
  }
}

async function transcribeYouTubeBatchWithGemini(videoIds: string[]): Promise<{
  transcripts: Map<string, string>;
  errors: string[];
}> {
  const transcripts = new Map<string, string>();
  const errors: string[] = [];
  if (videoIds.length === 0) return { transcripts, errors };

  if (!process.env.GEMINI_API_KEY?.trim()) {
    errors.push('GEMINI_API_KEY belum tersedia di server.');
    return { transcripts, errors };
  }

  const GROUP_SIZE = 4;
  for (let i = 0; i < videoIds.length; i += GROUP_SIZE) {
    const group = videoIds.slice(i, i + GROUP_SIZE);
    const missingInGroup: string[] = [];

    if (group.length > 1) {
      try {
        const parts: Array<
          | { text: string }
          | { fileData: { fileUri: string } }
        > = [
          {
            text: `Transcribe verbatim ALL spoken narration and dialogue for each of the ${group.length} YouTube Shorts below in its original spoken language (Indonesian, English, etc.). Return JSON array "items" with one object per video preserving the exact numeric "index" (0..${group.length - 1}) and "videoId". If a video is strictly music-only/silent with zero speech, set transcript to "[NO_SPEECH]".`,
          },
        ];
        group.forEach((vid, idx) => {
          parts.push({ text: `index=${idx}, videoId=${vid}` });
          parts.push({ fileData: { fileUri: `https://www.youtube.com/watch?v=${vid}` } });
        });

        const response = await generateWithModelFallback(TRANSCRIBE_MODEL_POOL, (model) => ({
          model,
          contents: parts,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      index: { type: Type.INTEGER },
                      videoId: { type: Type.STRING },
                      transcript: { type: Type.STRING },
                    },
                    required: ['index', 'videoId', 'transcript'],
                  },
                },
              },
              required: ['items'],
            },
          },
        }));

        const parsed = parseLooseJsonObject<{
          items?: Array<{ index?: number; videoId?: string; transcript?: string }>;
        }>(response.text ?? '') || {};
        const items = Array.isArray(parsed.items) ? parsed.items : [];
        const matchedIdx = new Set<number>();

        for (let pos = 0; pos < items.length; pos++) {
          const item = items[pos];
          let targetIdx =
            typeof item.index === 'number' &&
            Number.isInteger(item.index) &&
            item.index >= 0 &&
            item.index < group.length
              ? item.index
              : -1;
          if (targetIdx === -1 && item.videoId) {
            targetIdx = group.findIndex((g) => g === item.videoId?.trim());
          }
          if (targetIdx === -1 && items.length === group.length && !matchedIdx.has(pos)) {
            targetIdx = pos;
          }
          if (targetIdx !== -1 && !matchedIdx.has(targetIdx)) {
            matchedIdx.add(targetIdx);
            const rawText = String(item.transcript || '');
            const isExplicitNoSpeech = rawText.includes('[NO_SPEECH]');
            const cleaned = cleanGeminiTranscriptText(rawText);
            if (cleaned) {
              transcripts.set(group[targetIdx], cleaned);
            } else if (!isExplicitNoSpeech) {
              missingInGroup.push(group[targetIdx]);
            }
          }
        }

        for (let idx = 0; idx < group.length; idx++) {
          if (!matchedIdx.has(idx) && !missingInGroup.includes(group[idx])) {
            missingInGroup.push(group[idx]);
          }
        }
      } catch (err) {
        const { message } = extractGeminiError(err);
        if (!errors.includes(message)) errors.push(message);
        missingInGroup.push(...group);
      }
    } else {
      missingInGroup.push(...group);
    }

    // Individual fallback for any video missing from multi-video batch
    if (missingInGroup.length > 0) {
      const singleResults = await Promise.all(
        missingInGroup.map((vid) => transcribeYouTubeWithGeminiSingle(vid).then((r) => ({ vid, r })))
      );
      for (const { vid, r } of singleResults) {
        if (r.transcript) {
          transcripts.set(vid, r.transcript);
        } else if (r.error && !errors.includes(r.error)) {
          errors.push(r.error);
        }
      }
    }
  }

  return { transcripts, errors };
}

async function fetchYouTubeVideoInfo(
  videoId: string,
  options: { allowGeminiFallback?: boolean } = {}
): Promise<{
  videoId: string;
  duration: number;
  views: number | null;
  publishedAt: string | null;
  transcript: string;
  transcriptQuality: number;
  captionLanguage: string | null;
  source?: 'youtube_captions' | 'gemini_video' | 'none';
  error?: string;
}> {
  const allowGeminiFallback = options.allowGeminiFallback ?? true;
  if (!/^[a-zA-Z0-9_-]{6,32}$/.test(videoId)) {
    throw new Error('ID video YouTube tidak valid.');
  }

  let lengthSeconds = 0;
  let viewCount: number | null = null;
  let publishDate: string | null = null;
  let tracks: Array<Record<string, any>> = [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7',
      },
    });
    if (res.ok) {
      const html = await res.text();
      const rawPlayerJson = extractBalancedJsonObject(html, 'var ytInitialPlayerResponse =');
      if (rawPlayerJson) {
        const player = JSON.parse(rawPlayerJson) as Record<string, any>;
        lengthSeconds = Number(player?.videoDetails?.lengthSeconds || 0);
        viewCount = player?.videoDetails?.viewCount
          ? Number(player.videoDetails.viewCount)
          : null;
        publishDate =
          player?.microformat?.playerMicroformatRenderer?.publishDate || null;
        tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
      }
    }
  } catch {
    // Fallback to Innertube + Gemini below
  } finally {
    clearTimeout(timer);
  }

  if (lengthSeconds <= 0 && /^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    const meta = await fetchInnertubeDuration(videoId);
    if (meta.duration > 0) lengthSeconds = meta.duration;
    if (viewCount === null && meta.views !== null) viewCount = meta.views;
  }

  let transcript = '';
  let transcriptQuality = 0;
  let captionLanguage: string | null = null;
  let source: 'youtube_captions' | 'gemini_video' | 'none' = 'none';
  let error: string | undefined;

  if (tracks.length > 0) {
    // Prefer Indonesian manual -> Indonesian ASR -> English manual -> English ASR -> first available
    const preferred =
      tracks.find((t) => t.languageCode === 'id' && t.kind !== 'asr') ||
      tracks.find((t) => t.languageCode === 'id') ||
      tracks.find((t) => t.languageCode?.startsWith('en') && t.kind !== 'asr') ||
      tracks.find((t) => t.languageCode?.startsWith('en')) ||
      tracks[0];

    captionLanguage = preferred?.languageCode || null;

    if (preferred?.baseUrl) {
      try {
        const capUrl = `${preferred.baseUrl}&fmt=json3`;
        const capController = new AbortController();
        const capTimer = setTimeout(() => capController.abort(), 5000);
        try {
          const capRes = await fetch(capUrl, { signal: capController.signal });
          if (capRes.ok) {
            const json3 = (await capRes.json()) as {
              events?: Array<{ segs?: Array<{ utf8?: string }> }>;
            };
            const words: string[] = [];
            for (const ev of json3.events || []) {
              if (!ev.segs) continue;
              const segText = ev.segs.map((s) => s.utf8 || '').join('');
              if (segText.trim()) words.push(segText.trim());
            }
            transcript = decodeHtmlEntities(words.join(' ').replace(/\s+/g, ' ').trim());
          }
        } finally {
          clearTimeout(capTimer);
        }

        if (!transcript) {
          const xmlController = new AbortController();
          const xmlTimer = setTimeout(() => xmlController.abort(), 5000);
          try {
            const xmlRes = await fetch(preferred.baseUrl, {
              signal: xmlController.signal,
            });
            if (xmlRes.ok) {
              const xml = await xmlRes.text();
              const chunks = [...xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)].map((m) =>
                decodeHtmlEntities(m[1]).replace(/<[^>]+>/g, '').trim()
              );
              transcript = chunks.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
            }
          } finally {
            clearTimeout(xmlTimer);
          }
        }

        if (transcript.length > 0) {
          transcriptQuality = preferred.kind === 'asr' ? 0.84 : 0.96;
          source = 'youtube_captions';
        }
      } catch {
        // Non-fatal caption fetch failure
      }
    }
  }

  if (!transcript && allowGeminiFallback) {
    const geminiResult = await transcribeYouTubeWithGeminiSingle(videoId);
    if (geminiResult.transcript) {
      transcript = geminiResult.transcript;
      transcriptQuality = geminiResult.transcriptQuality;
      source = geminiResult.source;
    } else if (geminiResult.error) {
      error = geminiResult.error;
    }
  }

  return {
    videoId,
    duration: Number.isFinite(lengthSeconds) ? lengthSeconds : 0,
    views: Number.isFinite(viewCount ?? NaN) ? viewCount : null,
    publishedAt: publishDate,
    transcript,
    transcriptQuality,
    captionLanguage,
    source,
    ...(error ? { error } : {}),
  };
}

// ---------------------------------------------------------------------------
// Document Text Extraction (.docx / .xlsx / .pptx)
// ---------------------------------------------------------------------------
async function extractOfficeText(buffer: Buffer, ext: string): Promise<string> {
  const zip = await JSZip.loadAsync(buffer);
  const xmlPaths: string[] = [];
  zip.forEach((relativePath) => {
    if (ext === 'docx' && relativePath.startsWith('word/') && relativePath.endsWith('.xml')) {
      xmlPaths.push(relativePath);
    } else if (
      ext === 'pptx' &&
      relativePath.startsWith('ppt/slides/slide') &&
      relativePath.endsWith('.xml')
    ) {
      xmlPaths.push(relativePath);
    } else if (
      ext === 'xlsx' &&
      (relativePath.startsWith('xl/sharedStrings') ||
        relativePath.startsWith('xl/worksheets/sheet')) &&
      relativePath.endsWith('.xml')
    ) {
      xmlPaths.push(relativePath);
    }
  });

  xmlPaths.sort();
  const blocks: string[] = [];
  for (const filePath of xmlPaths.slice(0, 40)) {
    const file = zip.file(filePath);
    if (!file) continue;
    const xml = await file.async('string');
    const stripped = decodeHtmlEntities(
      xml
        .replace(/<\/(w:p|a:p|row|si|tr)>/g, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s+/g, '\n')
        .trim()
    );
    if (stripped) {
      blocks.push(`[${filePath}]\n${stripped}`);
    }
  }
  return blocks.join('\n\n').slice(0, 120000);
}

// ---------------------------------------------------------------------------
// Cosine Similarity Helper
// ---------------------------------------------------------------------------
function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom === 0 ? 0 : dot / denom;
}

// ---------------------------------------------------------------------------
// Express + WebSocket Server
// ---------------------------------------------------------------------------
async function startServer() {
  const app = express();
  app.use(express.json({ limit: '35mb' }));

  // 1. Public Channel Verify & Scrape (or Auth-protected; allow verify/scrape for signed-in users & UI preview)
  app.post('/api/youtube/verify', async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
    try {
      const profile = await fetchYouTubeChannelProfile(rawUrl);
      if (!profile.exists) {
        res.status(404).json({
          exists: false,
          error: 'Channel YouTube tidak ditemukan. Periksa kembali URL atau @handle.',
        });
        return;
      }
      res.json(profile);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Gagal memverifikasi channel YouTube.';
      const status =
        message.includes('Format') ||
        message.includes('Gunakan URL') ||
        message.includes('URL')
          ? 400
          : 500;
      res.status(status).json({ exists: false, error: message });
    }
  });

  app.post('/api/youtube/scrape', requireAuth, async (req: AuthenticatedRequest, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url : '';
    const channelId =
      typeof req.body?.channel_id === 'string' ? req.body.channel_id : '';
    const niche =
      typeof req.body?.niche === 'string' ? req.body.niche : 'Umum / Lainnya';
    const maxVideos = Number(req.body?.max_videos) || 30;
    const viralThreshold = Number(req.body?.viral_threshold) || 2.0;
    const flopThreshold = Number(req.body?.flop_threshold) || 0.5;

    try {
      const result = await scrapeYouTubeChannelShorts({
        url,
        channelId,
        niche,
        maxVideos,
        viralThreshold,
        flopThreshold,
      });
      res.json(result);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Gagal mengambil daftar Shorts dari YouTube.';
      res.status(500).json({ error: message });
    }
  });

  app.post(
    '/api/youtube/video-info',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const videoId = typeof req.body?.videoId === 'string' ? req.body.videoId.trim() : '';
      if (!videoId) {
        res.status(400).json({ error: 'videoId wajib diisi.' });
        return;
      }
      try {
        const info = await fetchYouTubeVideoInfo(videoId);
        res.json(info);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Gagal mengambil info video YouTube.';
        res.status(500).json({ error: message });
      }
    }
  );

  app.post(
    '/api/youtube/batch-transcripts',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const videoIds: string[] = Array.isArray(req.body?.videoIds)
        ? req.body.videoIds.filter((id: unknown): id is string => typeof id === 'string').slice(0, 25)
        : [];
      if (videoIds.length === 0) {
        res.status(400).json({ error: 'Minimal satu videoId diperlukan.' });
        return;
      }

      // 1. Gather metadata + YouTube captions quickly in parallel (without Gemini yet)
      const results: Awaited<ReturnType<typeof fetchYouTubeVideoInfo>>[] = [];
      const metaConcurrency = 8;
      for (let i = 0; i < videoIds.length; i += metaConcurrency) {
        const slice = videoIds.slice(i, i + metaConcurrency);
        const settled = await Promise.all(
          slice.map(async (vid: string) => {
            try {
              return await fetchYouTubeVideoInfo(vid, { allowGeminiFallback: false });
            } catch {
              return {
                videoId: vid,
                duration: 0,
                views: null,
                publishedAt: null,
                transcript: '',
                transcriptQuality: 0,
                captionLanguage: null,
                source: 'none' as const,
              };
            }
          })
        );
        results.push(...settled);
      }

      // 2. For any real YouTube Shorts still missing captions, run 4-in-1 multi-video Gemini transcription
      //    across the Flash/Lite model pool with single-video fallback.
      const needGemini = results
        .filter((r) => !r.transcript && /^[a-zA-Z0-9_-]{11}$/.test(r.videoId))
        .map((r) => r.videoId);

      const warnings: string[] = [];
      if (needGemini.length > 0) {
        const { transcripts, errors } = await transcribeYouTubeBatchWithGemini(needGemini);
        warnings.push(...errors);
        for (const item of results) {
          if (!item.transcript) {
            const text = transcripts.get(item.videoId);
            if (text) {
              item.transcript = text;
              item.transcriptQuality = 0.91;
              item.source = 'gemini_video';
            }
          }
        }
      }

      res.json({ results, warnings });
    }
  );

  // -------------------------------------------------------------------------
  // Gemini Free API Usage & Quota Status
  // -------------------------------------------------------------------------
  app.get('/api/gemini/quota', requireAuth, (_req: AuthenticatedRequest, res) => {
    res.json(getGeminiQuotaSnapshot());
  });

  // -------------------------------------------------------------------------
  // Gemini 4 Hydrogen: Dissect Script Structure (Single & Batch)
  // -------------------------------------------------------------------------
  app.post('/api/gemini/dissect', requireAuth, async (req: AuthenticatedRequest, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const transcript =
      typeof req.body?.transcript === 'string' ? req.body.transcript.trim() : '';
    const duration = Number(req.body?.duration) || 0;
    const views = Number(req.body?.views) || 0;
    const label = typeof req.body?.label === 'string' ? req.body.label : 'ok';
    const topicHint = typeof req.body?.topic === 'string' ? req.body.topic : '';

    if (!title) {
      res.status(400).json({ error: 'Judul video wajib diisi.' });
      return;
    }

    try {
      const dissection = await dissectSingleVideoWithGemini({
        title,
        transcript,
        duration,
        views,
        label,
        topic: topicHint,
      });
      res.json({ dissection });
    } catch (err) {
      const { status, message } = extractGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/gemini/batch-dissect', requireAuth, async (req: AuthenticatedRequest, res) => {
    const rawItems: unknown[] = Array.isArray(req.body?.items) ? req.body.items : [];
    const items = rawItems
      .filter(
        (it: unknown): it is DissectInputItem & { id: string } =>
          Boolean(
            it &&
              typeof it === 'object' &&
              typeof (it as any).id === 'string' &&
              (it as any).id.trim() &&
              typeof (it as any).title === 'string' &&
              (it as any).title.trim()
          )
      )
      .slice(0, 12)
      .map((it: DissectInputItem & { id: string }) => ({
        id: it.id.trim(),
        title: it.title.trim(),
        transcript: typeof it.transcript === 'string' ? it.transcript : '',
        duration: Number(it.duration) || 0,
        views: Number(it.views) || 0,
        label: typeof it.label === 'string' ? it.label : 'ok',
        topic: typeof it.topic === 'string' ? it.topic : '',
      }));

    if (items.length === 0) {
      res.status(400).json({ error: 'Minimal satu video valid wajib dikirim untuk batch bedah.' });
      return;
    }

    try {
      const batchResult = await dissectBatchWithGemini(items);
      if (batchResult.results.length === 0 && batchResult.errors.length > 0) {
        res.status(500).json({
          error: batchResult.errors[0].error,
          results: [],
          errors: batchResult.errors,
        });
        return;
      }
      res.json(batchResult);
    } catch (err) {
      const { status, message } = extractGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  // -------------------------------------------------------------------------
  // Gemini 4 Hydrogen: Build YT Bible Playbook from Real Dataset
  // -------------------------------------------------------------------------
  app.post('/api/gemini/build-bible', requireAuth, async (req: AuthenticatedRequest, res) => {
    const scope = typeof req.body?.scope === 'string' ? req.body.scope : 'global';
    const scopeLabel = typeof req.body?.scopeLabel === 'string' ? req.body.scopeLabel : 'Global';
    const viralSamples = Array.isArray(req.body?.viralSamples) ? req.body.viralSamples.slice(0, 35) : [];
    const flopSamples = Array.isArray(req.body?.flopSamples) ? req.body.flopSamples.slice(0, 20) : [];
    const fallbackSamples = Array.isArray(req.body?.fallbackSamples)
      ? req.body.fallbackSamples.slice(0, 25)
      : [];

    if (viralSamples.length === 0 && flopSamples.length === 0 && fallbackSamples.length === 0) {
      res.status(400).json({ error: 'Tidak ada data video pada cakupan ini untuk menyusun YT Bible.' });
      return;
    }

    try {
      const response = await generateWithModelFallback(ANALYSIS_MODEL_POOL, (model) => ({
        model,
        contents: `Susun YT Bible (panduan formula skrip YouTube Shorts) berdasarkan data nyata berikut.\nCakupan: ${scope} (${scopeLabel})\n\nSampel Video Viral / Semi-Viral:\n${JSON.stringify(viralSamples)}\n\nSampel Video FLOP:\n${JSON.stringify(flopSamples)}\n\nSampel Tambahan / Menengah (OK):\n${JSON.stringify(fallbackSamples)}`,
        config: {
          ...getBalancedThinkingConfig(model),
          systemInstruction:
            'Kamu adalah kepala strategi konten Shorts. Buat aturan berbasis bukti nyata dari judul, skor relatif, durasi, dan pola transkrip yang diberikan dalam Bahasa Indonesia yang tajam dan operasional. Selalu keluarkan JSON valid.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              markdown: { type: Type.STRING },
              blueprint: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    beat: { type: Type.STRING },
                    start_pct: { type: Type.NUMBER },
                    end_pct: { type: Type.NUMBER },
                    word_budget: { type: Type.INTEGER },
                  },
                  required: ['beat', 'start_pct', 'end_pct', 'word_budget'],
                },
              },
              rules: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    rule: { type: Type.STRING },
                    evidence_n: { type: Type.INTEGER },
                    lift: { type: Type.NUMBER },
                    confidence: { type: Type.STRING },
                    examples: { type: Type.ARRAY, items: { type: Type.STRING } },
                  },
                  required: ['rule', 'evidence_n', 'lift', 'confidence', 'examples'],
                },
              },
            },
            required: ['markdown', 'blueprint', 'rules'],
          },
        },
      }));

      const parsed = parseLooseJsonObject<Record<string, any>>(response.text ?? '');
      if (!parsed || typeof parsed.markdown !== 'string') {
        throw new Error('Model tidak mengembalikan struktur YT Bible yang valid. Coba ulangi.');
      }

      const blueprint = Array.isArray(parsed.blueprint)
        ? parsed.blueprint
            .filter((b: any) => b && typeof b === 'object' && b.beat)
            .slice(0, 20)
            .map((b: any) => ({
              beat: String(b.beat || 'Beat').slice(0, 80),
              start_pct: clampPct(b.start_pct, 0),
              end_pct: clampPct(b.end_pct, 100),
              word_budget: Math.max(0, Math.round(Number(b.word_budget) || 0)),
            }))
        : [];

      const rules = Array.isArray(parsed.rules)
        ? parsed.rules
            .filter((r: any) => r && typeof r === 'object' && r.rule)
            .slice(0, 50)
            .map((r: any) => ({
              rule: String(r.rule || '').slice(0, 500),
              evidence_n: Math.max(0, Math.round(Number(r.evidence_n) || 0)),
              lift: Number.isFinite(Number(r.lift)) ? Number(r.lift) : 1,
              confidence: String(r.confidence ?? 'Sedang'),
              examples: Array.isArray(r.examples)
                ? r.examples.map((ex: unknown) => String(ex || '')).filter(Boolean).slice(0, 5)
                : [],
            }))
        : [];

      res.json({
        markdown: parsed.markdown,
        blueprint,
        rules,
        generated_at: new Date().toISOString(),
      });
    } catch (err) {
      const { status, message } = extractGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  // -------------------------------------------------------------------------
  // Gemini 4 Hydrogen: Audit Kenapa FLOP, Daftar NO-NO & Topik Rawan FLOP
  // -------------------------------------------------------------------------
  app.post('/api/gemini/flop-audit', requireAuth, async (req: AuthenticatedRequest, res) => {
    const scope = typeof req.body?.scope === 'string' ? req.body.scope : 'global';
    const scopeLabel = typeof req.body?.scopeLabel === 'string' ? req.body.scopeLabel : 'Global';
    const flopSamples = Array.isArray(req.body?.flopSamples)
      ? req.body.flopSamples.slice(0, 25)
      : [];
    const viralSamples = Array.isArray(req.body?.viralSamples)
      ? req.body.viralSamples.slice(0, 20)
      : [];
    const okSamples = Array.isArray(req.body?.okSamples)
      ? req.body.okSamples.slice(0, 15)
      : [];
    const topicBreakdown = Array.isArray(req.body?.topicBreakdown)
      ? req.body.topicBreakdown.slice(0, 15)
      : [];
    const localMetrics =
      req.body?.localMetrics && typeof req.body.localMetrics === 'object'
        ? req.body.localMetrics
        : {};

    if (flopSamples.length === 0 && viralSamples.length === 0 && okSamples.length === 0) {
      res.status(400).json({
        error: 'Belum ada data video pada cakupan ini untuk dianalisa penyebab FLOP-nya.',
      });
      return;
    }

    try {
      const response = await generateWithModelFallback(ANALYSIS_MODEL_POOL, (model) => ({
        model,
        contents: `Lakukan audit mendalam dalam Bahasa Indonesia untuk menjawab pertanyaan kreator:
"KENAPA video di cakupan ini bisa FLOP (<100rb views), apa saja yang HARUS NO-NO (dilarang keras dalam hook, struktur, pacing, judul), TOPIK & SUDUT PANDANG apa saja yang NO-NO, dan bagaimana cara konkret agar tidak FLOP lagi?"

Cakupan Analisa: ${scope} (${scopeLabel})

Statistik Perbandingan Lokal (FLOP vs Pemenang Viral/Semi-Viral):
${JSON.stringify(localMetrics)}

Statistik Rasio FLOP per Topik:
${JSON.stringify(topicBreakdown)}

Sampel Video FLOP / Performa Terendah (${flopSamples.length} video):
${JSON.stringify(flopSamples)}

Sampel Pembanding Viral / Semi-Viral (${viralSamples.length} video):
${JSON.stringify(viralSamples)}

${okSamples.length > 0 ? `Sampel Kelas OK (100rb–<500rb views):\n${JSON.stringify(okSamples)}` : ''}

Instruksi Audit WAJIB:
1. Bandingkan langsung video FLOP vs pemenang Viral/Semi-Viral di atas. Jangan beri saran generik teori — rujuk pola judul, durasi, jenis hook (hook_type & hook_excerpt), jenis payoff (payoff_type & payoff_excerpt), open loop, posisi reveal, dan topik nyata dari sampel!
2. AUDIT PAYOFF & RECAP ENDING WAJIB: Perhatikan metrik "weakest_payoffs" dan "recap_ending_stats" (% video FLOP vs Viral yang ditutup kalimat recap/kesimpulan seperti "Jadi...", "Kesimpulannya...", "Itulah kenapa..." atau pertanyaan penutup seperti "Menurut kalian...?"). Jelaskan dengan tajam kenapa payoff recap/kesimpulan maupun pertanyaan penutup yang datar membunuh loop/replay dan membuat video terasa melemah.
3. "why_flop_reasons": 4–6 alasan terkuat kenapa video di dataset ini FLOP (wajib mencakup masalah Hook 0–3d dan masalah Payoff/ending; beri "severity": "kritis" | "tinggi" | "sedang"; "evidence" bukti angka/judul/kutipan hook atau payoff nyata; "explanation"; "fix").
4. "no_no_rules": 5–8 larangan keras (APA YANG HARUS NO-NO dalam hook 3 detik pertama, pacing, judul, DAN WAJIB masukkan aturan NO-NO khusus melarang Payoff model "Jadi..."/kesimpulan mengulang informasi skrip SERTA penutup berupa pertanyaan jika terbukti melemahkan/membuat FLOP), masing-masing wajib ada "dont", "why_fails", "do_instead", dan "example_bad_title" (jika relevan dari dataset).
5. "no_no_topics": 4–6 TOPIK atau SUDUT PANDANG yang terbukti rawan FLOP / bikin penonton skip, lengkap dengan "topic_angle", "flop_signal", "why_viewers_skip", dan "safe_viral_pivot".
6. "anti_flop_checklist": 5–7 poin checklist praktis (termasuk cek Hook & cek anti-recap/anti-pertanyaan Payoff) sebelum menulis naskah dan upload.`,
        config: {
          ...getBalancedThinkingConfig(model),
          systemInstruction:
            'Kamu adalah kepala analis retensi & pertumbuhan YouTube Shorts. Tugasmu membongkar akar masalah video FLOP (<100rb views)—terutama Hook yang gagal menghentikan scroll dan Payoff lemah seperti penutup recap "Jadi..."/kesimpulan—secara jujur, tajam, spesifik ke data, dan menyusun aturan NO-NO praktis dalam Bahasa Indonesia. Selalu keluarkan JSON valid sesuai skema.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              diagnosis_summary: { type: Type.STRING },
              why_flop_reasons: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    severity: {
                      type: Type.STRING,
                      description: 'Salah satu dari: kritis, tinggi, sedang',
                    },
                    evidence: { type: Type.STRING },
                    explanation: { type: Type.STRING },
                    fix: { type: Type.STRING },
                  },
                  required: ['title', 'severity', 'evidence', 'explanation', 'fix'],
                },
              },
              no_no_rules: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    dont: { type: Type.STRING },
                    why_fails: { type: Type.STRING },
                    do_instead: { type: Type.STRING },
                    example_bad_title: { type: Type.STRING },
                  },
                  required: ['dont', 'why_fails', 'do_instead'],
                },
              },
              no_no_topics: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    topic_angle: { type: Type.STRING },
                    flop_signal: { type: Type.STRING },
                    why_viewers_skip: { type: Type.STRING },
                    safe_viral_pivot: { type: Type.STRING },
                  },
                  required: [
                    'topic_angle',
                    'flop_signal',
                    'why_viewers_skip',
                    'safe_viral_pivot',
                  ],
                },
              },
              anti_flop_checklist: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: [
              'diagnosis_summary',
              'why_flop_reasons',
              'no_no_rules',
              'no_no_topics',
              'anti_flop_checklist',
            ],
          },
        },
      }));

      const parsed = parseLooseJsonObject<Record<string, any>>(response.text ?? '');
      if (!parsed || typeof parsed.diagnosis_summary !== 'string') {
        throw new Error('Model tidak mengembalikan hasil audit FLOP yang valid. Coba ulangi.');
      }

      const normalizeSeverity = (val: unknown): 'kritis' | 'tinggi' | 'sedang' => {
        const s = String(val || '').toLowerCase().trim();
        if (s.includes('kritis')) return 'kritis';
        if (s.includes('tinggi')) return 'tinggi';
        return 'sedang';
      };

      const whyFlopReasons = Array.isArray(parsed.why_flop_reasons)
        ? parsed.why_flop_reasons
            .filter((r: any) => r && typeof r === 'object' && (r.title || r.explanation))
            .slice(0, 8)
            .map((r: any) => ({
              title: String(r.title || 'Pola Retensi Lemah').trim().slice(0, 200),
              severity: normalizeSeverity(r.severity),
              evidence: String(r.evidence || 'Terdeteksi pada video performa rendah.').trim().slice(0, 350),
              explanation: String(r.explanation || '').trim().slice(0, 600),
              fix: String(r.fix || '').trim().slice(0, 500),
            }))
        : [];

      const noNoRules = Array.isArray(parsed.no_no_rules)
        ? parsed.no_no_rules
            .filter((r: any) => r && typeof r === 'object' && r.dont)
            .slice(0, 10)
            .map((r: any) => ({
              dont: String(r.dont || '').trim().slice(0, 300),
              why_fails: String(r.why_fails || '').trim().slice(0, 400),
              do_instead: String(r.do_instead || '').trim().slice(0, 400),
              ...(r.example_bad_title
                ? { example_bad_title: String(r.example_bad_title).trim().slice(0, 200) }
                : {}),
            }))
        : [];

      const noNoTopics = Array.isArray(parsed.no_no_topics)
        ? parsed.no_no_topics
            .filter((t: any) => t && typeof t === 'object' && t.topic_angle)
            .slice(0, 8)
            .map((t: any) => ({
              topic_angle: String(t.topic_angle || '').trim().slice(0, 220),
              flop_signal: String(t.flop_signal || '').trim().slice(0, 240),
              why_viewers_skip: String(t.why_viewers_skip || '').trim().slice(0, 400),
              safe_viral_pivot: String(t.safe_viral_pivot || '').trim().slice(0, 450),
            }))
        : [];

      const checklist = Array.isArray(parsed.anti_flop_checklist)
        ? parsed.anti_flop_checklist
            .map((c: unknown) => String(c || '').trim())
            .filter(Boolean)
            .slice(0, 10)
        : [];

      res.json({
        scope,
        scope_label: scopeLabel,
        model: 'gemini-4-hydrogen',
        diagnosis_summary: parsed.diagnosis_summary.trim(),
        why_flop_reasons: whyFlopReasons,
        no_no_rules: noNoRules,
        no_no_topics: noNoTopics,
        anti_flop_checklist: checklist,
        analyzed_flop_count: flopSamples.length,
        analyzed_viral_count: viralSamples.length,
        generated_at: new Date().toISOString(),
      });
    } catch (err) {
      const { status, message } = extractGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  // -------------------------------------------------------------------------
  // Gemini 4 Hydrogen: Kriteria Topik Viral & Guidelines Penulisan Script
  // -------------------------------------------------------------------------
  app.post('/api/gemini/viral-guidelines', requireAuth, async (req: AuthenticatedRequest, res) => {
    const scope = typeof req.body?.scope === 'string' ? req.body.scope : 'global';
    const scopeLabel = typeof req.body?.scopeLabel === 'string' ? req.body.scopeLabel : 'Global';
    const winnerSamples = Array.isArray(req.body?.winnerSamples)
      ? req.body.winnerSamples.slice(0, 30)
      : [];
    const okSamples = Array.isArray(req.body?.okSamples)
      ? req.body.okSamples.slice(0, 15)
      : [];
    const flopContrastSamples = Array.isArray(req.body?.flopContrastSamples)
      ? req.body.flopContrastSamples.slice(0, 15)
      : [];
    const topicLeaderboard = Array.isArray(req.body?.topicLeaderboard)
      ? req.body.topicLeaderboard.slice(0, 20)
      : [];
    const hookLeaderboard = Array.isArray(req.body?.hookLeaderboard)
      ? req.body.hookLeaderboard.slice(0, 12)
      : [];
    const payoffLeaderboard = Array.isArray(req.body?.payoffLeaderboard)
      ? req.body.payoffLeaderboard.slice(0, 12)
      : [];
    const localMetrics =
      req.body?.localMetrics && typeof req.body.localMetrics === 'object'
        ? req.body.localMetrics
        : {};

    if (winnerSamples.length === 0 && okSamples.length === 0 && flopContrastSamples.length === 0) {
      res.status(400).json({
        error: 'Belum ada data video pada cakupan ini untuk menyusun kriteria topik & guidelines skrip.',
      });
      return;
    }

    try {
      const response = await generateWithModelFallback(ANALYSIS_MODEL_POOL, (model) => ({
        model,
        contents: `Analisis SELURUH data performa YouTube Shorts yang tersedia saat ini untuk menyusun dua dokumen strategis operasional dalam Bahasa Indonesia:
1) **KRITERIA TOPIK YANG VIRAL** — syarat konkret yang membedakan topik pemenang (>500rb & >1jt views) dari topik biasa/FLOP berdasarkan data nyata di cakupan ini.
2) **GUIDELINES PENULISAN SCRIPT** — SOP penulisan naskah YouTube Shorts dari detik ke-0 sampai payoff, lengkap dengan target kata/durasi per beat, formula hook siap pakai, aturan tegas penulisan PAYOFF (dilarang keras penutup recap "Jadi..."/kesimpulan maupun pertanyaan penutup "?"), teknik retensi, dan checklist final sebelum rekam.

Cakupan Analisa: ${scope} (${scopeLabel})

Statistik Benchmark Keseluruhan Dataset:
${JSON.stringify(localMetrics)}

Peringkat Performa Topik (dari Viral/Semi-Viral hit rate tertinggi):
${JSON.stringify(topicLeaderboard)}

Peringkat Efektivitas Pola Hook (beserta contoh hook nyata):
${JSON.stringify(hookLeaderboard)}

Peringkat Efektivitas Pola Payoff (beserta contoh payoff nyata):
${JSON.stringify(payoffLeaderboard)}

Sampel Video Pemenang Viral / Semi-Viral (${winnerSamples.length} video):
${JSON.stringify(winnerSamples)}

${okSamples.length > 0 ? `Sampel Pembanding Kelas OK (${okSamples.length} video):\n${JSON.stringify(okSamples)}` : ''}

${flopContrastSamples.length > 0 ? `Sampel Pembanding Video FLOP sebagai kontras (${flopContrastSamples.length} video):\n${JSON.stringify(flopContrastSamples)}` : ''}

Instruksi Output WAJIB:
1. Semua kriteria, angka durasi, panjang kata, contoh hook, dan contoh payoff HARUS mengacu langsung pada data nyata di atas (jangan membuat klaim generik tanpa bukti data workspace).
2. "viral_topic_criteria": 5–7 kriteria topik viral ("priority": salah satu dari "wajib", "tinggi", "pendukung"; "requirement": syarat jelas yang harus dipenuhi ide topik; "data_evidence": bukti angka/judul/topik dari dataset; "proven_angles": 2–3 sudut pandang konkret yang terbukti manjur).
3. "topic_scoring_rubric": 4–5 pertanyaan filter sebelum memilih topik ("question", "pass_condition", "fail_signal").
4. "script_structure_blueprint": 5 beat berurutan dari awal sampai akhir (Hook, Konteks, Eskalasi/Cerita, Twist, Payoff) berisi "beat", "time_range_sec", "pct_range", "word_target", "retention_goal", "writing_instruction", dan "trigger_phrases". Pada beat "Payoff", wajib jelaskan pola Payoff pemenang dari dataset & tekankan LARANGAN menulis penutup recap/kesimpulan ("Jadi...", "Kesimpulannya...") MAUPUN pertanyaan penutup ("?", "Menurut kalian...?").
5. "hook_formulas": 4–6 template kalimat Hook 0–3 detik siap pakai ("formula_name", "template" dengan placeholder [seperti ini], "best_for", "example_from_data" dari sampel nyata).
6. "pacing_and_style_rules": 5–8 aturan gaya penulisan voiceover, ritme kalimat, posisi reveal, open loop, dan aturan WAJIB Payoff non-recap & non-pertanyaan (wajib pernyataan deklaratif: ungkap fakta/konsekuensi terakhir yang ditahan atau re-frame ironis tajam, BUKAN kesimpulan "Jadi..." dan BUKAN pertanyaan penutup).
7. "script_review_checklist": 6–8 poin SOP final sebelum naskah direkam (termasuk cek apakah payoff bebas dari kesimpulan "Jadi..." maupun pertanyaan penutup "?").`,
        config: {
          ...getBalancedThinkingConfig(model),
          systemInstruction:
            'Kamu adalah Chief Content Strategist dan Head Scriptwriter YouTube Shorts. Semua kriteria topik viral dan guidelines penulisan naskah—termasuk definisi jelas Hook dan Payoff yang benar—harus sepenuhnya diturunkan dari dataset video, transkrip, dan hasil bedah yang dikirimkan. Selalu keluarkan JSON valid sesuai skema.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              executive_summary: { type: Type.STRING },
              viral_topic_criteria: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    criterion_name: { type: Type.STRING },
                    priority: {
                      type: Type.STRING,
                      description: 'Salah satu dari: wajib, tinggi, pendukung',
                    },
                    requirement: { type: Type.STRING },
                    data_evidence: { type: Type.STRING },
                    proven_angles: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  required: [
                    'criterion_name',
                    'priority',
                    'requirement',
                    'data_evidence',
                    'proven_angles',
                  ],
                },
              },
              topic_scoring_rubric: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    question: { type: Type.STRING },
                    pass_condition: { type: Type.STRING },
                    fail_signal: { type: Type.STRING },
                  },
                  required: ['question', 'pass_condition', 'fail_signal'],
                },
              },
              script_structure_blueprint: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    beat: { type: Type.STRING },
                    time_range_sec: { type: Type.STRING },
                    pct_range: { type: Type.STRING },
                    word_target: { type: Type.STRING },
                    retention_goal: { type: Type.STRING },
                    writing_instruction: { type: Type.STRING },
                    trigger_phrases: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  required: [
                    'beat',
                    'time_range_sec',
                    'pct_range',
                    'word_target',
                    'retention_goal',
                    'writing_instruction',
                    'trigger_phrases',
                  ],
                },
              },
              hook_formulas: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    formula_name: { type: Type.STRING },
                    template: { type: Type.STRING },
                    best_for: { type: Type.STRING },
                    example_from_data: { type: Type.STRING },
                  },
                  required: ['formula_name', 'template', 'best_for', 'example_from_data'],
                },
              },
              pacing_and_style_rules: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              script_review_checklist: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
            },
            required: [
              'executive_summary',
              'viral_topic_criteria',
              'topic_scoring_rubric',
              'script_structure_blueprint',
              'hook_formulas',
              'pacing_and_style_rules',
              'script_review_checklist',
            ],
          },
        },
      }));

      const parsed = parseLooseJsonObject<Record<string, any>>(response.text ?? '');
      if (!parsed || typeof parsed.executive_summary !== 'string') {
        throw new Error('Model tidak mengembalikan kriteria & guidelines skrip yang valid. Coba ulangi.');
      }

      const normalizePriority = (val: unknown): 'wajib' | 'tinggi' | 'pendukung' => {
        const s = String(val || '').toLowerCase().trim();
        if (s.includes('wajib')) return 'wajib';
        if (s.includes('tinggi')) return 'tinggi';
        return 'pendukung';
      };

      const viralTopicCriteria = Array.isArray(parsed.viral_topic_criteria)
        ? parsed.viral_topic_criteria
            .filter((c: any) => c && typeof c === 'object' && c.criterion_name)
            .slice(0, 10)
            .map((c: any) => ({
              criterion_name: String(c.criterion_name || '').trim().slice(0, 200),
              priority: normalizePriority(c.priority),
              requirement: String(c.requirement || '').trim().slice(0, 500),
              data_evidence: String(c.data_evidence || '').trim().slice(0, 450),
              proven_angles: Array.isArray(c.proven_angles)
                ? c.proven_angles.map((a: unknown) => String(a || '').trim()).filter(Boolean).slice(0, 5)
                : [],
            }))
        : [];

      const topicScoringRubric = Array.isArray(parsed.topic_scoring_rubric)
        ? parsed.topic_scoring_rubric
            .filter((r: any) => r && typeof r === 'object' && r.question)
            .slice(0, 8)
            .map((r: any) => ({
              question: String(r.question || '').trim().slice(0, 300),
              pass_condition: String(r.pass_condition || '').trim().slice(0, 350),
              fail_signal: String(r.fail_signal || '').trim().slice(0, 350),
            }))
        : [];

      const scriptStructureBlueprint = Array.isArray(parsed.script_structure_blueprint)
        ? parsed.script_structure_blueprint
            .filter((b: any) => b && typeof b === 'object' && b.beat)
            .slice(0, 8)
            .map((b: any) => ({
              beat: String(b.beat || '').trim().slice(0, 120),
              time_range_sec: String(b.time_range_sec || '').trim().slice(0, 60),
              pct_range: String(b.pct_range || '').trim().slice(0, 60),
              word_target: String(b.word_target || '').trim().slice(0, 80),
              retention_goal: String(b.retention_goal || '').trim().slice(0, 300),
              writing_instruction: String(b.writing_instruction || '').trim().slice(0, 550),
              trigger_phrases: Array.isArray(b.trigger_phrases)
                ? b.trigger_phrases.map((p: unknown) => String(p || '').trim()).filter(Boolean).slice(0, 6)
                : [],
            }))
        : [];

      const hookFormulas = Array.isArray(parsed.hook_formulas)
        ? parsed.hook_formulas
            .filter((h: any) => h && typeof h === 'object' && h.formula_name)
            .slice(0, 8)
            .map((h: any) => ({
              formula_name: String(h.formula_name || '').trim().slice(0, 160),
              template: String(h.template || '').trim().slice(0, 350),
              best_for: String(h.best_for || '').trim().slice(0, 260),
              example_from_data: String(h.example_from_data || '').trim().slice(0, 350),
            }))
        : [];

      const pacingRules = Array.isArray(parsed.pacing_and_style_rules)
        ? parsed.pacing_and_style_rules
            .map((r: unknown) => String(r || '').trim())
            .filter(Boolean)
            .slice(0, 10)
        : [];

      const reviewChecklist = Array.isArray(parsed.script_review_checklist)
        ? parsed.script_review_checklist
            .map((c: unknown) => String(c || '').trim())
            .filter(Boolean)
            .slice(0, 10)
        : [];

      res.json({
        scope,
        scope_label: scopeLabel,
        model: 'gemini-4-hydrogen',
        executive_summary: parsed.executive_summary.trim(),
        viral_topic_criteria: viralTopicCriteria,
        topic_scoring_rubric: topicScoringRubric,
        script_structure_blueprint: scriptStructureBlueprint,
        hook_formulas: hookFormulas,
        pacing_and_style_rules: pacingRules,
        script_review_checklist: reviewChecklist,
        analyzed_total_count: winnerSamples.length + okSamples.length + flopContrastSamples.length,
        analyzed_winner_count: winnerSamples.length,
        generated_at: new Date().toISOString(),
      });
    } catch (err) {
      const { status, message } = extractGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  // -------------------------------------------------------------------------
  // Decisions API (gemini-decision-1, apiVersion: 'v1beta')
  // -------------------------------------------------------------------------
  app.post('/api/gemini/decide', requireAuth, async (req: AuthenticatedRequest, res) => {
    const mode = req.body?.mode === 'niche' ? 'niche' : 'script';

    try {
      const decisionsAi = getDecisionsAiClient();

      if (mode === 'script') {
        const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
        const transcript =
          typeof req.body?.transcript === 'string' ? req.body.transcript.trim() : '';
        const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim() : '';
        if (!title) {
          res.status(400).json({ error: 'Judul video wajib diisi untuk evaluasi Decisions API.' });
          return;
        }

        const payload = {
          title,
          topic: topic || 'General',
          script_excerpt: transcript ? transcript.slice(0, 6000) : '(no transcript provided yet)',
        };

        const hookCriteria = [
          'Weak/generic opening or greeting with zero tension.',
          'Mild curiosity or broad statement without concrete stakes.',
          'Clear question, anomaly, or direct benefit creating immediate intrigue.',
          'Sharp contrarian/specific hook with instant open loop and high stakes.',
        ];
        const retentionCriteria = [
          'Flat pacing with no open loops or progression.',
          'Basic linear explanation with minimal tension.',
          'Maintains curiosity with at least one contrast or withholding beat.',
          'Strong escalating beats, delayed reveal, and crisp payoff structure.',
        ];

        const result = await runWithTransientRetry(() =>
          runTrackedGeminiCall('gemini-decision-1', () =>
            decisionsAi.decisions.create({
              model: 'gemini-decision-1',
              input: [{ type: 'text', text: JSON.stringify(payload) }],
            questions: {
              has_strong_open_loop: {
                type: 'noul',
                instructions:
                  'Does the YouTube Shorts title or opening script establish an immediate open loop or curiosity gap?',
                criteria: {
                  true_description: 'Creates an explicit unresolved question, contrast, or mystery.',
                  false_description: 'Gives away the point immediately or uses a generic intro.',
                },
              },
              avoids_slow_intro: {
                type: 'noul',
                instructions:
                  'Does the script avoid slow greetings, filler definitions, or channel self-introductions at the start?',
              },
              hook_category: {
                type: 'choice',
                instructions: 'Which hook archetype best matches this Short?',
                criteria: {
                  contrarian: 'Challenges common belief, warning, or surprising contradiction.',
                  curiosity_question: 'Direct why/how mystery question.',
                  number_shock: 'Uses specific numbers, money, time, or ranked contrast.',
                  story_conflict: 'Starts mid-action in a story or personal conflict.',
                  descriptive_flat: 'Plain informational summary or greeting.',
                  other: 'Other opening pattern.',
                },
              },
              hook_strength: {
                type: 'score',
                instructions: 'Rate the stopping power of the hook on the 4-level rubric.',
                criteria: hookCriteria,
              },
              retention_potential: {
                type: 'score',
                instructions:
                  'Rate the structural retention potential across the script or premise.',
                criteria: retentionCriteria,
              },
            },
          })
          )
        );

        if (!result.answers) {
          res.status(400).json({
            error: 'Input ditolak oleh filter keamanan Decisions API.',
            prompt_feedback: result.prompt_feedback,
          });
          return;
        }

        res.json({
          model: 'gemini-decision-1',
          answers: result.answers,
          evaluated_at: new Date().toISOString(),
        });
        return;
      }

      // Niche calibrated scoring mode
      const niche = typeof req.body?.niche === 'string' ? req.body.niche.trim() : '';
      const metrics = req.body?.metrics ?? {};
      if (!niche) {
        res.status(400).json({ error: 'Nama niche wajib diisi.' });
        return;
      }

      const opportunityCriteria = [
        'Low upside: saturated, weak hit rate, or unclear Shorts hook mechanics.',
        'Moderate upside: niche works occasionally but needs strong differentiation.',
        'High upside: clear repeatable viral hooks and healthy viewer demand.',
        'Exceptional upside: high demand, repeatable format, and low competitive saturation.',
      ];

      const result = await runWithTransientRetry(() =>
        runTrackedGeminiCall('gemini-decision-1', () =>
          decisionsAi.decisions.create({
            model: 'gemini-decision-1',
            input: [{ type: 'text', text: JSON.stringify({ niche, metrics }) }],
          questions: {
            strong_shorts_fit: {
              type: 'noul',
              instructions:
                'Is this niche naturally suited for 30-50 second vertical YouTube Shorts storytelling?',
            },
            recommended_strategy: {
              type: 'choice',
              instructions: 'Which Shorts content strategy is best for breaking into this niche?',
              criteria: {
                contrarian_myth_busting: 'Debunk common assumptions with fast proof.',
                micro_storytelling: 'Fast 3-beat narrative with twist payoff.',
                number_comparison: 'High-contrast numbers, prices, or rankings.',
                practical_demo: 'Immediate visual/actionable hack or walkthrough.',
                other: 'Alternative format.',
              },
            },
            opportunity_rating: {
              type: 'score',
              instructions: 'Rate the overall YouTube Shorts opportunity for this niche.',
              criteria: opportunityCriteria,
            },
          },
        })
        )
      );

      if (!result.answers) {
        res.status(400).json({
          error: 'Evaluasi niche ditolak oleh Decisions API.',
          prompt_feedback: result.prompt_feedback,
        });
        return;
      }

      res.json({
        model: 'gemini-decision-1',
        answers: result.answers,
        evaluated_at: new Date().toISOString(),
      });
    } catch (err) {
      const { status, message } = extractGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  // -------------------------------------------------------------------------
  // Smart Search & Match (gemini-embedding-2 via embedContent)
  // -------------------------------------------------------------------------
  app.post(
    '/api/gemini/embed-search',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
      const candidates = Array.isArray(req.body?.candidates)
        ? (req.body.candidates as Array<{ id: string; text: string }>)
            .filter((c) => c && typeof c.id === 'string' && typeof c.text === 'string')
            .slice(0, 80)
        : [];

      if (!query || candidates.length === 0) {
        res.status(400).json({ error: 'Query dan daftar kandidat wajib diisi.' });
        return;
      }

      try {
        const ai = getAiClient();
        const contents = [query, ...candidates.map((c) => c.text.slice(0, 1200))];
        const embedRes = await runWithTransientRetry(() =>
          runTrackedGeminiCall('gemini-embedding-2', () =>
            ai.models.embedContent({
              model: 'gemini-embedding-2',
              contents,
            })
          )
        );

        const embeddings = embedRes.embeddings || [];
        const queryVec = embeddings[0]?.values || [];
        if (queryVec.length === 0) {
          throw new Error('Embedding query kosong dari gemini-embedding-2.');
        }

        const scored = candidates
          .map((cand, idx) => {
            const vec = embeddings[idx + 1]?.values || [];
            return {
              id: cand.id,
              similarity: Number(cosineSimilarity(queryVec, vec).toFixed(4)),
            };
          })
          .sort((a, b) => b.similarity - a.similarity);

        res.json({
          model: 'gemini-embedding-2',
          results: scored,
        });
      } catch (err) {
        const { status, message } = extractGeminiError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  // -------------------------------------------------------------------------
  // Google Search Grounding (gemini-4-hydrogen + googleSearch)
  // -------------------------------------------------------------------------
  app.post(
    '/api/gemini/search-grounding',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
      if (!query) {
        res.status(400).json({ error: 'Pertanyaan pencarian wajib diisi.' });
        return;
      }

      try {
        const response = await generateWithModelFallback(ANALYSIS_MODEL_POOL, (model) => ({
          model,
          contents: `Riset tren YouTube Shorts & konten terbaru untuk topik berikut dalam Bahasa Indonesia secara ringkas, faktual, dan sertakan ide hook yang relevan:\n\n${query}`,
          config: {
            tools: [{ googleSearch: {} }],
          },
        }));

        const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        const sources: Array<{ title: string; uri: string }> = [];
        const seen = new Set<string>();
        for (const chunk of chunks) {
          const uri = chunk.web?.uri;
          const title = chunk.web?.title || uri || 'Sumber Web';
          if (uri && !seen.has(uri)) {
            seen.add(uri);
            sources.push({ title, uri });
          }
        }

        res.json({
          model: 'gemini-4-hydrogen',
          answer: response.text || '',
          sources,
        });
      } catch (err) {
        const { status, message } = extractGeminiError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  // -------------------------------------------------------------------------
  // Deep Research Agent (deep-research-preview-04-2026 via Interactions API)
  // -------------------------------------------------------------------------
  app.post('/api/gemini/research', requireAuth, async (req: AuthenticatedRequest, res) => {
    const query = typeof req.body?.query === 'string' ? req.body.query.trim() : '';
    const collaborativePlanning = Boolean(req.body?.collaborativePlanning);
    const previousInteractionId =
      typeof req.body?.previousInteractionId === 'string'
        ? req.body.previousInteractionId.trim()
        : undefined;

    if (!query) {
      res.status(400).json({ error: 'Topik riset wajib diisi.' });
      return;
    }

    try {
      const ai = getAiClient();
      const interaction = await runTrackedGeminiCall('deep-research-preview-04-2026', () =>
        ai.interactions.create({
          agent: 'deep-research-preview-04-2026',
          input: query,
          background: true,
          ...(previousInteractionId ? { previous_interaction_id: previousInteractionId } : {}),
          agent_config: {
            type: 'deep-research',
            thinking_summaries: 'auto',
            ...(collaborativePlanning ? { collaborative_planning: true } : {}),
          },
        })
      );

      res.json({
        interactionId: interaction.id,
        status: interaction.status,
      });
    } catch (err) {
      const { status, message } = extractGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.get(
    '/api/gemini/research/:id',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const interactionId = req.params.id;
      if (!interactionId) {
        res.status(400).json({ error: 'ID interaksi wajib diisi.' });
        return;
      }

      try {
        const ai = getAiClient();
        const result = await ai.interactions.get(interactionId);

        let outputText = '';
        const thoughts: string[] = [];

        for (const step of result.steps || []) {
          if (step.type === 'model_output') {
            for (const c of step.content || []) {
              if (c.type === 'text' && c.text) {
                outputText += c.text;
              }
            }
          } else if (step.type === 'thought' && Array.isArray((step as any).content)) {
            for (const c of (step as any).content) {
              if (c.type === 'text' && c.text) thoughts.push(c.text);
            }
          }
        }

        res.json({
          interactionId: result.id,
          status: result.status,
          outputText,
          thoughts: thoughts.slice(-6),
          error: (result as any).error || null,
        });
      } catch (err) {
        const { status, message } = extractGeminiError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  // -------------------------------------------------------------------------
  // Audio File Transcription (gemini-3.5-transcribe)
  // -------------------------------------------------------------------------
  app.post(
    '/api/gemini/transcribe',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const audioBase64 =
        typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64.trim() : '';
      const mimeType =
        typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim() : 'audio/mp3';

      if (!audioBase64) {
        res.status(400).json({ error: 'File audio wajib diunggah.' });
        return;
      }

      try {
        const ai = getAiClient();
        const response = await runTrackedGeminiCall(
          'gemini-3.5-transcribe',
          () =>
            ai.models.generateContent({
              model: 'gemini-3.5-transcribe',
              contents: {
                parts: [
                  {
                    inlineData: {
                      mimeType,
                      data: audioBase64,
                    },
                  },
                  {
                    text: 'Transcribe this audio accurately in its original spoken language (Indonesian or English) with natural punctuation.',
                  },
                ],
              },
            }),
          (r) => Number((r as any)?.usageMetadata?.totalTokenCount) || 0
        );

        res.json({
          model: 'gemini-3.5-transcribe',
          transcript: (response.text || '').trim(),
        });
      } catch (err) {
        const { status, message } = extractGeminiError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  // -------------------------------------------------------------------------
  // Document & File Analysis (.pdf, .docx, .xlsx, .pptx, .csv, .txt)
  // -------------------------------------------------------------------------
  app.post(
    '/api/gemini/analyze-doc',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const fileName =
        typeof req.body?.fileName === 'string' ? req.body.fileName.trim() : 'dokumen';
      const mimeType =
        typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim() : '';
      const fileBase64 =
        typeof req.body?.fileBase64 === 'string' ? req.body.fileBase64.trim() : '';
      const question =
        typeof req.body?.question === 'string' && req.body.question.trim()
          ? req.body.question.trim()
          : 'Ekstrak poin utama, metrik penting, pola skrip/hook, dan rekomendasi konten YouTube Shorts dari dokumen ini.';

      if (!fileBase64) {
        res.status(400).json({ error: 'File dokumen wajib diunggah.' });
        return;
      }

      const ext = (fileName.split('.').pop() || '').toLowerCase();

      try {
        if (ext === 'pdf' || mimeType === 'application/pdf') {
          const response = await generateWithModelFallback(ANALYSIS_MODEL_POOL, (model) => ({
            model,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: 'application/pdf',
                    data: fileBase64,
                  },
                },
                {
                  text: `Analisis dokumen PDF "${fileName}" dalam Bahasa Indonesia.\nInstruksi: ${question}`,
                },
              ],
            },
          }));

          res.json({
            model: 'gemini-4-hydrogen',
            fileName,
            analysis: response.text || '',
          });
          return;
        }

        const buffer = Buffer.from(fileBase64, 'base64');
        let extractedText = '';
        if (ext === 'docx' || ext === 'xlsx' || ext === 'pptx') {
          extractedText = await extractOfficeText(buffer, ext);
        } else {
          extractedText = buffer.toString('utf8').slice(0, 120000);
        }

        if (!extractedText.trim()) {
          res.status(400).json({
            error: `Tidak ada teks yang dapat dibaca dari file "${fileName}".`,
          });
          return;
        }

        const response = await generateWithModelFallback(ANALYSIS_MODEL_POOL, (model) => ({
          model,
          contents: `Analisis file "${fileName}" (${ext.toUpperCase()}) dalam Bahasa Indonesia.\nInstruksi: ${question}\n\nIsi dokumen:\n${extractedText}`,
        }));

        res.json({
          model: 'gemini-4-hydrogen',
          fileName,
          analysis: response.text || '',
        });
      } catch (err) {
        const { status, message } = extractGeminiError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  // -------------------------------------------------------------------------
  // Story / Topic Finder (5 Detailed Stories from Trusted Sources via Google Search)
  // -------------------------------------------------------------------------
  app.post(
    '/api/gemini/story-finder',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const niche =
        typeof req.body?.niche === 'string' ? req.body.niche.trim() : '';
      const topicFilter =
        typeof req.body?.topicFilter === 'string' ? req.body.topicFilter.trim() : '';
      const customAngle =
        typeof req.body?.customAngle === 'string' ? req.body.customAngle.trim() : '';
      const knowledgeAmount = Number(req.body?.knowledgeAmount || 0);
      const analyzedTopics = Array.isArray(req.body?.analyzedTopics)
        ? req.body.analyzedTopics.slice(0, 15)
        : [];

      if (!Number.isFinite(knowledgeAmount) || knowledgeAmount <= 0) {
        res.status(400).json({
          error:
            'Knowledge Amount masih 0. Analisa/bedah minimal 1 skrip video terlebih dahulu agar filter topik hasil analisa tersedia.',
        });
        return;
      }

      if (!niche || !topicFilter) {
        res.status(400).json({
          error: 'Niche dan filter topik hasil analisa wajib dipilih.',
        });
        return;
      }

      try {
        const prompt = `Gunakan Google Search untuk mencari TEPAT 5 cerita/kasus/fakta nyata yang SANGAT DETAIL dari SUMBER TERPERCAYA (media kredibel nasional/internasional, jurnal ilmiah, ensiklopedia, arsip resmi, atau publikasi edukasi bereputasi) untuk bahan skrip YouTube Shorts.

Parameter Riset:
- Niche Channel: ${niche}
- Filter Topik dari Hasil Analisa: ${topicFilter}
- Sudut Pandang Tambahan: ${customAngle || 'Cari cerita paling mengejutkan, punya ketegangan naratif, dan cocok untuk hook Shorts berdurasi 35-60 detik.'}
- Jumlah Knowledge Base Teranalisa: ${knowledgeAmount} video
- Konteks Topik Teranalisa Workspace: ${JSON.stringify(analyzedTopics)}

Aturan Output WAJIB:
1. Hasilkan TEPAT 5 cerita yang berbeda satu sama lain dalam properti "stories".
2. Setiap cerita HARUS ditulis dalam Bahasa Indonesia yang padat & detail (2 paragraf fokus di field "detailed_story" berisi kronologi, angka/tanggal/nama tokoh nyata, konflik/anomali, dan twist/payoff fakta).
3. Setiap cerita HARUS memiliki minimal 3 "key_facts" spesifik dan 1-2 "sources" nyata berisi "title" dan "uri" (URL sumber terpercaya hasil pencarian). Jangan mengarang URL.
4. Kembalikan HANYA JSON valid (tanpa teks pembuka/penutup) dengan struktur persis berikut:
{
  "stories": [
    {
      "id": "story_1",
      "title": "Judul cerita yang menarik",
      "topic": "${topicFilter}",
      "niche": "${niche}",
      "hook_angle": "Kalimat ide hook 3 detik pertama yang memancing rasa penasaran",
      "detailed_story": "Narasi lengkap & detail...",
      "key_facts": ["Fakta spesifik 1", "Fakta spesifik 2", "Fakta spesifik 3"],
      "credibility_note": "Alasan sumber ini terpercaya & catatan verifikasi singkat",
      "sources": [{ "title": "Nama Sumber", "uri": "https://..." }]
    }
  ]
}`;

        const response = await generateWithModelFallback(
          ANALYSIS_MODEL_POOL,
          (model) => ({
            model,
            contents: prompt,
            config: {
              ...getFastThinkingConfig(model),
              tools: [{ googleSearch: {} }],
              systemInstruction:
                'Kamu adalah peneliti editorial investigatif untuk konten YouTube Shorts. Selalu verifikasi fakta melalui Google Search, hindari klaim fiktif, kutip hanya URL sumber nyata, dan kembalikan JSON valid.',
            },
          }),
          undefined,
          { primaryTimeoutMs: 32000, fallbackTimeoutMs: 40000 }
        );

        const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
        const groundingSources: Array<{ title: string; uri: string }> = [];
        const seenUri = new Set<string>();
        for (const chunk of chunks) {
          const uri = chunk.web?.uri;
          const title = chunk.web?.title || uri || 'Sumber Terpercaya';
          if (uri && !seenUri.has(uri)) {
            seenUri.add(uri);
            groundingSources.push({ title, uri });
          }
        }

        const parsed = parseLooseJsonObject<{
          stories?: Array<{
            id?: string;
            title?: string;
            topic?: string;
            niche?: string;
            hook_angle?: string;
            detailed_story?: string;
            key_facts?: string[];
            credibility_note?: string;
            sources?: Array<{ title?: string; uri?: string }>;
          }>;
        }>(response.text || '');

        const rawStories = Array.isArray(parsed?.stories) ? parsed.stories : [];
        if (rawStories.length === 0) {
          throw new Error(
            'Model tidak mengembalikan daftar cerita terstruktur. Coba pilih topik lain atau ulangi pencarian.'
          );
        }

        const stories = rawStories.slice(0, 5).map((st, idx) => {
          const validSources = Array.isArray(st.sources)
            ? st.sources
                .filter(
                  (s): s is { title: string; uri: string } =>
                    Boolean(s && typeof s.uri === 'string' && /^https?:\/\//i.test(s.uri))
                )
                .map((s) => ({
                  title: (s.title || s.uri).trim(),
                  uri: s.uri.trim(),
                }))
            : [];

          const fallbackSource =
            validSources.length > 0
              ? validSources
              : groundingSources.length > 0
              ? [groundingSources[idx % groundingSources.length]]
              : [];

          return {
            id: st.id?.trim() || `story_${idx + 1}`,
            title: (st.title || `Cerita ${idx + 1}`).trim(),
            topic: (st.topic || topicFilter).trim(),
            niche: (st.niche || niche).trim(),
            hook_angle: (st.hook_angle || '').trim(),
            detailed_story: (st.detailed_story || '').trim(),
            key_facts: Array.isArray(st.key_facts)
              ? st.key_facts.map(String).filter(Boolean)
              : [],
            credibility_note: (
              st.credibility_note ||
              'Diverifikasi via penelusuran sumber berita/edukasi bereputasi.'
            ).trim(),
            sources: fallbackSource,
          };
        });

        res.json({
          model: 'gemini-4-hydrogen',
          niche,
          topic_filter: topicFilter,
          stories,
          grounding_sources: groundingSources,
          generated_at: new Date().toISOString(),
        });
      } catch (err) {
        const { status, message } = extractGeminiError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  // -------------------------------------------------------------------------
  // Script Duration Helpers (Enforce Requested 30s / 45s / 60s Word Budget)
  // -------------------------------------------------------------------------
  function countScriptWords(text: string): number {
    const t = String(text || '').trim();
    return t ? t.split(/\s+/).filter(Boolean).length : 0;
  }

  function buildDurationBudget(targetSec: number) {
    // Indonesian YouTube Shorts narration pace averages ~2.55 words/sec
    const wordsPerSec = 2.55;
    const targetWords = Math.round(targetSec * wordsPerSec);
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
    return {
      targetSec,
      wordsPerSec,
      targetWords,
      minWords,
      maxWords,
      hookWords,
      contextWords,
      storyWords,
      twistWords,
      payoffWords,
    };
  }

  function sanitizeKnowledgeForDuration(
    ks: Record<string, any>,
    budget: ReturnType<typeof buildDurationBudget>
  ) {
    if (!ks || typeof ks !== 'object') return {};
    return {
      ...ks,
      // Replace workspace raw word-count averages with scaled targets for the creator's requested duration
      avgWordsPerSection: {
        hook: budget.hookWords,
        context: budget.contextWords,
        story: budget.storyWords,
        twist: budget.twistWords,
        payoff: budget.payoffWords,
      },
      targetDurationOverrideSec: budget.targetSec,
      targetWordRange: `${budget.minWords}-${budget.maxWords} kata`,
    };
  }

  function sanitizeBibleForDuration(
    bibleSummary: Record<string, any> | null,
    budget: ReturnType<typeof buildDurationBudget>
  ) {
    if (!bibleSummary || typeof bibleSummary !== 'object') return null;
    const rawBlueprint = Array.isArray(bibleSummary.blueprint)
      ? bibleSummary.blueprint
      : [];
    const totalRawWords = rawBlueprint.reduce(
      (sum: number, b: any) => sum + (Number(b?.word_budget) || 0),
      0
    );
    const scaledBlueprint = rawBlueprint.map((b: any) => {
      const startPct = Number(b?.start_pct) || 0;
      const endPct = Number(b?.end_pct) || 100;
      const pctShare = Math.max(5, endPct - startPct) / 100;
      const scaledWordBudget =
        totalRawWords > 0 && Number(b?.word_budget) > 0
          ? Math.max(8, Math.round((Number(b.word_budget) / totalRawWords) * budget.targetWords))
          : Math.max(8, Math.round(pctShare * budget.targetWords));
      return {
        ...b,
        word_budget: scaledWordBudget,
      };
    });
    return {
      ...bibleSummary,
      blueprint: scaledBlueprint,
    };
  }

  function formatNoNoRulesSummary(flopGuardrails: any): string {
    if (!flopGuardrails || typeof flopGuardrails !== 'object') return '';
    const rules = Array.isArray(flopGuardrails.noNoRules) ? flopGuardrails.noNoRules : [];
    const lines = rules
      .map((r: any) => {
        const dont = String(r?.dont || '').trim();
        const doInstead = String(r?.do_instead || '').trim();
        if (!dont) return '';
        return doInstead ? `- JANGAN: ${dont} | GANTI: ${doInstead}` : `- JANGAN: ${dont}`;
      })
      .filter(Boolean);
    return lines.join('\n');
  }

  function detectBannedPayoffEnding(
    payoffText: string,
    fullScript: string,
    payoffTypeUsed?: string
  ): { violated: boolean; reasons: string[] } {
    const cleanPayoff = String(payoffText || '').trim();
    const cleanFull = String(fullScript || '').trim();
    // Inspect payoff section plus the trailing sentences of the full script
    const sentences = cleanFull
      .split(/(?<=[.!?])\s+|\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const tailSentences = sentences.slice(-2).join(' ');
    const targetToCheck = [cleanPayoff, tailSentences].filter(Boolean).join('\n');

    const reasons: string[] = [];

    if (/\?/.test(targetToCheck)) {
      reasons.push('mengandung tanda tanya (?) / pertanyaan penutup di bagian payoff');
    }

    if (
      /\b(menurut kalian|menurut kamu|menurut anda|bagaimana menurut|gimana menurut|kalau kalian|kalo kalian|kalau kamu|kalo kamu|kalian setuju|setuju nggak|setuju gak|pernahkah kalian|apakah kalian|apakah kamu|mana yang benar|tulis di komentar|komen di bawah|coba tebak)\b/i.test(
        targetToCheck
      )
    ) {
      reasons.push('mengandung kalimat tanya/ajakan komentar di bagian payoff');
    }

    if (
      /(^|[.!?\n]\s*)(jadi|jadi intinya|intinya|kesimpulannya|dapat disimpulkan|singkatnya|ringkasnya|nah itu dia|begitulah|itulah kenapa|itulah mengapa|itulah sebabnya|itulah alasan|oleh karena itu|maka dari itu|sebab itu|dari cerita ini|dari kisah ini|dari kejadian ini|dari kasus ini|dari sini kita|pelajaran yang bisa|pesannya adalah|moralnya)\b/i.test(
        targetToCheck
      ) ||
      /\b(kesimpulannya|intinya adalah|itulah kenapa|itulah mengapa|itulah sebabnya|oleh karena itu|maka dari itu|hal ini membuktikan|hal ini menunjukkan|hal ini mengajarkan|ini menjadi pelajaran|pelajaran berharga|dapat disimpulkan|singkatnya adalah)\b/i.test(
        targetToCheck
      )
    ) {
      reasons.push('mengandung kalimat kesimpulan/recap/moral penutup di bagian payoff');
    }

    const typeStr = String(payoffTypeUsed || '').toLowerCase();
    if (/pertanyaan|\btanya\b|debat|komentar|kesimpulan|recap|rangkuman|\bmoral\b/.test(typeStr)) {
      reasons.push(`label payoff_type_used memakai pola terlarang ("${payoffTypeUsed}")`);
    }

    return { violated: reasons.length > 0, reasons };
  }

  async function rewriteBannedPayoffOnly(params: {
    sections: Array<{
      name: string;
      text: string;
      start_pct: number;
      end_pct: number;
      visual_cue: string;
      pacing_note: string;
    }>;
    fullScript: string;
    payoffTypeUsed: string;
    violationReasons: string[];
    budget: ReturnType<typeof buildDurationBudget>;
    storyReference?: string;
    noNoRulesText?: string;
  }) {
    const payoffIdx = params.sections.findIndex((s) => s.name === 'payoff');
    const targetIdx = payoffIdx >= 0 ? payoffIdx : Math.max(0, params.sections.length - 1);
    const oldPayoffSectionText = params.sections[targetIdx]?.text || '';
    const nonPayoffSections =
      params.sections.length > 1
        ? params.sections.slice(0, targetIdx)
        : [];
    const contextBeforePayoff =
      nonPayoffSections.length > 0
        ? nonPayoffSections.map((s) => `[${s.name.toUpperCase()}] ${s.text}`).join('\n')
        : params.fullScript;

    const response = await generateWithModelFallback(
      ANALYSIS_MODEL_POOL,
      (model) => ({
        model,
        contents: `TULIS ULANG HANYA BAGIAN PAYOFF (kalimat penutup 88–100%) pada naskah YouTube Shorts di bawah ini karena melanggar aturan NO-NO mutlak (${params.violationReasons.join('; ')}).

ATURAN MUTLAK PAYOFF BARU (NOL TOLERANSI):
1. DILARANG KERAS memakai tanda tanya (?) atau kalimat pertanyaan apa pun ("Menurut kalian...?", "Bagaimana kalau...?", "Pernahkah...?", "Tulis di komentar..."). WAJIB diakhiri tanda titik (.).
2. DILARANG KERAS memakai kalimat kesimpulan, recap, rangkuman, atau pesan moral ("Jadi...", "Intinya...", "Kesimpulannya...", "Itulah kenapa...", "Singkatnya...", "Dari kisah ini...", "Hal ini membuktikan...", "Pelajaran...").
3. Payoff HARUS berupa 1–2 kalimat PERNYATAAN DEKLARATIF KERAS sepanjang ~${params.budget.payoffWords} kata (maksimal ${Math.max(18, params.budget.payoffWords + 8)} kata) yang mengungkapkan fakta/konsekuensi terakhir yang masih baru atau pembalikan ironi faktual sehingga penonton langsung terpancing memutar ulang awal video (loop-back).
${params.noNoRulesText ? `\nDaftar NO-NO Tambahan:\n${params.noNoRulesText}\n` : ''}
${params.storyReference ? `Referensi Cerita Asli (JANGAN mengarang fakta di luar ini):\n"""\n${params.storyReference.slice(0, 4000)}\n"""\n` : ''}
Konteks Beat Sebelum Payoff:
${contextBeforePayoff}

Payoff Lama yang Ditolak (JANGAN ditiru):
"${oldPayoffSectionText || params.fullScript.slice(-220)}"`,
        config: {
          ...getFastThinkingConfig(model),
          systemInstruction:
            'Kamu adalah Senior Shorts Payoff Doctor. Tugasmu HANYA mengganti kalimat penutup (Payoff) menjadi pernyataan fakta/konsekuensi terakhir atau ironi tajam tanpa tanda tanya (?) dan tanpa kesimpulan/recap ("Jadi...", "Kesimpulannya...", "Intinya..."). Selalu kembalikan JSON valid.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              payoff_type_used: {
                type: Type.STRING,
                description:
                  'Nama teknik payoff deklaratif (mis. Fakta Konsekuensi Terakhir atau Ironi Faktual Tajam) — bukan pertanyaan & bukan kesimpulan',
              },
              payoff_text: {
                type: Type.STRING,
                description:
                  'Kalimat payoff deklaratif siap baca tanpa tanda tanya (?) dan tanpa kesimpulan/recap',
              },
              visual_cue: { type: Type.STRING },
              pacing_note: { type: Type.STRING },
            },
            required: ['payoff_type_used', 'payoff_text', 'visual_cue', 'pacing_note'],
          },
        },
      }),
      undefined,
      { primaryTimeoutMs: 10000, fallbackTimeoutMs: 13000 }
    );

    const repaired = parseLooseJsonObject<Record<string, any>>(response.text ?? '');
    const newPayoffRaw = String(repaired?.payoff_text || '').trim();
    if (!newPayoffRaw) return null;

    // Sanitize trailing question mark if any crept in
    const newPayoffText = newPayoffRaw.replace(/\?+/g, '.').replace(/\.\.+/g, '.').trim();
    const newPayoffType = String(repaired?.payoff_type_used || 'Ironi / Fakta Konsekuensi Terakhir').trim();

    const updatedSections = params.sections.map((s, idx) =>
      idx === targetIdx
        ? {
            ...s,
            name: 'payoff',
            text: newPayoffText,
            visual_cue: String(repaired?.visual_cue || s.visual_cue || '').trim().slice(0, 300),
            pacing_note: String(repaired?.pacing_note || s.pacing_note || '').trim().slice(0, 200),
          }
        : s
    );

    let updatedFullScript = '';
    if (updatedSections.length > 1) {
      updatedFullScript = updatedSections.map((s) => s.text).join('\n\n').trim();
    } else if (oldPayoffSectionText && params.fullScript.includes(oldPayoffSectionText)) {
      updatedFullScript = params.fullScript.replace(oldPayoffSectionText, newPayoffText).trim();
    } else {
      const sentences = params.fullScript
        .split(/(?<=[.!?])\s+|\n+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const base = sentences.length > 2 ? sentences.slice(0, -1).join(' ') : params.fullScript;
      updatedFullScript = `${base}\n\n${newPayoffText}`.trim();
    }

    return {
      sections: updatedSections,
      fullScript: updatedFullScript,
      payoffTypeUsed: newPayoffType,
    };
  }

  async function expandScriptSectionsToDuration(params: {
    sections: Array<{
      name: string;
      text: string;
      start_pct: number;
      end_pct: number;
      visual_cue: string;
      pacing_note: string;
    }>;
    fullScript: string;
    budget: ReturnType<typeof buildDurationBudget>;
    storyReference?: string;
    topic?: string;
    noNoRulesText?: string;
  }) {
    const currentWords = countScriptWords(params.fullScript);
    const response = await generateWithModelFallback(
      ANALYSIS_MODEL_POOL,
      (model) => ({
        model,
        contents: `PERPANJANG dan PERDALAM naskah YouTube Shorts berbahasa Indonesia di bawah ini agar BENAR-BENAR memenuhi target durasi ${params.budget.targetSec} detik (${params.budget.minWords}–${params.budget.maxWords} kata, ideal ${params.budget.targetWords} kata).

Masalah Saat Ini:
- Naskah sekarang hanya ${currentWords} kata (~${Math.max(10, Math.round(currentWords / 2.55))} detik) — TERLALU PENDEK dari permintaan kreator (${params.budget.targetSec} detik / ${params.budget.targetWords} kata)!

Target Budget Kata per Beat (WAJIB DIPENUHI):
- Hook (0–10%): ~${params.budget.hookWords} kata — pertahankan atau pertajam agar tetap punchy
- Konteks (10–28%): ~${params.budget.contextWords} kata — beri latar situasi, waktu/tempat, dan taruhan cerita
- Cerita / Eskalasi Bukti (28–75%): ~${params.budget.storyWords} kata — INI BAGIAN UTAMA! Uraikan kronologi kejadian step-by-step, detail adegan konkret, angka/fakta, reaksi tokoh, dan mini open-loop di tengah agar terasa padat berisi 100% daging (BUKAN pengulangan kalimat atau basa-basi kosong!)
- Twist / Reveal (75–88%): ~${params.budget.twistWords} kata
- Payoff Non-Recap & Non-Pertanyaan (88–100%): ~${params.budget.payoffWords} kata — DILARANG KERAS menutup dengan kesimpulan/recap ("Jadi...", "Kesimpulannya...", "Intinya...", "Itulah kenapa...", "Dari kisah ini...", "Hal ini membuktikan...") MAUPUN pertanyaan penutup ("?", "Menurut kalian...?"). Payoff WAJIB kalimat pernyataan deklaratif (titik '.') berisi fakta/konsekuensi akhir atau ironi tajam!

${params.noNoRulesText ? `Aturan NO-NO Workspace:\n${params.noNoRulesText}\n` : ''}Topik: ${params.topic || 'Sesuai naskah'}
${
  params.storyReference
    ? `Referensi Cerita Asli (JANGAN menyimpang dari fakta ini):\n"""\n${params.storyReference.slice(0, 6000)}\n"""\n`
    : ''
}
Naskah Pendek Saat Ini (${currentWords} kata):
${JSON.stringify({ sections: params.sections, full_script: params.fullScript })}

Kembalikan JSON dengan "sections" lengkap (berisi hook, context, story, twist, payoff) dan "full_voiceover_script" utuh siap rekam yang total katanya berada di rentang ${params.budget.minWords}–${params.budget.maxWords} kata.`,
        config: {
          ...getFastThinkingConfig(model),
          systemInstruction:
            'Kamu adalah Senior Shorts Script Expander. Tugasmu memperkaya kedalaman cerita (adegan, kronologi, fakta, ketegangan) agar naskah tepat mencapai budget kata target durasi kreator tanpa basa-basi, TANPA penutup recap/kesimpulan ("Jadi...", "Kesimpulannya..."), dan TANPA pertanyaan penutup ("?"). Kembalikan JSON valid.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              sections: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    name: { type: Type.STRING },
                    text: { type: Type.STRING },
                    start_pct: { type: Type.NUMBER },
                    end_pct: { type: Type.NUMBER },
                    visual_cue: { type: Type.STRING },
                    pacing_note: { type: Type.STRING },
                  },
                  required: ['name', 'text', 'start_pct', 'end_pct', 'visual_cue', 'pacing_note'],
                },
              },
              full_voiceover_script: { type: Type.STRING },
            },
            required: ['sections', 'full_voiceover_script'],
          },
        },
      }),
      undefined,
      { primaryTimeoutMs: 14000, fallbackTimeoutMs: 18000 }
    );

    const expanded = parseLooseJsonObject<Record<string, any>>(response.text ?? '');
    if (!expanded) return null;
    const expandedSections = Array.isArray(expanded.sections)
      ? expanded.sections
          .filter((s: any) => s && typeof s === 'object' && typeof s.text === 'string' && s.text.trim())
          .slice(0, 10)
          .map((s: any, idx: number, arr: any[]) => {
            const rawName = String(s.name || 'other').toLowerCase().trim();
            const mappedName = VALID_SECTION_NAMES.has(rawName) ? rawName : 'other';
            const defStart = Math.round((idx / Math.max(1, arr.length)) * 100);
            const defEnd = Math.round(((idx + 1) / Math.max(1, arr.length)) * 100);
            return {
              name: mappedName,
              text: String(s.text).trim(),
              start_pct: clampPct(s.start_pct, defStart),
              end_pct: clampPct(s.end_pct, defEnd),
              visual_cue: String(s.visual_cue || '').trim().slice(0, 300),
              pacing_note: String(s.pacing_note || '').trim().slice(0, 200),
            };
          })
      : params.sections;
    const joinedFromSections = expandedSections.map((s) => s.text).join('\n\n').trim();
    const rawFull = String(expanded.full_voiceover_script || '').trim();
    const finalFull =
      countScriptWords(joinedFromSections) > countScriptWords(rawFull) + 10
        ? joinedFromSections
        : rawFull || joinedFromSections;

    if (countScriptWords(finalFull) <= currentWords) {
      return null;
    }
    return {
      sections: expandedSections,
      fullScript: finalFull,
    };
  }

  // -------------------------------------------------------------------------
  // Script Writer Grounded in All Dissected Knowledge Base
  // -------------------------------------------------------------------------
  app.post(
    '/api/gemini/write-script',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const routeStartedAt = Date.now();
      const niche =
        typeof req.body?.niche === 'string' ? req.body.niche.trim() : '';
      const topic =
        typeof req.body?.topic === 'string' ? req.body.topic.trim() : '';
      const storyInfo =
        typeof req.body?.storyInfo === 'string'
          ? req.body.storyInfo.trim().slice(0, 12000)
          : '';
      const customPrompt =
        typeof req.body?.customPrompt === 'string' ? req.body.customPrompt.trim() : '';
      const durationSec = Math.min(75, Math.max(20, Number(req.body?.durationSec) || 45));
      const budget = buildDurationBudget(durationSec);
      const style =
        typeof req.body?.style === 'string' ? req.body.style.trim() : 'Storytelling Tajam';
      const story = req.body?.story || null;
      const rawKnowledgeSummary = req.body?.knowledgeSummary || {};
      const knowledgeSummary = sanitizeKnowledgeForDuration(rawKnowledgeSummary, budget);
      const rawBibleSummary = req.body?.bibleSummary || null;
      const bibleSummary = sanitizeBibleForDuration(
        rawBibleSummary && typeof rawBibleSummary === 'object'
          ? {
              ...rawBibleSummary,
              markdown:
                typeof rawBibleSummary.markdown === 'string'
                  ? rawBibleSummary.markdown.slice(0, 2600)
                  : undefined,
            }
          : null,
        budget
      );
      const flopGuardrails = req.body?.flopGuardrails || null;
      const viralGuidelines = req.body?.viralGuidelines || null;

      const knowledgeAmount = Number(rawKnowledgeSummary?.knowledgeAmount || 0);
      if (!Number.isFinite(knowledgeAmount) || knowledgeAmount <= 0) {
        res.status(400).json({
          error:
            'Knowledge Amount masih 0. Script Writer belum bisa menulis karena belum ada hasil analisa skrip video.',
        });
        return;
      }

      if (!niche && !topic && !story && !customPrompt && !storyInfo) {
        res.status(400).json({
          error: 'Pilih cerita dari Story Finder, isi informasi cerita, atau masukkan topik/ide skrip.',
        });
        return;
      }

      try {
        const guardrailBlock = flopGuardrails
          ? `\nGuardrail Anti-FLOP & Daftar NO-NO Workspace (WAJIB HINDARI POLA INI):\n${JSON.stringify(flopGuardrails)}\n`
          : '';
        const viralGuidelinesBlock = viralGuidelines
          ? `\nKriteria Topik Viral & Guidelines Penulisan Script Workspace (ikuti pola Hook, Retensi & Payoff-nya, TETAPI skala panjang kata wajib mengikuti Target Durasi ${durationSec} detik = ${budget.minWords}–${budget.maxWords} kata):\n${JSON.stringify(viralGuidelines)}\n`
          : '';
        const storyInfoBlock = storyInfo
          ? `\nINFORMASI CERITA REFERENSI DARI KREATOR (WAJIB DIJADIKAN RUJUKAN UTAMA FAKTA, KRONOLOGI, ANGKA & TWIST — JANGAN MENYIMPANG):\n"""\n${storyInfo}\n"""\n`
          : '';

        const prompt = `Tulis naskah YouTube Shorts yang SIAP REKAM dalam Bahasa Indonesia dengan memanfaatkan SELURUH basis pengetahuan (${knowledgeAmount} hasil analisa skrip video).

ATURAN PRIORITAS DURASI MUTLAK (WAJIB DIPATUHI):
- Target Durasi Pilihan Kreator: **${durationSec} DETIK**
- Total Kata Wajib untuk full_voiceover_script: **${budget.minWords}–${budget.maxWords} KATA** (ideal tepat ~**${budget.targetWords} KATA**, dengan kecepatan baca Shorts ~2.5 kata/detik).
- JANGAN tulis naskah pendek ~75–90 kata (itu durasi 30 detik!). Jika referensi workspace/YT Bible punya rata-rata durasi lebih pendek, ABAIKAN durasi pendek itu dan pastikan penjabaran Konteks + Cerita/Eskalasi cukup dalam sehingga total kata mencapai ${budget.minWords}–${budget.maxWords} kata!
- Pembagian Budget Kata per Beat:
  * Hook (0–10%): ~${budget.hookWords} kata (kalimat pembuka tajam 0–3 detik)
  * Konteks (10–28%): ~${budget.contextWords} kata (setting lokasi, waktu, tokoh, taruhan awal)
  * Cerita / Eskalasi Bukti (28–75%): ~${budget.storyWords} kata (bangun kronologi adegan secara detail & menegangkan dengan 4–6 kalimat kaya informasi, bukan ringkasan singkat!)
  * Twist / Reveal (75–88%): ~${budget.twistWords} kata
  * Payoff Non-Recap (88–100%): ~${budget.payoffWords} kata

Target Produksi:
- Niche: ${niche || story?.niche || 'Umum'}
- Topik: ${topic || story?.topic || 'Sesuai cerita'}
- Gaya Penyampaian: ${style}
- Arahan Tambahan Kreator: ${customPrompt || '-'}
${storyInfoBlock}
Sumber Cerita Story Finder Terpilih (jika ada):
${story ? JSON.stringify(story) : 'Tidak memakai kartu Story Finder tertentu; gunakan Informasi Cerita Referensi di atas (jika diisi) dan arahan kreator.'}

SELURUH Knowledge Base Hasil Analisa (${knowledgeAmount} video terbedah):
${JSON.stringify(knowledgeSummary)}

Aturan YT Bible Aktif (jika tersedia):
${bibleSummary ? JSON.stringify(bibleSummary) : 'Belum ada dokumen YT Bible tersimpan; prioritaskan pola dari knowledgeSummary di atas.'}
${viralGuidelinesBlock}${guardrailBlock}
Instruksi Penulisan WAJIB:
1. Terapkan pola hook paling efektif (sebutkan jenis hook di "hook_type_used"), posisi reveal (${rawKnowledgeSummary?.avgRevealPositionPct ?? 72}%), transisi pemenang, open loop, dan struktur beat (hook -> context -> story -> twist -> payoff) yang terbukti berhasil dari ${knowledgeAmount} hasil analisa serta ikuti Guidelines Penulisan Script di atas.
2. LARANGAN KERAS PAYOFF KESIMPULAN / RECAP MAUPUN PERTANYAAN PENUTUP (ATURAN NO-NO MUTLAK):
   - DILARANG KERAS mengakhiri skrip dengan kalimat kesimpulan, rangkuman, atau pesan moral ("Jadi...", "Jadi intinya...", "Intinya...", "Kesimpulannya...", "Itulah kenapa...", "Itulah mengapa...", "Singkatnya...", "Nah itu dia...", "Dari kisah/cerita ini...", "Hal ini membuktikan/menunjukkan...", "Pelajaran yang bisa diambil...").
   - DILARANG KERAS mengakhiri skrip atau bagian payoff dengan PERTANYAAN (?), pertanyaan retoris, atau ajakan komentar ("Menurut kalian...?", "Kalau kamu...?", "Pernahkah kalian...?", "Bagaimana menurutmu?", "Tulis di komentar!"). Tanda tanya (?) HANYA boleh dipakai di Hook awal jika relevan, BUKAN di Payoff!
   - PAYOFF WAJIB berupa 1–2 kalimat PERNYATAAN DEKLARATIF KERAS (diakhiri titik '.') yang menghadirkan nilai baru di detik akhir: pilih antara (a) fakta/konsekuensi terakhir yang sengaja ditahan sejak awal cerita, atau (b) pembalikan perspektif / ironi faktual tajam yang membuat penonton langsung memikirkan ulang awal video (loop-back) tanpa menyimpulkan atau bertanya.
   - Sebutkan secara eksplisit teknik Payoff deklaratif yang dipakai pada field "payoff_type_used" (mis. "Fakta Konsekuensi Terakhir" atau "Ironi / Re-frame Faktual Tajam" — BUKAN Pertanyaan dan BUKAN Kesimpulan).
3. HINDARI keras semua pola eksekusi dan sudut pandang topik NO-NO yang tercantum pada Guardrail Anti-FLOP di atas (termasuk pembuka sapaan lambat, hook datar, penutup kesimpulan, penutup pertanyaan, atau sudut pandang yang sering FLOP).
4. Jika Informasi Cerita Referensi atau Sumber Cerita tersedia, seluruh nama, tanggal, angka, kronologi, dan detail WAJIB setia pada referensi tersebut (jangan mengarang fakta palsu di luar referensi).
5. Berikan full_voiceover_script berupa naskah utuh yang natural dibacakan dengan intonasi Shorts (tanpa label teknis di dalam voiceover) sepanjang ${budget.minWords}–${budget.maxWords} kata, serta rincian per segmen (sections) lengkap dengan visual_cue dan pacing_note yang teksnya cocok penuh dengan full_voiceover_script.
6. Cantumkan daftar "applied_patterns" yang secara spesifik menjelaskan pola Hook, struktur, dan Payoff apa saja dari ${knowledgeAmount} hasil analisa yang dipakai di naskah ini.`;

        const noNoRulesText = formatNoNoRulesSummary(flopGuardrails);
        let usedModel = 'gemini-4-hydrogen';
        const response = await generateWithModelFallback(
          ANALYSIS_MODEL_POOL,
          (model) => ({
            model,
            contents: prompt,
            config: {
              ...getBalancedThinkingConfig(model),
              systemInstruction: `Kamu adalah head scriptwriter YouTube Shorts berbasis data riset. Semua keputusan gaya hook, transisi, dan payoff harus merujuk langsung ke pola knowledge base hasil analisa, TETAPI panjang naskah WAJIB tepat mengikuti target durasi kreator (${durationSec} detik = ${budget.minWords}–${budget.maxWords} kata; jangan pernah meringkas naskah menjadi 30 detik jika diminta ${durationSec} detik). Kamu DILARANG KERAS membuat payoff berupa kesimpulan/recap ("Jadi...", "Kesimpulannya...", "Intinya...", "Itulah kenapa...", "Dari kisah ini...") MAUPUN pertanyaan penutup ("?", "Menurut kalian...?"). Payoff WAJIB kalimat pernyataan deklaratif (titik '.') berupa fakta/konsekuensi akhir yang ditahan atau ironi faktual tajam. Selalu kembalikan JSON valid.`,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  title_ideas: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  hook_type_used: {
                    type: Type.STRING,
                    description: 'Nama pola Hook spesifik yang dipakai di 0–3 detik pertama',
                  },
                  payoff_type_used: {
                    type: Type.STRING,
                    description:
                      'Nama pola Payoff deklaratif non-recap & non-pertanyaan yang dipakai di akhir (bukan kesimpulan dan bukan pertanyaan)',
                  },
                  knowledge_used_summary: { type: Type.STRING },
                  applied_patterns: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  estimated_duration_sec: { type: Type.INTEGER },
                  total_words: { type: Type.INTEGER },
                  sections: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        name: {
                          type: Type.STRING,
                          description: 'Salah satu dari: hook, context, story, twist, payoff, other',
                        },
                        text: { type: Type.STRING },
                        start_pct: { type: Type.NUMBER },
                        end_pct: { type: Type.NUMBER },
                        visual_cue: { type: Type.STRING },
                        pacing_note: { type: Type.STRING },
                      },
                      required: [
                        'name',
                        'text',
                        'start_pct',
                        'end_pct',
                        'visual_cue',
                        'pacing_note',
                      ],
                    },
                  },
                  full_voiceover_script: { type: Type.STRING },
                },
                required: [
                  'title_ideas',
                  'hook_type_used',
                  'payoff_type_used',
                  'knowledge_used_summary',
                  'applied_patterns',
                  'estimated_duration_sec',
                  'total_words',
                  'sections',
                  'full_voiceover_script',
                ],
              },
            },
          }),
          (m) => {
            usedModel = m;
          }
        );

        const parsed = parseLooseJsonObject<Record<string, any>>(response.text ?? '');
        if (!parsed || (!Array.isArray(parsed.sections) && !parsed.full_voiceover_script)) {
          throw new Error('Model tidak mengembalikan skrip JSON yang valid. Coba ulangi.');
        }

        const sourcesCited = Array.isArray(story?.sources) ? story.sources : [];
        let sectionsList = Array.isArray(parsed.sections)
          ? parsed.sections
              .filter((s: any) => s && typeof s === 'object' && typeof s.text === 'string' && s.text.trim())
              .slice(0, 10)
              .map((s: any, idx: number, arr: any[]) => {
                const rawName = String(s.name || 'other').toLowerCase().trim();
                const mappedName = VALID_SECTION_NAMES.has(rawName) ? rawName : 'other';
                const defStart = Math.round((idx / Math.max(1, arr.length)) * 100);
                const defEnd = Math.round(((idx + 1) / Math.max(1, arr.length)) * 100);
                return {
                  name: mappedName,
                  text: String(s.text).trim(),
                  start_pct: clampPct(s.start_pct, defStart),
                  end_pct: clampPct(s.end_pct, defEnd),
                  visual_cue: String(s.visual_cue || '').trim().slice(0, 300),
                  pacing_note: String(s.pacing_note || '').trim().slice(0, 200),
                };
              })
          : [];

        const rawFull = String(parsed.full_voiceover_script || '').trim();
        const sectionsCombined = sectionsList.map((s) => s.text).join('\n\n').trim();
        let fullVoiceover =
          countScriptWords(sectionsCombined) > countScriptWords(rawFull) + 10
            ? sectionsCombined
            : rawFull || sectionsCombined;

        // Automatic expansion pass if first pass fell short of requested target duration
        const minAcceptableWords = Math.round(durationSec * 2.15);
        if (
          countScriptWords(fullVoiceover) < minAcceptableWords &&
          Date.now() - routeStartedAt < 32000
        ) {
          try {
            const expanded = await expandScriptSectionsToDuration({
              sections: sectionsList,
              fullScript: fullVoiceover,
              budget,
              storyReference:
                storyInfo ||
                (story ? `${story.title || ''}\n${story.detailed_story || ''}` : ''),
              topic: topic || story?.topic || 'Umum',
              noNoRulesText,
            });
            if (expanded) {
              sectionsList = expanded.sections;
              fullVoiceover = expanded.fullScript;
            }
          } catch {
            // Keep first pass result if expansion fails or times out
          }
        }

        // Enforce anti-question & anti-conclusion NO-NO payoff rule deterministically
        let finalPayoffTypeUsed = String(parsed.payoff_type_used || '').trim();
        const payoffSectionText =
          sectionsList.find((s) => s.name === 'payoff')?.text ||
          sectionsList[sectionsList.length - 1]?.text ||
          '';
        const payoffCheck = detectBannedPayoffEnding(
          payoffSectionText,
          fullVoiceover,
          finalPayoffTypeUsed
        );
        if (payoffCheck.violated && Date.now() - routeStartedAt < 44000) {
          try {
            const repairedPayoff = await rewriteBannedPayoffOnly({
              sections: sectionsList,
              fullScript: fullVoiceover,
              payoffTypeUsed: finalPayoffTypeUsed,
              violationReasons: payoffCheck.reasons,
              budget,
              storyReference:
                storyInfo ||
                (story ? `${story.title || ''}\n${story.detailed_story || ''}` : ''),
              noNoRulesText,
            });
            if (repairedPayoff) {
              sectionsList = repairedPayoff.sections;
              fullVoiceover = repairedPayoff.fullScript;
              finalPayoffTypeUsed = repairedPayoff.payoffTypeUsed;
            }
          } catch {
            // Keep prior result if payoff repair times out
          }
        }

        const computedWords = countScriptWords(fullVoiceover);
        const actualEstimatedSec = Math.max(
          12,
          Math.round(computedWords / budget.wordsPerSec)
        );

        res.json({
          model: usedModel,
          knowledge_amount: knowledgeAmount,
          niche: niche || story?.niche || 'Umum',
          topic: topic || story?.topic || 'Umum',
          title_ideas: Array.isArray(parsed.title_ideas) ? parsed.title_ideas.map(String) : [],
          hook_type_used: String(parsed.hook_type_used || ''),
          payoff_type_used: finalPayoffTypeUsed || 'Fakta Konsekuensi Terakhir',
          knowledge_used_summary: String(parsed.knowledge_used_summary || ''),
          applied_patterns: Array.isArray(parsed.applied_patterns)
            ? parsed.applied_patterns.map(String)
            : [],
          estimated_duration_sec: actualEstimatedSec,
          total_words: computedWords,
          sections: sectionsList,
          full_voiceover_script: fullVoiceover,
          sources_cited: sourcesCited,
          generated_at: new Date().toISOString(),
        });
      } catch (err) {
        const { status, message } = extractGeminiError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  // -------------------------------------------------------------------------
  // Script Reviser (Audit Draft Script + Rewrite Grounded in Workspace Data)
  // -------------------------------------------------------------------------
  app.post(
    '/api/gemini/revise-script',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const routeStartedAt = Date.now();
      const draftScript =
        typeof req.body?.draftScript === 'string'
          ? req.body.draftScript.trim().slice(0, 15000)
          : '';
      const workingTitle =
        typeof req.body?.workingTitle === 'string'
          ? req.body.workingTitle.trim().slice(0, 200)
          : '';
      const niche =
        typeof req.body?.niche === 'string'
          ? req.body.niche.trim().slice(0, 120)
          : 'Umum';
      const topic =
        typeof req.body?.topic === 'string'
          ? req.body.topic.trim().slice(0, 160)
          : '';
      const storyInfo =
        typeof req.body?.storyInfo === 'string'
          ? req.body.storyInfo.trim().slice(0, 12000)
          : '';
      const targetDurationSec = Math.min(
        75,
        Math.max(20, Number(req.body?.targetDurationSec) || 45)
      );
      const budget = buildDurationBudget(targetDurationSec);
      const revisionGoal =
        typeof req.body?.revisionGoal === 'string'
          ? req.body.revisionGoal.trim().slice(0, 1200)
          : '';
      const rawKnowledgeSummary =
        req.body?.knowledgeSummary && typeof req.body.knowledgeSummary === 'object'
          ? req.body.knowledgeSummary
          : {};
      const knowledgeSummary = sanitizeKnowledgeForDuration(rawKnowledgeSummary, budget);
      const rawBibleSummary = req.body?.bibleSummary || null;
      const bibleSummary = sanitizeBibleForDuration(
        rawBibleSummary && typeof rawBibleSummary === 'object'
          ? {
              ...rawBibleSummary,
              markdown:
                typeof rawBibleSummary.markdown === 'string'
                  ? rawBibleSummary.markdown.slice(0, 2600)
                  : undefined,
            }
          : null,
        budget
      );
      const flopGuardrails = req.body?.flopGuardrails || null;
      const viralGuidelines = req.body?.viralGuidelines || null;

      if (!draftScript) {
        res.status(400).json({
          error: 'Draft skrip wajib diisi atau ditempel sebelum melakukan revisi.',
        });
        return;
      }

      const originalWords = countScriptWords(draftScript);
      const knowledgeAmount = Number((rawKnowledgeSummary as Record<string, any>)?.knowledgeAmount || 0);

      try {
        const guardrailBlock = flopGuardrails
          ? `\nGuardrail Anti-FLOP & Daftar NO-NO Workspace (CEK & HILANGKAN POLA INI DARI DRAFT):\n${JSON.stringify(flopGuardrails)}\n`
          : '';
        const viralGuidelinesBlock = viralGuidelines
          ? `\nKriteria Topik Viral & Guidelines Penulisan Script Workspace (ikuti pola Hook, Retensi & Payoff-nya, TETAPI skala panjang kata wajib mengikuti Target Durasi ${targetDurationSec} detik = ${budget.minWords}–${budget.maxWords} kata):\n${JSON.stringify(viralGuidelines)}\n`
          : '';
        const storyInfoBlock = storyInfo
          ? `\nINFORMASI CERITA REFERENSI ASLI DARI KREATOR (GUNAKAN SEBAGAI SUMBER KEBENARAN FAKTA, KRONOLOGI, DETAIL & TWIST SAAT MEREVISI):\n"""\n${storyInfo}\n"""\n`
          : '';

        const prompt = `Audit dan REVISI TOTAL draft skrip YouTube Shorts di bawah ini dalam Bahasa Indonesia agar punya stopping power 0–3 detik yang tajam, bebas pola FLOP, memiliki Payoff deklaratif yang kuat (TANPA kesimpulan/recap "Jadi..." DAN TANPA pertanyaan penutup "?"), dan selaras dengan data performa workspace.

ATURAN PRIORITAS DURASI REVISI MUTLAK (WAJIB DIPATUHI):
- Target Durasi Pilihan Kreator: **${targetDurationSec} DETIK**
- Total Kata Wajib untuk revised_full_script: **${budget.minWords}–${budget.maxWords} KATA** (ideal tepat ~**${budget.targetWords} KATA**).
- Jika draft awal (${originalWords} kata) lebih pendek dari target (${budget.minWords}–${budget.maxWords} kata), perdalam Konteks & Cerita menggunakan detail nyata dari draft atau Informasi Cerita Referensi agar panjangnya mencapai ${budget.minWords}–${budget.maxWords} kata tanpa basa-basi. Jika draft awal lebih panjang, padatkan dengan tajam ke rentang tersebut.
- Budget Kata per Beat:
  * Hook: ~${budget.hookWords} kata
  * Konteks: ~${budget.contextWords} kata
  * Cerita / Eskalasi Bukti: ~${budget.storyWords} kata
  * Twist / Reveal: ~${budget.twistWords} kata
  * Payoff Non-Recap & Non-Pertanyaan: ~${budget.payoffWords} kata

Info Draft dari Kreator:
- Judul Rencana (jika ada): ${workingTitle || '(Belum ditentukan — buatkan 3 opsi judul lebih kuat)'}
- Niche: ${niche || 'Umum'}
- Topik: ${topic || '(Deteksi dari isi draft)'}
- Jumlah Kata Draft Saat Ini: ${originalWords} kata
- Fokus / Instruksi Revisi Kreator: ${revisionGoal || 'Perbaiki hook 0–3 detik, buang kalimat basa-basi, tambah open loop & ketegangan, tajamkan posisi reveal, dan pastikan payoff menutup cerita dengan pernyataan fakta/ironi tajam tanpa kesimpulan recap maupun pertanyaan penutup.'}
${storyInfoBlock}
DRAFT SKRIP ASLI KREATOR:
"""
${draftScript}
"""

${
  knowledgeAmount > 0
    ? `Knowledge Base Hasil Analisa Workspace (${knowledgeAmount} video terbedah):\n${JSON.stringify(knowledgeSummary)}`
    : 'Catatan Knowledge Base: Belum ada video terbedah di workspace (0 analisa) — gunakan standar retensi tinggi YouTube Shorts & aturan penulisan viral yang ketat.'
}

${bibleSummary ? `Aturan YT Bible Aktif:\n${JSON.stringify(bibleSummary)}` : ''}
${viralGuidelinesBlock}${guardrailBlock}
Instruksi Output WAJIB:
1. "readiness_before": evaluasi kondisi DRAFT ASLI sebelum direvisi — pilih TEPAT satu dari "Siap Viral", "Butuh Revisi Ringan", atau "Wajib Revisi Mayor".
2. "hook_type_used": nama pola Hook yang diterapkan di 0–3 detik hasil revisi.
3. "payoff_type_used": nama pola Payoff deklaratif non-recap & non-pertanyaan yang diterapkan di akhir hasil revisi (mis. "Fakta Konsekuensi Terakhir" atau "Ironi / Re-frame Faktual Tajam").
4. "diagnosis_summary": 2-3 kalimat diagnosis jujur & tajam soal letak kelemahan terbesar draft asli (termasuk Hook & Payoff-nya) dan arah perbaikannya.
5. "issues_found": 3-6 temuan masalah spesifik pada draft asli ("severity": "kritis" | "tinggi" | "sedang", "area", "problem", "data_benchmark", "fix_applied"). WAJIB cek apakah penutup draft asli memakai recap/kesimpulan ("Jadi...", "Kesimpulannya...", "Intinya...", "Itulah kenapa...", "Dari kisah ini...") ATAUPUN pertanyaan penutup ("?", "Menurut kalian...?") — jika ada salah satunya, wajib tandai sebagai masalah kritis/tinggi di "issues_found"!
6. "changes_made": 3-5 perbandingan nyata sebelum vs sesudah ("part", "before_excerpt", "after_excerpt", "reason").
7. "hook_alternatives": 3 opsi kalimat Hook 0-3 detik alternatif dengan sudut pandang berbeda ("angle_name", "hook_line", "why_better").
8. "revised_title_ideas": 3 rekomendasi judul Shorts yang selaras dengan naskah hasil revisi.
9. "revised_sections": rincian beat-by-beat naskah hasil revisi ("name": salah satu dari hook/context/story/twist/payoff/other, "text", "start_pct", "end_pct", "visual_cue", "pacing_note").
10. "revised_full_script": naskah voiceover LENGKAP hasil revisi siap baca/rekam tanpa label teknis sepanjang ${budget.minWords}–${budget.maxWords} kata. ATURAN NO-NO MUTLAK PAYOFF: DILARANG KERAS menutup dengan kesimpulan/recap/moral ("Jadi...", "Jadi intinya...", "Intinya...", "Kesimpulannya...", "Itulah kenapa...", "Dari kisah/cerita ini...", "Hal ini membuktikan...") MAUPUN pertanyaan penutup/CTA komentar ("?", "Menurut kalian...?", "Kalau kamu...?", "Pernahkah...?", "Tulis di komentar!"). Tutup dengan 1–2 kalimat PERNYATAAN DEKLARATIF KERAS (titik '.') berisi fakta/konsekuensi akhir yang ditahan atau ironi faktual yang memicu loop-back. Jika Informasi Cerita Referensi diisi, pastikan fakta dan detail tambahan akurat merujuk ke informasi tersebut tanpa mengarang klaim palsu.
11. "applied_guidelines": daftar pola workspace / guardrail anti-flop yang diterapkan dalam revisi ini.`;

        const noNoRulesText = formatNoNoRulesSummary(flopGuardrails);
        let usedModel = 'gemini-4-hydrogen';
        const response = await generateWithModelFallback(
          ANALYSIS_MODEL_POOL,
          (model) => ({
            model,
            contents: prompt,
            config: {
              ...getBalancedThinkingConfig(model),
              systemInstruction: `Kamu adalah Head Script Doctor & Retention Editor YouTube Shorts. Tugasmu membedah kelemahan naskah mentah kreator (terutama Hook 0-3 detik dan Payoff yang datar/recap/pertanyaan) lalu menulis ulang skrip hasil revisi yang jauh lebih kuat tanpa mengubah fakta inti atau mengarang klaim palsu. Panjang naskah hasil revisi WAJIB tepat mengikuti target durasi kreator (${targetDurationSec} detik = ${budget.minWords}–${budget.maxWords} kata). DILARANG KERAS menutup skrip dengan kesimpulan/recap ("Jadi...", "Kesimpulannya...", "Intinya...", "Dari kisah ini...") MAUPUN pertanyaan penutup ("?", "Menurut kalian...?"); payoff WAJIB berupa kalimat pernyataan deklaratif (titik '.') yang memberi fakta/konsekuensi akhir atau ironi faktual tajam. Selalu kembalikan JSON valid sesuai skema.`,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  readiness_before: {
                    type: Type.STRING,
                    description: 'Salah satu dari: Siap Viral, Butuh Revisi Ringan, Wajib Revisi Mayor',
                  },
                  hook_type_used: {
                    type: Type.STRING,
                    description: 'Jenis pola Hook yang dipakai di versi revisi',
                  },
                  payoff_type_used: {
                    type: Type.STRING,
                    description:
                      'Jenis pola Payoff deklaratif non-recap & non-pertanyaan yang dipakai di versi revisi',
                  },
                  diagnosis_summary: { type: Type.STRING },
                  applied_guidelines: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  issues_found: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        severity: {
                          type: Type.STRING,
                          description: 'Salah satu dari: kritis, tinggi, sedang',
                        },
                        area: { type: Type.STRING },
                        problem: { type: Type.STRING },
                        data_benchmark: { type: Type.STRING },
                        fix_applied: { type: Type.STRING },
                      },
                      required: ['severity', 'area', 'problem', 'data_benchmark', 'fix_applied'],
                    },
                  },
                  changes_made: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        part: { type: Type.STRING },
                        before_excerpt: { type: Type.STRING },
                        after_excerpt: { type: Type.STRING },
                        reason: { type: Type.STRING },
                      },
                      required: ['part', 'before_excerpt', 'after_excerpt', 'reason'],
                    },
                  },
                  hook_alternatives: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        angle_name: { type: Type.STRING },
                        hook_line: { type: Type.STRING },
                        why_better: { type: Type.STRING },
                      },
                      required: ['angle_name', 'hook_line', 'why_better'],
                    },
                  },
                  revised_title_ideas: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  estimated_duration_sec: { type: Type.INTEGER },
                  revised_sections: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        name: {
                          type: Type.STRING,
                          description: 'Salah satu dari: hook, context, story, twist, payoff, other',
                        },
                        text: { type: Type.STRING },
                        start_pct: { type: Type.NUMBER },
                        end_pct: { type: Type.NUMBER },
                        visual_cue: { type: Type.STRING },
                        pacing_note: { type: Type.STRING },
                      },
                      required: ['name', 'text', 'start_pct', 'end_pct', 'visual_cue', 'pacing_note'],
                    },
                  },
                  revised_full_script: { type: Type.STRING },
                },
                required: [
                  'readiness_before',
                  'hook_type_used',
                  'payoff_type_used',
                  'diagnosis_summary',
                  'applied_guidelines',
                  'issues_found',
                  'changes_made',
                  'hook_alternatives',
                  'revised_title_ideas',
                  'estimated_duration_sec',
                  'revised_sections',
                  'revised_full_script',
                ],
              },
            },
          }),
          (m) => {
            usedModel = m;
          }
        );

        const parsed = parseLooseJsonObject<Record<string, any>>(response.text ?? '');
        if (!parsed || typeof parsed.revised_full_script !== 'string') {
          throw new Error('Model tidak mengembalikan hasil revisi skrip yang valid. Coba ulangi.');
        }

        const normalizeReadiness = (
          val: unknown
        ): 'Siap Viral' | 'Butuh Revisi Ringan' | 'Wajib Revisi Mayor' => {
          const s = String(val || '').toLowerCase();
          if (s.includes('siap viral')) return 'Siap Viral';
          if (s.includes('ringan')) return 'Butuh Revisi Ringan';
          return 'Wajib Revisi Mayor';
        };

        const normalizeSeverity = (val: unknown): 'kritis' | 'tinggi' | 'sedang' => {
          const s = String(val || '').toLowerCase();
          if (s.includes('kritis')) return 'kritis';
          if (s.includes('tinggi')) return 'tinggi';
          return 'sedang';
        };

        let revisedSections = Array.isArray(parsed.revised_sections)
          ? parsed.revised_sections
              .filter((s: any) => s && typeof s === 'object' && typeof s.text === 'string' && s.text.trim())
              .slice(0, 10)
              .map((s: any, idx: number, arr: any[]) => {
                const rawName = String(s.name || 'other').toLowerCase().trim();
                const mappedName = VALID_SECTION_NAMES.has(rawName) ? rawName : 'other';
                const defStart = Math.round((idx / Math.max(1, arr.length)) * 100);
                const defEnd = Math.round(((idx + 1) / Math.max(1, arr.length)) * 100);
                return {
                  name: mappedName,
                  text: String(s.text).trim(),
                  start_pct: clampPct(s.start_pct, defStart),
                  end_pct: clampPct(s.end_pct, defEnd),
                  visual_cue: String(s.visual_cue || '').trim().slice(0, 300),
                  pacing_note: String(s.pacing_note || '').trim().slice(0, 200),
                };
              })
          : [];

        const rawRevisedFull = String(parsed.revised_full_script || '').trim();
        const sectionsCombined = revisedSections.map((s) => s.text).join('\n\n').trim();
        let revisedFull =
          countScriptWords(sectionsCombined) > countScriptWords(rawRevisedFull) + 10
            ? sectionsCombined
            : rawRevisedFull || sectionsCombined;

        // Automatic expansion pass if revised script fell short of requested target duration
        const minAcceptableWords = Math.round(targetDurationSec * 2.15);
        if (
          countScriptWords(revisedFull) < minAcceptableWords &&
          Date.now() - routeStartedAt < 32000
        ) {
          try {
            const expanded = await expandScriptSectionsToDuration({
              sections: revisedSections,
              fullScript: revisedFull,
              budget,
              storyReference: storyInfo || draftScript,
              topic: topic || 'Umum',
              noNoRulesText,
            });
            if (expanded) {
              revisedSections = expanded.sections;
              revisedFull = expanded.fullScript;
            }
          } catch {
            // Keep first pass result if expansion fails or times out
          }
        }

        // Enforce anti-question & anti-conclusion NO-NO payoff rule deterministically
        let finalRevisedPayoffType = String(parsed.payoff_type_used || '').trim();
        const revPayoffSectionText =
          revisedSections.find((s) => s.name === 'payoff')?.text ||
          revisedSections[revisedSections.length - 1]?.text ||
          '';
        const revPayoffCheck = detectBannedPayoffEnding(
          revPayoffSectionText,
          revisedFull,
          finalRevisedPayoffType
        );
        if (revPayoffCheck.violated && Date.now() - routeStartedAt < 44000) {
          try {
            const repairedPayoff = await rewriteBannedPayoffOnly({
              sections: revisedSections,
              fullScript: revisedFull,
              payoffTypeUsed: finalRevisedPayoffType,
              violationReasons: revPayoffCheck.reasons,
              budget,
              storyReference: storyInfo || draftScript,
              noNoRulesText,
            });
            if (repairedPayoff) {
              revisedSections = repairedPayoff.sections;
              revisedFull = repairedPayoff.fullScript;
              finalRevisedPayoffType = repairedPayoff.payoffTypeUsed;
            }
          } catch {
            // Keep prior result if payoff repair times out
          }
        }

        const revisedWords = countScriptWords(revisedFull);
        const actualEstimatedSec = Math.max(
          12,
          Math.round(revisedWords / budget.wordsPerSec)
        );

        res.json({
          model: usedModel,
          knowledge_amount: Number.isFinite(knowledgeAmount) ? knowledgeAmount : 0,
          niche: niche || 'Umum',
          topic: topic || 'Umum',
          readiness_before: normalizeReadiness(parsed.readiness_before),
          hook_type_used: String(parsed.hook_type_used || '').trim(),
          payoff_type_used: finalRevisedPayoffType || 'Fakta Konsekuensi Terakhir',
          diagnosis_summary: String(parsed.diagnosis_summary || '').trim(),
          applied_guidelines: Array.isArray(parsed.applied_guidelines)
            ? parsed.applied_guidelines.map((x: unknown) => String(x || '').trim()).filter(Boolean).slice(0, 10)
            : [],
          issues_found: Array.isArray(parsed.issues_found)
            ? parsed.issues_found
                .filter((i: any) => i && typeof i === 'object' && i.problem)
                .slice(0, 8)
                .map((i: any) => ({
                  severity: normalizeSeverity(i.severity),
                  area: String(i.area || 'Skrip').trim().slice(0, 100),
                  problem: String(i.problem || '').trim().slice(0, 450),
                  data_benchmark: String(i.data_benchmark || '').trim().slice(0, 350),
                  fix_applied: String(i.fix_applied || '').trim().slice(0, 450),
                }))
            : [],
          changes_made: Array.isArray(parsed.changes_made)
            ? parsed.changes_made
                .filter((c: any) => c && typeof c === 'object' && (c.before_excerpt || c.after_excerpt))
                .slice(0, 8)
                .map((c: any) => ({
                  part: String(c.part || 'Bagian Skrip').trim().slice(0, 100),
                  before_excerpt: String(c.before_excerpt || '').trim().slice(0, 500),
                  after_excerpt: String(c.after_excerpt || '').trim().slice(0, 500),
                  reason: String(c.reason || '').trim().slice(0, 350),
                }))
            : [],
          hook_alternatives: Array.isArray(parsed.hook_alternatives)
            ? parsed.hook_alternatives
                .filter((h: any) => h && typeof h === 'object' && h.hook_line)
                .slice(0, 5)
                .map((h: any) => ({
                  angle_name: String(h.angle_name || 'Alternatif Hook').trim().slice(0, 120),
                  hook_line: String(h.hook_line || '').trim().slice(0, 400),
                  why_better: String(h.why_better || '').trim().slice(0, 350),
                }))
            : [],
          revised_title_ideas: Array.isArray(parsed.revised_title_ideas)
            ? parsed.revised_title_ideas.map((t: unknown) => String(t || '').trim()).filter(Boolean).slice(0, 5)
            : [],
          revised_sections: revisedSections,
          revised_full_script: revisedFull,
          estimated_duration_sec: actualEstimatedSec,
          original_words: originalWords,
          revised_words: revisedWords,
          generated_at: new Date().toISOString(),
        });
      } catch (err) {
        const { status, message } = extractGeminiError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  // -------------------------------------------------------------------------
  // Upload Video (Chunked to bypass proxy 32MB limit + Gemini Files API)
  // -------------------------------------------------------------------------
  const ALLOWED_VIDEO_MIMES = new Set([
    'video/mp4',
    'video/quicktime',
    'video/webm',
    'video/x-matroska',
    'video/avi',
    'video/x-msvideo',
    'video/mpeg',
    'video/3gpp',
  ]);
  const MAX_VIDEO_UPLOAD_BYTES = 150 * 1024 * 1024;
  const VIDEO_CHUNK_BYTES = 8 * 1024 * 1024;
  const VIDEO_UPLOAD_DIR = path.resolve(os.tmpdir(), 'ytbible_video_uploads');
  fs.mkdirSync(VIDEO_UPLOAD_DIR, { recursive: true });

  interface VideoUploadSession {
    id: string;
    uid: string;
    tempPath: string;
    mimeType: string;
    displayName: string;
    expectedBytes: number;
    receivedBytes: number;
    totalChunks: number;
    receivedChunks: number;
    createdAt: number;
  }

  const videoUploadSessions = new Map<string, VideoUploadSession>();

  const cleanupStaleUploadSessions = async () => {
    const cutoff = Date.now() - 25 * 60 * 1000;
    for (const [id, sess] of videoUploadSessions.entries()) {
      if (sess.createdAt < cutoff) {
        videoUploadSessions.delete(id);
        await fs.promises.unlink(sess.tempPath).catch(() => {});
      }
    }
  };

  function resolveSafeVideoMime(rawMime: string, fileName = ''): string {
    const cleaned = rawMime.split(';')[0].trim().toLowerCase();
    if (ALLOWED_VIDEO_MIMES.has(cleaned)) return cleaned;
    const ext = fileName.toLowerCase();
    if (ext.endsWith('.mov')) return 'video/quicktime';
    if (ext.endsWith('.webm')) return 'video/webm';
    if (ext.endsWith('.mkv')) return 'video/x-matroska';
    if (ext.endsWith('.avi')) return 'video/x-msvideo';
    if (ext.endsWith('.3gp')) return 'video/3gpp';
    if (cleaned === 'application/octet-stream' || ext.endsWith('.mp4') || ext.endsWith('.m4v')) {
      return 'video/mp4';
    }
    return '';
  }

  async function uploadToGeminiAndWaitActive(
    fileArg: string | Blob,
    mimeType: string,
    displayName: string,
    sizeBytes: number,
    maxWaitMs = 15000
  ) {
    const ai = getAiClient();
    const uploaded = await ai.files.upload({
      file: fileArg,
      config: {
        mimeType,
        displayName,
      },
    });

    if (!uploaded.name) {
      throw new Error('Gemini Files API tidak mengembalikan nama file.');
    }

    let currentFile = uploaded;
    const startedAt = Date.now();
    while (
      currentFile.state === 'PROCESSING' ||
      currentFile.state === 'STATE_UNSPECIFIED'
    ) {
      if (Date.now() - startedAt > maxWaitMs) {
        return {
          status: 'PROCESSING' as const,
          fileUri: currentFile.uri || '',
          geminiFileName: currentFile.name || uploaded.name,
          mimeType: currentFile.mimeType || mimeType,
          displayName,
          sizeBytes,
        };
      }
      await sleepMs(1800);
      currentFile = await ai.files.get({ name: uploaded.name });
    }

    if (currentFile.state === 'FAILED' || !currentFile.uri) {
      throw new Error(
        currentFile.error?.message ||
          'Gemini gagal memproses file video ini. Pastikan file tidak korup.'
      );
    }

    return {
      status: 'ACTIVE' as const,
      fileUri: currentFile.uri,
      geminiFileName: currentFile.name || uploaded.name,
      mimeType: currentFile.mimeType || mimeType,
      displayName,
      sizeBytes,
    };
  }

  app.post(
    '/api/gemini/upload-video/init',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      await cleanupStaleUploadSessions();

      const fileName =
        typeof req.body?.fileName === 'string'
          ? req.body.fileName.trim()
          : 'uploaded_short.mp4';
      const rawMime =
        typeof req.body?.mimeType === 'string' ? req.body.mimeType : '';
      const mimeType = resolveSafeVideoMime(rawMime, fileName);
      const fileSizeBytes = Number(req.body?.fileSizeBytes) || 0;
      const totalChunks = Math.trunc(Number(req.body?.totalChunks) || 0);

      if (!mimeType) {
        res.status(400).json({
          error:
            'Format video tidak didukung. Gunakan MP4, MOV, WebM, MKV, AVI, atau 3GP.',
        });
        return;
      }

      if (fileSizeBytes <= 0 || fileSizeBytes > MAX_VIDEO_UPLOAD_BYTES) {
        res.status(413).json({
          error: 'Ukuran video harus di antara 1 byte dan 150 MB.',
        });
        return;
      }

      if (totalChunks < 1 || totalChunks > 60) {
        res.status(400).json({ error: 'Jumlah chunk upload tidak valid.' });
        return;
      }

      const displayName =
        fileName.replace(/[^\w.\- ()]/g, '_').slice(0, 120) || 'uploaded_short.mp4';
      const uploadId = crypto.randomUUID();
      const tempPath = path.resolve(VIDEO_UPLOAD_DIR, `${uploadId}.bin`);
      if (!tempPath.startsWith(VIDEO_UPLOAD_DIR + path.sep)) {
        res.status(400).json({ error: 'Path upload tidak valid.' });
        return;
      }

      try {
        await fs.promises.writeFile(tempPath, Buffer.alloc(0));
        videoUploadSessions.set(uploadId, {
          id: uploadId,
          uid: req.user!.uid,
          tempPath,
          mimeType,
          displayName,
          expectedBytes: fileSizeBytes,
          receivedBytes: 0,
          totalChunks,
          receivedChunks: 0,
          createdAt: Date.now(),
        });
        res.json({
          uploadId,
          chunkSizeBytes: VIDEO_CHUNK_BYTES,
        });
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'Gagal menyiapkan sesi unggah video.',
        });
      }
    }
  );

  app.post(
    '/api/gemini/upload-video/chunk',
    requireAuth,
    express.raw({
      type: ['application/octet-stream', 'video/*'],
      limit: '16mb',
    }),
    async (req: AuthenticatedRequest, res) => {
      const uploadId = String(req.headers['x-upload-id'] || '').trim();
      const chunkIndex = Math.trunc(Number(req.headers['x-chunk-index']));

      const session = videoUploadSessions.get(uploadId);
      if (!session || session.uid !== req.user!.uid) {
        res.status(404).json({
          error: 'Sesi unggah video tidak ditemukan atau sudah kedaluwarsa.',
        });
        return;
      }

      if (
        !Number.isInteger(chunkIndex) ||
        chunkIndex < 0 ||
        chunkIndex >= session.totalChunks
      ) {
        res.status(400).json({ error: 'Indeks chunk video tidak valid.' });
        return;
      }

      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: 'Chunk video kosong.' });
        return;
      }

      // Idempotent retry handling if client retries the already-written chunk
      if (chunkIndex < session.receivedChunks) {
        res.json({
          ok: true,
          skipped: true,
          receivedChunks: session.receivedChunks,
          receivedBytes: session.receivedBytes,
        });
        return;
      }

      if (chunkIndex !== session.receivedChunks) {
        res.status(409).json({
          error: `Urutan chunk tidak sesuai (diharapkan ${session.receivedChunks}, diterima ${chunkIndex}).`,
        });
        return;
      }

      if (session.receivedBytes + req.body.length > MAX_VIDEO_UPLOAD_BYTES) {
        videoUploadSessions.delete(uploadId);
        await fs.promises.unlink(session.tempPath).catch(() => {});
        res.status(413).json({
          error: 'Total ukuran video melebihi batas maksimal 150 MB.',
        });
        return;
      }

      try {
        await fs.promises.appendFile(session.tempPath, req.body);
        session.receivedChunks += 1;
        session.receivedBytes += req.body.length;
        res.json({
          ok: true,
          receivedChunks: session.receivedChunks,
          receivedBytes: session.receivedBytes,
        });
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error
              ? err.message
              : 'Gagal menyimpan potongan file video di server.',
        });
      }
    }
  );

  app.post(
    '/api/gemini/upload-video/complete',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const uploadId =
        typeof req.body?.uploadId === 'string' ? req.body.uploadId.trim() : '';
      const session = videoUploadSessions.get(uploadId);
      if (!session || session.uid !== req.user!.uid) {
        res.status(404).json({
          error: 'Sesi unggah video tidak ditemukan atau sudah selesai.',
        });
        return;
      }

      if (session.receivedChunks !== session.totalChunks || session.receivedBytes <= 0) {
        res.status(400).json({
          error: `Unggahan video belum lengkap (${session.receivedChunks}/${session.totalChunks} bagian diterima).`,
        });
        return;
      }

      videoUploadSessions.delete(uploadId);
      try {
        const result = await uploadToGeminiAndWaitActive(
          session.tempPath,
          session.mimeType,
          session.displayName,
          session.receivedBytes,
          15000
        );
        res.json(result);
      } catch (err) {
        const { status, message } = extractGeminiError(err);
        res.status(status).json({ error: message });
      } finally {
        await fs.promises.unlink(session.tempPath).catch(() => {});
      }
    }
  );

  app.post(
    '/api/gemini/upload-video/status',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const geminiFileName =
        typeof req.body?.geminiFileName === 'string'
          ? req.body.geminiFileName.trim()
          : '';
      const mimeType =
        typeof req.body?.mimeType === 'string' && req.body.mimeType.trim()
          ? req.body.mimeType.trim()
          : 'video/mp4';

      if (!/^files\/[a-zA-Z0-9._-]+$/.test(geminiFileName)) {
        res.status(400).json({ error: 'Identifier file Gemini tidak valid.' });
        return;
      }

      try {
        const ai = getAiClient();
        const currentFile = await ai.files.get({ name: geminiFileName });
        if (currentFile.state === 'FAILED') {
          res.status(400).json({
            error:
              currentFile.error?.message ||
              'Gemini gagal memproses file video ini. Pastikan file tidak korup.',
          });
          return;
        }
        if (
          currentFile.state === 'PROCESSING' ||
          currentFile.state === 'STATE_UNSPECIFIED'
        ) {
          res.json({
            status: 'PROCESSING',
            geminiFileName: currentFile.name || geminiFileName,
            mimeType: currentFile.mimeType || mimeType,
            fileUri: currentFile.uri || '',
          });
          return;
        }
        if (!currentFile.uri) {
          res.status(500).json({
            error: 'Gemini Files API selesai memproses tetapi URI video kosong.',
          });
          return;
        }
        res.json({
          status: 'ACTIVE',
          geminiFileName: currentFile.name || geminiFileName,
          mimeType: currentFile.mimeType || mimeType,
          fileUri: currentFile.uri,
        });
      } catch (err) {
        const { status, message } = extractGeminiError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  // Direct single-shot endpoint kept for small <= 24 MB files
  app.post(
    '/api/gemini/upload-video',
    requireAuth,
    express.raw({
      type: ['video/*', 'application/octet-stream'],
      limit: '24mb',
    }),
    async (req: AuthenticatedRequest, res) => {
      const rawMime = String(
        req.headers['x-video-mime'] || req.headers['content-type'] || ''
      );
      const rawNameHeader = String(req.headers['x-video-filename'] || 'video.mp4');
      let decodedName = rawNameHeader;
      try {
        decodedName = decodeURIComponent(rawNameHeader);
      } catch {
        // Use raw header if not URI-encoded
      }
      const mimeType = resolveSafeVideoMime(rawMime, decodedName);

      if (!mimeType) {
        res.status(400).json({
          error:
            'Format video tidak didukung. Gunakan MP4, MOV, WebM, MKV, AVI, atau 3GP.',
        });
        return;
      }

      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: 'File video kosong atau gagal terbaca.' });
        return;
      }

      const displayName =
        decodedName.replace(/[^\w.\- ()]/g, '_').slice(0, 120) || 'uploaded_short.mp4';

      try {
        const videoBlob = new Blob([new Uint8Array(req.body)], { type: mimeType });
        const result = await uploadToGeminiAndWaitActive(
          videoBlob,
          mimeType,
          displayName,
          req.body.length
        );
        res.json(result);
      } catch (err) {
        const { status, message } = extractGeminiError(err);
        res.status(status).json({ error: message });
      }
    }
  );

  app.post(
    '/api/gemini/analyze-uploaded-video',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      const fileUri =
        typeof req.body?.fileUri === 'string' ? req.body.fileUri.trim() : '';
      const geminiFileName =
        typeof req.body?.geminiFileName === 'string'
          ? req.body.geminiFileName.trim()
          : '';
      const rawMime =
        typeof req.body?.mimeType === 'string'
          ? req.body.mimeType.trim().toLowerCase()
          : 'video/mp4';
      const mimeType = ALLOWED_VIDEO_MIMES.has(rawMime) ? rawMime : 'video/mp4';

      if (
        !fileUri ||
        !/^https:\/\/[a-z0-9.-]*googleapis\.com\//i.test(fileUri)
      ) {
        res.status(400).json({
          error: 'Referensi file video Gemini tidak valid. Silakan unggah ulang video.',
        });
        return;
      }

      const originalFileName =
        typeof req.body?.originalFileName === 'string'
          ? req.body.originalFileName.trim().slice(0, 140)
          : 'video_upload.mp4';
      const fileSizeBytes = Math.max(0, Number(req.body?.fileSizeBytes) || 0);
      const durationSec = Math.max(0, Number(req.body?.durationSec) || 0);
      const videoWidth = Math.max(0, Number(req.body?.videoWidth) || 0);
      const videoHeight = Math.max(0, Number(req.body?.videoHeight) || 0);
      const workingTitle =
        typeof req.body?.workingTitle === 'string'
          ? req.body.workingTitle.trim().slice(0, 180)
          : '';
      const creatorNote =
        typeof req.body?.creatorNote === 'string'
          ? req.body.creatorNote.trim().slice(0, 600)
          : '';
      const scopeLabel =
        typeof req.body?.scopeLabel === 'string'
          ? req.body.scopeLabel.trim().slice(0, 120)
          : 'Semua Channel Workspace';

      const localBenchmarks =
        req.body?.localBenchmarks && typeof req.body.localBenchmarks === 'object'
          ? req.body.localBenchmarks
          : {};
      const knowledgeSummary =
        req.body?.knowledgeSummary && typeof req.body.knowledgeSummary === 'object'
          ? req.body.knowledgeSummary
          : {};
      const viralGuidelines = req.body?.viralGuidelines || null;
      const flopGuardrails = req.body?.flopGuardrails || null;
      const winnerSamples = Array.isArray(req.body?.winnerSamples)
        ? req.body.winnerSamples.slice(0, 15)
        : [];
      const flopSamples = Array.isArray(req.body?.flopSamples)
        ? req.body.flopSamples.slice(0, 10)
        : [];

      const workspaceVideosReferenced = Number(
        (localBenchmarks as Record<string, any>)?.totalCount ||
          winnerSamples.length + flopSamples.length ||
          0
      );
      const workspaceDissectedReferenced = Number(
        (knowledgeSummary as Record<string, any>)?.knowledgeAmount ||
          (localBenchmarks as Record<string, any>)?.dissectedCount ||
          0
      );

      try {
        const prompt = `Tonton, dengarkan audio/voiceover, amati visual, subtitle/teks di layar, pacing cut, hook 0-3 detik, posisi reveal, dan payoff dari video YouTube Shorts yang baru diunggah kreator ini.
Kemudian BEDAH secara mendalam dan berikan ANALISIS REVISI SPESIFIK AGAR VIRAL dengan membandingkan video ini secara langsung terhadap DATA WORKSPACE KREATOR SAAT INI.

Metadata Video yang Diunggah:
- Nama File: ${originalFileName}
- Durasi Aktual: ${durationSec > 0 ? `${Math.round(durationSec)} detik` : 'Deteksi langsung dari video'}
- Resolusi Video: ${videoWidth > 0 && videoHeight > 0 ? `${videoWidth}x${videoHeight}` : 'Deteksi dari frame video'}
- Rencana Judul Kreator: ${workingTitle || '(Belum ditentukan — bantu rekomendasikan 3 judul kuat)'}
- Catatan / Fokus dari Kreator: ${creatorNote || '(Tidak ada catatan khusus — audit menyeluruh dari detik 0 sampai akhir)'}

Cakupan Data Pembanding Workspace: ${scopeLabel}
Benchmark Statistik Workspace:
${JSON.stringify(localBenchmarks)}

Ringkasan Knowledge Hasil Bedah Workspace (${workspaceDissectedReferenced} video dibedah):
${JSON.stringify(knowledgeSummary)}

${viralGuidelines ? `Kriteria Topik Viral & Guidelines Penulisan Script Workspace:\n${JSON.stringify(viralGuidelines)}\n` : ''}
${flopGuardrails ? `Daftar Penyebab FLOP & Aturan NO-NO Workspace (Cek apakah video ini melanggar pola ini):\n${JSON.stringify(flopGuardrails)}\n` : ''}
${winnerSamples.length > 0 ? `Sampel Video Pemenang Viral / Semi-Viral Workspace:\n${JSON.stringify(winnerSamples)}\n` : ''}
${flopSamples.length > 0 ? `Sampel Video FLOP Workspace sebagai pembanding kontras:\n${JSON.stringify(flopSamples)}\n` : ''}

Instruksi Output WAJIB (Bahasa Indonesia yang tajam, praktis, dan jujur):
1. "viral_readiness_label": pilih TEPAT satu dari "Siap Viral", "Butuh Revisi Ringan", atau "Wajib Revisi Mayor".
2. "overall_verdict": ringkasan 2-3 kalimat diagnosis utama kenapa video ini berpotensi viral atau masih tertahan jika diupload apa adanya dibandingkan data workspace.
3. "detected_transcript": transkrip verbatim ucapan/narasi (atau ringkasan teks layar jika tanpa voiceover) yang benar-benar ada di video.
4. "visual_and_editing_notes": evaluasi visual 3 detik pertama, framing vertikal, subtitle/teks layar, tempo cut, B-roll, serta kejernihan audio/musik.
5. "what_already_works" (3-5 poin hal yang sudah bagus dan harus dipertahankan).
6. "why_it_might_flop_now" (2-5 poin risiko penyebab FLOP jika tidak direvisi, merujuk langsung pada benchmark/daftar NO-NO workspace).
7. "benchmark_comparison": 5-6 metrik komparasi langsung ("Durasi Video", "Hook 0–3 Detik", "Posisi Reveal (%)", "Jumlah Open Loop", "Kesesuaian Topik/Angle", "Tempo Visual & Audio") berisi "uploaded_value" (kondisi video saat ini), "viral_benchmark" (angka/standar data pemenang workspace), "status" ("lolos" | "perlu_revisi" | "kritis"), dan "note".
8. "timeline_breakdown": bedah kronologis 4-6 segmen dari detik 00:00 sampai akhir video ("segment", "timestamp" misal "00:00–00:03", "start_sec" angka detik mulai, "what_happens_now", "diagnosis": "kuat" | "lemah" | "kritis", "exact_revision": instruksi ubah spesifik di detik tersebut).
9. "revision_action_plan": 5-8 daftar revisi berurutan dari prioritas "kritis" -> "tinggi" -> "sedang" ("area": misal "Hook 0–3 Detik", "Skrip & Retensi", "Editing Visual", "Topik & Judul", "Audio/VO"; "current_issue"; "exact_fix"; "data_reason" yang menyebut bukti dari data workspace).
10. "rewritten_hook_options": 3 opsi kalimat Hook 0-3 detik pengganti siap rekam ulang beserta aksi visualnya.
11. "revised_voiceover_script": naskah voiceover hasil revisi penuh yang sudah disesuaikan durasi ideal, posisi reveal, dan formula hook pemenang workspace.
12. "recommended_titles": 3 ide judul Shorts yang selaras dengan topik dan pola pemenang workspace.`;

        const response = await generateWithModelFallback(ANALYSIS_MODEL_POOL, (model) => ({
          model,
          contents: [
            {
              fileData: {
                fileUri,
                mimeType,
              },
            },
            {
              text: prompt,
            },
          ],
          config: {
            ...getBalancedThinkingConfig(model),
            systemInstruction:
              'Kamu adalah Creative Director, Video Editor Retention Specialist, dan Head Strategist YouTube Shorts. Analisis video yang diunggah secara multimodal (audio, ucapan, teks layar, komposisi visual, pacing cut) dan bandingkan ketat dengan data performa workspace kreator. Selalu keluarkan JSON valid sesuai skema.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                viral_readiness_label: {
                  type: Type.STRING,
                  description:
                    'Salah satu dari: Siap Viral, Butuh Revisi Ringan, Wajib Revisi Mayor',
                },
                overall_verdict: { type: Type.STRING },
                detected_topic: { type: Type.STRING },
                detected_hook_type: { type: Type.STRING },
                detected_transcript: { type: Type.STRING },
                estimated_duration_sec: { type: Type.INTEGER },
                estimated_reveal_pct: { type: Type.NUMBER },
                open_loops_count: { type: Type.INTEGER },
                visual_and_editing_notes: { type: Type.STRING },
                what_already_works: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                why_it_might_flop_now: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                benchmark_comparison: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      metric: { type: Type.STRING },
                      uploaded_value: { type: Type.STRING },
                      viral_benchmark: { type: Type.STRING },
                      status: {
                        type: Type.STRING,
                        description: 'Salah satu dari: lolos, perlu_revisi, kritis',
                      },
                      note: { type: Type.STRING },
                    },
                    required: [
                      'metric',
                      'uploaded_value',
                      'viral_benchmark',
                      'status',
                      'note',
                    ],
                  },
                },
                timeline_breakdown: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      segment: { type: Type.STRING },
                      timestamp: { type: Type.STRING },
                      start_sec: { type: Type.NUMBER },
                      what_happens_now: { type: Type.STRING },
                      diagnosis: {
                        type: Type.STRING,
                        description: 'Salah satu dari: kuat, lemah, kritis',
                      },
                      exact_revision: { type: Type.STRING },
                    },
                    required: [
                      'segment',
                      'timestamp',
                      'start_sec',
                      'what_happens_now',
                      'diagnosis',
                      'exact_revision',
                    ],
                  },
                },
                revision_action_plan: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      priority: {
                        type: Type.STRING,
                        description: 'Salah satu dari: kritis, tinggi, sedang',
                      },
                      area: { type: Type.STRING },
                      current_issue: { type: Type.STRING },
                      exact_fix: { type: Type.STRING },
                      data_reason: { type: Type.STRING },
                    },
                    required: [
                      'priority',
                      'area',
                      'current_issue',
                      'exact_fix',
                      'data_reason',
                    ],
                  },
                },
                rewritten_hook_options: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      angle_name: { type: Type.STRING },
                      hook_line: { type: Type.STRING },
                      visual_action: { type: Type.STRING },
                      why_it_fits_data: { type: Type.STRING },
                    },
                    required: [
                      'angle_name',
                      'hook_line',
                      'visual_action',
                      'why_it_fits_data',
                    ],
                  },
                },
                revised_voiceover_script: { type: Type.STRING },
                recommended_titles: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
              required: [
                'viral_readiness_label',
                'overall_verdict',
                'detected_topic',
                'detected_hook_type',
                'detected_transcript',
                'estimated_duration_sec',
                'estimated_reveal_pct',
                'open_loops_count',
                'visual_and_editing_notes',
                'what_already_works',
                'why_it_might_flop_now',
                'benchmark_comparison',
                'timeline_breakdown',
                'revision_action_plan',
                'rewritten_hook_options',
                'revised_voiceover_script',
                'recommended_titles',
              ],
            },
          },
        }));

        const parsed = parseLooseJsonObject<Record<string, any>>(response.text ?? '');
        if (!parsed || typeof parsed.overall_verdict !== 'string') {
          throw new Error(
            'Model tidak mengembalikan hasil pembedahan video yang valid. Coba ulangi.'
          );
        }

        const normalizeReadiness = (
          val: unknown
        ): 'Siap Viral' | 'Butuh Revisi Ringan' | 'Wajib Revisi Mayor' => {
          const s = String(val || '').toLowerCase();
          if (s.includes('siap viral')) return 'Siap Viral';
          if (s.includes('ringan')) return 'Butuh Revisi Ringan';
          return 'Wajib Revisi Mayor';
        };

        const normalizeCompStatus = (
          val: unknown
        ): 'lolos' | 'perlu_revisi' | 'kritis' => {
          const s = String(val || '').toLowerCase();
          if (s.includes('lolos')) return 'lolos';
          if (s.includes('kritis')) return 'kritis';
          return 'perlu_revisi';
        };

        const normalizeSegDiag = (val: unknown): 'kuat' | 'lemah' | 'kritis' => {
          const s = String(val || '').toLowerCase();
          if (s.includes('kuat')) return 'kuat';
          if (s.includes('kritis')) return 'kritis';
          return 'lemah';
        };

        const normalizeRevPriority = (
          val: unknown
        ): 'kritis' | 'tinggi' | 'sedang' => {
          const s = String(val || '').toLowerCase();
          if (s.includes('kritis')) return 'kritis';
          if (s.includes('tinggi')) return 'tinggi';
          return 'sedang';
        };

        res.json({
          id: `vrev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          file_name: originalFileName,
          file_size_bytes: fileSizeBytes,
          mime_type: mimeType,
          ...(workingTitle ? { working_title: workingTitle } : {}),
          scope_label: scopeLabel,
          model: 'gemini-4-hydrogen',
          viral_readiness_label: normalizeReadiness(parsed.viral_readiness_label),
          overall_verdict: parsed.overall_verdict.trim(),
          detected_topic: String(parsed.detected_topic || 'Umum').trim().slice(0, 140),
          detected_hook_type: String(parsed.detected_hook_type || 'Umum')
            .trim()
            .slice(0, 140),
          detected_transcript: String(parsed.detected_transcript || '').trim(),
          estimated_duration_sec:
            Math.round(Number(parsed.estimated_duration_sec)) ||
            Math.round(durationSec) ||
            0,
          estimated_reveal_pct: clampPct(parsed.estimated_reveal_pct, 65),
          open_loops_count: Math.max(
            0,
            Math.min(15, Math.round(Number(parsed.open_loops_count) || 0))
          ),
          visual_and_editing_notes: String(
            parsed.visual_and_editing_notes || ''
          ).trim(),
          what_already_works: Array.isArray(parsed.what_already_works)
            ? parsed.what_already_works
                .map((x: unknown) => String(x || '').trim())
                .filter(Boolean)
                .slice(0, 8)
            : [],
          why_it_might_flop_now: Array.isArray(parsed.why_it_might_flop_now)
            ? parsed.why_it_might_flop_now
                .map((x: unknown) => String(x || '').trim())
                .filter(Boolean)
                .slice(0, 8)
            : [],
          benchmark_comparison: Array.isArray(parsed.benchmark_comparison)
            ? parsed.benchmark_comparison
                .filter((b: any) => b && typeof b === 'object' && b.metric)
                .slice(0, 8)
                .map((b: any) => ({
                  metric: String(b.metric || '').trim().slice(0, 120),
                  uploaded_value: String(b.uploaded_value || '-').trim().slice(0, 200),
                  viral_benchmark: String(b.viral_benchmark || '-').trim().slice(0, 200),
                  status: normalizeCompStatus(b.status),
                  note: String(b.note || '').trim().slice(0, 350),
                }))
            : [],
          timeline_breakdown: Array.isArray(parsed.timeline_breakdown)
            ? parsed.timeline_breakdown
                .filter((t: any) => t && typeof t === 'object' && t.segment)
                .slice(0, 10)
                .map((t: any) => ({
                  segment: String(t.segment || '').trim().slice(0, 100),
                  timestamp: String(t.timestamp || '00:00').trim().slice(0, 40),
                  start_sec: Math.max(0, Number(t.start_sec) || 0),
                  what_happens_now: String(t.what_happens_now || '')
                    .trim()
                    .slice(0, 450),
                  diagnosis: normalizeSegDiag(t.diagnosis),
                  exact_revision: String(t.exact_revision || '').trim().slice(0, 500),
                }))
            : [],
          revision_action_plan: Array.isArray(parsed.revision_action_plan)
            ? parsed.revision_action_plan
                .filter((r: any) => r && typeof r === 'object' && r.area)
                .slice(0, 10)
                .map((r: any) => ({
                  priority: normalizeRevPriority(r.priority),
                  area: String(r.area || '').trim().slice(0, 100),
                  current_issue: String(r.current_issue || '').trim().slice(0, 450),
                  exact_fix: String(r.exact_fix || '').trim().slice(0, 550),
                  data_reason: String(r.data_reason || '').trim().slice(0, 400),
                }))
            : [],
          rewritten_hook_options: Array.isArray(parsed.rewritten_hook_options)
            ? parsed.rewritten_hook_options
                .filter((h: any) => h && typeof h === 'object' && h.hook_line)
                .slice(0, 5)
                .map((h: any) => ({
                  angle_name: String(h.angle_name || 'Hook Alternatif')
                    .trim()
                    .slice(0, 120),
                  hook_line: String(h.hook_line || '').trim().slice(0, 400),
                  visual_action: String(h.visual_action || '').trim().slice(0, 350),
                  why_it_fits_data: String(h.why_it_fits_data || '')
                    .trim()
                    .slice(0, 350),
                }))
            : [],
          revised_voiceover_script: String(
            parsed.revised_voiceover_script || ''
          ).trim(),
          recommended_titles: Array.isArray(parsed.recommended_titles)
            ? parsed.recommended_titles
                .map((t: unknown) => String(t || '').trim())
                .filter(Boolean)
                .slice(0, 5)
            : [],
          workspace_videos_referenced: workspaceVideosReferenced,
          workspace_dissected_referenced: workspaceDissectedReferenced,
          created_at: new Date().toISOString(),
        });
      } catch (err) {
        const { status, message } = extractGeminiError(err);
        res.status(status).json({ error: message });
      } finally {
        if (geminiFileName && /^files\/[a-zA-Z0-9._-]+$/.test(geminiFileName)) {
          try {
            const ai = getAiClient();
            await ai.files.delete({ name: geminiFileName });
          } catch {
            // Non-fatal cleanup error
          }
        }
      }
    }
  );

  // JSON 404 handler for unmatched /api/* routes (prevent HTML fallback HTTP 200)
  app.use('/api', (req: Request, res: Response) => {
    res.status(404).json({
      error: `Endpoint API tidak ditemukan (${req.method} ${req.originalUrl}).`,
    });
  });

  // JSON error handler for /api/* (e.g. 413 payload too large or invalid JSON)
  app.use(
    '/api',
    (err: any, _req: Request, res: Response, _next: NextFunction) => {
      const rawStatus = Number(err?.status || err?.statusCode) || 500;
      const status =
        rawStatus === 403 || rawStatus === 502 || rawStatus === 503 || rawStatus === 504
          ? 500
          : rawStatus;
      const message =
        status === 413
          ? 'Ukuran file atau payload melebihi batas maksimal server.'
          : err instanceof Error
          ? err.message
          : 'Terjadi kesalahan pada server API.';
      res.status(status).json({ error: message });
    }
  );

  // -------------------------------------------------------------------------
  // Vite Middleware (Dev) or Static Dist (Prod)
  // -------------------------------------------------------------------------
  if (process.env.NODE_ENV !== 'production') {
    if (process.env.DISABLE_HMR === 'true') {
      app.get('/@vite/client', (_req, res) => {
        res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    document.head.removeChild(style);
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    decline() {},
    on() {},
    off() {},
    send() {},
  };
}
export function injectQuery(url) { return url; }
export class ErrorOverlay extends HTMLElement {}
`);
      });
    }
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // -------------------------------------------------------------------------
  // HTTP + WebSocket Server for Live Transcription & Live Speech Translation
  // -------------------------------------------------------------------------
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (req, socket, head) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const pathname = reqUrl.pathname;
      if (
        pathname !== '/ws/live-transcribe' &&
        pathname !== '/ws/live-translate' &&
        pathname !== '/ws/jobs'
      ) {
        return; // Let Vite handle HMR / other upgrades if any
      }

      const token = reqUrl.searchParams.get('token') || '';
      await verifyBearerToken(`Bearer ${token}`);

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req, reqUrl);
      });
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
    }
  });

  wss.on('connection', async (clientWs: WebSocket, _req: http.IncomingMessage, reqUrl: URL) => {
    const pathname = reqUrl.pathname;

    if (pathname === '/ws/jobs') {
      const jobId = reqUrl.searchParams.get('jobId') || '';
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify({ type: 'connected', jobId, ts: Date.now() }));
      }
      const heartbeat = setInterval(() => {
        if (clientWs.readyState === WebSocket.OPEN) {
          clientWs.send(JSON.stringify({ type: 'heartbeat', jobId, ts: Date.now() }));
        }
      }, 15000);

      clientWs.on('message', (raw) => {
        try {
          const parsed = JSON.parse(raw.toString()) as { type?: string };
          if (parsed.type === 'ping' && clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(JSON.stringify({ type: 'pong', jobId, ts: Date.now() }));
          }
        } catch {
          // Ignore malformed ping
        }
      });

      clientWs.on('close', () => {
        clearInterval(heartbeat);
      });
      clientWs.on('error', () => {
        clearInterval(heartbeat);
      });
      return;
    }

    let liveSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
    try {
      const ai = getAiClient();

      if (pathname === '/ws/live-transcribe') {
        liveSession = await runTrackedGeminiCall('gemini-3.5-transcribe-live', () =>
          ai.live.connect({
            model: 'gemini-3.5-transcribe-live',
            config: {
              responseModalities: [Modality.TEXT],
              inputAudioTranscription: {
                languageCodes: [],
              },
            },
            callbacks: {
              onmessage: (message: LiveServerMessage) => {
                const content = message.serverContent;
                if (content?.interimInputTranscription?.text) {
                  clientWs.send(
                    JSON.stringify({
                      interimTranscript: content.interimInputTranscription.text,
                    })
                  );
                }
                if (content?.inputTranscription?.text) {
                  clientWs.send(
                    JSON.stringify({
                      transcript: content.inputTranscription.text,
                    })
                  );
                }
              },
              onerror: (err: unknown) => {
                clientWs.send(
                  JSON.stringify({
                    error: err instanceof Error ? err.message : 'Live transcribe error',
                  })
                );
              },
            },
          })
        );
      } else {
        const targetLang = reqUrl.searchParams.get('target') || 'en';
        liveSession = await runTrackedGeminiCall('gemini-3.5-live-translate-preview', () =>
          ai.live.connect({
            model: 'gemini-3.5-live-translate-preview',
            config: {
              responseModalities: [Modality.AUDIO],
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              translationConfig: {
                targetLanguageCode: targetLang,
                echoTargetLanguage: false,
              },
            },
          callbacks: {
            onmessage: (message: LiveServerMessage) => {
              const content = message.serverContent;
              if (content?.inputTranscription?.text) {
                clientWs.send(
                  JSON.stringify({ inputTranscript: content.inputTranscription.text })
                );
              }
              if (content?.outputTranscription?.text) {
                clientWs.send(
                  JSON.stringify({ outputTranscript: content.outputTranscription.text })
                );
              }
              if (content?.interrupted) {
                clientWs.send(JSON.stringify({ interrupted: true }));
              }
              for (const part of content?.modelTurn?.parts ?? []) {
                if (part.inlineData?.data) {
                  clientWs.send(JSON.stringify({ audio: part.inlineData.data }));
                }
              }
            },
            onerror: (err: unknown) => {
              clientWs.send(
                JSON.stringify({
                  error: err instanceof Error ? err.message : 'Live translation error',
                })
              );
            },
          },
          })
        );
      }

      clientWs.send(JSON.stringify({ ready: true }));

      clientWs.on('message', (raw) => {
        try {
          const parsed = JSON.parse(raw.toString()) as { audio?: string };
          if (parsed.audio && liveSession) {
            liveSession.sendRealtimeInput({
              audio: { data: parsed.audio, mimeType: 'audio/pcm;rate=16000' },
            });
          }
        } catch {
          // Ignore malformed frame
        }
      });

      clientWs.on('close', () => {
        try {
          liveSession?.close();
        } catch {
          // Ignore close errors
        }
      });
    } catch (err) {
      const { message } = extractGeminiError(err);
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify({ error: message }));
        clientWs.close();
      }
      try {
        liveSession?.close();
      } catch {
        // Ignore
      }
    }
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`YT Bible server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
