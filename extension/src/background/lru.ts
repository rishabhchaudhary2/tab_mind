/**
 * TabMind LRU (Least Recently Used) Tab Memory Manager
 * ====================================================
 *
 * How it is designed:
 *
 * 1. Persistence across MV3 service-worker restarts
 *    Chrome suspends Manifest V3 service workers whenever they go idle, so an
 *    in-memory Map would be wiped out. Instead, we store a lightweight lookup
 *    table (`tabId -> lastUsedTimestampMs`) in `chrome.storage.local` under
 *    `appState.metadata.lru`.
 *
 * 2. Serialized execution queue (`enqueue`)
 *    Chrome often fires `onCreated`, `onActivated`, and `onUpdated` within
 *    milliseconds of each other. Running `getState() -> modify -> saveState()`
 *    concurrently causes lost updates and duplicate `chrome.tabs.discard()`
 *    calls. All LRU operations are chained onto a single promise queue so only
 *    one operation mutates state or discards tabs at a time.
 *
 * 3. What counts toward the RAM limit (`MAX_TABS_RAM`)
 *    We count ALL currently loaded (non-discarded) tabs across the browser.
 *    If `loadedTabs.length > MAX_TABS_RAM`, we need to free
 *    `excess = loadedTabs.length - MAX_TABS_RAM` tabs.
 *
 * 4. Safety rules — which tabs are eligible to be discarded
 *    A tab is NEVER discarded if it is:
 *      - currently active in its window
 *      - pinned
 *      - playing audio (`audible`)
 *      - already discarded
 *      - still loading (`status === 'loading'`)
 *      - explicitly marked `autoDiscardable === false`
 *      - an internal browser/extension page (`chrome://`, `edge://`,
 *        `chrome-extension://`, `devtools://`, `about:`)
 *
 * 5. Eviction order & fault tolerance
 *    Eligible tabs are sorted oldest-first using our stored LRU timestamp,
 *    falling back to Chrome's built-in `tab.lastAccessed` (for tabs that were
 *    already open before the extension started) and finally `0`.
 *    We discard up to `excess` tabs in one pass, wrapping each
 *    `chrome.tabs.discard(id)` in `try/catch` so a single closed or protected
 *    tab never aborts the rest of the batch.
 *
 * 6. Automatic pruning
 *    Whenever `enforceRam()` runs (and on `tabs.onRemoved`), any tab IDs in
 *    `metadata.lru` that no longer exist in Chrome are deleted to keep storage
 *    small and clean.
 */

import { getState, saveState } from "@/services/storage";

/** Maximum number of loaded (non-discarded) tabs kept in RAM at once. */
export const MAX_TABS_RAM = 12;

/** Serializes all LRU read/write/discard operations to prevent race conditions. */
let opQueue: Promise<void> = Promise.resolve();

function enqueue(task: () => Promise<void>): Promise<void> {
  const next = opQueue.then(task, task);
  // Keep the queue alive even if a single task rejects.
  opQueue = next.catch((err) => {
    console.warn("[lru] queued operation failed:", err);
  });
  return next;
}

function isDiscardableUrl(url: string): boolean {
  return (
    !url.startsWith("chrome://") &&
    !url.startsWith("edge://") &&
    !url.startsWith("chrome-extension://") &&
    !url.startsWith("devtools://") &&
    !url.startsWith("about:")
  );
}

function isEligibleForDiscard(tab: chrome.tabs.Tab): tab is chrome.tabs.Tab & { id: number } {
  return (
    typeof tab.id === "number" &&
    !tab.active &&
    !tab.pinned &&
    !tab.audible &&
    !tab.discarded &&
    tab.autoDiscardable !== false &&
    tab.status !== "loading" &&
    typeof tab.url === "string" &&
    tab.url.length > 0 &&
    isDiscardableUrl(tab.url)
  );
}

function getLastUsedTime(
  tab: chrome.tabs.Tab & { id: number },
  lruMap: Record<number, number>,
): number {
  if (typeof lruMap[tab.id] === "number") {
    return lruMap[tab.id];
  }
  // Fallback to Chrome's native lastAccessed for tabs opened before the extension loaded.
  if (typeof tab.lastAccessed === "number") {
    return tab.lastAccessed;
  }
  return 0;
}

/** Internal implementation — always called inside `enqueue()`. */
async function enforceRamInternal(): Promise<void> {
  const state = await getState();
  const lruMap = state.metadata.lru;
  const allTabs = await chrome.tabs.query({});

  // 1. Prune closed tab IDs from stored LRU metadata.
  const liveTabIds = new Set<number>();
  for (const tab of allTabs) {
    if (typeof tab.id === "number") {
      liveTabIds.add(tab.id);
    }
  }

  let stateChanged = false;
  for (const key of Object.keys(lruMap)) {
    const numericId = Number(key);
    if (!liveTabIds.has(numericId)) {
      delete lruMap[numericId];
      stateChanged = true;
    }
  }

  // 2. Seed missing timestamps for already-open tabs so eviction order stays fair.
  for (const tab of allTabs) {
    if (typeof tab.id === "number" && lruMap[tab.id] === undefined) {
      lruMap[tab.id] = typeof tab.lastAccessed === "number" ? tab.lastAccessed : Date.now();
      stateChanged = true;
    }
  }

  if (stateChanged) {
    await saveState(state);
  }

  // 3. Check total loaded (non-discarded) tabs against MAX_TABS_RAM.
  const loadedCount = allTabs.filter((tab) => !tab.discarded).length;
  const excess = loadedCount - MAX_TABS_RAM;
  if (excess <= 0) {
    return;
  }

  // 4. Sort eligible tabs oldest-first and discard only the excess count.
  const candidates = allTabs
    .filter(isEligibleForDiscard)
    .sort((a, b) => getLastUsedTime(a, lruMap) - getLastUsedTime(b, lruMap));

  const toDiscard = candidates.slice(0, excess);

  for (const tab of toDiscard) {
    try {
      await chrome.tabs.discard(tab.id);
    } catch (err) {
      // Tab may have been closed, activated, or protected mid-flight — skip and continue.
      console.warn(`[lru] failed to discard tab ${tab.id}:`, err);
    }
  }
}

/** Record that a tab was just created or activated, then enforce the RAM cap. */
export function recordTab(tabId: number): Promise<void> {
  return enqueue(async () => {
    const state = await getState();
    state.metadata.lru[tabId] = Date.now();
    await saveState(state);
    await enforceRamInternal();
  });
}

/** Remove a closed tab from LRU metadata. */
export function cleanupClosedTab(tabId: number): Promise<void> {
  return enqueue(async () => {
    const state = await getState();
    if (state.metadata.lru[tabId] === undefined) {
      return;
    }
    delete state.metadata.lru[tabId];
    await saveState(state);
  });
}

/** Public entry point to prune stale entries and discard excess LRU tabs. */
export function enforceRam(): Promise<void> {
  return enqueue(enforceRamInternal);
}
