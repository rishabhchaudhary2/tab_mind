# TabMind AI Clustering Engine (9-Stage Pipeline)

> Part of **[TabMind](../README.md)** · Also see **[Collaboration & Architecture](../docs/COLLABORATION.md)**

This directory contains the FastAPI backend that turns a flat, messy list of browser tabs into a clean, nested hierarchy of topic folders.

Instead of sending every tab straight to an LLM (which is slow, expensive, and inconsistent on 100+ tabs), TabMind runs a **two-speed hybrid pipeline**:

- **Stages 1–8 (Fast Local Engine):** Runs locally in Python using sentence embeddings and graph community detection. Returns a complete nested folder tree in **1–3 seconds** — even without any LLM API key.
- **Stage 9 (Optional Async AI Refinement):** Runs in the background using **Gemini 2.5 Flash** (`google-genai` SDK) to polish the folder names into natural human-readable labels, while the user can already inspect or save the Stage 8 preview.

---

## The 9-Stage AI Pipeline

All 9 stages live in `pipeline/pipeline.py`.

| Stage | Function | What It Does |
| :--- | :--- | :--- |
| **1** | `preprocess_tabs` | Strips noisy site suffixes from titles (such as `- YouTube`, `\| GitHub`, `- LeetCode`) and tokenizes text with stopword filtering. |
| **2** | `enrich_urls` | Extracts semantic hints from URLs (including GitHub org/repo segments and normalized path/query tokens) and combines them with the cleaned title into a single `embeddingText` string per tab. |
| **3** | `embed_tabs` | Encodes each tab's `embeddingText` into a **384-dimensional normalized vector** using `SentenceTransformer("all-MiniLM-L6-v2")`. Previously seen tabs are served directly from a local SQLite cache (`embedding_cache.db`). |
| **4** | `build_similarity_graph` | Computes the pairwise cosine-similarity matrix across all tabs and keeps strong edges using an adaptive **85th-percentile threshold** (floored at `0.45`). Weakly connected orphan tabs are attached to their closest neighbor if similarity is at least `0.42` (`DEFAULT_ORPHAN_MIN_SIM`). |
| **5** | `cluster_leiden` | Runs **Leiden community detection** (`igraph` + `leidenalg.ModularityVertexPartition`) on the similarity graph to discover natural topic clusters without needing to pre-specify the number of folders. |
| **6** | `build_hierarchy` | Recursively sub-clusters large groups so folders stay easy to scan (`MAX_LEAF_SIZE = 4`, `MAX_TREE_DEPTH = 3`). |
| **7** | `name_folder` | Generates fast, deterministic folder names from the top-2 most frequent meaningful tokens and URL hints in each group (filtering generic noise words). |
| **8** | `clean_tree` | Flattens single-child pass-through folders (merging them as `Parent / Child`) and collects isolated root singletons into a single `"Miscellaneous / Quick Tasks"` folder. |
| **9** | `refine_names_with_gemini` | Optional background job that sends the folder structure to **Gemini 2.5 Flash** to rewrite robotic keyword titles into clean, natural folder names. If `GEMINI_API_KEY` is missing or the API fails, the pipeline gracefully keeps the Stage 8 tree. |

---

## SQLite Embedding Cache

Computing transformer embeddings is the heaviest step in Stages 1–8. `pipeline/embedding_cache.py` caches vectors in a local SQLite database (`embedding_cache.db`) keyed by normalized tab text:

- **First run:** Encodes all tabs with `all-MiniLM-L6-v2` and stores the vectors.
- **Repeat runs:** Only newly opened or changed tabs are encoded; cached tabs return in milliseconds.

---

## API Reference

The FastAPI server is defined in `app/main.py`.

### `GET /health`

Checks whether the service is up and whether Gemini Stage 9 refinement is enabled.

**Response:**
```json
{
  "status": "ok",
  "geminiConfigured": true
}
```

### `POST /organize`

Runs Stages 1–8 synchronously and returns the fast nested tree immediately. If `GEMINI_API_KEY` is configured, it also starts Stage 9 in a background thread and returns a `jobId` for polling; otherwise `jobId` is `null`.

