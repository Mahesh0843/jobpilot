import os

import uvicorn

from .main import TOKEN_FILE, create_app, load_token

if __name__ == "__main__":
    token = load_token()
    port = int(os.environ.get("JOBPILOT_PORT", "8765"))
    print(f"JobPilot local API on http://127.0.0.1:{port}\nToken file: {TOKEN_FILE}\nToken: {token}\n")
    uvicorn.run(create_app(token), host="127.0.0.1", port=port, log_level="warning", access_log=False)
