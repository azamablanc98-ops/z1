export interface ParsedYouTubeChannel {
  normalizedUrl: string;
  handle: string;
  slug: string;
  kind: 'handle' | 'custom' | 'user' | 'channel_id';
}

export const KNOWN_TOPICS = [
  'Edukasi & Fakta',
  'Finansial & Bisnis',
  'Teknologi & AI',
  'Gaming & Esports',
  'Kuliner & Resep',
  'Kesehatan & Fitness',
  'Pengembangan Diri',
  'Hiburan & Komedi',
  'Otomotif',
  'Travel & Lifestyle',
] as const;

const TOPIC_KEYWORDS: Array<{ topic: string; keywords: string[] }> = [
  {
    topic: 'Finansial & Bisnis',
    keywords: [
      'uang',
      'dompet',
      'gaji',
      'saham',
      'invest',
      'investasi',
      'bisnis',
      'cuan',
      'kripto',
      'crypto',
      'ekonomi',
      'keuangan',
      'finance',
      'money',
      'trading',
      'umkm',
      'pajak',
      'kredit',
    ],
  },
  {
    topic: 'Teknologi & AI',
    keywords: [
      'tech',
      'tekno',
      'teknologi',
      'gadget',
      'hp',
      'smartphone',
      'laptop',
      'ai',
      'coding',
      'code',
      'dev',
      'software',
      'aplikasi',
      'android',
      'iphone',
      'komputer',
      'pc',
      'review',
    ],
  },
  {
    topic: 'Edukasi & Fakta',
    keywords: [
      'fakta',
      'fact',
      'edukasi',
      'sains',
      'science',
      'sejarah',
      'history',
      'misteri',
      'mystery',
      'stories',
      'story',
      'origin',
      'secret',
      'belajar',
      'trivia',
      'unik',
      'pengetahuan',
      'psikologi',
      'anatomi',
      'geografi',
      'astronomi',
      'kenapa',
      'why',
    ],
  },
  {
    topic: 'Gaming & Esports',
    keywords: [
      'game',
      'gaming',
      'gamer',
      'esport',
      'mlbb',
      'valorant',
      'minecraft',
      'roblox',
      'pubg',
      'ff',
      'play',
      'stream',
    ],
  },
  {
    topic: 'Kuliner & Resep',
    keywords: [
      'masak',
      'resep',
      'kuliner',
      'makan',
      'food',
      'cook',
      'chef',
      'dapur',
      'kopi',
      'jajan',
      'mukbang',
      'pizza',
      'burger',
      'sushi',
      'soda',
      'chocolate',
    ],
  },
  {
    topic: 'Kesehatan & Fitness',
    keywords: [
      'sehat',
      'kesehatan',
      'fitness',
      'gym',
      'workout',
      'diet',
      'dokter',
      'medis',
      'nutrisi',
      'lari',
      'olahraga',
    ],
  },
  {
    topic: 'Pengembangan Diri',
    keywords: [
      'motivasi',
      'produktif',
      'produktivitas',
      'mindset',
      'kebiasaan',
      'habit',
      'karier',
      'karir',
      'komunikasi',
      'buku',
      'self',
    ],
  },
  {
    topic: 'Otomotif',
    keywords: [
      'mobil',
      'motor',
      'otomotif',
      'auto',
      'garasi',
      'balap',
      'modif',
      'mesin',
    ],
  },
  {
    topic: 'Travel & Lifestyle',
    keywords: [
      'travel',
      'jalan',
      'wisata',
      'vlog',
      'trip',
      'liburan',
      'hotel',
      'gunung',
      'pantai',
    ],
  },
  {
    topic: 'Hiburan & Komedi',
    keywords: [
      'komedi',
      'lucu',
      'comedy',
      'sketsa',
      'parodi',
      'film',
      'musik',
      'music',
      'meme',
      'reaksi',
    ],
  },
];

