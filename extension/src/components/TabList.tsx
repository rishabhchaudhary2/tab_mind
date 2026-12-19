import { useState } from 'react';
import {
  Bookmark,
  ChevronsRight,
  ExternalLink,
  Folder as FolderIcon,
  GripVertical,
  Play,
  Trash2,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import type { Folder, Tab } from '../types/index';
import { ContextMenu } from './ContextMenu';
import { DeleteConfirmModal } from './DeleteConfirmModal';

function collectFolderTabs(folder: Folder): Tab[] {
  const result: Tab[] = [...folder.tabs];
  for (const child of folder.children) {
    result.push(...collectFolderTabs(child));
  }
  return result;
}

export function TabList() {
  const {
    activeWorkspace,
    activeFolder,
    searchQuery,
    removeTab,
    openAllTabs,
    deleteFolder,
    selectFolder,
    canEdit,
  } = useApp();
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [tabToDelete, setTabToDelete] = useState<Tab | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    isOpen: boolean;
    position: { x: number; y: number };
    tab: Tab | null;
  }>({ isOpen: false, position: { x: 0, y: 0 }, tab: null });

  const folderIconColors: Record<string, { bg: string; text: string }> = {
    purple: { bg: 'bg-purple-500/20', text: 'text-purple-400' },
    blue: { bg: 'bg-blue-500/20', text: 'text-blue-400' },
    red: { bg: 'bg-red-500/20', text: 'text-red-400' },
    orange: { bg: 'bg-orange-500/20', text: 'text-orange-400' },
    yellow: { bg: 'bg-yellow-500/20', text: 'text-yellow-400' },
    green: { bg: 'bg-green-500/20', text: 'text-green-400' },
    cyan: { bg: 'bg-cyan-500/20', text: 'text-cyan-400' },
    pink: { bg: 'bg-pink-500/20', text: 'text-pink-400' },
  };

  if (!activeWorkspace || !activeFolder) {
    return (
      <main className="flex-1 bg-dark-bg flex items-center justify-center">
        <div className="text-center">
          <div className="w-16 h-16 rounded-2xl bg-dark-card mx-auto mb-4 flex items-center justify-center text-gray-400">
            <FolderIcon className="w-7 h-7" />
          </div>
          <h3 className="text-lg font-medium text-gray-300 mb-2">Select a folder</h3>
          <p className="text-sm text-gray-500">Choose a folder from the middle column to view its tabs</p>
        </div>
      </main>
    );
  }

  const iconColors = folderIconColors[activeFolder.color] || folderIconColors.purple;
  const allFolderTabs = collectFolderTabs(activeFolder);
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const visibleTabs = allFolderTabs.filter((tab) => {
    if (!normalizedSearch) {
      return true;
    }

    return (
      tab.title.toLowerCase().includes(normalizedSearch) ||
      tab.url.toLowerCase().includes(normalizedSearch) ||
      tab.domain.toLowerCase().includes(normalizedSearch)
    );
  });

  const getFaviconColor = (domain: string) => {
    const colors = ['purple', 'blue', 'cyan', 'orange', 'green', 'pink'];
    const hash = domain.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
    return colors[hash % colors.length];
  };

  const handleOpenTab = (url: string) => {
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleOpenAll = () => {
    openAllTabs(activeFolder);
  };

  const handleContextMenu = (e: React.MouseEvent, tab: Tab) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      isOpen: true,
      position: { x: e.clientX, y: e.clientY },
      tab,
    });
  };

  const handleDeleteTab = (tab: Tab) => {
    setTabToDelete(tab);
    setShowDeleteConfirm(true);
  };

  return (
    <>
      <main className="flex-1 bg-dark-bg flex flex-col min-w-0 min-h-0 overflow-hidden">
        <div className="p-4 border-b border-dark-border flex-shrink-0">
          <div className="flex items-center gap-1.5 text-xs text-gray-500 mb-3">
            <span>{activeWorkspace.name}</span>
            <ChevronsRight className="w-3 h-3" />
            <span className="text-gray-400">{activeFolder.name}</span>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className={`w-12 h-12 rounded-xl ${iconColors.bg} flex items-center justify-center flex-shrink-0`}>
                <FolderIcon className={`w-6 h-6 ${iconColors.text}`} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-semibold text-white truncate">{activeFolder.name}</h2>
                </div>
                <p className="text-xs text-gray-500">
                  {visibleTabs.length} of {allFolderTabs.length} tabs
                  {activeFolder.children.length > 0 ? ' (including subfolders)' : ''}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={handleOpenAll}
                disabled={visibleTabs.length === 0}
                className="px-3 py-1.5 rounded-lg bg-green-500/10 text-green-400 text-sm font-medium hover:bg-green-500/20 transition-colors flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Play className="w-3.5 h-3.5" />
                Open All
              </button>
            </div>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto py-2">
          {visibleTabs.length === 0 ? (
            <div className="flex items-center justify-center h-full">
              <div className="text-center">
                <div className="w-12 h-12 rounded-xl bg-dark-card mx-auto mb-3 flex items-center justify-center">
                  <Bookmark className="w-6 h-6 text-gray-500" />
                </div>
                <p className="text-sm text-gray-400 mb-1">
                  {allFolderTabs.length === 0 ? 'No tabs in this folder' : 'No matching tabs'}
                </p>
                <p className="text-xs text-gray-500">
                  {allFolderTabs.length === 0 ? 'Save tabs to organize them here' : 'Try another search query'}
                </p>
              </div>
            </div>
          ) : (
            <div className="px-4 space-y-1">
              {visibleTabs.map((tab) => {
                const faviconColor = getFaviconColor(tab.domain);

                return (
                  <div
                    key={tab.id}
                    className="group px-3 py-2.5 rounded-lg flex items-center gap-3 hover:bg-dark-card transition-colors cursor-pointer"
                    onClick={() => handleOpenTab(tab.url)}
                    onContextMenu={(e) => {
                      if (canEdit) handleContextMenu(e, tab);
                    }}
                  >
                    <div
                      className={`w-9 h-9 rounded-full flex-shrink-0 flex items-center justify-center text-sm font-medium overflow-hidden ${
                        folderIconColors[faviconColor].bg
                      } ${folderIconColors[faviconColor].text}`}
                    >
                      {tab.favicon ? (
                        <img
                          src={tab.favicon}
                          alt=""
                          className="w-5 h-5 object-contain"
                          onError={(e) => {
                            const parent = e.currentTarget.parentElement;
                            if (parent) {
                              e.currentTarget.style.display = 'none';
                              parent.textContent = tab.domain.charAt(0).toUpperCase();
                            }
                          }}
                        />
                      ) : (
                        tab.domain.charAt(0).toUpperCase()
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-medium text-gray-200 truncate">{tab.title}</h3>
                      </div>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className="text-xs text-gray-500 truncate">{tab.domain}</span>
                      </div>
                    </div>

                    {canEdit && (
                      <GripVertical className="w-4 h-4 text-gray-600 opacity-0 group-hover:opacity-100 transition-opacity cursor-grab" />
                    )}
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenTab(tab.url);
                        }}
                        className="p-1.5 hover:bg-dark-hover rounded transition-colors text-gray-400 hover:text-gray-200"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                      {canEdit && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteTab(tab);
                          }}
                          className="p-1.5 hover:bg-dark-hover rounded transition-colors text-gray-400 hover:text-red-400"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="p-4 border-t border-dark-border bg-dark-card flex-shrink-0">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-sm text-gray-400">
              {visibleTabs.length} visible of {allFolderTabs.length} tabs
            </span>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={handleOpenAll}
                disabled={visibleTabs.length === 0}
                className="px-3 py-1.5 rounded-lg bg-green-500/10 text-green-400 text-sm font-medium hover:bg-green-500/20 transition-colors flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Play className="w-3.5 h-3.5" />
                Open All
              </button>
              {canEdit && (
                <button
                  onClick={() => setShowDeleteConfirm(true)}
                  className="px-3 py-1.5 rounded-lg bg-red-500/10 text-red-400 text-sm font-medium hover:bg-red-500/20 transition-colors flex items-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete Folder
                </button>
              )}
            </div>
          </div>
        </div>
      </main>

      <DeleteConfirmModal
        isOpen={showDeleteConfirm}
        onClose={() => {
          setShowDeleteConfirm(false);
          setTabToDelete(null);
        }}
        onConfirm={() => {
          if (tabToDelete) {
            removeTab(activeWorkspace.id, tabToDelete.folderId, tabToDelete.id);
          } else if (activeFolder) {
            deleteFolder(activeWorkspace.id, activeFolder.id);
            selectFolder(null);
          }
        }}
        title={tabToDelete ? 'Delete Tab' : 'Delete Folder'}
        message={
          tabToDelete
            ? `Are you sure you want to remove "${tabToDelete.title}" from this folder?`
            : `Are you sure you want to delete "${activeFolder?.name}"? All ${allFolderTabs.length} tabs will be permanently removed.`
        }
      />

      <ContextMenu
        isOpen={contextMenu.isOpen}
        onClose={() => setContextMenu((prev) => ({ ...prev, isOpen: false }))}
        position={contextMenu.position}
        options={[
          {
            label: 'Open',
            icon: <ExternalLink className="w-3.5 h-3.5" />,
            onClick: () => {
              if (contextMenu.tab) {
                handleOpenTab(contextMenu.tab.url);
              }
            },
          },
          {
            label: 'Remove',
            icon: <X className="w-3.5 h-3.5" />,
            onClick: () => {
              if (contextMenu.tab) {
                handleDeleteTab(contextMenu.tab);
              }
            },
            danger: true,
          },
        ]}
      />
    </>
  );
}
