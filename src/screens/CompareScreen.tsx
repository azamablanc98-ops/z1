import { useEffect, useMemo, useState } from 'react';
import {
  BarChart3,
  Check,
  GitCompare,
  Loader2,
  Radio,
  Sparkles,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { buildCompareStatsFromWorkspace } from '../api';
import { useApp } from '../context/AppContext';
import { CompareChannelStats } from '../types';
import { formatDuration } from '../utils/format';

const SECTION_LABELS: Record<string, string> = {
  hook: 'Hook',
  context: 'Context',
  story: 'Story',
  twist: 'Twist',
  payoff: 'Payoff',
};

const CHANNEL_COLORS = ['#3B82F6', '#10B981', '#F59E0B', '#A855F7'];

export function CompareScreen() {
  const { channels, videos, setActiveScreen } = useApp();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [stats, setStats] = useState<CompareChannelStats[]>([]);
  const [loading, setLoading] = useState(false);

  // Initialize default selection up to 4 channels
  useEffect(() => {
    if (channels.length === 0) {
      setSelectedIds([]);
      return;
    }
    setSelectedIds((prev) => {
      const valid = prev.filter((id) => channels.some((c) => c.id === id));
      if (valid.length > 0) return valid;
      return channels.slice(0, Math.min(4, channels.length)).map((c) => c.id);
    });
  }, [channels]);

  useEffect(() => {
    let cancelled = false;
    if (channels.length === 0 || selectedIds.length === 0) {
      setStats([]);
      return;
    }
    setLoading(true);
    buildCompareStatsFromWorkspace(channels, videos, selectedIds)
      .then((res) => {
        if (!cancelled) setStats(res.channels);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [channels, videos, selectedIds]);

  const toggleChannel = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) {
        return prev.length > 1 ? prev.filter((item) => item !== id) : prev;
      }
      if (prev.length >= 4) {
        return [...prev.slice(1), id];
      }
      return [...prev, id];
    });
  };

  const sectionWordChartData = useMemo(() => {
    const keys = ['hook', 'context', 'story', 'twist', 'payoff'];
    return keys.map((key) => {
      const row: Record<string, string | number> = {
        section: SECTION_LABELS[key] || key,
      };
      stats.forEach((ch) => {
        row[ch.channel_name] = ch.viral.avg_words_per_section[key] ?? 0;
      });
      return row;
    });
  }, [stats]);

  const hasDissectedWords = useMemo(
    () =>
      stats.some((ch) =>
        Object.values(ch.viral.avg_words_per_section).some((val) => val > 0)
      ),
    [stats]
  );

  const overviewChartData = useMemo(
    () =>
      stats.map((ch) => ({
        name: ch.channel_name,
        viralRatePct: Number((ch.viral_rate * 100).toFixed(1)),
        avgDurationViral: ch.viral.avg_duration,
        avgDurationFlop: ch.flop.avg_duration,
      })),
    [stats]
  );

  if (channels.length === 0) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#111622] p-8 text-center">
        <GitCompare className="mx-auto h-10 w-10 text-slate-600" />
        <h2 className="mt-3 text-base font-semibold text-slate-100">
          Belum ada channel untuk dibandingkan
        </h2>
        <p className="mt-1 text-sm text-slate-400">
          Tambahkan minimal dua channel Shorts dan scrape datanya untuk membandingkan pola viral lintas kreator.
        </p>
        <button
          type="button"
          onClick={() => setActiveScreen('channels')}
          className="mt-4 inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 transition-colors"
        >
          <Radio className="h-4 w-4" />
          Buka Daftar Channel
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header + Channel Picker */}
      <section className="rounded-xl border border-slate-800 bg-[#111622] p-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-slate-100">
              Perbandingan Pola Antar Channel
            </h1>
            <p className="mt-0.5 text-sm text-slate-400">
              Pilih hingga 4 channel dari workspace untuk membandingkan viral rate, durasi ideal, struktur hook, dan kepadatan kata per bagian.
            </p>
          </div>
          {loading && (
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-400" />
              Menghitung metrik...
            </span>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {channels.map((ch) => {
            const active = selectedIds.includes(ch.id);
            const colorIdx = selectedIds.indexOf(ch.id);
            return (
              <button
                key={ch.id}
                type="button"
                onClick={() => toggleChannel(ch.id)}
                className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors ${
                  active
                    ? 'border-blue-500/50 bg-blue-500/10 text-slate-100'
                    : 'border-slate-800 bg-[#0B0F17] text-slate-400 hover:border-slate-700 hover:text-slate-200'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {active && colorIdx >= 0 && (
                      <span
                        className="h-2.5 w-2.5 rounded-sm shrink-0"
                        style={{
                          backgroundColor:
                            CHANNEL_COLORS[colorIdx % CHANNEL_COLORS.length],
                        }}
                      />
                    )}
                    <p className="text-sm font-medium truncate">{ch.name}</p>
                  </div>
                  <p className="text-xs text-slate-500 font-mono truncate mt-0.5">
                    {ch.handle} · {ch.video_count} video
                  </p>
                </div>
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${
                    active
                      ? 'border-blue-500 bg-blue-600 text-white'
                      : 'border-slate-700 bg-slate-900'
                  }`}
                >
                  {active && <Check className="h-3.5 w-3.5" />}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Summary Comparison Table */}
      <section className="rounded-xl border border-slate-800 bg-[#111622] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">
            Ringkasan Performa Viral & Semi-Viral vs FLOP
          </h2>
          <span className="text-xs text-slate-500 tabular-nums">
            {stats.length} channel dibandingkan
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#0E131D] text-xs uppercase tracking-wider text-slate-400 border-b border-slate-800">
              <tr>
                <th className="px-5 py-3 font-medium">Channel</th>
                <th className="px-4 py-3 font-medium text-right">Viral Rate</th>
                <th className="px-4 py-3 font-medium text-right">Durasi Rata-rata (Viral)</th>
                <th className="px-4 py-3 font-medium text-right">Durasi Rata-rata (Flop)</th>
                <th className="px-4 py-3 font-medium">Hook Dominan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {stats.map((ch) => {
                const topHookEntry = Object.entries(ch.viral.hook_types).sort(
                  (a, b) => b[1] - a[1]
                )[0];
                return (
                  <tr key={ch.channel_id} className="hover:bg-slate-800/30">
                    <td className="px-5 py-3.5">
                      <p className="font-medium text-slate-100">{ch.channel_name}</p>
                      <p className="text-xs font-mono text-slate-500">{ch.handle}</p>
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums text-emerald-400 font-semibold">
                      {(ch.viral_rate * 100).toFixed(1)}%
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-200">
                      {ch.viral.avg_duration > 0
                        ? formatDuration(ch.viral.avg_duration)
                        : '—'}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums text-slate-400">
                      {ch.flop.avg_duration > 0
                        ? formatDuration(ch.flop.avg_duration)
                        : '—'}
                    </td>
                    <td className="px-4 py-3.5 text-slate-300">
                      {topHookEntry ? (
                        <span>
                          {topHookEntry[0]}{' '}
                          <span className="text-xs font-mono text-slate-500">
                            ({topHookEntry[1]})
                          </span>
                        </span>
                      ) : (
                        <span className="text-slate-500">Belum ada video viral</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="rounded-xl border border-slate-800 bg-[#111622] p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Viral Rate (%) & Durasi Rata-rata
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Perbandingan rasio video viral dan durasi (detik)
              </p>
            </div>
            <BarChart3 className="h-4 w-4 text-slate-500" />
          </div>
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={overviewChartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                <XAxis dataKey="name" stroke="#94A3B8" fontSize={12} />
                <YAxis stroke="#94A3B8" fontSize={12} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0E131D',
                    borderColor: '#334155',
                    borderRadius: 8,
                    fontSize: 12,
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar
                  dataKey="viralRatePct"
                  name="Viral Rate (%)"
                  fill="#10B981"
                  radius={[4, 4, 0, 0]}
                />
                <Bar
                  dataKey="avgDurationViral"
                  name="Durasi Viral (dtk)"
                  fill="#3B82F6"
                  radius={[4, 4, 0, 0]}
                />
                <Bar
                  dataKey="avgDurationFlop"
                  name="Durasi Flop (dtk)"
                  fill="#64748B"
                  radius={[4, 4, 0, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="rounded-xl border border-slate-800 bg-[#111622] p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Rata-rata Kata per Bagian Skrip Viral
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Dihitung dari hasil bedah skrip Gemini di masing-masing channel
              </p>
            </div>
            <Sparkles className="h-4 w-4 text-blue-400" />
          </div>

          {hasDissectedWords ? (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={sectionWordChartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                  <XAxis dataKey="section" stroke="#94A3B8" fontSize={12} />
                  <YAxis stroke="#94A3B8" fontSize={12} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0E131D',
                      borderColor: '#334155',
                      borderRadius: 8,
                      fontSize: 12,
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  {stats.map((ch, idx) => (
                    <Bar
                      key={ch.channel_id}
                      dataKey={ch.channel_name}
                      fill={CHANNEL_COLORS[idx % CHANNEL_COLORS.length]}
                      radius={[4, 4, 0, 0]}
                    />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="h-72 flex flex-col items-center justify-center rounded-lg border border-dashed border-slate-800 bg-[#0B0F17] p-6 text-center">
              <p className="text-sm font-medium text-slate-300">
                Belum ada video yang dibedah skripnya pada channel terpilih
              </p>
              <p className="mt-1 text-xs text-slate-500 max-w-sm">
                Jalankan tombol &ldquo;Bedah&rdquo; pada halaman Channel atau buka Detail Video untuk membedah struktur Hook, Context, Story, Twist, dan Payoff.
              </p>
              <button
                type="button"
                onClick={() => setActiveScreen('channels')}
                className="mt-3 rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors"
              >
                Jalankan Bedah di Halaman Channel
              </button>
            </div>
          )}
        </section>
      </div>

      {/* Hook Breakdown & Top Transitions per Channel */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {stats.map((ch) => {
          const hooks = Object.entries(ch.viral.hook_types).sort(
            (a, b) => b[1] - a[1]
          );
          return (
            <div
              key={ch.channel_id}
              className="rounded-xl border border-slate-800 bg-[#111622] p-5 space-y-4"
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    {ch.channel_name}
                  </h3>
                  <p className="text-xs font-mono text-slate-500">{ch.handle}</p>
                </div>
                <span className="text-xs font-mono text-emerald-400 tabular-nums">
                  Viral {(ch.viral_rate * 100).toFixed(1)}%
                </span>
              </div>

              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-slate-400 mb-2">
                  Distribusi Pola Hook (Viral & Semi-Viral)
                </p>
                {hooks.length > 0 ? (
                  <div className="space-y-1.5">
                    {hooks.map(([type, count]) => (
                      <div
                        key={type}
                        className="flex items-center justify-between text-xs bg-[#0B0F17] border border-slate-800/80 rounded-md px-3 py-2"
                      >
                        <span className="text-slate-200">{type}</span>
                        <span className="font-mono tabular-nums text-slate-400">
                          {count} video
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    Belum ada video berlabel Viral / Semi-Viral pada channel ini.
                  </p>
                )}
              </div>

              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-slate-400 mb-2">
                  Frasa Transisi Teratas (Hasil Bedah Skrip)
                </p>
                {ch.viral.top_transitions.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {ch.viral.top_transitions.map((tr) => (
                      <span
                        key={tr.phrase}
                        className="rounded-md border border-slate-700 bg-slate-800/70 px-2.5 py-1 text-xs text-slate-200"
                      >
                        &ldquo;{tr.phrase}&rdquo;{' '}
                        <span className="font-mono text-slate-400">×{tr.count}</span>
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    Frasa transisi akan muncul setelah skrip dibedah di Detail Video.
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </section>
    </div>
  );
}