**Request Body:**
```json
{
  "tabs": [
    {
      "id": 1,
      "title": "Binary Search - LeetCode",
      "url": "leetcode.com/problems/binary-search/",
      "hostname": "leetcode.com",
      "pathname": "/problems/binary-search/",
      "search": ""
    }
  ]
}
```

> Returns `400 Bad Request` if `tabs` is empty.

**Response:**
```json
{
  "success": true,
  "jobId": "a1b2c3d4-...",
  "stage8": [
    {
      "id": "folder_1",
      "name": "Leetcode Binary Search",
      "tabs": [
        {
          "id": 1,
          "title": "Binary Search - LeetCode",
          "url": "leetcode.com/problems/binary-search/",
          "hostname": "leetcode.com"
        }
      ],
      "children": []
    }
  ]
}
```

### `GET /job/{job_id}`

Polls the background Stage 9 Gemini refinement job. The Chrome extension polls this endpoint every **3 seconds** (up to 40 attempts / 2 minutes).

**Response:**
```json
{
  "status": "processing | completed | failed",
  "tree": [ ... ]
}
```

---

## Environment Variables

Create a `.env` file inside `cluster/` (loaded automatically via `python-dotenv`):

| Variable | Required | Default | Description |
| :--- | :---: | :--- | :--- |
| `GEMINI_API_KEY` | No | *(unset)* | Enables Stage 9 AI folder-name refinement via Gemini 2.5 Flash. Without it, Stages 1–8 still work normally and `jobId` returns `null`. |
| `ALLOWED_ORIGINS` | No | `*` | Comma-separated CORS origins. Set to your Chrome extension origin (format: `chrome-extension` + your extension ID) in production. |
| `PORT` | No | `7860` (Docker) / `8000` (local) | Port that Uvicorn listens on. |

---

## Local Setup & Running

### 1. Create a virtual environment and install dependencies

```bash
cd cluster
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
```

### 2. (Optional) Configure Gemini API key

```bash
cat << 'EOF' > .env
GEMINI_API_KEY=your_gemini_api_key_here
ALLOWED_ORIGINS=*
EOF
```

### 3. Start the FastAPI server

```bash
uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

### 4. Verify it's running

```bash
curl 127.0.0.1:8000/health
```

Expected output:
```json
{"status":"ok","geminiConfigured":true}
```
*(If `GEMINI_API_KEY` is not set, `geminiConfigured` will be `false`.)*

---

## Docker & Cloud Deployment

A production-ready `Dockerfile` and `.dockerignore` are included in `cluster/`. The image:

- Uses `python:3.11-slim` with a non-root user (UID `1000`, compatible with Hugging Face Spaces).
- Installs **CPU-only PyTorch** to keep image size and RAM usage lean.
- Pre-downloads `all-MiniLM-L6-v2` at build time so cold starts are fast and don't wait on model downloads.
- Runs Uvicorn with `--workers 1` on `${PORT:-7860}` (required so in-memory Stage 9 `jobId` lookups stay on the same worker).

### Run locally with Docker

```bash
cd cluster
docker build -t tabmind-cluster .
docker run -p 7860:7860 -e GEMINI_API_KEY=your_gemini_api_key_here tabmind-cluster
```

Test the container:
```bash
curl 127.0.0.1:7860/health
```

### Deploy to Hugging Face Spaces (Free Tier — Docker)

1. Create a new Space on Hugging Face and select **Docker** as the SDK.
2. Push the contents of the `cluster/` directory (`Dockerfile`, `.dockerignore`, `requirements.txt`, `app/`, `pipeline/`) to the Space repository.
3. In the Space's **Settings → Variables and secrets**, add `GEMINI_API_KEY` as a secret.
4. Once built, copy your Space URL and set `VITE_CLUSTER_API_URL` in `extension/.env`, then rebuild the extension (`npm run build`).

### Deploy to Google Cloud Run / Railway

- Point the service root directory to `cluster/` so it picks up `cluster/Dockerfile`.
- Allocate at least **2 GB RAM** (needed for PyTorch + `all-MiniLM-L6-v2`).
- Set `GEMINI_API_KEY` as a secret environment variable and keep concurrency on a single instance or configure sticky sessions while jobs are stored in memory.

---

**Next:** [Main Project README](../README.md) · [Collaboration & Database Architecture](../docs/COLLABORATION.md)
