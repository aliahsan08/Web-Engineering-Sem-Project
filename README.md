---
title: Hearth Kitchen Assistant
emoji: 📈
colorFrom: purple
colorTo: pink
sdk: docker
pinned: false
license: apache-2.0
---

# Hearth - Your Cozy Kitchen Assistant

Hearth is a premium, editorial-style web application designed to help you discover warm, comforting, and personalized recipes. Combining dense vector semantic search, natural language token parsing, real-time LLM streaming, and secure authentication, Hearth functions as a fireplace-side companion for your daily cooking adventures.

---

## Architecture & System Flow

Hearth uses a modern hybrid backend architecture that connects semantic retrievers, database providers, and real-time streaming LLM engines:

```mermaid
graph TD
    Client[Browser Frontend / app.js & style.css]
    API[FastAPI Backend / main.py]
    Supabase[Supabase Auth & History Database]
    DynamoDB[AWS DynamoDB / recipes table]
    FAISS[FAISS Vector Store / recipe_faiss.index]
    Groq[Groq Llama 3.1 SSE Engine]
    HuggingFace[Hugging Face Space Fallback]

    Client -->|1. Authenticates & Saves History| Supabase
    Client -->|2. Requests Recommendations| API
    API -->|3. Queries Dense Vectors| FAISS
    API -->|4. Fetches Detailed Metadata| DynamoDB
    Client -->|5. Streams Directions| API
    API -->|6. Attempts SSE Stream| Groq
    API -->|7. Cascades if Offline| HuggingFace
```

---

## Core Features

### 1. Hybrid Search Pipeline (FAISS + Weighted NER)
When searching by keywords or using pantry ingredients, Hearth runs a hybrid retrieval pipeline:
- **Dense Retrieval:** Encodes queries using `SentenceTransformer('all-MiniLM-L6-v2')` and performs a fast similarity search on a local 3.4 GB `FAISS` index containing millions of recipe vectors.
- **Sparse Word Matching (NER):** Custom token normalization (singularization, removing plurals) scores candidate recipes by counting matched ingredients, ranking matches higher to ensure relevant results.

### 2. Weighted Taste Preferences & Repetition Avoidance
When choosing *"Recommend based on my preferences"*, the engine computes personalized recommendations:
- **Seed Selection:** Selects a highly-rated recipe ($Rating \ge 4$) from the user's cooking history using weighted probability. $5$-star ratings are given full weight (`1.0`), while $4$-star ratings are weighted `0.6` to bias recommendations toward top favorites.
- **Neighbor Selection:** Retrieves the 5 closest neighbors in the FAISS index. Candidates are initialized with weight `1.0`. Any recipe already present in the user's cooking history ("old recipe") is penalized by multiplying its selection weight by `0.3`, introducing fresh variety while retaining the user's tastes.

### 3. Asynchronous SSE Streaming Humanizer
Hearth transitions raw recipe directions (joining steps into flowing sentences) into clear, friendly, and well-spaced steps in real time:
- Uses `httpx` to connect to **Groq API** (`llama-3.1-8b-instant`) with standard Server-Sent Events (SSE) token beams.
- Automatically falls back to a custom **Hugging Face Space** endpoint if Groq experiences rate limits or network issues.
- Offers a raw fail-safe rendering if both API channels are unreachable.

### 4. Cozy Design System
Designed with a "Fireside Editorial" visual aesthetic:
- **Palette:** Curated HSL warm toasted vanillas (`--text-primary`), roasted sandstones, espresso background shadows, and glowing amber/orange accents.
- **Mobile First:** Built with responsive CSS viewports, background scroll locking (`.auth-open` mode), and safe viewport edge anchoring (`top: 0; left: 0; right: 0; bottom: 0;`) that prevents gaps behind iOS Safari's dynamic navigation bars.

---

## Environment Variables Setup

Create a `.env` file in the root directory and define the following variables:

```bash
# Supabase Configuration
SUPABASE_URL="https://your-project-id.supabase.co"
SUPABASE_PUBLISHABLE_KEY="your_publishable_public_key"
SUPABASE_SECRET_KEY="your_secret_role_secret"

# FastAPI Local Server Config
PORT=8080
HOST=127.0.0.1

# AWS DynamoDB Configuration
AWS_ACCESS_KEY_ID="your_aws_access_key"
AWS_SECRET_ACCESS_KEY="your_aws_secret_key"
AWS_DEFAULT_REGION="eu-north-1"
DYNAMODB_TABLE_NAME="recipes"
DYNAMODB_PARTITION_KEY="id"

# Hugging Face Index Dataset Download
HF_TOKEN="your_huggingface_write_token"
INDEX_REPO_ID="aliahsan08/Hearth-FAISS-Index"
INDEX_FILENAME="recipe_faiss.index"

# LLM Engine API Credentials
GROQ_API_KEY="your_groq_api_key"
FALLBACK_LLM_URL="https://aliahsan08-hearth-llm-engine.hf.space/generate"
```

---

## How to Run Locally

### 1. Install Dependencies
Make sure Python 3.12 is installed, then install Python requirements:
```bash
pip install -r requirements.txt
```

### 2. Run the Server
Launch the FastAPI server (which automatically hosts and serves the static frontend assets from the root directory):
```bash
python main.py
```
Open [http://127.0.0.1:8080/](http://127.0.0.1:8080/) in your browser.

---

## Dockerization & Hugging Face Space Deployment

Hearth can be containerized and hosted directly as a Hugging Face Space.

### Local Docker Build
```bash
docker build -t hearth-app .
docker run -p 7860:7860 --env-file .env hearth-app
```

### Space Metadata Configuration
FastAPI runs on port `7860` under Docker, exposing it to Hugging Face's ingress router. Configuration reference is available at https://huggingface.co/docs/hub/spaces-config-reference
