import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Loader2,
  RefreshCw,
  Terminal,
  WifiOff,
} from 'lucide-react';
import { getJob } from '../api';
import { getAuthBearerToken } from '../lib/firebase';
import { JobPollResponse, JobStatus, JobType, TrackedJob } from '../types';

export interface JobManagerProps {
  job: TrackedJob;
  pollIntervalMs?: number;
  defaultLogsOpen?: boolean;
  onJobUpdate: (jobId: string, patch: Partial<TrackedJob>) => void;
  onJobComplete: (job: TrackedJob, result: JobPollResponse) => void;
  onJobError?: (job: TrackedJob, error: Error) => void;
}

const JOB_TYPE_LABELS: Record<JobType, string> = {
  scrape: 'Scrape Shorts',
  transcribe: 'Transkrip',
  score: 'Skor Relatif',
  dissect: 'Bedah Skrip',
  aggregate: 'Agregasi',
  build_bible: 'Susun Bible',
  niche: 'Riset Niche',
};

const STATUS_META: Record<
  JobStatus,
  { label: string; textClass: string; barClass: string; Icon: typeof CheckCircle2 }
> = {
  queued: {
    label: 'Antre',
    textClass: 'text-amber-400',
    barClass: 'bg-amber-500',
    Icon: Clock,
  },
  running: {
    label: 'Berjalan',
    textClass: 'text-blue-400',
    barClass: 'bg-blue-500',
    Icon: Loader2,
  },
  done: {
    label: 'Selesai',
    textClass: 'text-emerald-400',
    barClass: 'bg-emerald-500',
    Icon: CheckCircle2,
  },
  failed: {
    label: 'Gagal',
    textClass: 'text-rose-400',
    barClass: 'bg-rose-500',
    Icon: AlertTriangle,
  },
};

const MAX_WS_RECONNECTS = 5;

function describeWsClose(code: number, openedBeforeClose: boolean, reason?: string): string {
  if (!openedBeforeClose) {
    return `Koneksi WebSocket ditutup sebelum berhasil terbuka (kode ${code || 1006}).`;
  }
  switch (code) {
    case 1001:
      return 'Server atau tab menghentikan koneksi WebSocket (kode 1001).';
    case 1006:
      return 'Koneksi WebSocket terputus tiba-tiba tanpa penutupan normal (kode 1006).';
    case 1011:
      return 'Server mengalami gangguan internal saat memelihara socket (kode 1011).';
    case 1012:
    case 1013:
      return `Server sedang restart atau sibuk sementara (kode ${code}).`;
    case 4401:
      return 'Otorisasi WebSocket ditolak (kode 4401). Coba muat ulang sesi login.';
    default:
      return `Socket backend terputus (kode ${code}${reason ? `: ${reason}` : ''}).`;
  }
}

