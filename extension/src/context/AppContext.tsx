import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { User } from '@supabase/supabase-js';
import type { Folder, LiveTab, Tab, Workspace } from '../types';
import { getSupabaseClient, isSupabaseConfigured } from '../services/supabase/client';
import {
  commitClusterTree,
  createFolderRow,
  createTabRow,
  createWorkspaceRow,
  deleteFolderRow,
  deleteTabRow,
  deleteWorkspaceRow,
  fetchMyRoles,
  fetchWorkspaces,
  renameFolderRow,
  renameWorkspaceRow,
  saveWorkspaceColor,
} from '../services/supabase/store';
import {
  joinWorkspace,
  leaveWorkspace,
  onFolderChange,
  onTabChange,
  setCurrentUser,
} from '../services/realtime';
import {
  apiTreeToFolders,
  collectAllTabs,
  countFoldersInTree,
  countTabsInTree,
  fetchClusterJobStatus,
  startClusteringRequest,
} from '../services/clustering';

// Shape UI callers pass when adding a tab — only the fields they know.
// The store fills in workspace_id, folder_id, position_key, version.
type NewTabInput = Pick<Tab, 'title' | 'url' | 'favicon'>;

export type ClusteringStatus =
  | 'idle'
  | 'clustering'
  | 'refining'
  | 'refined-ready'
  | 'preview'
  | 'saving';

export type ClusterPreviewMode = 'fast' | 'refined';

interface AppContextType {
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  activeFolder: Folder | null;
  searchQuery: string;
  user: User | null;
  authLoading: boolean;
  dataLoading: boolean;
  authError: string | null;
  /** Live browser tabs grouped by domain, auto-refreshed on every tab event */
  liveGroupedTabs: Record<string, LiveTab[]>;
  liveTabsLoading: boolean;
  selectWorkspace: (workspace: Workspace | null) => void;
  selectFolder: (folder: Folder | null) => void;
  createWorkspace: (name: string, color: string) => void;
  deleteWorkspace: (workspaceId: string) => void;
  renameWorkspace: (workspaceId: string, newName: string) => void;
  changeWorkspaceColor: (workspaceId: string, color: Workspace['color']) => void;
  createFolder: (workspaceId: string, name: string, color: string) => void;
  deleteFolder: (workspaceId: string, folderId: string) => void;
  renameFolder: (workspaceId: string, folderId: string, newName: string) => void;
  addTab: (workspaceId: string, folderId: string, tab: NewTabInput) => void;
  removeTab: (workspaceId: string, folderId: string, tabId: string) => void;
  openAllTabs: (folder: Folder) => void;
  setSearchQuery: (query: string) => void;
  moveFolderTabs: (sourceFolder: Folder, targetFolderId: string, targetWorkspaceId: string) => void;
  /** Save current live browser tabs as a named Supabase workspace */
  saveCurrentTabsAsWorkspace: (name: string, color: string) => Promise<void>;
  /** Manually refresh live tabs from the background */
  refreshLiveTabs: () => void;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshWorkspaces: (selectWorkspaceId?: string) => Promise<void>;

  myRoles: Record<string, 'owner' | 'editor' | 'viewer'>;
  currentRole: 'owner' | 'editor' | 'viewer' | null;
  canEdit: boolean;

  // Clustering preview flow (Part D)
  clusteringStatus: ClusteringStatus;
  clusterPreviewMode: ClusterPreviewMode;
  clusterError: string | null;
  isClusterPreview: boolean;
  startCluster: (workspaceId: string) => Promise<void>;
  swapToRefined: () => void;
  swapToFast: () => void;
  commitCluster: () => Promise<void>;
  dismissCluster: () => void;
  clearClusterError: () => void;
}

const AppContext = createContext<AppContextType | null>(null);

const folderColorOptions: Folder['color'][] = [
  'purple',
  'blue',
  'red',
  'orange',
  'yellow',
  'green',
  'cyan',
  'pink',
];

