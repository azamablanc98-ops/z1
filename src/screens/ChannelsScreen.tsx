import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Edit3,
  ExternalLink,
  Loader2,
  Play,
  Plus,
  Radio,
  SearchCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { JobManager } from '../components/JobManager';
import { useApp } from '../context/AppContext';
import { Channel, JobType, VerifyChannelResult } from '../types';
import { formatCompactNumber, formatDateTime } from '../utils/format';
import { detectTopicFromText, KNOWN_TOPICS } from '../utils/youtube';

const PIPELINE_ACTIONS: Array<{ type: JobType; label: string }> = [
  { type: 'scrape', label: 'Scrape' },
  { type: 'transcribe', label: 'Transkrip' },
  { type: 'score', label: 'Skor' },
  { type: 'dissect', label: 'Bedah' },
];

const PULL_LIMIT_PRESETS = [15, 30, 50, 100];

function ChannelAvatar({
  name,
  avatarUrl,
  size = 'md',
}: {
  name: string;
  avatarUrl?: string;
  size?: 'md' | 'lg';
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || '')
    .join('');

  const dim = size === 'lg' ? 'h-14 w-14 text-base' : 'h-10 w-10 text-xs';

  if (avatarUrl && !imgFailed) {
    return (
      <img
        src={avatarUrl}
        alt={`Foto profil ${name}`}
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className={`${dim} rounded-full object-cover border border-slate-700 bg-slate-800 shrink-0`}
      />
    );
  }

  return (
    <div
      aria-hidden="true"
      className={`${dim} rounded-full border border-slate-700 bg-slate-800 flex items-center justify-center font-semibold text-slate-200 shrink-0`}
    >
      {initials || 'YT'}
    </div>
  );
}

