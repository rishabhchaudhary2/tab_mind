# TabMind — AI-Organized Collaborative Tab Workspaces

TabMind is a Chrome Manifest V3 extension that turns chaotic browser sessions (30–100+ open tabs) into structured, nested, real-time collaborative workspaces—while automatically keeping browser RAM usage in check.

---

## The Problem

1. **Tab overload & flat bookmarks break down fast:** Developers, students, and researchers routinely keep 40–100+ tabs open across coding problems, documentation, GitHub issues, and research papers. Standard browser bookmarks are flat, manual, and quickly become a graveyard.
2. **Browser RAM bloat:** Leaving dozens of background tabs loaded drains memory and slows down your laptop.
3. **No native collaboration on research sessions:** Sharing a set of 30 research tabs with a teammate usually means pasting raw links into chat—there's no shared, live-updating workspace with roles and permissions.

## Our Solution

TabMind combines three systems into a single side-panel / fullscreen Chrome extension:

- **9-Stage Semantic AI Clustering ([Read the AI Pipeline Deep Dive →](./cluster/ReadMe.md)):** A FastAPI backend uses sentence-transformer embeddings (`all-MiniLM-L6-v2`), SQLite embedding caching, Leiden community detection, recursive sub-clustering, and async Gemini refinement (`gemini-2.5-flash`) to turn raw tabs into clean nested folders. Users get an instant **Fast** preview (~2s) while **AI Refined** folder names polish in the background, and can compare, save, or discard before committing.
- **Real-Time Multi-User Collaboration ([Read the Collaboration Architecture →](./docs/COLLABORATION.md)):** Powered by Supabase (Postgres + Realtime WAL over WebSockets + Auth + Row-Level Security). Teams share workspaces via 7-day expiring invite codes with `owner`, `editor`, and `viewer` roles, version-based Optimistic Concurrency Control (OCC), fractional indexing for ordering, and concurrent-safe cluster commits.
- **LRU Tab Memory Manager:** A serialized Manifest V3 background service worker keeps at most 12 active tabs loaded in RAM, automatically discarding the least-recently-used background tabs while protecting active, pinned, audible, and loading tabs.

---

## Documentation Map

| Guide | What's Inside |
|---|---|
| **[Main README](./README.md)** *(this file)* | Problem, solution, tech stack, setup, and local run commands |
| **[AI 9-Stage Clustering Pipeline](./cluster/ReadMe.md)** | Deep dive into all 9 stages, SQLite embedding cache, API contracts, and Docker deployment |
| **[Collaboration & LRU Architecture](./docs/COLLABORATION.md)** | Normalized Postgres schema, Supabase Realtime, RLS, OCC, fractional indexing, invite RPC, and LRU memory manager |

---

## Tech Stack

| Layer | Technology |
|---|---|
| Chrome Extension | Manifest V3, React 18, TypeScript, Vite, Tailwind CSS, Lucide Icons |
| Local Persistence & Search | `chrome.storage.local`, in-memory search (`⌘K` / `Ctrl+K`) |
| Backend & Collaboration | Supabase (PostgreSQL, Realtime WAL → WebSockets, Auth, Row-Level Security) |
| AI Clustering Service | FastAPI (Python 3.11), `sentence-transformers` (`all-MiniLM-L6-v2`), `igraph`, `leidenalg`, SQLite cache, `google-genai` (`gemini-2.5-flash`) |

---

## Project Structure

```text
tab_mind/
├── README.md                 # Main overview & quickstart
├── docs/
│   └── COLLABORATION.md      # Collaboration, RLS, OCC & LRU deep dive
├── cluster/                  # FastAPI 9-stage AI clustering service
│   ├── ReadMe.md             # AI pipeline deep dive & API reference
│   ├── Dockerfile            # Production container (HF Spaces / Cloud Run / Railway)
│   ├── requirements.txt
│   ├── app/                  # FastAPI routes (main.py) & async job store (jobs.py)
│   └── pipeline/             # 9-stage clustering pipeline & SQLite embedding cache
└── extension/                # Chrome Manifest V3 extension (React + TypeScript + Vite)
    ├── manifest.config.ts
    └── src/
        ├── background/       # Service worker, tab listeners, LRU memory manager
        ├── components/       # Sidebar, FolderList, TabList, LiveTabsPanel, ClusterPreviewBanner
        ├── context/          # AppContext (auth, realtime, clustering preview state)
        └── services/         # Supabase store, realtime client, clustering client, fractional index
```

---

## Installation & Setup

### Prerequisites
- **Node.js** 18+ and `npm`
- **Python** 3.10+ (3.11 recommended)
- **Google Chrome** (for loading the unpacked extension)
- A **Supabase** project (with the TabMind Postgres schema, triggers, RLS policies, and Realtime publication applied)
- *(Optional)* A **Gemini API key** for Stage 9 AI folder-name refinement

### 1. Clone the repository
```bash
git clone <YOUR_GITHUB_REPO_URL>
cd tab_mind
```

### 2. Set up the FastAPI AI backend (`cluster/`)
```bash
cd cluster
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

Create `cluster/.env` (optional—without `GEMINI_API_KEY`, Stages 1–8 still run and return the Fast tree):
```env
GEMINI_API_KEY=your_gemini_api_key_here
```

### 3. Set up the Chrome Extension (`extension/`)
```bash
cd ../extension
npm install
```

Create `extension/.env`:
```env
VITE_SUPABASE_URL=<YOUR_SUPABASE_PROJECT_URL>
VITE_SUPABASE_ANON_KEY=<YOUR_SUPABASE_ANON_KEY>
VITE_CLUSTER_API_URL=http://127.0.0.1:8000
```

---

## Running Locally

### 1. Start the FastAPI clustering server
```bash
cd cluster
source .venv/bin/activate
uvicorn app.main:app --reload
```

Verify it is running:
```bash
curl http://127.0.0.1:8000/health
# Expected: {"status":"ok","geminiConfigured":true}
```

### 2. Build the Chrome extension
In a second terminal:
```bash
cd extension
npm run build
```

### 3. Load the extension in Chrome
1. Open Chrome and go to `chrome://extensions`.
2. Toggle **Developer mode** ON (top-right).
3. Click **Load unpacked** and select `tab_mind/extension/dist`.
4. Pin **TabMind** from the Extensions toolbar and click its icon to open the side panel (or click **Fullscreen** inside the app).

> Whenever you edit code in `extension/`, re-run `npm run build` and click **Reload (↻)** on TabMind in `chrome://extensions`.

---

## Deployment Overview

1. **FastAPI Backend (`cluster/`):** Deploy using the included `cluster/Dockerfile` to **Hugging Face Spaces (Docker, 16 GB free RAM)**, **Google Cloud Run**, or **Railway** with `GEMINI_API_KEY` set as an environment secret. Keep `--workers 1` so in-memory Stage 9 job polling stays consistent. See [`cluster/ReadMe.md`](./cluster/ReadMe.md) for exact commands.
2. **Chrome Extension (`extension/`):** Set `VITE_CLUSTER_API_URL` in `extension/.env` to your deployed backend URL, run `npm run build`, and zip `extension/dist` for the Chrome Web Store or direct distribution.
