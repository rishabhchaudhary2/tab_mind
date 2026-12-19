// src/services/supabase/store.ts
//
// Read + write layer for workspaces, folders, and tabs.
//
// Writes go directly to Supabase for now. When we add sync.ts (step 6),
// mutations will be routed through an outbox with version-conditional
// updates. Until then, AppContext calls refreshWorkspaces() after every
// write to reload state — inefficient but simple and correct.

import type { User } from '@supabase/supabase-js';
import type {
  Folder,
  FolderColor,
  Tab,
  TagColor,
  Workspace,
  WorkspaceColor,
} from '../../types';
import { generateKeyBetween } from '../Fractionalindex';
import { getSupabaseClient } from './client';

// ---------- Row types (mirror the schema) ----------

interface WorkspaceRow {
  id: string;
  user_id: string;
  name: string;
  created_at?: string;
}

interface FolderRow {
  id: string;
  workspace_id: string;
  parent_folder_id: string | null;   // add this
  name: string;
  color: string | null;
  icon: string | null;
  position_key: string;
  is_deleted: boolean;
  version: number;
  created_by: string;
  updated_by: string | null;
  created_at?: string;
  updated_at?: string;
}

interface TabRow {
  id: string;
  workspace_id: string;
  folder_id: string;
  url: string;
  title: string;
  favicon_url: string | null;
  position_key: string;
  is_deleted: boolean;
  version: number;
  created_by: string;
  updated_by: string | null;
  added_at?: string;
  updated_at?: string;
}

// Shape callers use when creating a new tab — the DB fields we need,
// nothing else. sourceTag/sourceColor aren't stored; they're derived
// at read time.
export type NewTabInput = {
  title: string;
  url: string;
  favicon?: string;
};

// ---------- Small helpers ----------

const WORKSPACE_COLORS_KEY = 'tabmind_workspace_colors';

const ALLOWED_COLORS: WorkspaceColor[] = [
  'purple', 'blue', 'red', 'orange', 'yellow', 'green', 'cyan', 'pink',
];

async function loadWorkspaceColors(): Promise<Record<string, WorkspaceColor>> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const result = await chrome.storage.local.get(WORKSPACE_COLORS_KEY);
      return (result[WORKSPACE_COLORS_KEY] as Record<string, WorkspaceColor>) ?? {};
    }
    const raw = window.localStorage.getItem(WORKSPACE_COLORS_KEY);
    return raw ? (JSON.parse(raw) as Record<string, WorkspaceColor>) : {};
  } catch {
    return {};
  }
}

export async function saveWorkspaceColor(workspaceId: string, color: WorkspaceColor): Promise<void> {
  try {
    const colors = await loadWorkspaceColors();
    colors[workspaceId] = color;
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [WORKSPACE_COLORS_KEY]: colors });
    } else {
      window.localStorage.setItem(WORKSPACE_COLORS_KEY, JSON.stringify(colors));
    }
  } catch {
    // Non-fatal: UI falls back to purple
  }
}

function workspaceColorOrDefault(raw: string | undefined): WorkspaceColor {
  return (ALLOWED_COLORS as string[]).includes(raw ?? '')
    ? (raw as WorkspaceColor)
    : 'purple';
}

function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'unknown';
  }
}

function folderColorOrDefault(raw: string | null): FolderColor {
  return (ALLOWED_COLORS as string[]).includes(raw ?? '')
    ? (raw as FolderColor)
    : 'purple';
}

// ---------- Row → view-model reshaping ----------

function tabRowToModel(row: TabRow, folderColor: TagColor): Tab {
  const domain = extractDomain(row.url);
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    domain,
    favicon: row.favicon_url ?? undefined,
    sourceTag: domain,
    sourceColor: folderColor,
    folderId: row.folder_id,
    workspaceId: row.workspace_id,
    positionKey: row.position_key,
    version: row.version,
  };
}
function folderRowToModel(row: FolderRow, tabs: Tab[]): Folder {
  return {
    id: row.id,
    name: row.name,
    color: folderColorOrDefault(row.color),
    tabCount: tabs.length,
    tabs,
    workspaceId: row.workspace_id,
    positionKey: row.position_key,
    version: row.version,
    parentFolderId: row.parent_folder_id,
    children: [],  // filled in during tree assembly
  };
}