const CLUSTER_POLL_INTERVAL_MS = 3000;
const CLUSTER_POLL_MAX_ATTEMPTS = 40; // 40 * 3s = 2 minutes

// ─── Nested folder tree helpers ──────────────────────────────────────────────

function findFolderInTree(folders: Folder[], id: string): Folder | null {
  for (const f of folders) {
    if (f.id === id) return f;
    const nested = findFolderInTree(f.children, id);
    if (nested) return nested;
  }
  return null;
}

function findTabInTree(folders: Folder[], tabId: string): Tab | null {
  for (const f of folders) {
    const tab = f.tabs.find((t) => t.id === tabId);
    if (tab) return tab;
    const nested = findTabInTree(f.children, tabId);
    if (nested) return nested;
  }
  return null;
}

function updateFolderInTree(
  folders: Folder[],
  predicate: (f: Folder) => boolean,
  updater: (f: Folder) => Folder,
): Folder[] {
  return folders.map((f) => {
    if (predicate(f)) {
      const updated = updater(f);
      return { ...updated, children: updateFolderInTree(updated.children, predicate, updater) };
    }
    return { ...f, children: updateFolderInTree(f.children, predicate, updater) };
  });
}

function removeFolderFromTree(folders: Folder[], predicate: (f: Folder) => boolean): Folder[] {
  const kept: Folder[] = [];
  for (const f of folders) {
    if (predicate(f)) continue;
    kept.push({ ...f, children: removeFolderFromTree(f.children, predicate) });
  }
  return kept;
}