export function JobManager({
  job,
  pollIntervalMs = 2000,
  defaultLogsOpen = false,
  onJobUpdate,
  onJobComplete,
  onJobError,
}: JobManagerProps) {
  const [logsOpen, setLogsOpen] = useState(defaultLogsOpen);
  const [wsNotice, setWsNotice] = useState<{
    message: string;
    reconnecting: boolean;
    attempt: number;
    exhausted: boolean;
  } | null>(null);
  const [manualReconnectSeq, setManualReconnectSeq] = useState(0);

  const completedJobIdsRef = useRef<Set<string>>(new Set());

  const onUpdateRef = useRef(onJobUpdate);
  const onCompleteRef = useRef(onJobComplete);
  const onErrorRef = useRef(onJobError);

  useEffect(() => {
    onUpdateRef.current = onJobUpdate;
    onCompleteRef.current = onJobComplete;
    onErrorRef.current = onJobError;
  }, [onJobUpdate, onJobComplete, onJobError]);

  // Resilient WebSocket monitor with exponential backoff + guaranteed fallback polling
  useEffect(() => {
    if (job.status !== 'queued' && job.status !== 'running') {
      setWsNotice(null);
      return;
    }

    let cancelled = false;
    let activeWs: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;
    let attempt = 0;

    const cleanupSocket = () => {
      if (pingTimer !== null) {
        window.clearInterval(pingTimer);
        pingTimer = null;
      }
      if (activeWs) {
        activeWs.onopen = null;
        activeWs.onmessage = null;
        activeWs.onerror = null;
        activeWs.onclose = null;
        if (
          activeWs.readyState === WebSocket.OPEN ||
          activeWs.readyState === WebSocket.CONNECTING
        ) {
          try {
            activeWs.close(1000, 'Job manager cleanup');
          } catch {
            // Ignore close errors
          }
        }
        activeWs = null;
      }
    };

    const connectWs = async () => {
      if (cancelled) return;
      let opened = false;
      try {
        const token = await getAuthBearerToken();
        if (cancelled) return;

        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const url = `${proto}//${location.host}/ws/jobs?token=${encodeURIComponent(
          token
        )}&jobId=${encodeURIComponent(job.job_id)}`;
        const ws = new WebSocket(url);
        activeWs = ws;

        ws.onopen = () => {
          if (cancelled) {
            ws.close(1000);
            return;
          }
          opened = true;
          attempt = 0;
          setWsNotice(null);
          pingTimer = window.setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              try {
                ws.send(JSON.stringify({ type: 'ping' }));
              } catch {
                // Ignore send failures; onclose handles recovery
              }
            }
          }, 12000);
        };

        ws.onerror = () => {
          // Handled safely in onclose to prevent uncaught 'WebSocket closed without opened' errors
        };

        ws.onclose = (ev) => {
          if (pingTimer !== null) {
            window.clearInterval(pingTimer);
            pingTimer = null;
          }
          if (cancelled || ev.code === 1000) return;

          const baseDesc = describeWsClose(ev.code, opened, ev.reason);
          if (attempt < MAX_WS_RECONNECTS) {
            attempt += 1;
            const delayMs = Math.min(8000, 800 * Math.pow(2, attempt - 1));
            setWsNotice({
              message: `${baseDesc} Menyambung ulang (${attempt}/${MAX_WS_RECONNECTS}) dalam ${(
                delayMs / 1000
              ).toFixed(1)} dtk — polling Firestore tetap menjaga progres job.`,
              reconnecting: true,
              attempt,
              exhausted: false,
            });
            reconnectTimer = window.setTimeout(() => {
              void connectWs();
            }, delayMs);
          } else {
            setWsNotice({
              message: `${baseDesc} Batas percobaan ulang tercapai; job tetap dilanjutkan secara otomatis melalui polling Firestore.`,
              reconnecting: false,
              attempt,
              exhausted: true,
            });
          }
        };
      } catch (err) {
        if (cancelled) return;
        const msg =
          err instanceof Error ? err.message : 'Gagal membuka koneksi WebSocket.';
        setWsNotice({
          message: `${msg} Progres tetap disinkronkan melalui polling Firestore.`,
          reconnecting: false,
          attempt,
          exhausted: true,
        });
      }
    };

    void connectWs();

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      cleanupSocket();
    };
  }, [job.job_id, job.status, manualReconnectSeq]);

  // Primary resilient polling loop (always keeps job state consistent even if WS drops)
  useEffect(() => {
    if (job.status !== 'queued' && job.status !== 'running') {
      return;
    }

    let cancelled = false;

    const pollOnce = async () => {
      if (cancelled || completedJobIdsRef.current.has(job.job_id)) return;
      try {
        const res = await getJob(job.job_id);
        if (cancelled) return;

        onUpdateRef.current(job.job_id, {
          status: res.status,
          progress: res.progress,
          log: res.log,
        });

        if (res.status === 'done' || res.status === 'failed') {
          completedJobIdsRef.current.add(job.job_id);
          onCompleteRef.current(job, res);
        }
      } catch (err) {
        if (cancelled) return;
        const error =
          err instanceof Error ? err : new Error('Gagal melakukan polling status job.');
        completedJobIdsRef.current.add(job.job_id);
        onUpdateRef.current(job.job_id, {
          status: 'failed',
          log: [...job.log, error.message],
        });
        onErrorRef.current?.(job, error);
      }
    };

    const initialTimer = window.setTimeout(() => {
      void pollOnce();
    }, 600);

    const intervalId = window.setInterval(() => {
      void pollOnce();
    }, pollIntervalMs);

    return () => {
      cancelled = true;
      window.clearTimeout(initialTimer);
      window.clearInterval(intervalId);
    };
  }, [job.job_id, job.status, pollIntervalMs]);

  const meta = STATUS_META[job.status];
  const StatusIcon = meta.Icon;
  const clampedProgress = Math.min(100, Math.max(0, job.progress));
  const latestLogLine = job.log.length > 0 ? job.log[job.log.length - 1] : '';

  return (
    <div className="rounded-md border border-slate-800 bg-[#0B0F17] px-4 py-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-medium text-slate-200 truncate">
            Job {JOB_TYPE_LABELS[job.type] || job.type}
            {job.channel_name ? ` (${job.channel_name})` : ''}
          </span>
          <span className="text-slate-600" aria-hidden="true">
            ·
          </span>
          <span className={`inline-flex items-center gap-1 font-medium ${meta.textClass}`}>
            <StatusIcon
              className={`h-3.5 w-3.5 ${job.status === 'running' ? 'animate-spin' : ''}`}
            />
            <span>{meta.label}</span>
          </span>
          <span className="hidden sm:inline font-mono text-[11px] text-slate-500">
            #{job.job_id}
          </span>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="font-mono tabular-nums text-slate-200 font-medium">
            {clampedProgress}%
          </span>
          <button
            type="button"
            aria-expanded={logsOpen}
            onClick={() => setLogsOpen((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-slate-400 hover:bg-slate-800/70 hover:text-slate-200 transition-colors whitespace-nowrap"
          >
            <Terminal className="h-3 w-3" />
            <span>
              {logsOpen ? 'Tutup log' : `Lihat log (${job.log.length})`}
            </span>
            {logsOpen ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Progress bar */}
      <div
        role="progressbar"
        aria-valuenow={clampedProgress}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800"
      >
        <div
          className={`h-full rounded-full transition-all duration-300 ${meta.barClass}`}
          style={{ width: `${clampedProgress}%` }}
        />
      </div>

      {!logsOpen && latestLogLine && (
        <p className="text-[11px] text-slate-400 truncate" title={latestLogLine}>
          {latestLogLine}
        </p>
      )}

      {/* Informative WebSocket recovery / fallback alert when socket closes unexpectedly */}
      {wsNotice && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200"
        >
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <WifiOff className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{wsNotice.message}</span>
          </div>
          {wsNotice.exhausted && (
            <button
              type="button"
              onClick={() => setManualReconnectSeq((n) => n + 1)}
              className="inline-flex items-center gap-1 rounded border border-amber-400/40 bg-amber-500/15 px-2 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/25 shrink-0"
            >
              <RefreshCw className="h-3 w-3" />
              <span>Sambung Ulang WS</span>
            </button>
          )}
        </div>
      )}

      {/* Collapsible debug log viewer */}
      {logsOpen && (
        <div className="mt-2 max-h-44 overflow-y-auto rounded border border-slate-800/90 bg-[#070A10] p-3 font-mono text-xs text-slate-300 space-y-1">
          {job.log.length === 0 ? (
            <p className="text-slate-500">Belum ada output log.</p>
          ) : (
            job.log.map((line, idx) => (
              <div key={idx} className="flex items-start gap-2.5 leading-relaxed">
                <span className="select-none text-[11px] text-slate-600 tabular-nums shrink-0">
                  {String(idx + 1).padStart(2, '0')}
                </span>
                <span className="break-words text-slate-300">{line}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
