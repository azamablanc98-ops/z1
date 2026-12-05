import {
  BookOpen,
  Compass,
  Database,
  FileText,
  Film,
  GitCompare,
  LayoutDashboard,
  PenTool,
  Radio,
  Settings,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { ScreenId } from '../types';

interface NavItem {
  id: ScreenId;
  label: string;
  icon: typeof LayoutDashboard;
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'channels', label: 'Channel', icon: Radio },
  { id: 'dataset', label: 'Dataset', icon: Database },
  { id: 'library', label: 'Library Skrip', icon: FileText },
  { id: 'compare', label: 'Bandingkan', icon: GitCompare },
  { id: 'bible', label: 'YT Bible', icon: BookOpen },
  { id: 'studio', label: 'Story & Script', icon: PenTool },
  { id: 'video_review', label: 'Analisis Video', icon: Film },
  { id: 'niches', label: 'Niche Picker', icon: Compass },
  { id: 'settings', label: 'Pengaturan', icon: Settings },
];

export function Sidebar() {
  const { activeScreen, setActiveScreen, channels, videos, videoDetailsMap } = useApp();

  const currentNav = activeScreen === 'video_detail' ? 'dataset' : activeScreen;
  let scriptsCount = 0;
  let knowledgeCount = 0;
  videoDetailsMap.forEach((d) => {
    if (d.transcript.trim()) scriptsCount += 1;
    if (d.dissection) knowledgeCount += 1;
  });

  return (
    <aside className="hidden md:flex md:w-60 md:shrink-0 md:flex-col border-r border-slate-800/90 bg-[#0E131D]">
      <div className="flex h-14 items-center px-5 border-b border-slate-800/90">
        <button
          type="button"
          onClick={() => setActiveScreen('dashboard')}
          className="text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
        >
          YT Bible
        </button>
      </div>

      <nav aria-label="Navigasi utama" className="flex-1 px-3 py-4 space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = currentNav === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveScreen(item.id)}
              aria-current={isActive ? 'page' : undefined}
              className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium transition-colors duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                isActive
                  ? 'bg-blue-600/15 text-blue-400 border border-blue-500/25'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </span>
              {item.id === 'channels' && (
                <span className="font-mono text-xs tabular-nums text-slate-500">
                  {channels.length}
                </span>
              )}
              {item.id === 'dataset' && (
                <span className="font-mono text-xs tabular-nums text-slate-500">
                  {videos.length}
                </span>
              )}
              {item.id === 'library' && (
                <span className="font-mono text-xs tabular-nums text-slate-500">
                  {scriptsCount}
                </span>
              )}
              {item.id === 'studio' && (
                <span className="font-mono text-xs tabular-nums text-slate-500">
                  {knowledgeCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="px-5 py-4 border-t border-slate-800/90 text-xs text-slate-500">
        <p className="text-slate-400 font-medium">Workspace Shorts</p>
        <p className="mt-0.5 tabular-nums">
          {channels.length} channel · {videos.length} video
        </p>
      </div>
    </aside>
  );
}