function assembleWorkspace(
  workspaceRow: WorkspaceRow,
  folderRows: FolderRow[],
  tabRows: TabRow[],
  savedColor?: WorkspaceColor,
): Workspace {
  const folderColorById = new Map<string, FolderColor>();
  for (const row of folderRows) {
    folderColorById.set(row.id, folderColorOrDefault(row.color));
  }

  // Bucket tabs by folder_id so we can attach them in one pass.
  const tabsByFolder = new Map<string, Tab[]>();
  for (const row of tabRows) {
    const folderColor = folderColorById.get(row.folder_id) ?? 'purple';
    const list = tabsByFolder.get(row.folder_id) ?? [];
    list.push(tabRowToModel(row, folderColor));
    tabsByFolder.set(row.folder_id, list);
  }

  // First pass: create all Folder objects with their tabs, no children linked yet.
  const foldersById = new Map<string, Folder>();
  for (const row of folderRows) {
    const folder = folderRowToModel(row, tabsByFolder.get(row.id) ?? []);
    foldersById.set(row.id, folder);
  }

  // Second pass: link each folder into its parent's children[], or collect as root
  // if it has no parent. Root folders (parentFolderId === null) go directly on
  // workspace.folders.
  const rootFolders: Folder[] = [];
  for (const folder of foldersById.values()) {
    if (folder.parentFolderId === null) {
      rootFolders.push(folder);
    } else {
      const parent = foldersById.get(folder.parentFolderId);
      if (parent) {
        parent.children.push(folder);
      } else {
        // Orphan: parent doesn't exist (shouldn't happen with FK constraint,
        // but could happen mid-write during a delete). Treat as root.
        rootFolders.push(folder);
      }
    }
  }

  // Sort every folder's children by position_key. Same for root.
  const sortByPosition = (a: Folder, b: Folder) => a.positionKey.localeCompare(b.positionKey);
  rootFolders.sort(sortByPosition);
  for (const folder of foldersById.values()) {
    folder.children.sort(sortByPosition);
  }

  // Total tab count: walk the whole tree.
  const countTabsRecursive = (folders: Folder[]): number => {
    let total = 0;
    for (const f of folders) {
      total += f.tabs.length + countTabsRecursive(f.children);
    }
    return total;
  };

  return {
    id: workspaceRow.id,
    name: workspaceRow.name,
    color: workspaceColorOrDefault(savedColor),
    folderCount: foldersById.size,
    tabCount: countTabsRecursive(rootFolders),
    folders: rootFolders,
  };
}

// ---------- Reads ----------

export async function fetchWorkspaceById(
  _user: User,
  workspaceId: string,
): Promise<Workspace | null> {
  const supabase = getSupabaseClient();

  const workspaceResp = await supabase
    .from('workspaces')
    .select('id, user_id, name, created_at')
    .eq('id', workspaceId)
    .maybeSingle();

  if (workspaceResp.error) throw workspaceResp.error;
  if (!workspaceResp.data) return null;

  const [foldersResp, tabsResp] = await Promise.all([
    supabase
      .from('custom_folders')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('is_deleted', false)
      .order('position_key', { ascending: true }),
    supabase
      .from('folder_tabs')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('is_deleted', false)
      .order('position_key', { ascending: true }),
  ]);

  if (foldersResp.error) throw foldersResp.error;
  if (tabsResp.error) throw tabsResp.error;

  const savedColors = await loadWorkspaceColors();
  return assembleWorkspace(
    workspaceResp.data as WorkspaceRow,
    (foldersResp.data ?? []) as FolderRow[],
    (tabsResp.data ?? []) as TabRow[],
    savedColors[workspaceId],
  );
}

