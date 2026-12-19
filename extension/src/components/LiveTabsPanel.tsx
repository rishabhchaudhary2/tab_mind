import { useState } from 'react';
import {
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  Save,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import type { LiveTab } from '../types/index';
import { NewWorkspaceModal } from './NewWorkspaceModal';

const domainColors: string[] = [
  'purple', 'blue', 'red', 'orange', 'yellow', 'green', 'cyan', 'pink',
];

const colorMap: Record<string, { bg: string; text: string }> = {
  purple: { bg: 'bg-purple-500/15', text: 'text-purple-400' },
  blue:   { bg: 'bg-blue-500/15',   text: 'text-blue-400' },
  red:    { bg: 'bg-red-500/15',    text: 'text-red-400' },
  orange: { bg: 'bg-orange-500/15', text: 'text-orange-400' },
  yellow: { bg: 'bg-yellow-500/15', text: 'text-yellow-400' },
  green:  { bg: 'bg-green-500/15',  text: 'text-green-400' },
  cyan:   { bg: 'bg-cyan-500/15',   text: 'text-cyan-400' },
  pink:   { bg: 'bg-pink-500/15',   text: 'text-pink-400' },
};

function getColorForDomain(domain: string): string {
  const hash = domain.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
  return domainColors[hash % domainColors.length];
}

function FaviconOrFallback({ tab }: { tab: LiveTab }) {
  const [imgFailed, setImgFailed] = useState(false);
  const colors = colorMap[getColorForDomain(tab.domain)] || colorMap.purple;

  if (tab.favIconUrl && !imgFailed) {
    return (
      <div className={`w-8 h-8 rounded-full flex-shrink-0 flex items-center justify-center overflow-hidden ${colors.bg}`}>
        <img
          src={tab.favIconUrl}
          alt=""
          className="w-4 h-4 object-contain"
          onError={() => setImgFailed(true)}
        />
      </div>
    );
  }

  return (
    <div
      className={`w-8 h-8 rounded-full flex-shrink-0 flex items-center justify-center text-xs font-semibold ${colors.bg} ${colors.text}`}
    >
      {tab.domain.charAt(0).toUpperCase()}
    </div>
  );
}

export function LiveTabsPanel() {
  const {
    liveGroupedTabs,
    liveTabsLoading,
    refreshLiveTabs,
    searchQuery,
    saveCurrentTabsAsWorkspace,
  } = useApp();
  const [showSaveModal, setShowSaveModal] = useState(false);

  const normalizedSearch = searchQuery.trim().toLowerCase();

  const handleOpenTab = (url: string) => {
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  // Flatten all open browser tabs into a single list (no domain folder cards).
  const allTabs: LiveTab[] = Object.values(liveGroupedTabs).flat();

  const visibleTabs = allTabs.filter((tab) => {
    if (!normalizedSearch) return true;
    return (
      tab.title.toLowerCase().includes(normalizedSearch) ||
      tab.url.toLowerCase().includes(normalizedSearch) ||
      tab.domain.toLowerCase().includes(normalizedSearch)
    );
  });

  return (
    <>
      <main className="flex-1 bg-dark-bg flex flex-col min-w-0 overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-dark-border bg-dark-card flex items-center justify-between flex-shrink-0">
          <div>
            <div className="flex items-center gap-2">
              <div className="w-2 h-2 rounded-full bg-green-400 animate-pulse" />
              <h2 className="text-base font-semibold text-white">Live Browser Tabs</h2>
              {liveTabsLoading && (
                <Loader2 className="w-3.5 h-3.5 text-gray-500 animate-spin" />
              )}
            </div>
            <p className="text-xs text-gray-500 mt-0.5">
              {allTabs.length} tab{allTabs.length !== 1 ? 's' : ''} currently open
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={refreshLiveTabs}
              className="p-2 hover:bg-dark-hover rounded-lg transition-colors text-gray-400 hover:text-gray-200"
              title="Refresh live tabs"
            >
              <RefreshCw className={`w-4 h-4 ${liveTabsLoading ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={() => setShowSaveModal(true)}
              disabled={allTabs.length === 0}
              className="px-3 py-1.5 rounded-lg bg-primary/10 text-primary text-sm font-medium hover:bg-primary/20 transition-colors flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Save className="w-3.5 h-3.5" />
              Save as Workspace
            </button>
          </div>
        </div>

        {/* Flat list of all open tabs */}
        <div className="flex-1 overflow-y-auto py-2 px-4">
          {liveTabsLoading && allTabs.length === 0 ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-center">
                <Loader2 className="w-8 h-8 text-gray-600 animate-spin mx-auto mb-3" />
                <p className="text-sm text-gray-500">Loading live tabs...</p>
              </div>
            </div>
          ) : visibleTabs.length === 0 ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-center">
                <div className="w-16 h-16 rounded-2xl bg-dark-card mx-auto mb-4 flex items-center justify-center">
                  <Globe className="w-7 h-7 text-gray-600" />
                </div>
                <h3 className="text-base font-medium text-gray-300 mb-2">
                  {allTabs.length === 0 ? 'No open tabs detected' : 'No matching tabs'}
                </h3>
                <p className="text-sm text-gray-500 max-w-xs mx-auto">
                  {allTabs.length === 0
                    ? 'Open some browser tabs and click refresh to see them here.'
                    : 'Try a different search query.'}
                </p>
                {allTabs.length === 0 && (
                  <button
                    onClick={refreshLiveTabs}
                    className="mt-4 px-4 py-2 rounded-lg bg-dark-card border border-dark-border text-sm text-gray-400 hover:text-gray-200 hover:bg-dark-hover transition-all flex items-center gap-2 mx-auto"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Refresh
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-1">
              {visibleTabs.map((tab) => (
                <div
                  key={tab.id}
                  onClick={() => handleOpenTab(tab.url)}
                  className="group px-3 py-2.5 rounded-lg flex items-center gap-3 hover:bg-dark-card cursor-pointer transition-colors"
                >
                  <FaviconOrFallback tab={tab} />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-200 truncate leading-5">
                      {tab.title || 'Untitled'}
                    </p>
                    <p className="text-xs text-gray-500 truncate">{tab.url}</p>
                  </div>
                  <ExternalLink className="w-3.5 h-3.5 text-gray-500 opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0" />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        {visibleTabs.length > 0 && (
          <div className="px-6 py-3 border-t border-dark-border bg-dark-card flex items-center justify-between flex-shrink-0">
            <span className="text-xs text-gray-500">
              Showing {visibleTabs.length} of {allTabs.length} open tabs &middot; auto-updates
            </span>
            <button
              onClick={() => setShowSaveModal(true)}
              className="px-3 py-1.5 rounded-lg bg-primary/10 text-primary text-xs font-medium hover:bg-primary/20 transition-colors flex items-center gap-1.5"
            >
              <Save className="w-3 h-3" />
              Save as Workspace
            </button>
          </div>
        )}
      </main>

      <NewWorkspaceModal
        isOpen={showSaveModal}
        onClose={() => setShowSaveModal(false)}
        title="Save Live Tabs as Workspace"
        submitLabel="Save Workspace"
        onCreate={(name, color) => {
          void saveCurrentTabsAsWorkspace(name, color).then(() => {
            setShowSaveModal(false);
          });
        }}
      />
    </>
  );
}
