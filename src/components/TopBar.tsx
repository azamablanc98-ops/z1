import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, LogIn, LogOut, RefreshCw, Zap } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { ScreenId } from '../types';
import { formatCompactNumber } from '../utils/format';

const SCREEN_TITLES: Record<ScreenId, string> = {
  dashboard: 'Ringkasan',
  channels: 'Manajemen Channel',
  dataset: 'Dataset Video',
  library: 'Library Skrip',
  video_detail: 'Bedah Video',
  video_review: 'Analisis & Revisi Video',
  compare: 'Perbandingan Channel',
  bible: 'YT Bible & Riset',
  niches: 'Niche Picker',
  studio: 'Story, Script & Revisi',
  settings: 'Pengaturan',
};

const MOBILE_NAV: Array<{ id: ScreenId; label: string }> = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'channels', label: 'Channel' },
  { id: 'dataset', label: 'Dataset' },
  { id: 'library', label: 'Library' },
  { id: 'compare', label: 'Bandingkan' },
  { id: 'bible', label: 'Bible' },
  { id: 'studio', label: 'Story & Script' },
  { id: 'video_review', label: 'Analisis Video' },
  { id: 'niches', label: 'Niche' },
  { id: 'settings', label: 'Pengaturan' },
];

type FreeApiPreset = 'flash_250' | 'lite_1000' | 'custom';

interface FreeApiBudgetPrefs {
  preset: FreeApiPreset;
  dailyLimit: number;
  rpmLimit: number;
}

const QUOTA_PREFS_KEY = 'yt_bible_free_api_budget_v1';

const DEFAULT_BUDGET_PREFS: FreeApiBudgetPrefs = {
  preset: 'flash_250',
  dailyLimit: 250,
  rpmLimit: 15,
};

function loadBudgetPrefs(): FreeApiBudgetPrefs {
  try {
    const raw = localStorage.getItem(QUOTA_PREFS_KEY);
    if (!raw) return DEFAULT_BUDGET_PREFS;
    const parsed = JSON.parse(raw) as Partial<FreeApiBudgetPrefs>;
    const preset: FreeApiPreset =
      parsed.preset === 'lite_1000' || parsed.preset === 'custom'
        ? parsed.preset
        : 'flash_250';
    return {
      preset,
      dailyLimit: Math.max(10, Math.min(100000, Number(parsed.dailyLimit) || 250)),
      rpmLimit: Math.max(1, Math.min(2000, Number(parsed.rpmLimit) || 15)),
    };
  } catch {
    return DEFAULT_BUDGET_PREFS;
  }
}

function formatResetCountdown(sec: number): string {
  const safe = Math.max(0, Math.round(sec));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  if (hours > 0) return `${hours}j ${mins}m`;
  return `${Math.max(1, mins)}m`;
}