function insertFolderIntoTree(folders: Folder[], toInsert: Folder): Folder[] {
  if (toInsert.parentFolderId === null) {
    const others = folders.filter((f) => f.id !== toInsert.id);
    const result = [...others, toInsert];
    return result.sort((a, b) => a.positionKey.localeCompare(b.positionKey));
  }

  return folders.map((f) => {
    if (f.id === toInsert.parentFolderId) {
      const others = f.children.filter((c) => c.id !== toInsert.id);
      const children = [...others, toInsert].sort((a, b) =>
        a.positionKey.localeCompare(b.positionKey),
      );
      return { ...f, children };
    }
    return { ...f, children: insertFolderIntoTree(f.children, toInsert) };
  });
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [myRoles, setMyRoles] = useState<Record<string, 'owner' | 'editor' | 'viewer'>>({});
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspace, setActiveWorkspace] = useState<Workspace | null>(null);
  const [activeFolder, setActiveFolder] = useState<Folder | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [dataLoading, setDataLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [liveGroupedTabs, setLiveGroupedTabs] = useState<Record<string, LiveTab[]>>({});
  const [liveTabsLoading, setLiveTabsLoading] = useState(false);

  // Clustering preview state (local-only until user clicks Save)
  const [clusteringStatus, setClusteringStatus] = useState<ClusteringStatus>('idle');
  const [clusterPreviewMode, setClusterPreviewMode] = useState<ClusterPreviewMode>('fast');
  const [clusterError, setClusterError] = useState<string | null>(null);
  const [clusterJobId, setClusterJobId] = useState<string | null>(null);
  const [pendingClusterWorkspaceId, setPendingClusterWorkspaceId] = useState<string | null>(null);
  const [fastClusterFolders, setFastClusterFolders] = useState<Folder[] | null>(null);
  const [refinedClusterFolders, setRefinedClusterFolders] = useState<Folder[] | null>(null);

  const clusterSnapshotTabIdsRef = useRef<Set<string>>(new Set());
  const clusterOriginalTabsRef = useRef<Tab[]>([]);

  const client = useMemo(() => {
    if (!isSupabaseConfigured) return null;
    try {
      return getSupabaseClient();
    } catch {
      return null;
    }
  }, []);

  const refreshWorkspaces = useCallback(async (selectWorkspaceId?: string) => {
    if (!client || !user) {
      setWorkspaces([]);
      setActiveWorkspace(null);
      setActiveFolder(null);
      setMyRoles({});
      return;
    }

    setDataLoading(true);
    try {
      const [nextWorkspaces, roles] = await Promise.all([
        fetchWorkspaces(user),
        fetchMyRoles(),
      ]);
      setWorkspaces(nextWorkspaces);
      setMyRoles(roles);

      setActiveWorkspace((prev) => {
        if (selectWorkspaceId) {
          return nextWorkspaces.find((w) => w.id === selectWorkspaceId) ?? prev ?? null;
        }
        if (!prev) return nextWorkspaces[0] ?? null;
        return nextWorkspaces.find((w) => w.id === prev.id) ?? (nextWorkspaces[0] ?? null);
      });

      setActiveFolder((prev) => {
        if (!prev) return null;
        for (const ws of nextWorkspaces) {
          const found = findFolderInTree(ws.folders, prev.id);
          if (found) return found;
        }
        return null;
      });
    } catch (error) {
      console.error(error);
      setAuthError(error instanceof Error ? error.message : 'Failed to load workspace data');
    } finally {
      setDataLoading(false);
    }
  }, [client, user]);

  // ─── Realtime subscription for the active workspace ──────────────────────────

  const activeWorkspaceId = activeWorkspace?.id ?? null;

  useEffect(() => {
    if (!activeWorkspaceId) {
      leaveWorkspace();
      return;
    }

    joinWorkspace(activeWorkspaceId);

    const unsubFolder = onFolderChange((change) => {
      if (change.isOwnWrite) return;

      setWorkspaces((prev) =>
        prev.map((ws) => {
          if (ws.id !== change.row.workspace_id) return ws;

          if (change.eventType === 'DELETE' || change.row.is_deleted) {
            const folders = removeFolderFromTree(ws.folders, (f) => f.id === change.row.id);
            return { ...ws, folders };
          }

          const existing = findFolderInTree(ws.folders, change.row.id);

          const nextFolder: Folder = {
            id: change.row.id,
            name: change.row.name,
            color: (change.row.color ?? 'purple') as Folder['color'],
            tabCount: existing?.tabCount ?? 0,
            tabs: existing?.tabs ?? [],
            workspaceId: change.row.workspace_id,
            positionKey: change.row.position_key,
            version: change.row.version,
            parentFolderId:
              (change.row as { parent_folder_id?: string | null }).parent_folder_id ?? null,
            children: existing?.children ?? [],
          };

          if (existing && existing.parentFolderId === nextFolder.parentFolderId) {
            const folders = updateFolderInTree(
              ws.folders,
              (f) => f.id === change.row.id,
              () => nextFolder,
            );
            return { ...ws, folders };
          }

          const withoutOld = removeFolderFromTree(ws.folders, (f) => f.id === change.row.id);
          const folders = insertFolderIntoTree(withoutOld, nextFolder);
          return { ...ws, folders };
        }),
      );
    });

    const unsubTab = onTabChange((change) => {
      if (change.isOwnWrite) return;

      setWorkspaces((prev) =>
        prev.map((ws) => {
          if (ws.id !== change.row.workspace_id) return ws;

          const applyToFolder = (f: Folder): Folder => {
            if (f.id !== change.row.folder_id) {
              return { ...f, children: f.children.map(applyToFolder) };
            }

            if (change.eventType === 'DELETE' || change.row.is_deleted) {
              const tabs = f.tabs.filter((t) => t.id !== change.row.id);
              return { ...f, tabs, tabCount: tabs.length };
            }

            const domain = (() => {
              try {
                return new URL(change.row.url).hostname.replace(/^www\./, '');
              } catch {
                return 'unknown';
              }
            })();

            const nextTab: Tab = {
              id: change.row.id,
              title: change.row.title,
              url: change.row.url,
              domain,
              favicon: change.row.favicon_url ?? undefined,
              sourceTag: domain,
              sourceColor: f.color,
              folderId: change.row.folder_id,
              workspaceId: change.row.workspace_id,
              positionKey: change.row.position_key,
              version: change.row.version,
            };

            const others = f.tabs.filter((t) => t.id !== change.row.id);
            const tabs = [...others, nextTab].sort((a, b) =>
              a.positionKey.localeCompare(b.positionKey),
            );
            return { ...f, tabs, tabCount: tabs.length };
          };

          return { ...ws, folders: ws.folders.map(applyToFolder) };
        }),
      );

      setActiveFolder((prev) => {
        if (!prev || prev.id !== change.row.folder_id) return prev;
        return { ...prev };
      });
    });

    return () => {
      unsubFolder();
      unsubTab();
      leaveWorkspace();
    };
  }, [activeWorkspaceId]);

  // ─── Auth lifecycle ──────────────────────────────────────────────────────────

  useEffect(() => {
    if (!client) {
      setAuthLoading(false);
      return;
    }

    let isMounted = true;

    client.auth
      .getSession()
      .then(({ data, error }) => {
        if (!isMounted) return;
        if (error) setAuthError(error.message);
        setUser(data.session?.user ?? null);
        if (data.session?.user) setCurrentUser(data.session.user.id);
        setAuthLoading(false);
      })
      .catch((error: unknown) => {
        if (!isMounted) return;
        setAuthError(error instanceof Error ? error.message : 'Failed to initialize authentication');
        setAuthLoading(false);
      });

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
      setAuthError(null);
      if (session?.user) setCurrentUser(session.user.id);
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, [client]);

  useEffect(() => {
    void refreshWorkspaces();
  }, [refreshWorkspaces]);

  // ─── Live Tab Fetching ───────────────────────────────────────────────────────

  const refreshLiveTabs = useCallback(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;

    setLiveTabsLoading(true);
    chrome.runtime
      .sendMessage({ type: 'GET_GROUPED_TABS' })
      .then((response: Record<string, LiveTab[]> | undefined) => {
        if (response) {
          const enriched: Record<string, LiveTab[]> = {};
          for (const [domain, tabs] of Object.entries(response)) {
            enriched[domain] = tabs.map((t) => ({ ...t, domain }));
          }
          setLiveGroupedTabs(enriched);
        }
      })
      .catch((err: unknown) => {
        console.warn('Failed to fetch grouped tabs:', err);
      })
      .finally(() => {
        setLiveTabsLoading(false);
      });
  }, []);

  useEffect(() => {
    refreshLiveTabs();
  }, [refreshLiveTabs]);

  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) return;

    const handleMessage = (message: { type: string; payload?: Record<string, LiveTab[]> }) => {
      if (message.type === 'TABS_UPDATED' && message.payload) {
        const enriched: Record<string, LiveTab[]> = {};
        for (const [domain, tabs] of Object.entries(message.payload)) {
          enriched[domain] = tabs.map((t) => ({ ...t, domain }));
        }
        setLiveGroupedTabs(enriched);
      }
    };

    chrome.runtime.onMessage.addListener(handleMessage);
    return () => {
      chrome.runtime.onMessage.removeListener(handleMessage);
    };
  }, []);

  // ─── Clustering preview & polling (Part D) ───────────────────────────────────

  const resetClusterState = useCallback(() => {
    setClusteringStatus('idle');
    setClusterPreviewMode('fast');
    setClusterJobId(null);
    setPendingClusterWorkspaceId(null);
    setFastClusterFolders(null);
    setRefinedClusterFolders(null);
    clusterSnapshotTabIdsRef.current = new Set();
    clusterOriginalTabsRef.current = [];
  }, []);

  const dismissCluster = useCallback(() => {
    resetClusterState();
    setClusterError(null);
    setActiveFolder(null);
  }, [resetClusterState]);

  const clearClusterError = useCallback(() => {
    setClusterError(null);
  }, []);

  const startCluster = useCallback(
    async (workspaceId: string) => {
      const target = workspaces.find((w) => w.id === workspaceId);
      if (!target) return;

      const allTabs = collectAllTabs(target.folders);
      if (allTabs.length === 0) {
        setClusterError('This workspace has no saved tabs to cluster yet.');
        return;
      }

      setClusterError(null);
      setClusteringStatus('clustering');
      setClusterPreviewMode('fast');
      setPendingClusterWorkspaceId(workspaceId);
      setFastClusterFolders(null);
      setRefinedClusterFolders(null);
      setClusterJobId(null);
      setActiveFolder(null);

      clusterSnapshotTabIdsRef.current = new Set(allTabs.map((t) => t.id));
      clusterOriginalTabsRef.current = allTabs;

      try {
        const { jobId, fastTree } = await startClusteringRequest(allTabs);
        const fastFolders = apiTreeToFolders(fastTree, workspaceId, allTabs);

        setFastClusterFolders(fastFolders);
        setClusterJobId(jobId);
        setClusteringStatus(jobId ? 'refining' : 'preview');
      } catch (error) {
        console.error('[clustering] startCluster failed:', error);
        resetClusterState();
        setClusterError(
          error instanceof Error
            ? error.message
            : 'Could not reach the clustering server. Is FastAPI running?',
        );
      }
    },
    [resetClusterState, workspaces],
  );

  // Poll GET /job/{jobId} every 3s while Stage 9 Gemini refinement runs.
  useEffect(() => {
    if (clusteringStatus !== 'refining' || !clusterJobId || !pendingClusterWorkspaceId) {
      return;
    }

    let cancelled = false;
    let attempts = 0;

    const timer = window.setInterval(() => {
      attempts += 1;

      void (async () => {
        try {
          const job = await fetchClusterJobStatus(clusterJobId);
          if (cancelled) return;

          if (job.status === 'completed' && Array.isArray(job.tree)) {
            const refined = apiTreeToFolders(
              job.tree,
              pendingClusterWorkspaceId,
              clusterOriginalTabsRef.current,
            );
            setRefinedClusterFolders(refined);
            setClusterPreviewMode('refined');
            setClusteringStatus('refined-ready');
            setActiveFolder(null);
            window.clearInterval(timer);
            return;
          }

          if (job.status === 'failed' || job.success === false) {
            console.warn('[clustering] Stage 9 failed, keeping fast tree:', job.error ?? job.message);
            setClusteringStatus('preview');
            window.clearInterval(timer);
            return;
          }
        } catch (err) {
          console.warn('[clustering] Polling error:', err);
        }

        if (attempts >= CLUSTER_POLL_MAX_ATTEMPTS && !cancelled) {
          console.warn('[clustering] Polling timed out after 2 minutes; keeping fast tree.');
          setClusteringStatus('preview');
          window.clearInterval(timer);
        }
      })();
    }, CLUSTER_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [clusterJobId, clusteringStatus, pendingClusterWorkspaceId]);

  const swapToRefined = useCallback(() => {
    if (!refinedClusterFolders) return;
    setClusterPreviewMode('refined');
    setActiveFolder(null);
  }, [refinedClusterFolders]);

  const swapToFast = useCallback(() => {
    if (!fastClusterFolders) return;
    setClusterPreviewMode('fast');
    setActiveFolder(null);
  }, [fastClusterFolders]);

  const commitCluster = useCallback(async () => {
    if (!user || !pendingClusterWorkspaceId) return;

    const chosenTree =
      clusterPreviewMode === 'refined' && refinedClusterFolders
        ? refinedClusterFolders
        : fastClusterFolders;

    if (!chosenTree) return;

    setClusteringStatus('saving');
    setClusterError(null);

    try {
      await commitClusterTree(
        user,
        pendingClusterWorkspaceId,
        chosenTree,
        clusterSnapshotTabIdsRef.current,
      );
      resetClusterState();
      setActiveFolder(null);
      await refreshWorkspaces();
    } catch (error) {
      console.error('[clustering] commitCluster failed:', error);
      setClusteringStatus(refinedClusterFolders ? 'refined-ready' : 'preview');
      setClusterError(
        error instanceof Error ? error.message : 'Failed to save clustered workspace',
      );
    }
  }, [
    clusterPreviewMode,
    fastClusterFolders,
    pendingClusterWorkspaceId,
    refinedClusterFolders,
    refreshWorkspaces,
    resetClusterState,
    user,
  ]);

  // ─── Selection ───────────────────────────────────────────────────────────────

  const selectWorkspace = useCallback(
    (workspace: Workspace | null) => {
      if (pendingClusterWorkspaceId && workspace?.id !== pendingClusterWorkspaceId) {
        resetClusterState();
        setClusterError(null);
      }
      setActiveWorkspace(workspace);
      setActiveFolder(null);
    },
    [pendingClusterWorkspaceId, resetClusterState],
  );

  const selectFolder = useCallback((folder: Folder | null) => {
    setActiveFolder(folder);
  }, []);

  // ─── Workspace CRUD ──────────────────────────────────────────────────────────

  const createWorkspace = useCallback(
    (name: string, color: string) => {
      if (!user) return;

      void (async () => {
        try {
          const newId = await createWorkspaceRow(user, name, color as Workspace['color']);
          setActiveFolder(null);
          await refreshWorkspaces(newId);
        } catch (error) {
          console.error(error);
          setAuthError(error instanceof Error ? error.message : 'Failed to create workspace');
        }
      })();
    },
    [refreshWorkspaces, user],
  );

  const deleteWorkspace = useCallback(
    (workspaceId: string) => {
      if (!user) return;
      void (async () => {
        try {
          await deleteWorkspaceRow(user, workspaceId);
          await refreshWorkspaces();
        } catch (error) {
          console.error(error);
          setAuthError(error instanceof Error ? error.message : 'Failed to delete workspace');
        }
      })();
    },
    [refreshWorkspaces, user],
  );

  const renameWorkspace = useCallback(
    (workspaceId: string, newName: string) => {
      if (!user) return;
      void (async () => {
        try {
          await renameWorkspaceRow(user, workspaceId, newName);
          await refreshWorkspaces();
        } catch (error) {
          console.error(error);
          setAuthError(error instanceof Error ? error.message : 'Failed to rename workspace');
        }
      })();
    },
    [refreshWorkspaces, user],
  );

  const changeWorkspaceColor = useCallback(
    (workspaceId: string, color: Workspace['color']) => {
      setWorkspaces((prev) =>
        prev.map((ws) => (ws.id === workspaceId ? { ...ws, color } : ws)),
      );
      setActiveWorkspace((prev) =>
        prev && prev.id === workspaceId ? { ...prev, color } : prev,
      );
      void saveWorkspaceColor(workspaceId, color);
    },
    [],
  );

  // ─── Folder CRUD ─────────────────────────────────────────────────────────────

  const createFolder = useCallback(
    (workspaceId: string, name: string, color: string) => {
      if (!user) return;

      const workspace = workspaces.find((w) => w.id === workspaceId);
      const lastFolder = workspace?.folders[workspace.folders.length - 1];
      const lastPositionKey = lastFolder?.positionKey ?? null;

      void (async () => {
        try {
          await createFolderRow(user, workspaceId, name, color as Folder['color'], lastPositionKey);
          await refreshWorkspaces();
        } catch (error) {
          console.error(error);
          setAuthError(error instanceof Error ? error.message : 'Failed to create folder');
        }
      })();
    },
    [refreshWorkspaces, user, workspaces],
  );

  const deleteFolder = useCallback(
    (_workspaceId: string, folderId: string) => {
      if (!user) return;

      let currentVersion = 0;
      for (const ws of workspaces) {
        const folder = findFolderInTree(ws.folders, folderId);
        if (folder) {
          currentVersion = folder.version;
          break;
        }
      }

      void (async () => {
        try {
          await deleteFolderRow(user, folderId, currentVersion);
          await refreshWorkspaces();
        } catch (error) {
          console.error(error);
          setAuthError(error instanceof Error ? error.message : 'Failed to delete folder');
        }
      })();
    },
    [refreshWorkspaces, user, workspaces],
  );

  const renameFolder = useCallback(
    (_workspaceId: string, folderId: string, newName: string) => {
      if (!user) return;

      let currentVersion = 0;
      for (const ws of workspaces) {
        const folder = findFolderInTree(ws.folders, folderId);
        if (folder) {
          currentVersion = folder.version;
          break;
        }
      }

      void (async () => {
        try {
          await renameFolderRow(user, folderId, newName, currentVersion);
          await refreshWorkspaces();
        } catch (error) {
          console.error(error);
          setAuthError(error instanceof Error ? error.message : 'Failed to rename folder');
        }
      })();
    },
    [refreshWorkspaces, user, workspaces],
  );

  // ─── Tab CRUD ────────────────────────────────────────────────────────────────

  const addTab = useCallback(
    (workspaceId: string, folderId: string, tab: NewTabInput) => {
      if (!user) return;

      const workspace = workspaces.find((w) => w.id === workspaceId);
      const folder = workspace ? findFolderInTree(workspace.folders, folderId) : null;
      const lastTab = folder?.tabs[folder.tabs.length - 1];
      const lastPositionKey = lastTab?.positionKey ?? null;

      void (async () => {
        try {
          await createTabRow(user, workspaceId, folderId, tab, lastPositionKey);
          await refreshWorkspaces();
        } catch (error) {
          console.error(error);
          setAuthError(error instanceof Error ? error.message : 'Failed to add tab');
        }
      })();
    },
    [refreshWorkspaces, user, workspaces],
  );

  const removeTab = useCallback(
    (_workspaceId: string, _folderId: string, tabId: string) => {
      if (!user) return;

      let currentVersion = 0;
      for (const ws of workspaces) {
        const tab = findTabInTree(ws.folders, tabId);
        if (tab) {
          currentVersion = tab.version;
          break;
        }
      }

      void (async () => {
        try {
          await deleteTabRow(user, tabId, currentVersion);
          await refreshWorkspaces();
        } catch (error) {
          console.error(error);
          setAuthError(error instanceof Error ? error.message : 'Failed to remove tab');
        }
      })();
    },
    [refreshWorkspaces, user, workspaces],
  );

  // ─── Misc ────────────────────────────────────────────────────────────────────

  const openAllTabs = useCallback((folder: Folder) => {
    const allTabs = collectAllTabs([folder]);
    allTabs.forEach((tab) => {
      window.open(tab.url, '_blank', 'noopener,noreferrer');
    });
  }, []);

  const moveFolderTabs = useCallback(
    (_sourceFolder: Folder, _targetFolderId: string, _targetWorkspaceId: string) => {
      // TODO: Rebuild on top of sync.ts.
    },
    [],
  );

  // ─── Save Live Tabs as Workspace ─────────────────────────────────────────────

  const saveCurrentTabsAsWorkspace = useCallback(
    async (name: string, color: string) => {
      if (!user) return;

      try {
        const workspaceId = await createWorkspaceRow(user, name, color as Workspace['color']);
        const domainEntries = Object.entries(liveGroupedTabs);
        let lastFolderKey: string | null = null;

        for (let i = 0; i < domainEntries.length; i++) {
          const [domain, tabs] = domainEntries[i];
          const folderColor = folderColorOptions[i % folderColorOptions.length];
          const folderName = domain.charAt(0).toUpperCase() + domain.slice(1);

          const folder = await createFolderRow(
            user,
            workspaceId,
            folderName,
            folderColor,
            lastFolderKey,
          );
          lastFolderKey = folder.positionKey;

          let lastTabKey: string | null = null;
          for (const t of tabs) {
            const tabResult = await createTabRow(
              user,
              workspaceId,
              folder.id,
              {
                title: t.title || 'Untitled',
                url: t.url,
                favicon: t.favIconUrl,
              },
              lastTabKey,
            );
            lastTabKey = tabResult.positionKey;
          }
        }

        setActiveFolder(null);
        await refreshWorkspaces(workspaceId);
      } catch (error) {
        console.error(error);
        setAuthError(
          error instanceof Error ? error.message : 'Failed to save live tabs as workspace',
        );
      }
    },
    [user, liveGroupedTabs, refreshWorkspaces],
  );

  // ─── Auth ────────────────────────────────────────────────────────────────────

  const signIn = useCallback(
    async (email: string, password: string) => {
      if (!client) throw new Error('Supabase is not configured');
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw error;
      setAuthError(null);
    },
    [client],
  );

  const signUp = useCallback(
    async (email: string, password: string) => {
      if (!client) throw new Error('Supabase is not configured');
      const { error } = await client.auth.signUp({ email, password });
      if (error) throw error;
      setAuthError(null);
    },
    [client],
  );

  const signOut = useCallback(async () => {
    if (!client) return;
    const { error } = await client.auth.signOut();
    if (error) throw error;
  }, [client]);

  // ─── Derived active workspace (with realtime + preview overlay) ──────────────

  const syncedActiveWorkspace = useMemo(() => {
    if (!activeWorkspace) return null;
    return workspaces.find((w) => w.id === activeWorkspace.id) ?? activeWorkspace;
  }, [activeWorkspace, workspaces]);

  const previewFolders = useMemo(() => {
    if (!syncedActiveWorkspace || pendingClusterWorkspaceId !== syncedActiveWorkspace.id) {
      return null;
    }
    if (clusterPreviewMode === 'refined' && refinedClusterFolders) {
      return refinedClusterFolders;
    }
    return fastClusterFolders;
  }, [
    clusterPreviewMode,
    fastClusterFolders,
    pendingClusterWorkspaceId,
    refinedClusterFolders,
    syncedActiveWorkspace,
  ]);

  const displayedActiveWorkspace = useMemo(() => {
    if (!syncedActiveWorkspace) return null;
    if (!previewFolders) return syncedActiveWorkspace;

    return {
      ...syncedActiveWorkspace,
      folders: previewFolders,
      folderCount: countFoldersInTree(previewFolders),
      tabCount: countTabsInTree(previewFolders),
    };
  }, [previewFolders, syncedActiveWorkspace]);

  const isClusterPreview = previewFolders !== null;
  const currentRole = displayedActiveWorkspace
    ? (myRoles[displayedActiveWorkspace.id] ?? null)
    : null;
  const canEdit = !isClusterPreview && (currentRole === 'owner' || currentRole === 'editor');

  return (
    <AppContext.Provider
      value={{
        workspaces,
        activeWorkspace: displayedActiveWorkspace,
        activeFolder,
        searchQuery,
        user,
        authLoading,
        dataLoading,
        authError,
        liveGroupedTabs,
        liveTabsLoading,
        selectWorkspace,
        selectFolder,
        createWorkspace,
        deleteWorkspace,
        renameWorkspace,
        changeWorkspaceColor,
        createFolder,
        deleteFolder,
        renameFolder,
        addTab,
        removeTab,
        openAllTabs,
        setSearchQuery,
        moveFolderTabs,
        saveCurrentTabsAsWorkspace,
        refreshLiveTabs,
        signIn,
        signUp,
        signOut,
        refreshWorkspaces,
        myRoles,
        currentRole,
        canEdit,
        clusteringStatus,
        clusterPreviewMode,
        clusterError,
        isClusterPreview,
        startCluster,
        swapToRefined,
        swapToFast,
        commitCluster,
        dismissCluster,
        clearClusterError,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
}