export function formatChannelDisplayName(rawSlug: string): string {
  // Split camelCase, dots, underscores, hyphens into readable words
  const spaced = rawSlug
    .replace(/^@/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])([0-9])/g, '$1 $2')
    .replace(/[._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!spaced) return 'Channel YouTube';

  return spaced
    .split(' ')
    .map((word) => {
      const upper = word.toUpperCase();
      if (['ID', 'AI', 'TV', 'HQ', 'PC', 'HP', 'DIY'].includes(upper)) {
        return upper;
      }
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

export function detectTopicFromText(text: string): string {
  const lower = text.toLowerCase();
  let bestTopic = 'Edukasi & Fakta';
  let bestScore = 0;

  for (const group of TOPIC_KEYWORDS) {
    let score = 0;
    for (const kw of group.keywords) {
      if (lower.includes(kw)) {
        score += kw.length >= 5 ? 2 : 1;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestTopic = group.topic;
    }
  }

  return bestScore > 0 ? bestTopic : 'Umum / Lainnya';
}

export function parseYouTubeChannelInput(input: string): ParsedYouTubeChannel {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('URL atau handle channel YouTube tidak boleh kosong.');
  }

  // Handle bare @handle or plain slug without URL
  if (!trimmed.includes('/') && !trimmed.includes('.')) {
    const cleanSlug = trimmed.replace(/^@/, '').replace(/[^a-zA-Z0-9._-]/g, '');
    if (!cleanSlug) {
      throw new Error('Format handle channel tidak valid.');
    }
    return {
      normalizedUrl: `https://www.youtube.com/@${cleanSlug}`,
      handle: `@${cleanSlug}`,
      slug: cleanSlug,
      kind: 'handle',
    };
  }

  let candidateUrl = trimmed;
  if (!/^https?:\/\//i.test(candidateUrl)) {
    candidateUrl = `https://${candidateUrl}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidateUrl);
  } catch {
    throw new Error('Format URL channel YouTube tidak valid.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  if (host !== 'youtube.com' && host !== 'youtu.be') {
    throw new Error('Masukkan URL youtube.com atau @handle channel.');
  }

  const segments = parsed.pathname
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    throw new Error('URL harus mengarah ke halaman channel (misal youtube.com/@handle).');
  }

  // Case 1: /@handle[/shorts|/videos|...]
  const atSegment = segments.find((s) => s.startsWith('@'));
  if (atSegment) {
    const cleanSlug = atSegment.slice(1).replace(/[^a-zA-Z0-9._-]/g, '');
    if (!cleanSlug) {
      throw new Error('Handle channel pada URL tidak valid.');
    }
    return {
      normalizedUrl: `https://www.youtube.com/@${cleanSlug}`,
      handle: `@${cleanSlug}`,
      slug: cleanSlug,
      kind: 'handle',
    };
  }

  // Case 2: /channel/UC...
  if (segments[0].toLowerCase() === 'channel' && segments[1]) {
    const channelId = segments[1].replace(/[^a-zA-Z0-9_-]/g, '');
    return {
      normalizedUrl: `https://www.youtube.com/channel/${channelId}`,
      handle: channelId,
      slug: channelId,
      kind: 'channel_id',
    };
  }

  // Case 3: /c/CustomName or /user/UserName
  if (
    (segments[0].toLowerCase() === 'c' || segments[0].toLowerCase() === 'user') &&
    segments[1]
  ) {
    const cleanSlug = decodeURIComponent(segments[1]).replace(/[^a-zA-Z0-9._-]/g, '');
    return {
      normalizedUrl: `https://www.youtube.com/${segments[0].toLowerCase()}/${cleanSlug}`,
      handle: `@${cleanSlug}`,
      slug: cleanSlug,
      kind: segments[0].toLowerCase() === 'c' ? 'custom' : 'user',
    };
  }

  // Case 4: /CustomHandle[/videos|/shorts]
  const ignoredFirst = new Set(['watch', 'shorts', 'playlist', 'feed', 'results']);
  if (!ignoredFirst.has(segments[0].toLowerCase())) {
    const cleanSlug = decodeURIComponent(segments[0]).replace(/[^a-zA-Z0-9._-]/g, '');
    if (cleanSlug) {
      return {
        normalizedUrl: `https://www.youtube.com/@${cleanSlug}`,
        handle: `@${cleanSlug}`,
        slug: cleanSlug,
        kind: 'custom',
      };
    }
  }

  throw new Error(
    'Tidak dapat mendeteksi channel dari URL tersebut. Gunakan format https://youtube.com/@handle atau /channel/ID.'
  );
}
