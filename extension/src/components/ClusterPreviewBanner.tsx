// src/components/ClusterPreviewBanner.tsx

import { Check, Loader2, Sparkles, X } from 'lucide-react';
import { useApp } from '../context/AppContext';

export function ClusterPreviewBanner() {
  const {
    clusteringStatus,
    clusterPreviewMode,
    clusterError,
    swapToRefined,
    swapToFast,
    commitCluster,
    dismissCluster,
    clearClusterError,
  } = useApp();

  if (clusteringStatus === 'idle' && !clusterError) {
    return null;
  }

  const isBusy = clusteringStatus === 'clustering' || clusteringStatus === 'saving';
  const isRefining = clusteringStatus === 'refining';
  const hasRefined = clusteringStatus === 'refined-ready';

  return (
    <div className="flex flex-col flex-shrink-0">
      {clusteringStatus !== 'idle' && (
        <div className="px-4 py-2.5 bg-purple-500/15 border-b border-purple-500/30 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {isBusy ? (
              <Loader2 className="w-4 h-4 text-purple-400 animate-spin flex-shrink-0" />
            ) : (
              <Sparkles className="w-4 h-4 text-purple-400 flex-shrink-0" />
            )}

            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              {clusteringStatus === 'clustering' && (
                <span className="text-xs font-medium text-purple-200">
                  Clustering workspace tabs...
                </span>
              )}

              {clusteringStatus === 'saving' && (
                <span className="text-xs font-medium text-purple-200">
                  Saving clustered folders to workspace...
                </span>
              )}

              {isRefining && (
                <>
                  <span className="text-xs font-medium text-purple-100">
                    Preview mode — Fast
                  </span>
                  <span className="text-xs text-purple-300/80 flex items-center gap-1">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Refining names with AI...
                  </span>
                </>
              )}

              {clusteringStatus === 'preview' && (
                <span className="text-xs font-medium text-purple-100">
                  Preview mode — Fast (editing paused until you save or discard)
                </span>
              )}

              {hasRefined && (
                <span className="text-xs font-medium text-purple-100">
                  {clusterPreviewMode === 'refined'
                    ? 'Preview mode — AI Refined'
                    : 'Preview mode — Fast (AI Refined ready)'}
                </span>
              )}
            </div>
          </div>

          {!isBusy && (
            <div className="flex items-center gap-2 flex-shrink-0">
              {isRefining && (
                <>
                  <button
                    onClick={() => void commitCluster()}
                    className="px-2.5 py-1 rounded-md text-xs font-medium bg-dark-elevated hover:bg-dark-hover text-gray-200 border border-dark-border transition-colors"
                  >
                    Save Fast Now
                  </button>
                  <button
                    disabled
                    className="px-2.5 py-1 rounded-md text-xs font-medium bg-green-600/40 text-green-100/70 flex items-center gap-1.5 cursor-not-allowed"
                  >
                    <Loader2 className="w-3 h-3 animate-spin" />
                    Refining...
                  </button>
                </>
              )}

              {!isRefining && (
                <>
                  {hasRefined && clusterPreviewMode === 'fast' && (
                    <button
                      onClick={swapToRefined}
                      className="px-2.5 py-1 rounded-md text-xs font-medium bg-purple-500/25 hover:bg-purple-500/35 text-purple-100 transition-colors"
                    >
                      Compare Refined
                    </button>
                  )}

                  {hasRefined && clusterPreviewMode === 'refined' && (
                    <button
                      onClick={swapToFast}
                      className="px-2.5 py-1 rounded-md text-xs font-medium bg-dark-elevated hover:bg-dark-hover text-gray-200 border border-dark-border transition-colors"
                    >
                      Compare Fast
                    </button>
                  )}

                  <button
                    onClick={() => void commitCluster()}
                    className="px-2.5 py-1 rounded-md text-xs font-medium bg-green-600 hover:bg-green-500 text-white flex items-center gap-1 transition-colors"
                  >
                    <Check className="w-3.5 h-3.5" />
                    {hasRefined && clusterPreviewMode === 'refined' ? 'Save Refined' : 'Save Fast'}
                  </button>
                </>
              )}

              <button
                onClick={dismissCluster}
                className="px-2.5 py-1 rounded-md text-xs font-medium bg-dark-elevated hover:bg-dark-hover text-gray-300 border border-dark-border flex items-center gap-1 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
                Discard
              </button>
            </div>
          )}
        </div>
      )}

      {clusterError && (
        <div className="px-4 py-2 bg-red-500/10 border-b border-red-500/30 flex items-center justify-between gap-3">
          <span className="text-xs text-red-300 truncate">{clusterError}</span>
          <button
            onClick={clearClusterError}
            className="p-1 rounded hover:bg-red-500/20 text-red-300 transition-colors flex-shrink-0"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
