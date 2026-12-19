# TabMind Collaboration, Security & LRU Memory Architecture

> Part of **[TabMind](../README.md)** · See also: **[9-Stage AI Clustering Pipeline](../cluster/ReadMe.md)**

This document explains how TabMind handles real-time multi-user collaboration, role-based security, concurrent edits, and automatic browser RAM management.

---

## 1. Normalized Database Schema (Supabase / PostgreSQL)

Early prototypes stored an entire workspace's folders and tabs as a single JSON blob. That breaks under collaboration because two concurrent edits perform read-modify-write and silently overwrite each other.

TabMind uses a normalized relational schema:

| Table | Purpose |
|---|---|
| `profiles` | Mirrors `auth.users` via the `handle_new_user` trigger |
| `workspaces` | Workspace metadata (`id`, `user_id`, `name`, `created_at`) |
| `workspace_members` | `(workspace_id, user_id) UNIQUE`, `role` (`owner` / `editor` / `viewer`), `invited_by` |
| `custom_folders` | Nested folder rows using an **adjacency list** (`parent_folder_id` self-FK with `ON DELETE CASCADE`), `position_key`, `version`, `is_deleted`, `updated_by` |
| `folder_tabs` | Tab rows linked to `workspace_id` and `folder_id`, with `position_key`, `version`, `is_deleted`, `updated_by` |
| `invites` | 7-day expiring invite codes with `workspace_id`, `role`, `status`, `expires_at` |

---

## 2. Real-Time Sync (`extension/src/services/realtime.ts`)

- **Postgres WAL → WebSockets:** `custom_folders`, `folder_tabs`, and `workspace_members` are published to `supabase_realtime`. Only committed database writes are broadcast—Postgres remains the single source of truth.
- **Per-workspace channels:** Clients subscribe only to the active workspace (`workspace_id=eq.<id>`), avoiding global broadcast fanout.
- **Own-write echo filtering:** Every write stamps `updated_by = currentUserId`. Incoming realtime events check `isOwnWrite` and ignore echoes from the same user to avoid double-applying updates.
- **Tree-aware state reconciliation (`AppContext.tsx`):** Folder updates, deletes, and reparents are applied recursively across nested `children[]` trees (`findFolderInTree`, `updateFolderInTree`, `removeFolderFromTree`, `insertFolderIntoTree`).

---

## 3. Access Control & Row-Level Security (RLS)

All collaboration tables enforce permissions **at the database layer**, not just in React UI:

- **Roles:**
  - `owner` — full edit access + invite people + delete workspace
  - `editor` — create/rename/delete folders and tabs + run AI clustering
  - `viewer` — read-only access (UI hides edit controls via `canEdit`, and Postgres RLS blocks unauthorized mutations)
- **Breaking RLS recursion (`SECURITY DEFINER`):** A policy on `workspace_members` that queries `workspace_members` causes PostgreSQL infinite recursion (`42P17`). Helper functions `is_workspace_member(uuid)` and `is_workspace_editor(uuid)` run as `SECURITY DEFINER` so they safely check membership without triggering recursive policy evaluation.

---

## 4. Concurrency Control & Ordering

### Version-Based Optimistic Concurrency Control (OCC)
- A database trigger (`bump_version`) increments `version` and refreshes `updated_at` on every `UPDATE` to `custom_folders` and `folder_tabs`.
- Edits and deletes include `.eq('version', currentVersion)`. If another collaborator modified the row first, 0 rows are updated (no silent clobbering) and Realtime delivers the winning state.

### Fractional Indexing (`extension/src/services/Fractionalindex.ts`)
- Folders and tabs are ordered by lexicographic `position_key` strings (`generateKeyBetween()`), rather than integer indices (`0, 1, 2...`).
- Inserting between two items requires writing a single key without renumbering sibling rows.

### Atomic Invite Redemption (`accept_invite`)
- Chrome extension URLs are scoped per-install and don't work across users, so TabMind uses 7-day expiring **invite codes** entered under **Quick Actions → Join Workspace**.
- Redemption calls a Postgres `SECURITY DEFINER` RPC (`accept_invite(code)`) that locks the invite row with `SELECT ... FOR UPDATE`, validates expiry/status, inserts into `workspace_members`, and marks the invite accepted in a single atomic transaction.

---

## 5. Concurrent-Safe AI Clustering Commits

Because AI clustering runs as a **local preview** for the user who clicked **Cluster Tabs**, collaborators may add new tabs to the workspace while the user is previewing:

1. When clustering starts, `AppContext.tsx` captures a snapshot of existing tab IDs (`clusterSnapshotTabIdsRef`).
2. While previewing, `canEdit` is forced to `false` so local edits can't collide with preview state.
3. When the user clicks **Save** (`commitClusterTree` in `store.ts`):
   - Fetches current active tabs in Supabase and compares them against the snapshot.
   - Any tabs added by collaborators during the preview are preserved in an **"Unsorted"** root folder.
   - Old folders and tabs are soft-deleted (`is_deleted = true`), and the new nested hierarchy is written to Supabase—automatically broadcasting the new structure to collaborators via Realtime.

---

## 6. LRU Tab Memory Manager (`extension/src/background/lru.ts`)

TabMind includes a Manifest V3 background memory manager to prevent Chrome from holding dozens of idle tabs in RAM:

- **MV3 Persistence:** Stores a lightweight `tabId → lastUsedMs` map in `chrome.storage.local` so tracking survives service-worker idle suspensions.
- **Serialized Execution Queue:** Chains all `recordTab`, `cleanupClosedTab`, and `enforceRam` calls onto a single promise queue (`enqueue`), preventing read-modify-write races when Chrome fires `onCreated` and `onActivated` milliseconds apart.
- **RAM Cap (`MAX_TABS_RAM = 12`):** Counts all loaded (non-discarded) tabs. When above 12, sorts eligible background tabs oldest-first (falling back to Chrome's native `tab.lastAccessed`) and calls `chrome.tabs.discard()` on only the excess tabs.
- **Protected Tabs:** Never discards active, pinned, audible, loading, already-discarded, non-autoDiscardable, or internal browser pages (`chrome://`, `chrome-extension://`, `devtools://`, `about:`).
