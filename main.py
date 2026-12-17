import os
import math
import random
import time
from collections import defaultdict
import numpy as np
os.environ["HF_HUB_DISABLE_XET"] = "1"
os.environ["HF_HUB_DISABLE_SYMLINKS_WARNING"] = "1"
import jwt
from fastapi import FastAPI, Depends, HTTPException, Security, Request
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel
from typing import List, Optional
from dotenv import load_dotenv
from supabase import create_client, Client
import uvicorn
import boto3
import json
from decimal import Decimal
from botocore.exceptions import ClientError
import faiss
from huggingface_hub import hf_hub_download
from sentence_transformers import SentenceTransformer
import httpx

# Load Environment Variables from .env file
load_dotenv()

# LLM Configuration Constants loaded from environment
HF_TOKEN = os.getenv("HF_TOKEN")
GROQ_API_KEY = os.getenv("GROQ_API_KEY")
FALLBACK_LLM_URL = os.getenv("FALLBACK_LLM_URL")

SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
SUPABASE_PUBLISHABLE_KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY", "")
SUPABASE_SECRET_KEY = os.getenv("SUPABASE_SECRET_KEY", "")

# Initialize Supabase Python Client (Service Role Client for system operations)
supabase_client: Client = None
if SUPABASE_URL and SUPABASE_SECRET_KEY:
    try:
        supabase_client = create_client(SUPABASE_URL, SUPABASE_SECRET_KEY)
    except Exception as e:
        print(f"Warning: Failed to initialize Supabase Client: {e}")

# Initialize DynamoDB Table resource if configured
AWS_ACCESS_KEY_ID = os.getenv("AWS_ACCESS_KEY_ID", "")
AWS_SECRET_ACCESS_KEY = os.getenv("AWS_SECRET_ACCESS_KEY", "")
AWS_DEFAULT_REGION = os.getenv("AWS_DEFAULT_REGION", "us-east-1")
DYNAMODB_TABLE_NAME = os.getenv("DYNAMODB_TABLE_NAME", "")
DYNAMODB_PARTITION_KEY = os.getenv("DYNAMODB_PARTITION_KEY", "id")

dynamodb = None
dynamodb_table = None
if AWS_ACCESS_KEY_ID and "your-aws" not in AWS_ACCESS_KEY_ID and DYNAMODB_TABLE_NAME:
    try:
        dynamodb = boto3.resource(
            'dynamodb',
            region_name=AWS_DEFAULT_REGION,
            aws_access_key_id=AWS_ACCESS_KEY_ID,
            aws_secret_access_key=AWS_SECRET_ACCESS_KEY
        )
        dynamodb_table = dynamodb.Table(DYNAMODB_TABLE_NAME)
        print(f"DynamoDB connection initialized on table: {DYNAMODB_TABLE_NAME}")
    except Exception as e:
        print(f"Warning: Failed to connect to DynamoDB: {e}")

# Load SentenceTransformer model (downloads to cache if not local)
print("Loading sentence embedding model 'all-MiniLM-L6-v2'...")
model = None
try:
    model = SentenceTransformer('all-MiniLM-L6-v2')
    print("Sentence embedding model loaded successfully.")
except Exception as e:
    print(f"Warning: Failed to load sentence embedding model: {e}")

# Download and load FAISS index from Hugging Face Hub
faiss_index = None
HF_TOKEN = os.getenv("HF_TOKEN", "")
INDEX_REPO_ID = os.getenv("INDEX_REPO_ID", "")
INDEX_FILENAME = os.getenv("INDEX_FILENAME", "recipe_faiss.index")

if HF_TOKEN and INDEX_REPO_ID:
    try:
        faiss_index_path = hf_hub_download(
            repo_id=INDEX_REPO_ID,
            filename=INDEX_FILENAME,
            repo_type="dataset",
            token=HF_TOKEN
        )
        faiss_index = faiss.read_index(faiss_index_path, faiss.IO_FLAG_MMAP)
        faiss_index.nprobe = 64
    except Exception as e:
        print(f"Warning: Failed to load FAISS index from Hugging Face: {e}")
# Initialize FastAPI App
app = FastAPI(title="Hearth Cooking Assistant Backend API")

