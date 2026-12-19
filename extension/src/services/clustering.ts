// src/services/clustering.ts
//
// Client for the FastAPI clustering service:
//   POST /organize       -> returns { success, jobId, stage8 }
//   GET  /job/{job_id}   -> returns { status, tree, error? }

import type { Folder, FolderColor, Tab } from '../types';
import { generateKeyBetween } from './Fractionalindex';

const CLUSTER_API_URL = (
  import.meta.env.VITE_CLUSTER_API_URL || 'http://127.0.0.1:8000'
).replace(/\/$/, '');

const PALETTE: FolderColor[] = [
  'purple',
  'blue',
  'green',
  'cyan',
  'orange',
  'yellow',
  'pink',
  'red',
];

export interface ClusterRequestTab {
  id: number;
  title: string;
  url: string;
  hostname: string;
  pathname: string;
  search: string;
}

export interface ClusterApiTab {
  id: number;
  title: string;
  url: string;
  hostname: string;
}

export interface ClusterApiNode {
  id: string;
  name: string;
  tabs: ClusterApiTab[];
  children: ClusterApiNode[];
}

export interface OrganizeResponse {
  success: boolean;
  jobId: string | null;
  stage8: ClusterApiNode[];
}

export interface JobStatusResponse {
  status?: 'processing' | 'completed' | 'failed';
  tree?: ClusterApiNode[] | null;
  error?: string;
  success?: boolean;
  message?: string;
}

/** Recursively collect every tab across a workspace's folder tree. */
export function collectAllTabs(folders: Folder[]): Tab[] {
  const result: Tab[] = [];
  for (const folder of folders) {
    result.push(...folder.tabs);
    if (folder.children.length > 0) {
      result.push(...collectAllTabs(folder.children));
    }
  }
  return result;
}

/** Convert a saved Tab into the RawTab shape expected by FastAPI /organize. */
function tabToRequestPayload(tab: Tab, index: number): ClusterRequestTab {
  let hostname = tab.domain || 'unknown';
  let pathname = '/';
  let search = '';

  try {
    const parsed = new URL(tab.url);
    hostname = parsed.hostname;
    pathname = parsed.pathname || '/';
    search = parsed.search || '';
  } catch {
    // Keep fallback values for non-standard URLs
  }

  return {
    id: index + 1,
    title: tab.title || 'Untitled',
    url: tab.url,
    hostname,
    pathname,
    search,
  };
}

/** Count total folders in a nested Folder[] tree. */
export function countFoldersInTree(folders: Folder[]): number {
  let total = 0;
  for (const f of folders) {
    total += 1 + countFoldersInTree(f.children);
  }
  return total;
}

/** Count total tabs in a nested Folder[] tree. */
export function countTabsInTree(folders: Folder[]): number {
  let total = 0;
  for (const f of folders) {
    total += f.tabs.length + countTabsInTree(f.children);
  }
  return total;
}

/**
 * Convert the nested tree returned by FastAPI into TabMind Folder[] objects
 * for local preview rendering, assigning colors round-robin and preserving
 * original tab favicons where available.
 */
export function apiTreeToFolders(
  nodes: ClusterApiNode[],
  workspaceId: string,
  originalTabs: Tab[],
): Folder[] {
  const tabByUrl = new Map<string, Tab>();
  for (const t of originalTabs) {
    if (!tabByUrl.has(t.url)) {
      tabByUrl.set(t.url, t);
    }
  }

  let colorCounter = 0;

  const convertLevel = (
    apiNodes: ClusterApiNode[],
    parentFolderId: string | null,
  ): Folder[] => {
    let lastFolderKey: string | null = null;

    return apiNodes.map((node) => {
      const folderId = `preview-${node.id}-${crypto.randomUUID().slice(0, 8)}`;
      const folderKey = generateKeyBetween(lastFolderKey, null);
      lastFolderKey = folderKey;

      const color = PALETTE[colorCounter % PALETTE.length];
      colorCounter += 1;

      let lastTabKey: string | null = null;
      const tabs: Tab[] = node.tabs.map((apiTab) => {
        const tabKey = generateKeyBetween(lastTabKey, null);
        lastTabKey = tabKey;

        const original = tabByUrl.get(apiTab.url);
        const domain =
          original?.domain ||
          apiTab.hostname.replace(/^www\./, '') ||
          'unknown';

        return {
          id: `preview-tab-${apiTab.id}-${crypto.randomUUID().slice(0, 8)}`,
          title: apiTab.title || original?.title || 'Untitled',
          url: apiTab.url,
          domain,
          favicon: original?.favicon,
          sourceTag: domain,
          sourceColor: color,
          folderId,
          workspaceId,
          positionKey: tabKey,
          version: 0,
        };
      });

      const children = convertLevel(node.children ?? [], folderId);

      return {
        id: folderId,
        name: node.name,
        color,
        tabCount: tabs.length,
        tabs,
        workspaceId,
        positionKey: folderKey,
        version: 0,
        parentFolderId,
        children,
      };
    });
  };

  return convertLevel(nodes, null);
}

/** Kick off clustering on the FastAPI backend and get the fast (Stage 8) tree immediately. */
export async function startClusteringRequest(
  tabs: Tab[],
): Promise<{ jobId: string | null; fastTree: ClusterApiNode[] }> {
  const payload = tabs.map((tab, idx) => tabToRequestPayload(tab, idx));

  const response = await fetch(`${CLUSTER_API_URL}/organize`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tabs: payload }),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(
      `Clustering server error (${response.status})${detail ? `: ${detail}` : ''}`,
    );
  }

  const data = (await response.json()) as OrganizeResponse;
  if (!data.success || !Array.isArray(data.stage8)) {
    throw new Error('Unexpected response from clustering server');
  }

  return { jobId: data.jobId, fastTree: data.stage8 };
}

/** Poll GET /job/{jobId} once to check if Gemini Stage 9 refinement is ready. */
export async function fetchClusterJobStatus(
  jobId: string,
): Promise<JobStatusResponse> {
  const response = await fetch(`${CLUSTER_API_URL}/job/${encodeURIComponent(jobId)}`);
  if (!response.ok) {
    throw new Error(`Failed to check refinement status (${response.status})`);
  }
  return (await response.json()) as JobStatusResponse;
}
