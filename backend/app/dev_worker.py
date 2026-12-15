"""Development entry point for the PM2-managed chat Worker."""
import os

import uvicorn


def main():
    try:
        replicas = int(os.getenv("CHAT_WORKER_REPLICAS", "1"))
    except ValueError:
        raise SystemExit("CHAT_WORKER_REPLICAS must be a positive integer") from None
    if replicas < 1:
        raise SystemExit("CHAT_WORKER_REPLICAS must be a positive integer")
    uvicorn.run("app.main:app", host="127.0.0.1", port=8001, workers=replicas, reload=replicas == 1)


if __name__ == "__main__":
    main()