# Add CORS Middleware for static client requests with restricted allowed origins
cors_origins_env = os.getenv("CORS_ORIGINS", "")
if cors_origins_env:
    allowed_origins = [origin.strip() for origin in cors_origins_env.split(",") if origin.strip()]
else:
    allowed_origins = [
        "http://localhost:8080",
        "http://127.0.0.1:8080",
        "http://localhost:7860",
        "http://127.0.0.1:7860",
        "https://aliahsan08-hearth-kitchen-assistant.hf.space",
        "https://your-huggingface-space.hf.space",
    ]
    # Dynamically allow Hugging Face Space host if running inside HF Spaces
    space_host = os.getenv("SPACE_HOST")
    if space_host:
        allowed_origins.append(f"https://{space_host}")

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

security = HTTPBearer()

# Simple In-Memory Rate Limiter Class
class RateLimiter:
    def __init__(self, limit: int, window: int = 60):
        self.limit = limit
        self.window = window
        self.history = defaultdict(list)

    def __call__(self, request: Request):
        # Extract the real client IP behind proxy from X-Forwarded-For header
        forwarded = request.headers.get("X-Forwarded-For")
        client_ip = forwarded.split(",")[0].strip() if forwarded else (request.client.host if request.client else "unknown")
        
        now = time.time()
        # Clean history of timestamps older than the window
        self.history[client_ip] = [t for t in self.history[client_ip] if now - t < self.window]
        if len(self.history[client_ip]) >= self.limit:
            raise HTTPException(
                status_code=429,
                detail=f"Rate limit exceeded. Maximum {self.limit} requests per minute."
            )
        self.history[client_ip].append(now)

recipe_limiter = RateLimiter(limit=12, window=60)


# JWKS Client Cache helper
jwks_client = None
if SUPABASE_URL:
    try:
        jwks_url = f"{SUPABASE_URL}/auth/v1/.well-known/jwks.json"
        jwks_client = jwt.PyJWKClient(jwks_url)
    except Exception as e:
        print(f"Warning: Failed to initialize JWKS Client URL: {e}")

# Dependency to check and verify Supabase JWT token
def get_current_user(credentials: HTTPAuthorizationCredentials = Security(security)):
    global jwks_client
    token = credentials.credentials
    
    if not SUPABASE_URL:
        raise HTTPException(status_code=500, detail="SUPABASE_URL environment variable is not configured.")
        
    try:
        if not jwks_client:
            jwks_url = f"{SUPABASE_URL}/auth/v1/.well-known/jwks.json"
            jwks_client = jwt.PyJWKClient(jwks_url)
            
        # Retrieve the public signing key matching the token header kid
        signing_key = jwks_client.get_signing_key_from_jwt(token)
        
        # Decode and verify token
        payload = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256", "ES256"],
            audience="authenticated",
            issuer=f"{SUPABASE_URL}/auth/v1"
        )
        return payload
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Session expired. Please log in again.")
    except jwt.InvalidTokenError as e:
        raise HTTPException(status_code=401, detail=f"Invalid token signature: {str(e)}")
    except Exception as e:
        raise HTTPException(status_code=401, detail=f"Authentication failed: {str(e)}")

# Request Validation Schema
class RecommendRequest(BaseModel):
    action: str
    query: Optional[str] = ""
    inventory: List[str] = []
    profile: dict = {}
    history: List[dict] = []

@app.get("/")
def read_root():
    if os.path.exists("index.html"):
        return FileResponse("index.html")
    return {"status": "online", "message": "Hearth Backend is simmering!"}

# Removed /api/config endpoint to prevent public disclosure of Supabase credentials


