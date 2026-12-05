import {
  CURIOUSWOLF_CHANNEL,
  CURIOUSWOLF_VIDEOS,
} from './curiouswolf';
import {
  EXTRA_CHANNELS_BATCH2,
  EXTRA_VIDEOS_BATCH2,
} from './extraChannelsBatch2';
import {
  REAL_STARTER_CHANNELS,
  REAL_STARTER_VIDEOS,
} from './realStarterChannels';
import {
  YEONLAPERMULU_CHANNEL,
  YEONLAPERMULU_VIDEOS,
} from './yeonlapermulu';
import { Channel, NicheItem, VideoSummary } from '../types';
import { classifyVideoLabelByViews } from '../utils/format';

export const VERIFIED_STARTER_VIDEOS: VideoSummary[] = [
  ...EXTRA_VIDEOS_BATCH2,
  ...CURIOUSWOLF_VIDEOS,
  ...YEONLAPERMULU_VIDEOS,
  ...REAL_STARTER_VIDEOS,
].map((video) => ({
  ...video,
  label: classifyVideoLabelByViews(video.views),
}));

export const VERIFIED_STARTER_CHANNELS: Channel[] = [
  ...EXTRA_CHANNELS_BATCH2,
  CURIOUSWOLF_CHANNEL,
  YEONLAPERMULU_CHANNEL,
  ...REAL_STARTER_CHANNELS,
].map((ch) => {
  const chVideos = VERIFIED_STARTER_VIDEOS.filter((v) => v.channel_id === ch.id);
  return {
    ...ch,
    video_count: chVideos.length || ch.video_count,
    viral_count: chVideos.filter((v) => v.label === 'viral').length,
    flop_count: chVideos.filter((v) => v.label === 'flop').length,
  };
});

export const STARTER_NICHE_SEED: NicheItem[] = [
  {
    id: 'niche_edukasi_fakta',
    niche: 'Edukasi & Fakta',
    demand: 92,
    hit_rate: 78,
    saturation: 56,
    fit: 90,
    score: 84,
    top_topics: [
      { topic: 'Anomali & Misteri Sehari-hari', viral_rate: 0.41, trend: 'up' },
      { topic: 'Sains Populer & Tubuh Manusia', viral_rate: 0.35, trend: 'up' },
      { topic: 'Fakta Sejarah Unik', viral_rate: 0.27, trend: 'flat' },
    ],
  },
  {
    id: 'niche_finansial_bisnis',
    niche: 'Finansial & Bisnis',
    demand: 89,
    hit_rate: 74,
    saturation: 49,
    fit: 88,
    score: 82,
    top_topics: [
      { topic: 'Psikologi Uang & Cashflow', viral_rate: 0.43, trend: 'up' },
      { topic: 'Strategi Bisnis & UMKM', viral_rate: 0.34, trend: 'up' },
      { topic: 'Kesalahan Finansial Pemula', viral_rate: 0.24, trend: 'flat' },
    ],
  },
  {
    id: 'niche_teknologi_ai',
    niche: 'Teknologi & AI',
    demand: 87,
    hit_rate: 70,
    saturation: 58,
    fit: 84,
    score: 79,
    top_topics: [
      { topic: 'Tools AI Praktis & Produktivitas', viral_rate: 0.44, trend: 'up' },
      { topic: 'Tips Gadget & Baterai HP', viral_rate: 0.33, trend: 'flat' },
      { topic: 'Unboxing Aksesoris Budget', viral_rate: 0.16, trend: 'down' },
    ],
  },
  {
    id: 'niche_kuliner_resep',
    niche: 'Kuliner & Resep',
    demand: 94,
    hit_rate: 69,
    saturation: 64,
    fit: 82,
    score: 78,
    top_topics: [
      { topic: 'Review Makanan Viral & Street Food', viral_rate: 0.38, trend: 'up' },
      { topic: 'Resep Praktis 1 Menit', viral_rate: 0.31, trend: 'up' },
      { topic: 'Eksperimen Rasa Unik', viral_rate: 0.22, trend: 'flat' },
    ],
  },
];
