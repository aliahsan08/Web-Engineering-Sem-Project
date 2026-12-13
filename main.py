import os
import time
from collections import defaultdict
import jwt
from fastapi import FastAPI, Depends, HTTPException, Security, Request
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from dotenv import load_dotenv
from supabase import create_client, Client
import uvicorn
import boto3
import json
from decimal import Decimal
from botocore.exceptions import ClientError

# Load Environment Variables from .env file
load_dotenv()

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
