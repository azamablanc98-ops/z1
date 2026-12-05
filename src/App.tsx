/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Loader2, LogIn } from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { ToastContainer } from './components/ToastContainer';
import { TopBar } from './components/TopBar';
import { AppProvider, useApp } from './context/AppContext';
import { BibleScreen } from './screens/BibleScreen';
import { ChannelsScreen } from './screens/ChannelsScreen';
import { CompareScreen } from './screens/CompareScreen';
import { DashboardScreen } from './screens/DashboardScreen';
import { DatasetScreen } from './screens/DatasetScreen';
import { LibraryScreen } from './screens/LibraryScreen';
import { NichesScreen } from './screens/NichesScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { StudioScreen } from './screens/StudioScreen';
import { VideoDetailScreen } from './screens/VideoDetailScreen';
import { VideoReviewScreen } from './screens/VideoReviewScreen';

function WorkspaceShell() {
  const { user, authLoading, loginWithGoogle, activeScreen } = useApp();

  if (authLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0B0F17] text-slate-300">
        <div className="flex items-center gap-2.5 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-blue-400" />
          <span>Memeriksa sesi akun...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0B0F17] p-4 text-slate-100">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#111622] p-7 space-y-5">
          <div>
            <p className="text-xs font-mono uppercase tracking-wider text-blue-400">
              YT Bible Workspace
            </p>
            <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-100">
              Analisis Skrip YouTube Shorts
            </h1>
            <p className="mt-2 text-sm text-slate-400 leading-relaxed">
              Masuk dengan akun Google Anda untuk menyimpan daftar channel, dataset Shorts, transkrip, hasil bedah naskah, dan YT Bible pribadi Anda secara persisten.
            </p>
          </div>

          <button
            type="button"
            onClick={() => void loginWithGoogle()}
            className="w-full inline-flex items-center justify-center gap-2.5 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-500 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <LogIn className="h-4 w-4" />
            <span>Masuk dengan Google</span>
          </button>
        </div>
        <ToastContainer />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex bg-[#0B0F17] text-slate-100">
      <Sidebar />
      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar />
        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {activeScreen === 'dashboard' && <DashboardScreen />}
          {activeScreen === 'channels' && <ChannelsScreen />}
          {activeScreen === 'dataset' && <DatasetScreen />}
          {activeScreen === 'library' && <LibraryScreen />}
          {activeScreen === 'video_detail' && <VideoDetailScreen />}
          {activeScreen === 'video_review' && <VideoReviewScreen />}
          {activeScreen === 'compare' && <CompareScreen />}
          {activeScreen === 'bible' && <BibleScreen />}
          {activeScreen === 'niches' && <NichesScreen />}
          {activeScreen === 'studio' && <StudioScreen />}
          {activeScreen === 'settings' && <SettingsScreen />}
        </main>
      </div>
      <ToastContainer />
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <WorkspaceShell />
    </AppProvider>
  );
}
