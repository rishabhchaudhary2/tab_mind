import { defaultState } from "./state";
import type { AppState } from "./state";

function createFreshDefaultState(): AppState {
  return {
    workspaces: [...defaultState.workspaces],
    currentWorkspaceId: defaultState.currentWorkspaceId,
    settings: {
      expandedFolders: { ...defaultState.settings.expandedFolders },
    },
    metadata: {
      lru: { ...defaultState.metadata.lru },
    },
  };
}

export async function getState(): Promise<AppState> {
  const result = (await chrome.storage.local.get("appState")) as {
    appState?: Partial<AppState>;
  };

  if (!result.appState) {
    return createFreshDefaultState();
  }

  return {
    workspaces: result.appState.workspaces ?? [],
    currentWorkspaceId: result.appState.currentWorkspaceId ?? null,
    settings: {
      expandedFolders: result.appState.settings?.expandedFolders ?? {},
    },
    metadata: {
      lru: result.appState.metadata?.lru ?? {},
    },
  };
}

export async function saveState(state: AppState): Promise<void> {
  await chrome.storage.local.set({
    appState: state,
  });
}
