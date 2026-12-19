FROM python:3.11-slim

# Create a non-root user (UID 1000) for Hugging Face Spaces & Cloud Run compatibility
RUN useradd -m -u 1000 user

ENV HOME=/home/user \
    PATH=/home/user/.local/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/home/user/.cache/huggingface

WORKDIR /app

# Install Python dependencies (CPU-only PyTorch keeps the image smaller and faster to build)
COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir --extra-index-url https://download.pytorch.org/whl/cpu torch && \
    pip install --no-cache-dir -r requirements.txt

# Copy application code
COPY --chown=user:user app ./app
COPY --chown=user:user pipeline ./pipeline

RUN chown -R user:user /app
USER user

# Pre-download the sentence-transformers model at build time so startup is fast
RUN python -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('all-MiniLM-L6-v2')"

# Default to 7860 (Hugging Face Spaces); Cloud Run / Railway inject PORT automatically.
# Keep --workers 1 because background Stage 9 job state is stored in memory.
EXPOSE 7860
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-7860} --workers 1"]
