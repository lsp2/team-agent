"""Download the Win7 Native Messaging client and its companion extension."""
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse

from app.identity import require

router = APIRouter(prefix="/connectors/local-files", tags=["local-file connector"],
                   dependencies=[Depends(require("agents.read"))])
PACKAGE = Path(__file__).with_name("dist") / "team-agent-local-files.zip"


@router.get("")
def local_file_release():
    return {"version": "1.0.0", "available": PACKAGE.is_file()}


@router.get("/download")
def local_file_download():
    if not PACKAGE.is_file():
        raise HTTPException(404, "本地文件连接器安装包尚未构建")
    return FileResponse(PACKAGE, filename="team-agent-local-files.zip", media_type="application/zip")