export async function fetchWorkspaces(_user: User): Promise<Workspace[]> {
  const supabase = getSupabaseClient();

  const workspacesResp = await supabase
    .from('workspaces')
    .select('id, user_id, name, created_at')
    .order('created_at', { ascending: true });

  if (workspacesResp.error) throw workspacesResp.error;

  const workspaceRows = (workspacesResp.data ?? []) as WorkspaceRow[];
  if (workspaceRows.length === 0) return [];

  const workspaceIds = workspaceRows.map((w) => w.id);

  const [foldersResp, tabsResp] = await Promise.all([
    supabase
      .from('custom_folders')
      .select('*')
      .in('workspace_id', workspaceIds)
      .eq('is_deleted', false)
      .order('position_key', { ascending: true }),
    supabase
      .from('folder_tabs')
      .select('*')
      .in('workspace_id', workspaceIds)
      .eq('is_deleted', false)
      .order('position_key', { ascending: true }),
  ]);

  if (foldersResp.error) throw foldersResp.error;
  if (tabsResp.error) throw tabsResp.error;

  const foldersByWorkspace = new Map<string, FolderRow[]>();
  for (const row of (foldersResp.data ?? []) as FolderRow[]) {
    const list = foldersByWorkspace.get(row.workspace_id) ?? [];
    list.push(row);
    foldersByWorkspace.set(row.workspace_id, list);
  }

  const tabsByWorkspace = new Map<string, TabRow[]>();
  for (const row of (tabsResp.data ?? []) as TabRow[]) {
    const list = tabsByWorkspace.get(row.workspace_id) ?? [];
    list.push(row);
    tabsByWorkspace.set(row.workspace_id, list);
  }

  const savedColors = await loadWorkspaceColors();
  return workspaceRows.map((w) =>
    assembleWorkspace(
      w,
      foldersByWorkspace.get(w.id) ?? [],
      tabsByWorkspace.get(w.id) ?? [],
      savedColors[w.id],
    ),
  );
}

// ---------- Workspace writes ----------

/** Returns the new workspace's id so callers can add folders/tabs to it. */
export async function createWorkspaceRow(
  user: User,
  name: string,
  color: WorkspaceColor,
): Promise<string> {
  const supabase = getSupabaseClient();

  const { data, error } = await supabase
    .from('workspaces')
    .insert({
      id: crypto.randomUUID(),
      user_id: user.id,
      name,
    })
    .select('id')
    .single();

  if (error) throw error;
  await saveWorkspaceColor(data.id as string, workspaceColorOrDefault(color));
  return data.id as string;
}

export async function renameWorkspaceRow(
  _user: User,
  workspaceId: string,
  newName: string,
): Promise<void> {
  const supabase = getSupabaseClient();

  const { error } = await supabase
    .from('workspaces')
    .update({ name: newName, updated_at: new Date().toISOString() })
    .eq('id', workspaceId);

  if (error) throw error;
}

export async function deleteWorkspaceRow(
  _user: User,
  workspaceId: string,
): Promise<void> {
  const supabase = getSupabaseClient();

  // Hard delete for now — cascades to folders/tabs via FK.
  const { error } = await supabase
    .from('workspaces')
    .delete()
    .eq('id', workspaceId);

  if (error) throw error;
}

// ---------- Folder writes ----------

/**
 * Insert a new folder at the end of the workspace's folder list.
 * `lastPositionKey` is the position_key of the current last folder
 * (null if none) — we generate a key after it. Returns { id, positionKey }
 * so callers that need to insert tabs into the just-created folder can.
 */
export async function createFolderRow(
  user: User,
  workspaceId: string,
  name: string,
  color: FolderColor,
  lastPositionKey: string | null,
  parentFolderId: string | null = null,  // ← new parameter, defaults to root
): Promise<{ id: string; positionKey: string }> {
  const supabase = getSupabaseClient();
  const positionKey = generateKeyBetween(lastPositionKey, null);

  const { data, error } = await supabase
    .from('custom_folders')
    .insert({
      workspace_id: workspaceId,
      parent_folder_id: parentFolderId,
      created_by: user.id,
      name,
      color,
      position_key: positionKey,
    })
    .select('id')
    .single();

  if (error) throw error;
  return { id: data.id, positionKey };
}

