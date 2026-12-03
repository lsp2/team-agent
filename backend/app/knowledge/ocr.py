"""Bounded local OCR for knowledge ingestion."""

import asyncio
import logging
from pathlib import Path
from subprocess import DEVNULL
import sys
from tempfile import TemporaryDirectory

import anyio

from app.office_tools import stage_file

logger = logging.getLogger(__name__)
IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".tif", ".tiff")
MAX_OCR_BYTES = 12 * 1024**2
OCR_TIMEOUT = 135


class OCRLimitExceeded(Exception):
    pass


async def extract_ocr_text(store, file, limit):
    with TemporaryDirectory(prefix="agent-ocr-") as workdir:
        path = Path(workdir, "source" + Path(file["name"]).suffix.lower())
        output = Path(workdir, "text.txt")
        try:
            async with asyncio.timeout(OCR_TIMEOUT):
                await anyio.to_thread.run_sync(stage_file, store, file, path, None, abandon_on_cancel=True)
                process = await anyio.run_process(
                    [sys.executable, "-I", "-X", "utf8", str(Path(__file__).with_name("ocr_worker.py")),
                     path.name, output.name, str(limit)],
                    cwd=workdir, env={"OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1"},
                    stdout=DEVNULL, stderr=DEVNULL, check=False,
                )
        except TimeoutError:
            if output.exists() and output.stat().st_size:
                return output.read_text(encoding="utf-8")[:limit]
            raise OCRLimitExceeded from None
        if output.exists() and output.stat().st_size:
            return output.read_text(encoding="utf-8")[:limit]
        if process.returncode in (2, -9, -24):
            raise OCRLimitExceeded
        if process.returncode not in (0, 3):
            logger.warning("Local OCR worker exited with status %s", process.returncode)
            return None
        return ""