# HELPER: Convert DynamoDB Decimal types to native Python
def convert_decimals(obj):
    """Recursively convert Decimal values from DynamoDB to int or float."""
    if isinstance(obj, Decimal):
        return int(obj) if obj == int(obj) else float(obj)
    if isinstance(obj, dict):
        return {k: convert_decimals(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [convert_decimals(i) for i in obj]
    return obj


# HELPER: Parse a DynamoDB stringified JSON array column
def parse_json_array_column(value):
    """
    Parse a column that is stored as a stringified JSON array in DynamoDB.
    Example input: '["chicken", "avocado", "lime"]'
    Returns a native Python list: ["chicken", "avocado", "lime"]
    Falls back to wrapping in a list if it's already a list, or returns [].
    """
    if not value:
        return []
    if isinstance(value, list):
        return [str(item) for item in value]
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
            if isinstance(parsed, list):
                return [str(item) for item in parsed]
        except (json.JSONDecodeError, TypeError):
            pass
    return []


# HELPER: Format ingredients list for frontend display
def format_ingredients(raw_value):
    """
    Parse the DynamoDB 'ingredients' column into a clean list for the UI.
    Each ingredient string becomes one list element, displayed line-by-line.
    
    Input:  '["1 c. firmly packed brown sugar", "1/2 c. evaporated milk"]'
    Output: ["1 c. firmly packed brown sugar", "1/2 c. evaporated milk"]
    """
    return parse_json_array_column(raw_value)


# ============================================================
#  HELPER: Format directions into a single paragraph for frontend
# HELPER: Format directions into a single paragraph for frontend
def format_directions(raw_value):
    """
    Parse the DynamoDB 'directions' column and join into a single
    flowing paragraph (no numbered steps, no commas between steps).
    
    Input:  '["Preheat oven to 350.", "Mix ingredients.", "Bake 30 min."]'
    Output: "Preheat oven to 350. Mix ingredients. Bake 30 min."
    """
    steps = parse_json_array_column(raw_value)
    if not steps:
        return ""
    return " ".join(step.strip() for step in steps if step.strip())


# LLM: Humanize recipe directions using external microservice
def humanize_directions(raw_directions: str, recipe_title: str, user_query: str) -> str:
    """
    Calls the dedicated LLM microservice to rewrite recipe directions.
    Falls back to raw_directions if the API fails or times out.
    """
    if not raw_directions:
        return raw_directions

    messages = [
        {
            "role": "system",
            "content": (
                "You are Hearth, a warm and encouraging cooking assistant. "
                "Your ONLY task is to rewrite raw recipe steps to sound friendly and clear. "
                "CRITICAL RULES:\n"
                "1. Keep ALL original numbers, times, temperatures, and measurements exactly as given.\n"
                "2. Do NOT add new ingredients, steps, or cooking advice.\n"
                "3. Output ONLY the rewritten steps. Do not include conversational filler like 'Sure, here is your recipe' or 'Enjoy your meal!'."
            )
        },
        {
            "role": "user",
            "content": (
                f"Recipe: {recipe_title}\n"
                f"Context: The user wanted a recipe matching '{user_query}'.\n\n"
                f"Raw Directions:\n{raw_directions}\n\n"
                f"Rewritten Steps:"
            )
        }
    ]

    try:
        response = httpx.post(
            FALLBACK_LLM_URL or "https://aliahsan08-hearth-llm-engine.hf.space/generate", 
            json={"messages": messages, "max_tokens": 150},
            timeout=30.0
        )
        
        if response.status_code == 200:
            result = response.json().get("text", "")
            if result and len(result) > 20:
                return result
                
        return raw_directions 
        
    except httpx.RequestError as e:
        print(f"Warning: LLM API Call failed: {e}")
        return raw_directions


@app.post("/api/humanize-stream", dependencies=[Depends(recipe_limiter)])
async def stream_humanize(raw_directions: str, recipe_title: str, user_query: str):
    """
    Streams humanized recipe steps using Groq (Llama 3) as the primary engine,
    with an automatic fallback to our custom Hugging Face microservice.
    """
    if not raw_directions:
        async def empty_generator():
            yield raw_directions
        return StreamingResponse(empty_generator(), media_type="text/event-stream")

    # Universal Messages Payload
    messages = [
        {
            "role": "system",
            "content": (
                "You are Hearth, a warm and encouraging cooking assistant. "
                "Your ONLY task is to rewrite raw recipe steps to sound friendly and clear. "
                "CRITICAL RULES:\n"
                "1. Keep ALL original numbers, times, temperatures, and measurements exactly as given.\n"
                "2. Do NOT add new ingredients, steps, or cooking advice.\n"
                "3. Output ONLY the rewritten steps. Do not include conversational filler."
            )
        },
        {
            "role": "user",
            "content": (
                f"Recipe: {recipe_title}\n"
                f"Context: The user wanted a recipe matching '{user_query}'.\n\n"
                f"Raw Directions:\n{raw_directions}\n\n"
                f"Rewritten Steps:"
            )
        }
    ]

    async def combined_stream_generator():
        async with httpx.AsyncClient() as client:
            
            # STEP 1: Attempt Groq API (Ultra-Fast)
            if GROQ_API_KEY:
                print("Using Groq API (Llama 3.1) for humanization stream...", flush=True)
                groq_headers = {"Authorization": f"Bearer {GROQ_API_KEY}"}
                groq_payload = {
                    "model": "llama-3.1-8b-instant",
                    "messages": messages,
                    "max_tokens": 200,
                    "stream": True
                }
                
                try:
                    async with client.stream("POST", "https://api.groq.com/openai/v1/chat/completions", headers=groq_headers, json=groq_payload, timeout=8.0) as groq_response:
                        if groq_response.status_code == 200:
                            # Parse Groq's Server-Sent Events (SSE) format
                            async for line in groq_response.aiter_lines():
                                if line.startswith("data: "):
                                    data_str = line[6:].strip()
                                    if data_str == "[DONE]":
                                        break
                                    try:
                                        data_json = json.loads(data_str)
                                        delta = data_json["choices"][0].get("delta", {})
                                        if "content" in delta:
                                            yield delta["content"]
                                    except json.JSONDecodeError:
                                        continue
                            return  # Success, exit generator
                        else:
                            # CRITICAL: Read the actual error body from Groq before cascading
                            error_body = await groq_response.aread()
                            print(f"Groq API Failed (Status {groq_response.status_code}): {error_body.decode('utf-8')}", flush=True)
                            print("Cascading to fallback...", flush=True)
                except httpx.RequestError as e:
                    print(f"Groq API Connection Error: {e}. Cascading to fallback...", flush=True)

            # STEP 2: Attempt Fallback Custom Space (Slow, but reliable)
            if FALLBACK_LLM_URL:
                print("Using Fallback custom space (personal) for humanization stream...")
                fallback_payload = {"messages": messages, "max_tokens": 90}
                try:
                    async with client.stream("POST", FALLBACK_LLM_URL, json=fallback_payload, timeout=40.0) as fallback_response:
                        if fallback_response.status_code == 200:
                            # Parse custom FastAPI raw text stream
                            async for chunk in fallback_response.aiter_text():
                                if chunk:
                                    yield chunk
                            return
                except httpx.RequestError as e:
                    print(f"Fallback API Error: {e}. Cascading to raw text...")

            # STEP 3: Absolute Failsafe (Return unformatted text)
            print("Cascading to raw directions failsafe...")
            yield raw_directions

    return StreamingResponse(combined_stream_generator(), media_type="text/event-stream")


# CORE: Build a recipe response dict from DynamoDB item
def build_recipe_response(recipe_id, recipe_data):
    """
    Convert a raw DynamoDB item into the clean recipe dict the frontend expects.
    - ingredients: list of strings (one per line in the UI checklist)
    - instructions: single paragraph string wrapped in a list (for .join() in frontend)
    """
    recipe_data = convert_decimals(recipe_data)
    return {
        "id": str(recipe_id),
        "title": recipe_data.get("title", f"Recipe #{recipe_id}"),
        "cuisine": recipe_data.get("cuisine", "Home Cooking"),
        "prepTime": int(recipe_data.get("prepTime", 30)),
        "difficulty": recipe_data.get("difficulty", "Easy"),
        "ingredients": format_ingredients(recipe_data.get("ingredients")),
        "instructions": [format_directions(recipe_data.get("directions"))]
    }


def normalize_ner_word(word: str) -> str:
    """
    Helper function to normalize words by converting to lowercase, stripping whitespace,
    and removing trailing plural suffixes ('s', 'es', 'ies') to improve NER matching consistency.
    """
    word = word.lower().strip()
    if word.endswith("ies"):
        return word[:-3] + "y"
    elif word.endswith("es"):
        return word[:-2]
    elif word.endswith("s"):
        return word[:-1]
    return word


# HYBRID SEARCH: Semantic FAISS + Weighted NER Scoring
def get_best_hybrid_recipe(
    query_text: str,
    required_keywords: list,
    random_sample: bool = False
) -> dict:
    """
    Hybrid retrieval pipeline that combines dense vector search with weighted
    NER scoring on the Named Entity Recognition metadata column.

    Scoring system (0.0 to ~1.0 combined):
        - Semantic score (0 to 0.5): FAISS cosine similarity divided by 2.
        - NER score (0 to ~0.5):     sigmoid(match_count) - 0.5
          where sigmoid(x) = 1 / (1 + e^(-x)).
          0 matches → 0.0, more matches → approaches 0.5 asymptotically.

    Steps:
        1. Encode query_text into a dense vector using SentenceTransformer.
        2. Over-fetch top 50 nearest neighbors from the FAISS index.
        3. For each candidate, fetch metadata from DynamoDB by integer ID.
        4. Parse the NER column and count keyword matches.
        5. Compute combined_score = semantic_score + ner_score.
        6. Sort all scored candidates by combined_score descending.
        7. Return the highest-scoring recipe, or None if no candidates exist.

    Args:
        query_text:         The semantic search query string.
        required_keywords:  List of keyword strings that should appear in the NER column.

    Returns:
        A single recipe metadata dict, or None if no match passes the filter.
    """
    if faiss_index is None or model is None:
        print("[HYBRID] FAISS index or embedding model not loaded. Cannot perform search.")
        return None

    if dynamodb_table is None:
        print("[HYBRID] DynamoDB table not connected. Cannot fetch metadata.")
        return None

    # Step 1: Encode query into dense vector
    query_vector = model.encode([query_text], convert_to_numpy=True).astype("float32")

    # Step 2: Over-fetch top 20 semantic candidates from FAISS
    k = 20
    distances, indices = faiss_index.search(query_vector, k)
    candidate_ids = indices[0]
    candidate_distances = distances[0]

    # Normalize required keywords for NER comparison (lowercase & singularized)
    required_normalized = []
    for kw in required_keywords:
        kw_clean = kw.strip()
        if kw_clean:
            normalized_parts = [normalize_ner_word(w) for w in kw_clean.split()]
            required_normalized.append(" ".join(normalized_parts))
    total_keywords = len(required_normalized)

    # Filter out invalid candidate IDs before fetching to query in batch
    valid_ids = [int(fid) for fid in candidate_ids if int(fid) >= 0]

    # Batch-fetch all candidates in a single parallel DynamoDB request to minimize network latency
    recipe_map = {}
    if valid_ids and dynamodb_table is not None:
        try:
            response = dynamodb.batch_get_item(
                RequestItems={
                    DYNAMODB_TABLE_NAME: {
                        'Keys': [{DYNAMODB_PARTITION_KEY: rid} for rid in valid_ids]
                    }
                }
            )
            items = response.get('Responses', {}).get(DYNAMODB_TABLE_NAME, [])
            recipe_map = {int(item[DYNAMODB_PARTITION_KEY]): item for item in items}
        except Exception as e:
            print(f"Warning: Failed to batch-fetch recipe metadata from DynamoDB: {e}")

    scored_recipes = []

    # Step 3-5: Iterate, score, and rank all successfully retrieved candidates
    for rank, faiss_id in enumerate(candidate_ids):
        recipe_id = int(faiss_id)

        # Skip invalid FAISS indices (e.g., -1 for empty slots)
        if recipe_id < 0:
            continue


        # Retrieve deserialized recipe metadata from batch-fetch map
        recipe_data = recipe_map.get(recipe_id)
        if not recipe_data:
            continue


        # Semantic score: normalize FAISS similarity (0-1) to (0-0.5)
        raw_similarity = float(candidate_distances[rank])
        semantic_score = min(max(raw_similarity, 0.0), 1.0) / 2.0  # clamp then halve

        # NER score: sigmoid(match_count) - 0.5 (range: 0 to 0.5)
        ner_score = 0.0
        match_count = 0
        matching_ingredients = []

        if total_keywords > 0:
            # Parse the stringified NER column into a native Python list
            ner_raw = recipe_data.get("NER", "[]")
            ner_list = parse_json_array_column(ner_raw)
            # Normalize each element in the NER list (e.g. "tomatoes" -> "tomato")
            ner_normalized_list = []
            for item in ner_list:
                item_parts = [normalize_ner_word(w) for w in item.split()]
                ner_normalized_list.append(" ".join(item_parts))
            ner_block = " ".join(ner_normalized_list)

            matching_ingredients = [kw for kw in required_normalized if kw in ner_block]
            match_count = len(matching_ingredients)

            # Sigmoid: 1/(1+e^(-x)) outputs 0.5–1.0 for x≥0, subtract 0.5 → 0 to ~0.5
            ner_score = (1.0 / (1.0 + math.exp(-match_count))) - 0.5

        combined_score = semantic_score + ner_score

        scored_recipes.append({
            "recipe_id": recipe_id,
            "recipe_data": recipe_data,
            "rank": rank,
            "distance": raw_similarity,
            "match_count": match_count,
            "matched_ingredients": matching_ingredients,
            "semantic_score": semantic_score,
            "ner_score": ner_score,
            "combined_score": combined_score
        })

    if not scored_recipes:
        return None

    # Step 6: Sort by combined_score descending (highest wins)
    scored_recipes.sort(key=lambda x: -x["combined_score"])

    # Choose the recipe: pick randomly from top 5 for recommendation, or pick the best for search
    if random_sample:
        best = random.choice(scored_recipes[:5])
    else:
        best = scored_recipes[0]
    return {
        "recipe_id": best["recipe_id"],
        "recipe_data": best["recipe_data"],
        "rank": best["rank"],
        "distance": best["distance"],
        "match_count": best["match_count"],
        "matched_ingredients": best["matched_ingredients"]
    }


# POST /recommend — Main recommendation endpoint
@app.post("/recommend", dependencies=[Depends(recipe_limiter)])
async def recommend(request: RecommendRequest, user: dict = Depends(get_current_user)):

    # Determine query text and required keywords based on action type
    query_text = ""
    required_keywords = []
    random_sample = False

    if request.action == "search":
        query_text = request.query or ""
        # Extract individual ingredient keywords by splitting on commas and spaces,
        # then filter out common filler words that aren't actual ingredients
        filler_words = {"i", "have", "a", "an", "the", "some", "with", "and", "or",
                        "of", "for", "my", "me", "want", "need", "like", "make",
                        "recipe", "recipes", "using", "use", "cook", "cooking",
                        "food", "dish", "meal", "please", "can", "you", "give"}
        import re
        raw_tokens = re.split(r"[,\s]+", query_text.strip())
        required_keywords = [tok.strip() for tok in raw_tokens
                             if tok.strip() and tok.strip().lower() not in filler_words]
    elif request.action == "inventory":
        # Use all inventory item names as the semantic query text
        query_text = " ".join(request.inventory)
        # Also use them as NER keywords for scoring
        required_keywords = [item.strip().lower() for item in request.inventory if item.strip()]
        random_sample = True
    elif request.action == "preference":
        # --- Preference: find recipes similar to user's highly-rated history ---
        high_rated = []
        for h in request.history:
            rid_str = str(h.get("recipe_id", ""))
            if rid_str.isdigit() and h.get("rating", 0) >= 4:
                high_rated.append(h)

        if high_rated and faiss_index is not None:
            # Pick a highly-rated recipe as the seed on a probability basis:
            # start with 1, if rating is 5 multiply by 1, if rating is 4 multiply by 0.6
            seed_weights = []
            for h in high_rated:
                rating = h.get("rating", 0)
                if rating == 5:
                    seed_weights.append(1.0)
                elif rating == 4:
                    seed_weights.append(0.6)
                else:
                    seed_weights.append(1.0)

            seed = random.choices(high_rated, weights=seed_weights, k=1)[0]
            seed_id = int(seed["recipe_id"])

            try:
                # Reconstruct the seed recipe's dense vector from the FAISS index
                seed_vector = faiss_index.reconstruct(seed_id).reshape(1, -1).astype("float32")

                # Find the 6 closest recipes (seed + 5 closest neighbors)
                distances, indices = faiss_index.search(seed_vector, 6)
                neighbor_ids = [int(idx) for idx in indices[0] if int(idx) != seed_id and int(idx) >= 0]

                if neighbor_ids:
                    # Initialize weights to 1.0, if it is an old recipe (already in history) multiply by 0.3
                    history_ids = {int(h["recipe_id"]) for h in request.history if str(h.get("recipe_id", "")).isdigit()}
                    neighbor_weights = []
                    for nid in neighbor_ids:
                        w = 1.0
                        if nid in history_ids:
                            w *= 0.3
                        neighbor_weights.append(w)

                    # Pick exactly ONE neighbor ID based on these probability weights
                    chosen_id = random.choices(neighbor_ids, weights=neighbor_weights, k=1)[0]

                    # THEN fetch metadata from DynamoDB for that chosen ID
                    if dynamodb_table is not None:
                        response = dynamodb_table.get_item(Key={DYNAMODB_PARTITION_KEY: chosen_id})
                        recipe_data = response.get("Item")

                        if recipe_data:
                            recipe = build_recipe_response(chosen_id, recipe_data)
                            return {"recipe": recipe}
            except Exception:
                pass  # FAISS reconstruct/search error, fall through to semantic search

        # Fallback: semantic search with profile-based query
        profile = request.profile or {}
        parts = []
        if profile.get("country"):
            parts.append(f"cuisine from {profile.get('country')}")
        if profile.get("age"):
            parts.append(f"suitable for age {profile.get('age')}")
        query_text = " ".join(parts) or "comfort food"
        required_keywords = []
        random_sample = True
    else:
        query_text = request.query or "comfort food"

    if not query_text.strip():
        query_text = "comfort food"

    # Run the hybrid search pipeline
    hybrid_result = get_best_hybrid_recipe(
        query_text,
        required_keywords,
        random_sample=random_sample
    )

    if hybrid_result:
        recipe_id = hybrid_result["recipe_id"]
        recipe_data = hybrid_result["recipe_data"]
        recipe = build_recipe_response(recipe_id, recipe_data)

        # Return raw directions immediately (will stream humanization in the frontend)
        # raw_directions = recipe["instructions"][0] if recipe["instructions"] else ""
        # humanized = humanize_directions(raw_directions, recipe["title"], query_text)
        # recipe["instructions"] = [humanized]

        return {"recipe": recipe}

    # If hybrid search returned None, the query had no keyword-matching recipes in the top 20
    raise HTTPException(
        status_code=404,
        detail="No recipe found matching your keywords in the top 20 semantic results. Try broader search terms."
    )


# GET /recipe/{recipe_id} — Fetch single recipe by ID
@app.get("/recipe/{recipe_id}")
def get_recipe(recipe_id: str, user: dict = Depends(get_current_user)):

    # Attempt to cast to integer for DynamoDB integer partition key
    try:
        int_id = int(recipe_id)
    except ValueError:
        raise HTTPException(status_code=400, detail=f"Invalid recipe ID: {recipe_id}. Must be a numeric FAISS index.")

    if dynamodb_table is None:
        raise HTTPException(status_code=503, detail="DynamoDB is not connected. Cannot fetch recipe details.")

    try:
        response = dynamodb_table.get_item(Key={DYNAMODB_PARTITION_KEY: int_id})
        recipe_data = response.get("Item")
    except Exception:
        raise HTTPException(status_code=500, detail="Database error fetching recipe.")

    if not recipe_data:
        raise HTTPException(status_code=404, detail=f"Recipe #{recipe_id} not found in database.")

    recipe = build_recipe_response(int_id, recipe_data)
    return {"recipe": recipe}


# GET /{path:path} — Serve static frontend assets securely with path filtering
@app.get("/{path:path}")
async def serve_static(path: str):
    """
    Serve static frontend assets securely. Restricts file serving to a whitelist
    of frontend assets (index.html, app.js, style.css, assets/*) to prevent
    directory traversal or disclosure of backend source code and secrets (.env).
    """
    safe_path = os.path.normpath(path)
    if safe_path.startswith("..") or os.path.isabs(safe_path):
        raise HTTPException(status_code=403, detail="Forbidden")
        
    # Whitelist allowed frontend assets
    allowed_files = {"index.html", "app.js", "style.css"}
    is_allowed = (
        safe_path in allowed_files or
        safe_path.startswith(f"assets{os.sep}") or
        safe_path.startswith("assets/")
    )
        
    if is_allowed and os.path.isfile(safe_path):
        return FileResponse(safe_path)
        
    raise HTTPException(status_code=404, detail="File not found")

if __name__ == "__main__":
    host = os.getenv("HOST", "0.0.0.0")
    port = int(os.getenv("PORT", "7860"))
    print(f"Starting Hearth Backend on http://{host}:{port}/")
    uvicorn.run("main:app", host=host, port=port, reload=False)