export function TopBar() {
  const {
    activeScreen,
    setActiveScreen,
    user,
    loginWithGoogle,
    logout,
    geminiQuota,
    quotaLoading,
    refreshGeminiQuota,
  } = useApp();

  const [quotaOpen, setQuotaOpen] = useState(false);
  const [budgetPrefs, setBudgetPrefs] = useState<FreeApiBudgetPrefs>(() =>
    loadBudgetPrefs()
  );
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const currentNav = activeScreen === 'video_detail' ? 'dataset' : activeScreen;

  const updateBudgetPrefs = (next: FreeApiBudgetPrefs) => {
    setBudgetPrefs(next);
    try {
      localStorage.setItem(QUOTA_PREFS_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  };

  useEffect(() => {
    if (!quotaOpen) return;
    const handleMouseDown = (ev: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(ev.target as Node)) {
        setQuotaOpen(false);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setQuotaOpen(false);
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [quotaOpen]);

  const primaryStat = geminiQuota?.models.find(
    (m) => m.model === geminiQuota.primaryModel
  );
  const usedToday = geminiQuota?.totals.requestsToday ?? 0;
  const usedRpm = geminiQuota?.totals.requestsLastMinute ?? 0;
  const tokensToday = geminiQuota?.totals.tokensToday ?? 0;
  const dailyLimit = budgetPrefs.dailyLimit;
  const rpmLimit = budgetPrefs.rpmLimit;
  const remainingToday = Math.max(0, dailyLimit - usedToday);
  const remainingRpm = Math.max(0, rpmLimit - usedRpm);
  const usedPct = Math.min(100, Math.round((usedToday / Math.max(1, dailyLimit)) * 100));
  const activeCooldownSec = primaryStat?.cooldownRemainingSec || 0;
  const hasAnyCooldown = (geminiQuota?.totals.activeCooldownCount ?? 0) > 0;
  const keyMissing = geminiQuota ? !geminiQuota.keyConfigured : false;

  const statusTone = keyMissing
    ? 'border-rose-500/45 bg-rose-500/10 text-rose-300 hover:bg-rose-500/15'
    : activeCooldownSec > 0 || remainingToday === 0
    ? 'border-rose-500/45 bg-rose-500/10 text-rose-200 hover:bg-rose-500/15'
    : remainingToday <= Math.round(dailyLimit * 0.2) || remainingRpm <= 2 || hasAnyCooldown
    ? 'border-amber-500/45 bg-amber-500/10 text-amber-200 hover:bg-amber-500/15'
    : 'border-emerald-500/35 bg-[#131A26] text-emerald-300 hover:border-emerald-500/55 hover:bg-slate-800/80';

  return (
    <header className="sticky top-0 z-30 border-b border-slate-800/90 bg-[#0B0F17]/95 backdrop-blur-sm">
      <div className="flex h-14 items-center justify-between gap-3 px-4 sm:px-6">
        <div className="flex items-center gap-2 min-w-0">
          <span className="md:hidden text-base font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0">
            YT Bible
          </span>
          <span className="md:hidden text-slate-600" aria-hidden="true">
            /
          </span>
          <h1 className="text-sm sm:text-base font-semibold text-slate-100 truncate">
            {SCREEN_TITLES[activeScreen]}
          </h1>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {user && (
            <div className="relative" ref={popoverRef}>
              <button
                type="button"
                aria-expanded={quotaOpen}
                onClick={() => {
                  const next = !quotaOpen;
                  setQuotaOpen(next);
                  if (next) void refreshGeminiQuota();
                }}
                title="Cek sisa kuota Free API Gemini hari ini & per menit"
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium tabular-nums transition-colors whitespace-nowrap shrink-0 ${statusTone}`}
              >
                {keyMissing || activeCooldownSec > 0 || remainingToday === 0 ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <Zap className="h-3.5 w-3.5 shrink-0" />
                )}
                <span>
                  {keyMissing
                    ? 'API Belum Aktif'
                    : activeCooldownSec > 0
                    ? `Cooldown ${activeCooldownSec}d`
                    : geminiQuota
                    ? `Free API: ${remainingToday}/${dailyLimit} sisa`
                    : 'Free API: ...'}
                </span>
                {geminiQuota && !keyMissing && activeCooldownSec === 0 && (
                  <span className="hidden lg:inline text-slate-400 font-mono">
                    · {remainingRpm} RPM
                  </span>
                )}
                <ChevronDown
                  className={`h-3.5 w-3.5 text-slate-400 transition-transform ${
                    quotaOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {quotaOpen && (
                <div className="absolute right-0 mt-2 w-[330px] sm:w-[370px] rounded-xl border border-slate-700/90 bg-[#111622] p-4 shadow-2xl z-50 space-y-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h2 className="text-xs font-semibold text-slate-100">
                        Available Free API (Sisa Hari Ini)
                      </h2>
                      <p className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                        {geminiQuota
                          ? `Reset dalam ${formatResetCountdown(geminiQuota.resetsInSec)} · ${geminiQuota.pacificDate} PT`
                          : 'Memuat status kuota...'}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={quotaLoading}
                      onClick={() => void refreshGeminiQuota()}
                      title="Perbarui hitungan kuota"
                      className="rounded-md border border-slate-700 bg-[#0B0F17] p-1.5 text-slate-300 hover:text-white disabled:opacity-50"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${quotaLoading ? 'animate-spin' : ''}`}
                      />
                    </button>
                  </div>

                  {/* Primary Daily & RPM Summary */}
                  <div className="rounded-lg border border-slate-800 bg-[#0B0F17] p-3 space-y-2.5">
                    <div className="flex items-baseline justify-between gap-2 tabular-nums">
                      <div>
                        <span className="text-xl font-bold font-mono text-slate-100">
                          {remainingToday}
                        </span>
                        <span className="text-xs text-slate-400 ml-1.5">
                          / {dailyLimit} request tersisa
                        </span>
                      </div>
                      <span className="text-[11px] font-mono text-slate-400">
                        {usedToday} terpakai ({usedPct}%)
                      </span>
                    </div>

                    <div className="h-2 w-full rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          remainingToday === 0
                            ? 'bg-rose-500'
                            : remainingToday <= Math.round(dailyLimit * 0.2)
                            ? 'bg-amber-400'
                            : 'bg-emerald-500'
                        }`}
                        style={{ width: `${Math.max(2, 100 - usedPct)}%` }}
                      />
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums pt-0.5">
                      <span>
                        Kapasitas menit ini:{' '}
                        <strong className="text-slate-200">
                          {remainingRpm}/{rpmLimit} RPM
                        </strong>
                      </span>
                      <span>{formatCompactNumber(tokensToday)} token</span>
                    </div>
                  </div>

                  {geminiQuota?.lastQuotaError && (
                    <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200 space-y-0.5">
                      <p className="font-semibold">
                        Limit 429 terakhir ({geminiQuota.lastQuotaError.model}):
                      </p>
                      <p className="text-amber-100/80 line-clamp-2">
                        {geminiQuota.lastQuotaError.message}
                      </p>
                    </div>
                  )}

                  {/* Per-model breakdown */}
                  {geminiQuota && geminiQuota.models.length > 0 && (
                    <div className="space-y-1.5">
                      <p className="text-[11px] font-medium text-slate-400">
                        Rincian Sisa per Model Hari Ini:
                      </p>
                      <div className="space-y-1.5 max-h-44 overflow-y-auto pr-0.5">
                        {geminiQuota.models.map((m) => {
                          const left = Math.max(0, m.defaultDailyLimit - m.requestsToday);
                          return (
                            <div
                              key={m.model}
                              className="flex items-center justify-between gap-2 rounded-md border border-slate-800/90 bg-[#0B0F17] px-2.5 py-1.5 text-[11px] tabular-nums"
                            >
                              <div className="min-w-0">
                                <p className="font-medium text-slate-200 truncate">
                                  {m.label}
                                </p>
                                <p className="text-[10px] font-mono text-slate-500 truncate">
                                  {m.model} · {m.requestsLastMinute}/{m.defaultRpmLimit} RPM
                                </p>
                              </div>
                              <div className="text-right shrink-0 font-mono">
                                {m.cooldownRemainingSec > 0 ? (
                                  <span className="text-rose-300 font-semibold">
                                    Jeda {m.cooldownRemainingSec}d
                                  </span>
                                ) : (
                                  <span className="text-emerald-300 font-semibold">
                                    {left} sisa
                                  </span>
                                )}
                                <p className="text-[10px] text-slate-500">
                                  {m.requestsToday}/{m.defaultDailyLimit} req
                                </p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Budget Preset */}
                  <div className="border-t border-slate-800 pt-2.5 space-y-2">
                    <p className="text-[11px] font-medium text-slate-400">
                      Target Batas Free API Anda:
                    </p>
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          updateBudgetPrefs({
                            preset: 'flash_250',
                            dailyLimit: 250,
                            rpmLimit: 15,
                          })
                        }
                        className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                          budgetPrefs.preset === 'flash_250'
                            ? 'border-blue-500/60 bg-blue-600/20 text-blue-200'
                            : 'border-slate-700 bg-[#0B0F17] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        Flash 250
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateBudgetPrefs({
                            preset: 'lite_1000',
                            dailyLimit: 1000,
                            rpmLimit: 15,
                          })
                        }
                        className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                          budgetPrefs.preset === 'lite_1000'
                            ? 'border-blue-500/60 bg-blue-600/20 text-blue-200'
                            : 'border-slate-700 bg-[#0B0F17] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        Lite 1.000
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          updateBudgetPrefs({
                            ...budgetPrefs,
                            preset: 'custom',
                          })
                        }
                        className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors ${
                          budgetPrefs.preset === 'custom'
                            ? 'border-blue-500/60 bg-blue-600/20 text-blue-200'
                            : 'border-slate-700 bg-[#0B0F17] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        Custom
                      </button>
                    </div>

                    {budgetPrefs.preset === 'custom' && (
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <label className="text-[10px] text-slate-400 space-y-1">
                          <span>Limit / Hari</span>
                          <input
                            type="number"
                            min={10}
                            max={100000}
                            value={budgetPrefs.dailyLimit}
                            onChange={(e) =>
                              updateBudgetPrefs({
                                preset: 'custom',
                                dailyLimit: Math.max(10, Number(e.target.value) || 250),
                                rpmLimit: budgetPrefs.rpmLimit,
                              })
                            }
                            className="w-full rounded border border-slate-700 bg-[#0B0F17] px-2 py-1 text-xs font-mono text-slate-100 focus:border-blue-500 focus:outline-none"
                          />
                        </label>
                        <label className="text-[10px] text-slate-400 space-y-1">
                          <span>Limit RPM</span>
                          <input
                            type="number"
                            min={1}
                            max={2000}
                            value={budgetPrefs.rpmLimit}
                            onChange={(e) =>
                              updateBudgetPrefs({
                                preset: 'custom',
                                dailyLimit: budgetPrefs.dailyLimit,
                                rpmLimit: Math.max(1, Number(e.target.value) || 15),
                              })
                            }
                            className="w-full rounded border border-slate-700 bg-[#0B0F17] px-2 py-1 text-xs font-mono text-slate-100 focus:border-blue-500 focus:outline-none"
                          />
                        </label>
                      </div>
                    )}

                    <p className="text-[10px] text-slate-500 leading-relaxed">
                      Dihitung otomatis dari request &amp; token riil aplikasi ini sejak reset 00:00 Pacific Time (America/Los_Angeles).
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {user ? (
            <div className="flex items-center gap-2.5">
              {user.photoURL ? (
                <img
                  src={user.photoURL}
                  alt={user.displayName || 'Profil'}
                  referrerPolicy="no-referrer"
                  className="h-7 w-7 rounded-full border border-slate-700 object-cover"
                />
              ) : null}
              <span className="hidden sm:inline text-xs font-medium text-slate-300 max-w-[140px] truncate">
                {user.displayName || user.email}
              </span>
              <button
                type="button"
                onClick={() => void logout()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#131A26] px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Keluar</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void loginWithGoogle()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 transition-colors whitespace-nowrap shrink-0"
            >
              <LogIn className="h-3.5 w-3.5" />
              <span>Masuk Google</span>
            </button>
          )}
        </div>
      </div>

      {user && (
        <nav
          aria-label="Navigasi mobile"
          className="flex md:hidden items-center gap-1 px-4 pb-2 overflow-x-auto"
        >
          {MOBILE_NAV.map((item) => {
            const active = currentNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveScreen(item.id)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  active
                    ? 'bg-blue-600/20 text-blue-300 border border-blue-500/30'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>
      )}
    </header>
  );
}

