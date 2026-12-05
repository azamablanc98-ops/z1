import React, { useEffect, useState } from 'react';
import { Database, Loader2, RotateCcw, Save } from 'lucide-react';
import { DEFAULT_SETTINGS } from '../api';
import { useApp } from '../context/AppContext';

export function SettingsScreen() {
  const {
    settings,
    updateSettings,
    user,
    channels,
    videos,
    importStarterData,
    importingStarter,
    pushToast,
  } = useApp();

  const [viralThreshold, setViralThreshold] = useState(String(settings.viralThreshold));
  const [flopThreshold, setFlopThreshold] = useState(String(settings.flopThreshold));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setViralThreshold(String(settings.viralThreshold));
    setFlopThreshold(String(settings.flopThreshold));
  }, [settings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedViral = parseFloat(viralThreshold);
    const parsedFlop = parseFloat(flopThreshold);

    if (Number.isNaN(parsedViral) || parsedViral <= 1) {
      pushToast({
        type: 'error',
        title: 'Threshold viral tidak valid',
        message: 'Masukkan angka lebih besar dari 1.0 (misal 2.0).',
      });
      return;
    }

    if (Number.isNaN(parsedFlop) || parsedFlop <= 0 || parsedFlop >= parsedViral) {
      pushToast({
        type: 'error',
        title: 'Threshold flop tidak valid',
        message: 'Nilai flop harus lebih kecil dari threshold viral (misal 0.5).',
      });
      return;
    }

    setSaving(true);
    try {
      await updateSettings({
        viralThreshold: parsedViral,
        flopThreshold: parsedFlop,
      });
      pushToast({
        type: 'success',
        title: 'Pengaturan disimpan',
        message: 'Threshold scoring tersinkronisasi ke akun kamu.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setViralThreshold(String(DEFAULT_SETTINGS.viralThreshold));
    setFlopThreshold(String(DEFAULT_SETTINGS.flopThreshold));
    await updateSettings(DEFAULT_SETTINGS);
    pushToast({
      type: 'info',
      title: 'Pengaturan dikembalikan ke default',
    });
  };

  return (
    <div className="max-w-2xl space-y-6">
      <section className="rounded-lg border border-slate-800 bg-[#111827] p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-100">
            Aturan Pelabelan Berbasis Views (Aktif)
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Setiap Shorts otomatis diklasifikasikan berdasarkan jumlah views yang diraih:
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="rounded-md border border-emerald-500/30 bg-[#0B0F17] p-3">
            <span className="font-semibold text-emerald-300 block">Viral</span>
            <span className="mt-1 block font-mono text-slate-300 tabular-nums">
              &gt; 1.000.000 views
            </span>
          </div>
          <div className="rounded-md border border-cyan-500/30 bg-[#0B0F17] p-3">
            <span className="font-semibold text-cyan-300 block">Semi-Viral</span>
            <span className="mt-1 block font-mono text-slate-300 tabular-nums">
              500 rb – 1 jt views
            </span>
          </div>
          <div className="rounded-md border border-slate-700 bg-[#0B0F17] p-3">
            <span className="font-semibold text-slate-200 block">OK</span>
            <span className="mt-1 block font-mono text-slate-300 tabular-nums">
              100 rb – &lt;500 rb
            </span>
          </div>
          <div className="rounded-md border border-rose-500/30 bg-[#0B0F17] p-3">
            <span className="font-semibold text-rose-300 block">FLOP</span>
            <span className="mt-1 block font-mono text-slate-300 tabular-nums">
              &lt; 100.000 views
            </span>
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-slate-800 bg-[#111827] p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-slate-100">
            Threshold Skor Relatif (x Median Channel)
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Referensi rasio performa relatif terhadap median views masing-masing channel pada tabel dataset dan perbandingan.
          </p>
        </div>

        <form onSubmit={(e) => void handleSave(e)} className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="viral-threshold"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Minimum Viral (x median)
              </label>
              <input
                id="viral-threshold"
                type="number"
                step="0.1"
                min="1.1"
                value={viralThreshold}
                onChange={(e) => setViralThreshold(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 font-mono text-sm tabular-nums text-slate-100 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div>
              <label
                htmlFor="flop-threshold"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Maksimum Flop (x median)
              </label>
              <input
                id="flop-threshold"
                type="number"
                step="0.05"
                min="0.05"
                max="0.95"
                value={flopThreshold}
                onChange={(e) => setFlopThreshold(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 font-mono text-sm tabular-nums text-slate-100 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
            <button
              type="button"
              onClick={() => void handleReset()}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Default</span>
            </button>

            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 transition-colors"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              <span>Simpan Pengaturan</span>
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-lg border border-slate-800 bg-[#111827] p-6 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-100">
              Dataset Referensi Channel
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              Impor 8 channel YouTube terverifikasi beserta 570 Shorts asli (Kok Bisa?, Raymond Chin, DHIARCOM, Yeon Laper Mulu, Curious Wolf, DUNIOLOGY, Kimono Says, 3 In The World) ke workspace akun {user?.email || 'kamu'}.
            </p>
          </div>
          <span className="font-mono text-xs text-slate-400 tabular-nums shrink-0">
            {channels.length} ch · {videos.length} vid
          </span>
        </div>

        <button
          type="button"
          disabled={importingStarter}
          onClick={() => void importStarterData()}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#0B0F17] px-4 py-2 text-xs font-medium text-slate-200 hover:border-blue-500/50 hover:text-blue-300 disabled:opacity-50 transition-colors"
        >
          {importingStarter ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Database className="h-4 w-4" />
          )}
          <span>
            {importingStarter
              ? 'Menyimpan 570 Shorts...'
              : 'Impor 8 Channel Terverifikasi (570 Shorts)'}
          </span>
        </button>
      </section>
    </div>
  );
}
