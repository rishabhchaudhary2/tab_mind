import os
import threading
from contextlib import asynccontextmanager
from typing import Any, Dict, List

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from app.jobs import complete_job, create_job, fail_job, get_job
from pipeline.embedding_cache import init_db
from pipeline.pipeline import (
    load_embedding_model,
    run_tabmind_pipeline,
    serialize_tree,
    stage_9_refine_names,
)

load_dotenv()
api_key = os.getenv("GEMINI_API_KEY", "")


@asynccontextmanager
async def lifespan(app: FastAPI):
    print("Initializing cache...")
    init_db()
    print("Loading embedding model...")
    load_embedding_model()
    print("Embedding model loaded.")
    yield


def run_stage9(job_id: str, stage8: Any, gemini_api_key: str) -> None:
    try:
        stage9 = stage_9_refine_names(
            stage8,
            gemini_api_key,
        )
        complete_job(
            job_id,
            serialize_tree(stage9),
        )
    except Exception as e:
        fail_job(
            job_id,
            e,
        )


app = FastAPI(
    title="Tab_MIND API",
    lifespan=lifespan,
)

# Allow Chrome extension origins and local dev servers.
# Set ALLOWED_ORIGINS as a comma-separated env var in production if you want to restrict it.
allowed_origins_env = os.getenv("ALLOWED_ORIGINS", "*")
allowed_origins = (
    ["*"]
    if allowed_origins_env.strip() == "*"
    else [o.strip() for o in allowed_origins_env.split(",") if o.strip()]
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/")
def root():
    return {"message": "TabMind Clustering API is running"}


@app.get("/health")
def health():
    return {"status": "ok", "geminiConfigured": bool(api_key)}


class OrganizeRequest(BaseModel):
    tabs: List[Dict[str, Any]]

@app.post("/organize")
def organize(request: OrganizeRequest):
    if not request.tabs:
        raise HTTPException(status_code=400, detail="tabs list cannot be empty")

    tree = run_tabmind_pipeline(request.tabs)
    stage8 = serialize_tree(tree)

    if not api_key:
        return {
            "success": True,
            "jobId": None,
            "stage8": stage8,
        }

    job_id = create_job()

    threading.Thread(
        target=run_stage9,
        args=(
            job_id,
            tree,
            api_key,
        ),
        daemon=True,
    ).start()

    return {
        "success": True,
        "jobId": job_id,
        "stage8": stage8,
    }

@app.get("/job/{job_id}")
def get_job_status(job_id: str):

    job = get_job(job_id)

    if job is None:
        return {
            "success": False,
            "message": "Job not found"
        }

    return job