export async function renameFolderRow(
  user: User,
  folderId: string,
  newName: string,
  currentVersion: number,
): Promise<void> {
  const supabase = getSupabaseClient();

  const { data, error } = await supabase
    .from('custom_folders')
    .update({ name: newName, updated_by: user.id })
    .eq('id', folderId)
    .eq('version', currentVersion)
    .select();

  if (error) throw error;

  if (!data || data.length === 0) {
    // No rows updated — either the row is gone, or someone bumped the version
    // before us. Not an error: realtime will bring us the winning state.
    console.warn('[store] renameFolderRow: no rows updated (conflict or missing row)', {
      folderId,
      expectedVersion: currentVersion,
    });
  }
}

/** Soft delete: sets is_deleted=true so concurrent edits don't hit FK errors. */
// removed soft delete for now — we can re-add it later if we want to support undo. For now, just hard delete.
export async function deleteFolderRow(
  user: User,
  folderId: string,
  currentVersion: number,
): Promise<void> {
  const supabase = getSupabaseClient();

  const { data, error } = await supabase
    .from('custom_folders')
    .update({ is_deleted: true, updated_by: user.id })
    .eq('id', folderId)
    .eq('version', currentVersion)
    .select();

  if (error) throw error;

  if (!data || data.length === 0) {
    console.warn('[store] deleteFolderRow: no rows updated (conflict or missing row)', {
      folderId,
      expectedVersion: currentVersion,
    });
    return; // don't cascade if the delete itself didn't apply
  }

  // Cascade soft-delete to this folder's tabs. No version check on these —
  // they weren't the direct target of the user action, they're just collateral.
  // Phase 5b will route each tab through sync.ts individually.
  const { error: tabsErr } = await supabase
    .from('folder_tabs')
    .update({ is_deleted: true, updated_by: user.id })
    .eq('folder_id', folderId);

  if (tabsErr) throw tabsErr;
}

// ---------- Tab writes ----------

export async function createTabRow(
  user: User,
  workspaceId: string,
  folderId: string,
  tab: NewTabInput,
  lastPositionKey: string | null,
): Promise<{ id: string; positionKey: string }> {
  const supabase = getSupabaseClient();
  const positionKey = generateKeyBetween(lastPositionKey, null);

  const { data, error } = await supabase
    .from('folder_tabs')
    .insert({
      workspace_id: workspaceId,
      folder_id: folderId,
      created_by: user.id,
      title: tab.title || 'Untitled',
      url: tab.url,
      favicon_url: tab.favicon ?? null,
      position_key: positionKey,
    })
    .select('id')
    .single();

  if (error) throw error;
  return { id: data.id, positionKey };
}

// export async function deleteTabRow(
//   _user: User,
//   tabId: string,
// ): Promise<void> {
//   const supabase = getSupabaseClient();
//   const { error } = await supabase
//     .from('folder_tabs')
//     .delete()
//     .eq('id', tabId);
//   if (error) throw error;
// }

export async function deleteTabRow(
  user: User,
  tabId: string,
  currentVersion: number,
): Promise<void> {
  const supabase = getSupabaseClient();

  const { data, error } = await supabase
    .from('folder_tabs')
    .update({ is_deleted: true, updated_by: user.id })
    .eq('id', tabId)
    .eq('version', currentVersion)
    .select();

  if (error) throw error;

  if (!data || data.length === 0) {
    console.warn('[store] deleteTabRow: no rows updated (conflict or missing row)', {
      tabId,
      expectedVersion: currentVersion,
    });
  }
}

// ---------- Bulk-replace / clustering commit ----------

/**
 * Commit a clustered folder tree to Supabase:
 * 1. Find any tabs added to this workspace since `snapshotTabIds` was captured.
 * 2. Soft-delete existing folders and tabs in this workspace.
 * 3. Recursively insert the new folder hierarchy and its tabs.
 * 4. Put any concurrently added tabs into an "Unsorted" root folder so nothing is lost.
 */