export function ChannelsScreen() {
  const {
    channels,
    videos,
    videoDetailsMap,
    loadingData,
    verifyChannel,
    addChannel,
    updateChannel,
    removeChannel,
    triggerJob,
    activeChannelJobs,
    handleJobUpdate,
    handleJobComplete,
    handleJobError,
  } = useApp();

  // Step 1 & 2 Add + Verify Channel state
  const [urlInput, setUrlInput] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [draft, setDraft] = useState<VerifyChannelResult | null>(null);
  const [draftTopicMode, setDraftTopicMode] = useState<'preset' | 'custom'>('preset');
  const [draftMaxVideos, setDraftMaxVideos] = useState<number>(30);
  const [draftIncludeScripts, setDraftIncludeScripts] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState(false);

  // Per-channel pull limit state for Scrape button
  const [channelPullLimits, setChannelPullLimits] = useState<Record<string, number>>({});

  // Inline Edit/Verify existing channel state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editNiche, setEditNiche] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Delete confirmation state
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const getPullLimit = (channelId: string) => channelPullLimits[channelId] ?? 30;

  const setPullLimit = (channelId: string, val: number) => {
    const clamped = Math.max(1, Math.min(200, Number.isFinite(val) ? val : 30));
    setChannelPullLimits((prev) => ({ ...prev, [channelId]: clamped }));
  };

  const handleUrlChange = (value: string) => {
    setUrlInput(value);
    setVerifyError(null);
    // Require re-testing if URL changed after previous verification
    if (draft) {
      setDraft(null);
    }
  };

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) return;

    setVerifying(true);
    setVerifyError(null);
    setDraft(null);
    try {
      const preview = await verifyChannel(trimmed);
      setDraft(preview);
      const isKnown = (KNOWN_TOPICS as readonly string[]).includes(preview.niche);
      setDraftTopicMode(isKnown ? 'preset' : 'custom');
    } catch (err) {
      setVerifyError(
        err instanceof Error
          ? err.message
          : 'Channel tidak dapat diverifikasi. Periksa kembali URL atau @handle.'
      );
    } finally {
      setVerifying(false);
    }
  };

  const handleRedetectTopic = () => {
    if (!draft) return;
    const detected = detectTopicFromText(
      `${draft.name} ${draft.description} ${(draft.recent_titles || []).join(' ')} ${draft.handle}`
    );
    setDraft({ ...draft, niche: detected });
    const isKnown = (KNOWN_TOPICS as readonly string[]).includes(detected);
    setDraftTopicMode(isKnown ? 'preset' : 'custom');
  };

  const handleConfirmAdd = async (andScrape: boolean) => {
    if (!draft || !draft.exists) return;
    setSubmitting(true);
    try {
      const created = await addChannel({
        url: draft.url,
        name: draft.name,
        description: draft.description,
        niche: draft.niche,
        avatar_url: draft.avatar_url,
        subs: draft.subs,
        subscriber_text: draft.subscriber_text,
        total_videos_on_channel: draft.total_videos_on_channel,
        language: draft.language,
      });
      const pullLimit = Math.max(1, Math.min(200, draftMaxVideos || 30));
      setPullLimit(created.id, pullLimit);
      setDraft(null);
      setVerifyError(null);
      setUrlInput('');

      if (andScrape) {
        await triggerJob(
          {
            type: 'scrape',
            channel_id: created.id,
            max_videos: pullLimit,
            include_scripts: draftIncludeScripts,
          },
          created.name,
          created
        );
      }
    } catch {
      // Error toast handled in AppContext
    } finally {
      setSubmitting(false);
    }
  };

  const startEditingChannel = (ch: Channel) => {
    setEditingId(ch.id);
    setEditName(ch.name);
    setEditDescription(ch.description || '');
    setEditNiche(ch.niche);
  };

  const handleSaveEdit = async (e: React.FormEvent, channelId: string) => {
    e.preventDefault();
    setSavingEdit(true);
    try {
      await updateChannel(channelId, {
        name: editName,
        description: editDescription,
        niche: editNiche,
      });
      setEditingId(null);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async (id: string) => {
    setDeletingId(id);
    try {
      await removeChannel(id);
      setConfirmDeleteId(null);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Add & Verify Channel Form */}
      <section className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-100">
            Tes & Tambah Channel YouTube
          </h2>
          <p className="text-xs text-slate-400">
            Masukkan URL atau @handle channel terlebih dahulu untuk mengecek apakah channel valid di YouTube dan melihat informasi profilnya sebelum disimpan atau di-scrape.
          </p>
        </div>

        <form
          onSubmit={(e) => void handleVerifySubmit(e)}
          className="flex flex-col sm:flex-row gap-3"
        >
          <label htmlFor="channel-url-input" className="sr-only">
            URL Channel YouTube
          </label>
          <input
            id="channel-url-input"
            type="text"
            value={urlInput}
            onChange={(e) => handleUrlChange(e.target.value)}
            placeholder="https://www.youtube.com/@nama_channel atau @handle"
            className="flex-1 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
          <button
            type="submit"
            disabled={verifying || !urlInput.trim()}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            {verifying ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <SearchCheck className="h-4 w-4" />
            )}
            <span>{verifying ? 'Menguji channel...' : 'Tes & Cek Profil'}</span>
          </button>
        </form>

        {/* Inline Verification Failure */}
        {verifyError && (
          <div
            role="alert"
            className="flex items-start gap-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
          >
            <AlertCircle className="h-4 w-4 text-rose-400 mt-0.5 shrink-0" />
            <div>
              <p className="font-semibold text-rose-100">
                Verifikasi channel gagal — tidak bisa disimpan
              </p>
              <p className="mt-0.5 text-rose-200/90">{verifyError}</p>
            </div>
          </div>
        )}

        {/* Verified Profile Review Panel */}
        {draft && (
          <div className="rounded-lg border border-emerald-500/35 bg-[#0B0F17] p-4 space-y-4">
            {/* Profile Summary Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
              <div className="flex items-center gap-3.5 min-w-0">
                <ChannelAvatar name={draft.name} avatarUrl={draft.avatar_url} size="lg" />
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-semibold text-slate-100 truncate">
                      {draft.name}
                    </h3>
                    <span className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300 whitespace-nowrap">
                      <CheckCircle2 className="h-3 w-3" />
                      <span>
                        {draft.verified_from_backend
                          ? 'Terverifikasi Backend'
                          : draft.verified_from_youtube
                          ? 'Channel YouTube Valid'
                          : 'Data Sampel Mock'}
                      </span>
                    </span>
                  </div>

                  <p className="text-xs text-slate-400">
                    <span className="font-mono text-slate-300">{draft.handle}</span>
                    {draft.subscriber_text ? (
                      <>
                        <span> · </span>
                        <span className="tabular-nums">{draft.subscriber_text}</span>
                      </>
                    ) : draft.subs > 0 ? (
                      <>
                        <span> · </span>
                        <span className="tabular-nums">
                          {formatCompactNumber(draft.subs)} subscriber
                        </span>
                      </>
                    ) : null}
                    {draft.video_count_text && (
                      <>
                        <span> · </span>
                        <span className="tabular-nums">{draft.video_count_text}</span>
                      </>
                    )}
                    {draft.channel_id && (
                      <>
                        <span> · </span>
                        <span className="font-mono text-[11px] text-slate-500">
                          {draft.channel_id}
                        </span>
                      </>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={draft.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-500 hover:text-slate-100 transition-colors whitespace-nowrap"
                >
                  <span>Buka di YouTube</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
                <button
                  type="button"
                  onClick={() => setDraft(null)}
                  aria-label="Tutup panel verifikasi"
                  className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Editable Profile Fields + Recent Videos Proof */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="verify-channel-name"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Nama Channel
                </label>
                <input
                  id="verify-channel-name"
                  type="text"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  className="w-full rounded-lg border border-slate-700 bg-[#111827] px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label
                    htmlFor="verify-channel-niche"
                    className="block text-xs font-medium text-slate-300"
                  >
                    Topik / Niche (terdeteksi otomatis)
                  </label>
                  <button
                    type="button"
                    onClick={handleRedetectTopic}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-400 hover:text-blue-300"
                  >
                    <Sparkles className="h-3 w-3" />
                    <span>Deteksi ulang</span>
                  </button>
                </div>

                {draftTopicMode === 'preset' ? (
                  <select
                    id="verify-channel-niche"
                    value={
                      (KNOWN_TOPICS as readonly string[]).includes(draft.niche)
                        ? draft.niche
                        : '__custom__'
                    }
                    onChange={(e) => {
                      if (e.target.value === '__custom__') {
                        setDraftTopicMode('custom');
                      } else {
                        setDraft({ ...draft, niche: e.target.value });
                      }
                    }}
                    className="w-full rounded-lg border border-slate-700 bg-[#111827] px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                  >
                    {KNOWN_TOPICS.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                    <option value="__custom__">+ Tulis topik kustom...</option>
                  </select>
                ) : (
                  <div className="flex gap-2">
                    <input
                      id="verify-channel-niche"
                      type="text"
                      value={draft.niche}
                      onChange={(e) => setDraft({ ...draft, niche: e.target.value })}
                      placeholder="Masukkan topik spesifik..."
                      className="flex-1 rounded-lg border border-slate-700 bg-[#111827] px-3 py-2 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setDraftTopicMode('preset')}
                      className="rounded-lg border border-slate-700 px-2.5 py-2 text-xs text-slate-300 hover:bg-slate-800 whitespace-nowrap"
                    >
                      Pilih daftar
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div>
              <label
                htmlFor="verify-channel-desc"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                Deskripsi Profil Channel
              </label>
              <textarea
                id="verify-channel-desc"
                rows={3}
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                placeholder="Channel ini tidak memiliki deskripsi publik di YouTube."
                className="w-full rounded-lg border border-slate-700 bg-[#111827] px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
            </div>

            {/* Recent Titles from YouTube RSS Feed (visual verification of channel content) */}
            {draft.recent_titles && draft.recent_titles.length > 0 && (
              <div className="rounded-md border border-slate-800 bg-[#111827] px-3.5 py-3 space-y-1.5">
                <p className="text-xs font-medium text-slate-300">
                  Video terbaru di channel ini ({draft.recent_titles.length} terdeteksi):
                </p>
                <ul className="space-y-1 text-xs text-slate-400">
                  {draft.recent_titles.slice(0, 4).map((title, idx) => (
                    <li key={idx} className="truncate">
                      · {title}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Pull Limit + Confirm Buttons */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-t border-slate-800 pt-3">
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="draft-max-videos"
                  className="text-xs font-medium text-slate-300 whitespace-nowrap"
                >
                  Jumlah Shorts ditarik:
                </label>
                <div className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-[#111827] p-0.5">
                  {PULL_LIMIT_PRESETS.map((num) => (
                    <button
                      key={num}
                      type="button"
                      onClick={() => setDraftMaxVideos(num)}
                      className={`px-2 py-1 rounded text-xs font-mono tabular-nums transition-colors ${
                        draftMaxVideos === num
                          ? 'bg-blue-600 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {num}
                    </button>
                  ))}
                </div>
                <input
                  id="draft-max-videos"
                  type="number"
                  min={1}
                  max={200}
                  value={draftMaxVideos}
                  onChange={(e) =>
                    setDraftMaxVideos(
                      Math.max(1, Math.min(200, Number(e.target.value) || 30))
                    )
                  }
                  aria-label="Jumlah video kustom"
                  className="w-20 rounded-md border border-slate-700 bg-[#111827] px-2.5 py-1 font-mono text-xs tabular-nums text-slate-100 focus:border-blue-500 focus:outline-none"
                />
                <label className="inline-flex items-center gap-1.5 text-xs text-slate-300 cursor-pointer ml-1">
                  <input
                    type="checkbox"
                    checked={draftIncludeScripts}
                    onChange={(e) => setDraftIncludeScripts(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-600 bg-[#0B0F17] text-blue-600 focus:ring-blue-500"
                  />
                  <span>Sekalian tarik semua skrip/transkrip</span>
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDraft(null)}
                  className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800 whitespace-nowrap"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={submitting || !draft.name.trim()}
                  onClick={() => void handleConfirmAdd(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 bg-[#111827] px-3.5 py-2 text-xs font-medium text-slate-100 hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Simpan Saja</span>
                </button>
                <button
                  type="button"
                  disabled={submitting || !draft.name.trim()}
                  onClick={() => void handleConfirmAdd(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50 whitespace-nowrap"
                >
                  {submitting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {draftIncludeScripts
                      ? `Simpan, Scrape & Tarik Skrip (${draftMaxVideos})`
                      : `Simpan & Scrape ${draftMaxVideos} Video`}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Channel List */}
      {loadingData && channels.length === 0 ? (
        <div className="space-y-4">
          {Array.from({ length: 3 }).map((_, i) => (
            <div
              key={i}
              className="h-40 rounded-lg border border-slate-800 bg-[#111827] p-5 animate-pulse"
            >
              <div className="h-4 w-48 rounded bg-slate-800" />
              <div className="mt-3 h-3 w-72 rounded bg-slate-800" />
              <div className="mt-6 h-8 w-80 rounded bg-slate-800" />
            </div>
          ))}
        </div>
      ) : channels.length === 0 ? (
        <div className="rounded-lg border border-slate-800 bg-[#111827] px-6 py-14 text-center">
          <Radio className="mx-auto h-9 w-9 text-slate-500" />
          <h3 className="mt-3 text-base font-semibold text-slate-100">
            Daftar channel masih kosong
          </h3>
          <p className="mt-1 text-sm text-slate-400">
            Tempel URL channel YouTube di form atas dan klik Tes & Cek Profil untuk memverifikasi channel.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {channels.map((ch) => {
            const job = activeChannelJobs[ch.id];
            const isJobActive =
              job && (job.status === 'queued' || job.status === 'running');
            const isEditing = editingId === ch.id;
            const pullLimit = getPullLimit(ch.id);

            return (
              <article
                key={ch.id}
                className="rounded-lg border border-slate-800 bg-[#111827] p-5 space-y-4"
              >
                {isEditing ? (
                  <form
                    onSubmit={(e) => void handleSaveEdit(e, ch.id)}
                    className="rounded-md border border-slate-700 bg-[#0B0F17] p-4 space-y-3"
                  >
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-300 mb-1">
                          Nama Channel
                        </label>
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="w-full rounded-md border border-slate-700 bg-[#111827] px-3 py-1.5 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                        />
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-xs font-medium text-slate-300">
                            Topik / Niche
                          </label>
                          <button
                            type="button"
                            onClick={() =>
                              setEditNiche(
                                detectTopicFromText(`${editName} ${editDescription}`)
                              )
                            }
                            className="text-[11px] text-blue-400 hover:text-blue-300"
                          >
                            Deteksi ulang
                          </button>
                        </div>
                        <input
                          type="text"
                          value={editNiche}
                          onChange={(e) => setEditNiche(e.target.value)}
                          list={`topics-list-${ch.id}`}
                          className="w-full rounded-md border border-slate-700 bg-[#111827] px-3 py-1.5 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                        />
                        <datalist id={`topics-list-${ch.id}`}>
                          {KNOWN_TOPICS.map((t) => (
                            <option key={t} value={t} />
                          ))}
                        </datalist>
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1">
                        Deskripsi Channel
                      </label>
                      <textarea
                        rows={2}
                        value={editDescription}
                        onChange={(e) => setEditDescription(e.target.value)}
                        className="w-full rounded-md border border-slate-700 bg-[#111827] px-3 py-1.5 text-sm text-slate-100 focus:border-blue-500 focus:outline-none"
                      />
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-md border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800"
                      >
                        Batal
                      </button>
                      <button
                        type="submit"
                        disabled={savingEdit || !editName.trim()}
                        className="rounded-md bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                      >
                        {savingEdit ? 'Menyimpan...' : 'Simpan Perubahan'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                    <div className="flex items-start gap-3.5 min-w-0 flex-1">
                      <ChannelAvatar name={ch.name} avatarUrl={ch.avatar_url} />
                      <div className="min-w-0 space-y-1 flex-1">
                        <div className="flex flex-wrap items-baseline gap-2">
                          <h3 className="text-base font-semibold text-slate-100">
                            {ch.name}
                          </h3>
                          <span className="font-mono text-xs text-slate-400">
                            {ch.handle}
                          </span>
                        </div>
                        <p className="text-xs text-slate-400">
                          {ch.subscriber_text ||
                            `${formatCompactNumber(ch.subs)} subscriber`}{' '}
                          · {ch.niche} · Bahasa {ch.language.toUpperCase()} · Terakhir
                          scrape: {formatDateTime(ch.last_scraped_at)}
                        </p>
                        {ch.description && (
                          <p className="text-xs text-slate-300/90 leading-relaxed max-w-3xl">
                            {ch.description}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Numeric summary + Edit + Delete */}
                    <div className="flex flex-wrap items-center gap-5 shrink-0">
                      {(() => {
                        const chVideos = videos.filter((v) => v.channel_id === ch.id);
                        const videoTotal = chVideos.length || ch.video_count;
                        const viralCnt =
                          chVideos.length > 0
                            ? chVideos.filter((v) => v.label === 'viral').length
                            : ch.viral_count;
                        const semiViralCnt = chVideos.filter(
                          (v) => v.label === 'semi_viral'
                        ).length;
                        const okCnt = chVideos.filter((v) => v.label === 'ok').length;
                        const flopCnt =
                          chVideos.length > 0
                            ? chVideos.filter((v) => v.label === 'flop').length
                            : ch.flop_count;
                        const dissectedCnt =
                          chVideos.length > 0
                            ? chVideos.filter((v) =>
                                Boolean(videoDetailsMap.get(v.id)?.dissection)
                              ).length
                            : ch.dissected_count;
                        return (
                          <div className="flex items-center gap-4 text-xs">
                            <div>
                              <span className="text-slate-400 block">Video</span>
                              <span className="font-mono text-sm font-semibold text-slate-100 tabular-nums">
                                {videoTotal}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">Viral</span>
                              <span className="font-mono text-sm font-semibold text-emerald-400 tabular-nums">
                                {viralCnt}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">Semi-Viral</span>
                              <span className="font-mono text-sm font-semibold text-cyan-400 tabular-nums">
                                {semiViralCnt}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">OK</span>
                              <span className="font-mono text-sm font-semibold text-slate-300 tabular-nums">
                                {okCnt}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">FLOP</span>
                              <span className="font-mono text-sm font-semibold text-rose-400 tabular-nums">
                                {flopCnt}
                              </span>
                            </div>
                            <div>
                              <span className="text-slate-400 block">Terbedah</span>
                              <span className="font-mono text-sm font-semibold text-violet-300 tabular-nums">
                                {dissectedCnt}/{videoTotal}
                              </span>
                            </div>
                          </div>
                        );
                      })()}

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => startEditingChannel(ch)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-500 hover:text-slate-100 transition-colors whitespace-nowrap"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          <span>Edit</span>
                        </button>

                        {confirmDeleteId === ch.id ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={deletingId === ch.id}
                              onClick={() => void handleConfirmDelete(ch.id)}
                              className="rounded-md bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
                            >
                              {deletingId === ch.id ? 'Menghapus...' : 'Konfirmasi'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 whitespace-nowrap"
                            >
                              Batal
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(ch.id)}
                            aria-label={`Hapus channel ${ch.name}`}
                            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-rose-500/50 hover:text-rose-300 transition-colors whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>Hapus</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Pipeline Step Actions + Pull Limit Selector */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800/80">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-slate-400 mr-1">Jalankan tahap:</span>
                    {PIPELINE_ACTIONS.map((action) => {
                      const activeThisType =
                        isJobActive && job?.type === action.type;
                      const chVids = videos.filter((v) => v.channel_id === ch.id);
                      const unanalyzedCnt = chVids.filter(
                        (v) => !videoDetailsMap.get(v.id)?.dissection
                      ).length;
                      const shouldForceRedissect =
                        action.type === 'dissect' &&
                        chVids.length > 0 &&
                        unanalyzedCnt === 0;
                      const buttonText =
                        action.type === 'scrape'
                          ? `Scrape + Skrip (${pullLimit})`
                          : action.type === 'dissect' && chVids.length > 0
                          ? unanalyzedCnt > 0
                            ? `Batch Bedah (${unanalyzedCnt})`
                            : `Bedah Ulang (${chVids.length})`
                          : action.label;
                      return (
                        <button
                          key={action.type}
                          type="button"
                          disabled={Boolean(isJobActive)}
                          onClick={() =>
                            void triggerJob(
                              {
                                type: action.type,
                                channel_id: ch.id,
                                ...(action.type === 'scrape'
                                  ? { max_videos: pullLimit, include_scripts: true }
                                  : {}),
                                ...(shouldForceRedissect
                                  ? { force_redissect: true }
                                  : {}),
                              },
                              ch.name,
                              ch
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-[#0B0F17] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-blue-500/50 hover:text-blue-300 disabled:opacity-50 transition-colors whitespace-nowrap"
                        >
                          {activeThisType ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-400" />
                          ) : (
                            <Play className="h-3 w-3 text-slate-400" />
                          )}
                          <span>{buttonText}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Per-channel Max Videos selector */}
                  <div className="flex items-center gap-2 text-xs">
                    <label
                      htmlFor={`pull-limit-${ch.id}`}
                      className="text-slate-400 whitespace-nowrap"
                    >
                      Tarik maks:
                    </label>
                    <select
                      id={`pull-limit-${ch.id}`}
                      value={PULL_LIMIT_PRESETS.includes(pullLimit) ? pullLimit : 'custom'}
                      onChange={(e) => {
                        if (e.target.value !== 'custom') {
                          setPullLimit(ch.id, Number(e.target.value));
                        }
                      }}
                      className="rounded-md border border-slate-700 bg-[#0B0F17] px-2 py-1 font-mono text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
                    >
                      {PULL_LIMIT_PRESETS.map((n) => (
                        <option key={n} value={n}>
                          {n} video
                        </option>
                      ))}
                      {!PULL_LIMIT_PRESETS.includes(pullLimit) && (
                        <option value="custom">{pullLimit} video</option>
                      )}
                    </select>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={pullLimit}
                      onChange={(e) =>
                        setPullLimit(ch.id, Number(e.target.value) || 30)
                      }
                      aria-label={`Jumlah video scrape untuk ${ch.name}`}
                      className="w-16 rounded-md border border-slate-700 bg-[#0B0F17] px-2 py-1 font-mono text-xs tabular-nums text-slate-200 focus:border-blue-500 focus:outline-none"
                    />
                  </div>
                </div>

                {/* JobManager Component handling /jobs/{id} polling, progress bar, collapsible logs, and channel refresh */}
                {job && (
                  <JobManager
                    job={job}
                    onJobUpdate={handleJobUpdate}
                    onJobComplete={(completedJob, res) =>
                      void handleJobComplete(completedJob, res)
                    }
                    onJobError={handleJobError}
                  />
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
