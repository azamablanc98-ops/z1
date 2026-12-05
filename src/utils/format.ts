import { VideoLabel } from '../types';

export const VIEW_LABEL_THRESHOLDS = {
  VIRAL_MIN_EXCLUSIVE: 1_000_000, // > 1,000,000 views => Viral
  SEMI_VIRAL_MIN: 500_000, // 500,000 .. 1,000,000 => Semi-Viral
  OK_MIN: 100_000, // 100,000 .. < 500,000 => OK
  // < 100,000 => FLOP
} as const;

export function classifyVideoLabelByViews(views: number): VideoLabel {
  const safeViews = Number.isFinite(views) ? Math.max(0, views) : 0;
  if (safeViews > VIEW_LABEL_THRESHOLDS.VIRAL_MIN_EXCLUSIVE) {
    return 'viral';
  }
  if (safeViews >= VIEW_LABEL_THRESHOLDS.SEMI_VIRAL_MIN) {
    return 'semi_viral';
  }
  if (safeViews >= VIEW_LABEL_THRESHOLDS.OK_MIN) {
    return 'ok';
  }
  return 'flop';
}

export const VIDEO_LABEL_META: Record<
  VideoLabel,
  { label: string; shortDesc: string; badgeClass: string; colorHex: string }
> = {
  viral: {
    label: 'Viral',
    shortDesc: '> 1 jt views',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30',
    colorHex: '#10b981',
  },
  semi_viral: {
    label: 'Semi-Viral',
    shortDesc: '500 rb – 1 jt views',
    badgeClass: 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30',
    colorHex: '#06b6d4',
  },
  ok: {
    label: 'OK',
    shortDesc: '100 rb – < 500 rb views',
    badgeClass: 'bg-zinc-800 text-zinc-300 border border-zinc-700',
    colorHex: '#71717a',
  },
  flop: {
    label: 'FLOP',
    shortDesc: '< 100 rb views',
    badgeClass: 'bg-rose-500/15 text-rose-300 border border-rose-500/30',
    colorHex: '#f43f5e',
  },
};

export function formatVideoLabel(label: VideoLabel | string): string {
  if (label === 'viral') return 'Viral';
  if (label === 'semi_viral') return 'Semi-Viral';
  if (label === 'ok' || label === 'normal') return 'OK';
  if (label === 'flop') return 'FLOP';
  return String(label);
}

export function formatCompactNumber(num: number): string {
  if (num >= 1_000_000) {
    return `${(num / 1_000_000).toFixed(2).replace(/\.00$/, '').replace('.', ',')} jt`;
  }
  if (num >= 1_000) {
    return `${(num / 1_000).toFixed(1).replace(/\.0$/, '').replace('.', ',')} rb`;
  }
  return num.toLocaleString('id-ID');
}

export function formatExactNumber(num: number): string {
  return num.toLocaleString('id-ID');
}

export function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (mins === 0) return `${secs} dtk`;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatDateShort(iso: string | null): string {
  if (!iso) return 'Belum pernah';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function formatDateTime(iso: string | null): string {
  if (!iso) return 'Belum pernah';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatRelScore(score: number): string {
  return `${score.toFixed(2)}x median`;
}

export function buildCsvString(
  headers: string[],
  rows: Array<Array<string | number>>
): string {
  const escapeCell = (val: string | number) => {
    const str = String(val ?? '');
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [
    headers.map(escapeCell).join(','),
    ...rows.map((row) => row.map(escapeCell).join(',')),
  ];

  return lines.join('\n');
}

export function exportRowsToCsv(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number>>
): string {
  const csvContent = buildCsvString(headers, rows);
  const blob = new Blob(['\uFEFF' + csvContent], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10000);
  return csvContent;
}