export async function commitClusterTree(
  user: User,
  workspaceId: string,
  tree: Folder[],
  snapshotTabIds: Set<string>,
): Promise<void> {
  const supabase = getSupabaseClient();

  const { data: liveTabRows, error: fetchErr } = await supabase
    .from('folder_tabs')
    .select('id, title, url, favicon_url')
    .eq('workspace_id', workspaceId)
    .eq('is_deleted', false);

  if (fetchErr) throw fetchErr;

  const unsortedTabs: NewTabInput[] = (liveTabRows ?? [])
    .filter((row) => !snapshotTabIds.has(row.id as string))
    .map((row) => ({
      title: (row.title as string) || 'Untitled',
      url: row.url as string,
      favicon: (row.favicon_url as string | null) ?? undefined,
    }));

  const { error: deleteTabsErr } = await supabase
    .from('folder_tabs')
    .update({ is_deleted: true, updated_by: user.id })
    .eq('workspace_id', workspaceId)
    .eq('is_deleted', false);

  if (deleteTabsErr) throw deleteTabsErr;

  const { error: deleteFoldersErr } = await supabase
    .from('custom_folders')
    .update({ is_deleted: true, updated_by: user.id })
    .eq('workspace_id', workspaceId)
    .eq('is_deleted', false);

  if (deleteFoldersErr) throw deleteFoldersErr;

  const insertLevel = async (
    nodes: Folder[],
    parentFolderId: string | null,
  ): Promise<string | null> => {
    let lastFolderKey: string | null = null;

    for (const node of nodes) {
      const created = await createFolderRow(
        user,
        workspaceId,
        node.name,
        node.color,
        lastFolderKey,
        parentFolderId,
      );
      lastFolderKey = created.positionKey;

      let lastTabKey: string | null = null;
      for (const tab of node.tabs) {
        const createdTab = await createTabRow(
          user,
          workspaceId,
          created.id,
          {
            title: tab.title,
            url: tab.url,
            favicon: tab.favicon,
          },
          lastTabKey,
        );
        lastTabKey = createdTab.positionKey;
      }

      if (node.children.length > 0) {
        await insertLevel(node.children, created.id);
      }
    }

    return lastFolderKey;
  };

  const lastRootFolderKey = await insertLevel(tree, null);

  if (unsortedTabs.length > 0) {
    const unsortedFolder = await createFolderRow(
      user,
      workspaceId,
      'Unsorted',
      'orange',
      lastRootFolderKey,
      null,
    );

    let lastTabKey: string | null = null;
    for (const tab of unsortedTabs) {
      const createdTab = await createTabRow(
        user,
        workspaceId,
        unsortedFolder.id,
        tab,
        lastTabKey,
      );
      lastTabKey = createdTab.positionKey;
    }
  }
}

/**
 * Create an invite for a workspace. Returns the invite code so the caller
 * can build a shareable link. Only owners can create invites (enforced by RLS).
 */
export async function createInvite(
  workspaceId: string,
  role: 'editor' | 'viewer' = 'editor',
): Promise<{ code: string; expiresAt: string }> {
  const supabase = getSupabaseClient();

  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) throw new Error('Not signed in');

  const { data, error } = await supabase
    .from('invites')
    .insert({
      workspace_id: workspaceId,
      role,
      invited_by: userData.user.id,
    })
    .select('code, expires_at')
    .single();

  if (error) throw error;
  return { code: data.code, expiresAt: data.expires_at };
}

/**
 * Accept an invite by its code. Calls the DB function which validates,
 * inserts the workspace_members row, and marks the invite as accepted —
 * all in one transaction. Returns the workspace id the user just joined.
 */
export async function acceptInvite(code: string): Promise<string> {
  const supabase = getSupabaseClient();

  const { data, error } = await supabase.rpc('accept_invite', {
    invite_code: code,
  });

  if (error) throw error;
  if (!data) throw new Error('Invite acceptance returned no workspace id');
  return data as string;
}


/** Returns a map of workspaceId → the current user's role in that workspace. */
export async function fetchMyRoles(): Promise<Record<string, 'owner' | 'editor' | 'viewer'>> {
  const supabase = getSupabaseClient();

  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return {};

  const { data, error } = await supabase
    .from('workspace_members')
    .select('workspace_id, role')
    .eq('user_id', userData.user.id);

  if (error) throw error;

  const roles: Record<string, 'owner' | 'editor' | 'viewer'> = {};
  for (const row of data ?? []) {
    roles[row.workspace_id as string] = row.role as 'owner' | 'editor' | 'viewer';
  }
  return roles;
}