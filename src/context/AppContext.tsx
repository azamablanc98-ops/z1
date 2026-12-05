import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import {
  addChannel as apiAddChannel,
  DEFAULT_SETTINGS,
  deleteChannel as apiDeleteChannel,
  getGeminiQuotaStatus,
  importVerifiedStarterDataset,
  startRealJob,
  subscribeGeminiQuotaRefresh,
  updateChannel as apiUpdateChannel,
  verifyChannel as apiVerifyChannel,
} from '../api';
import { auth, signInWithGoogle, signOutUser } from '../lib/firebase';
import {
  saveUserSettings,
  subscribeChannels,
  subscribeJobs,
  subscribeNiches,
  subscribeUserSettings,
  subscribeVideoDetails,
  subscribeVideos,
  syncPrivateUserProfile,
} from '../lib/firestoreStore';
import {
  AddChannelPayload,
  AppSettings,
  Channel,
  GeminiQuotaSnapshot,
  JobPollResponse,
  JobType,
  NicheItem,
  ScreenId,
  ScriptRevisionDraft,
  StartJobPayload,
  ToastMessage,
  TrackedJob,
  VerifyChannelResult,
  VideoDetailRecord,
  VideoSummary,
} from '../types';

interface AppContextValue {
  user: User | null;
  authLoading: boolean;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  activeScreen: ScreenId;
  setActiveScreen: (screen: ScreenId) => void;
  bibleTab: 'playbook' | 'viral_guidelines' | 'flop_audit';
  setBibleTab: (tab: 'playbook' | 'viral_guidelines' | 'flop_audit') => void;
  openViralGuidelinesScreen: () => void;
  openFlopAuditScreen: () => void;
  selectedVideoId: string | null;
  openVideoDetail: (videoId: string) => void;
  scriptRevisionDraft: ScriptRevisionDraft | null;
  setScriptRevisionDraft: (draft: ScriptRevisionDraft | null) => void;
  openScriptReviser: (draft: ScriptRevisionDraft) => void;
  geminiQuota: GeminiQuotaSnapshot | null;
  quotaLoading: boolean;
  refreshGeminiQuota: () => Promise<void>;
  settings: AppSettings;
  updateSettings: (next: AppSettings) => Promise<void>;
  channels: Channel[];
  videos: VideoSummary[];
  videoDetailsMap: Map<string, VideoDetailRecord>;
  niches: NicheItem[];
  loadingData: boolean;
  importingStarter: boolean;
  importStarterData: () => Promise<void>;
  verifyChannel: (url: string) => Promise<VerifyChannelResult>;
  addChannel: (payload: string | AddChannelPayload) => Promise<Channel>;
  updateChannel: (
    id: string,
    patch: Partial<Pick<Channel, 'name' | 'description' | 'niche'>>
  ) => Promise<Channel>;
  removeChannel: (id: string) => Promise<void>;
  recentJobs: TrackedJob[];
  activeChannelJobs: Record<string, TrackedJob>;
  triggerJob: (
    payload: StartJobPayload,
    channelName?: string,
    channelOverride?: Channel
  ) => Promise<TrackedJob | null>;
  handleJobUpdate: (jobId: string, patch: Partial<TrackedJob>) => void;
  handleJobComplete: (job: TrackedJob, result: JobPollResponse) => Promise<void>;
  handleJobError: (job: TrackedJob, error: Error) => void;
  toasts: ToastMessage[];
  pushToast: (toast: Omit<ToastMessage, 'id'>) => void;
  dismissToast: (id: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

const ACTIVE_SCREEN_KEY = 'yt_bible_active_screen_v2';

const JOB_LABELS: Record<JobType, string> = {
  scrape: 'Scrape Shorts',
  transcribe: 'Ekstrak Transkrip',
  score: 'Hitung Skor',
  dissect: 'Bedah Skrip',
  aggregate: 'Agregasi Data',
  build_bible: 'Susun Bible',
  niche: 'Analisis Niche',
};

const VALID_SCREENS: ScreenId[] = [
  'dashboard',
  'channels',
  'dataset',
  'library',
  'video_detail',
  'video_review',
  'compare',
  'bible',
  'niches',
  'studio',
  'settings',
];

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(true);

  const [activeScreen, setActiveScreenState] = useState<ScreenId>(() => {
    try {
      const saved = localStorage.getItem(ACTIVE_SCREEN_KEY) as ScreenId | null;
      if (saved && VALID_SCREENS.includes(saved) && saved !== 'video_detail') {
        return saved;
      }
    } catch {
      // Ignore
    }
    return 'dashboard';
  });

  const [bibleTab, setBibleTab] = useState<'playbook' | 'viral_guidelines' | 'flop_audit'>(
    'playbook'
  );
  const [selectedVideoId, setSelectedVideoId] = useState<string | null>(null);
  const [scriptRevisionDraft, setScriptRevisionDraft] = useState<ScriptRevisionDraft | null>(
    null
  );
  const [geminiQuota, setGeminiQuota] = useState<GeminiQuotaSnapshot | null>(null);
  const [quotaLoading, setQuotaLoading] = useState<boolean>(false);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [videos, setVideos] = useState<VideoSummary[]>([]);
  const [videoDetailsMap, setVideoDetailsMap] = useState<Map<string, VideoDetailRecord>>(
    () => new Map()
  );
  const [niches, setNiches] = useState<NicheItem[]>([]);
  const [recentJobs, setRecentJobs] = useState<TrackedJob[]>([]);
  const [loadingData, setLoadingData] = useState<boolean>(false);
  const [importingStarter, setImportingStarter] = useState<boolean>(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const channelsRef = useRef<Channel[]>(channels);
  const videosRef = useRef<VideoSummary[]>(videos);
  const settingsRef = useRef<AppSettings>(settings);
  channelsRef.current = channels;
  videosRef.current = videos;
  settingsRef.current = settings;

  const setActiveScreen = useCallback((screen: ScreenId) => {
    setActiveScreenState(screen);
    try {
      localStorage.setItem(ACTIVE_SCREEN_KEY, screen);
    } catch {
      // Ignore
    }
  }, []);

  const openViralGuidelinesScreen = useCallback(() => {
    setBibleTab('viral_guidelines');
    setActiveScreen('bible');
  }, [setActiveScreen]);

  const openFlopAuditScreen = useCallback(() => {
    setBibleTab('flop_audit');
    setActiveScreen('bible');
  }, [setActiveScreen]);

  const openVideoDetail = useCallback(
    (videoId: string) => {
      setSelectedVideoId(videoId);
      setActiveScreen('video_detail');
    },
    [setActiveScreen]
  );

  const openScriptReviser = useCallback(
    (draft: ScriptRevisionDraft) => {
      setScriptRevisionDraft(draft);
      setActiveScreen('studio');
    },
    [setActiveScreen]
  );

  const refreshGeminiQuota = useCallback(async () => {
    if (!auth.currentUser) {
      setGeminiQuota(null);
      return;
    }
    setQuotaLoading(true);
    try {
      const snap = await getGeminiQuotaStatus();
      setGeminiQuota(snap);
    } catch {
      // Non-fatal quota status fetch error
    } finally {
      setQuotaLoading(false);
    }
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((toast: Omit<ToastMessage, 'id'>) => {
    const id = `toast_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5500);
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthLoading(false);
      if (nextUser) {
        try {
          await syncPrivateUserProfile(nextUser);
        } catch (err) {
          pushToast({
            type: 'error',
            title: 'Gagal menyinkronkan profil',
            message: err instanceof Error ? err.message : 'Periksa koneksi Firebase.',
          });
        }
      } else {
        setChannels([]);
        setVideos([]);
        setVideoDetailsMap(new Map());
        setNiches([]);
        setRecentJobs([]);
        setGeminiQuota(null);
        setScriptRevisionDraft(null);
        setSettings(DEFAULT_SETTINGS);
      }
    });
    return unsub;
  }, [pushToast]);

  useEffect(() => {
    if (!user) return;
    void refreshGeminiQuota();

    let debounceTimer: number | null = null;
    const unsubQuota = subscribeGeminiQuotaRefresh(() => {
      if (debounceTimer) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        void refreshGeminiQuota();
      }, 250);
    });

    return () => {
      unsubQuota();
      if (debounceTimer) window.clearTimeout(debounceTimer);
    };
  }, [user, refreshGeminiQuota]);

  useEffect(() => {
    if (!user || !geminiQuota) return;
    const hasActiveWindow =
      geminiQuota.totals.requestsLastMinute > 0 ||
      geminiQuota.totals.activeCooldownCount > 0;
    if (!hasActiveWindow) return;

    const minCooldownSec = geminiQuota.models.reduce((min, m) => {
      if (m.cooldownRemainingSec > 0) {
        return min === 0 ? m.cooldownRemainingSec : Math.min(min, m.cooldownRemainingSec);
      }
      return min;
    }, 0);

    const delayMs =
      minCooldownSec > 0 ? Math.min(46000, (minCooldownSec + 1) * 1000) : 25000;
    const timer = window.setTimeout(() => {
      void refreshGeminiQuota();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [user, geminiQuota, refreshGeminiQuota]);

  useEffect(() => {
    if (!user) return;
    setLoadingData(true);

    let gotChannels = false;
    let gotVideos = false;
    const checkDone = () => {
      if (gotChannels && gotVideos) {
        setLoadingData(false);
      }
    };

    const unsubSettings = subscribeUserSettings(user.uid, setSettings);
    const unsubChannels = subscribeChannels(user.uid, (list) => {
      setChannels(list);
      gotChannels = true;
      checkDone();
    });
    const unsubVideos = subscribeVideos(user.uid, (list) => {
      setVideos(list);
      gotVideos = true;
      checkDone();
    });
    const unsubVideoDetails = subscribeVideoDetails(user.uid, setVideoDetailsMap);
    const unsubJobs = subscribeJobs(user.uid, setRecentJobs);
    const unsubNiches = subscribeNiches(user.uid, setNiches);

    return () => {
      unsubSettings();
      unsubChannels();
      unsubVideos();
      unsubVideoDetails();
      unsubJobs();
      unsubNiches();
    };
  }, [user]);

  const loginWithGoogle = useCallback(async () => {
    try {
      await signInWithGoogle();
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal masuk dengan Google',
        message: err instanceof Error ? err.message : 'Popup login ditutup atau diblokir.',
      });
    }
  }, [pushToast]);

  const logout = useCallback(async () => {
    await signOutUser();
    setActiveScreen('dashboard');
  }, [setActiveScreen]);

  const importStarterData = useCallback(async () => {
    setImportingStarter(true);
    try {
      const res = await importVerifiedStarterDataset();
      pushToast({
        type: 'success',
        title: 'Dataset terverifikasi dimuat ke Firestore',
        message: `${res.channelsCount} channel dan ${res.videosCount} Shorts asli berhasil disimpan.`,
      });
    } catch (err) {
      pushToast({
        type: 'error',
        title: 'Gagal mengimpor dataset starter',
        message: err instanceof Error ? err.message : 'Terjadi kesalahan Firestore.',
      });
    } finally {
      setImportingStarter(false);
    }
  }, [pushToast]);

  const updateSettings = useCallback(
    async (next: AppSettings) => {
      if (!user) return;
      await saveUserSettings(user.uid, next);
      setSettings(next);
    },
    [user]
  );

  const verifyChannel = useCallback(
    async (url: string): Promise<VerifyChannelResult> => {
      try {
        return await apiVerifyChannel(url);
      } catch (err) {
        pushToast({
          type: 'error',
          title: 'URL channel tidak valid',
          message: err instanceof Error ? err.message : 'Periksa format URL YouTube.',
        });
        throw err;
      }
    },
    [pushToast]
  );

  const addChannel = useCallback(
    async (payload: string | AddChannelPayload): Promise<Channel> => {
      try {
        const created = await apiAddChannel(payload, channelsRef.current);
        const nextChannels = [
          created,
          ...channelsRef.current.filter((c) => c.id !== created.id),
        ];
        channelsRef.current = nextChannels;
        setChannels(nextChannels);
        pushToast({
          type: 'success',
          title: 'Channel disimpan ke Firestore',
          message: `${created.name} (${created.handle}) · ${created.niche}`,
        });
        return created;
      } catch (err) {
        pushToast({
          type: 'error',
          title: 'Gagal menambah channel',
          message: err instanceof Error ? err.message : 'Periksa URL channel YouTube.',
        });
        throw err;
      }
    },
    [pushToast]
  );

  const updateChannel = useCallback(
    async (
      id: string,
      patch: Partial<Pick<Channel, 'name' | 'description' | 'niche'>>
    ): Promise<Channel> => {
      const target = channels.find((c) => c.id === id);
      if (!target) throw new Error('Channel tidak ditemukan.');
      try {
        const updated = await apiUpdateChannel(target, patch);
        pushToast({
          type: 'success',
          title: 'Info channel diperbarui',
          message: `${updated.name} · ${updated.niche}`,
        });
        return updated;
      } catch (err) {
        pushToast({
          type: 'error',
          title: 'Gagal memperbarui channel',
          message: err instanceof Error ? err.message : 'Silakan coba lagi.',
        });
        throw err;
      }
    },
    [channels, pushToast]
  );

  const removeChannel = useCallback(
    async (id: string): Promise<void> => {
      const target = channels.find((c) => c.id === id);
      try {
        await apiDeleteChannel(id, videos);
        pushToast({
          type: 'info',
          title: 'Channel dihapus',
          message: target ? `${target.name} dihapus dari Firestore.` : undefined,
        });
      } catch (err) {
        pushToast({
          type: 'error',
          title: 'Gagal menghapus channel',
          message: err instanceof Error ? err.message : 'Silakan coba lagi.',
        });
        throw err;
      }
    },
    [channels, videos, pushToast]
  );

  const handleJobUpdate = useCallback((jobId: string, patch: Partial<TrackedJob>) => {
    setRecentJobs((prev) =>
      prev.map((j) =>
        j.job_id === jobId ? { ...j, ...patch, updated_at: new Date().toISOString() } : j
      )
    );
  }, []);

  const handleJobComplete = useCallback(
    async (job: TrackedJob, result: JobPollResponse) => {
      if (result.status === 'done') {
        pushToast({
          type: 'success',
          title: `${JOB_LABELS[job.type]} selesai`,
          message: job.channel_name
            ? `Data untuk ${job.channel_name} telah diperbarui di Firestore.`
            : 'Pipeline berhasil diselesaikan.',
        });
      } else {
        pushToast({
          type: 'error',
          title: `${JOB_LABELS[job.type]} gagal`,
          message:
            result.log[result.log.length - 1] ||
            'Periksa log job untuk melihat penyebab error.',
        });
      }
    },
    [pushToast]
  );

  const handleJobError = useCallback(
    (job: TrackedJob, error: Error) => {
      pushToast({
        type: 'error',
        title: `Polling ${JOB_LABELS[job.type]} terhenti`,
        message: error.message,
      });
    },
    [pushToast]
  );

  const triggerJob = useCallback(
    async (
      payload: StartJobPayload,
      channelName?: string,
      channelOverride?: Channel
    ): Promise<TrackedJob | null> => {
      try {
        const { job_id } = await startRealJob(payload, {
          channels: channelsRef.current,
          videos: videosRef.current,
          settings: settingsRef.current,
          channelOverride,
        });
        const now = new Date().toISOString();
        const createdJob: TrackedJob = {
          job_id,
          type: payload.type,
          channel_id: payload.channel_id,
          channel_name: channelName || channelOverride?.name,
          niche: payload.niche,
          status: 'queued',
          progress: 5,
          log: [`Job ${job_id} dimulai...`],
          created_at: now,
          updated_at: now,
        };
        setRecentJobs((prev) => [
          createdJob,
          ...prev.filter((j) => j.job_id !== createdJob.job_id),
        ]);
        return createdJob;
      } catch (err) {
        pushToast({
          type: 'error',
          title: 'Gagal memulai job',
          message: err instanceof Error ? err.message : 'Permintaan job gagal.',
        });
        return null;
      }
    },
    [pushToast]
  );

  const activeChannelJobs: Record<string, TrackedJob> = {};
  for (const job of recentJobs) {
    if (job.channel_id && !activeChannelJobs[job.channel_id]) {
      activeChannelJobs[job.channel_id] = job;
    }
  }

  return (
    <AppContext.Provider
      value={{
        user,
        authLoading,
        loginWithGoogle,
        logout,
        activeScreen,
        setActiveScreen,
        bibleTab,
        setBibleTab,
        openViralGuidelinesScreen,
        openFlopAuditScreen,
        selectedVideoId,
        openVideoDetail,
        scriptRevisionDraft,
        setScriptRevisionDraft,
        openScriptReviser,
        geminiQuota,
        quotaLoading,
        refreshGeminiQuota,
        settings,
        updateSettings,
        channels,
        videos,
        videoDetailsMap,
        niches,
        loadingData,
        importingStarter,
        importStarterData,
        verifyChannel,
        addChannel,
        updateChannel,
        removeChannel,
        recentJobs,
        activeChannelJobs,
        triggerJob,
        handleJobUpdate,
        handleJobComplete,
        handleJobError,
        toasts,
        pushToast,
        dismissToast,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp harus digunakan di dalam AppProvider');
  }
  return ctx;
}
