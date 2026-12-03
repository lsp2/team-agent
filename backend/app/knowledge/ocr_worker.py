"""Run local OCR in a temporary directory with hard CPU and address-space limits."""

from itertools import islice
import logging
import resource
import sys


def document_images(path):
    from pathlib import Path

    from PIL import Image, ImageOps

    if Path(path).suffix != ".pdf":
        Image.MAX_IMAGE_PIXELS = 16_000_000
        with Image.open(path) as image:
            if image.width * image.height > Image.MAX_IMAGE_PIXELS:
                raise MemoryError
            yield ImageOps.exif_transpose(image).convert("RGB")
        return

    import pypdfium2

    with pypdfium2.PdfDocument(path) as document:
        for page in islice(document, 4):
            try:
                width, height = page.get_size()
                if max(width, height) <= 0:
                    continue
                bitmap = page.render(scale=min(2.0, 1600 / max(width, height)))
                try:
                    yield bitmap.to_pil().convert("RGB")
                finally:
                    bitmap.close()
            finally:
                page.close()


def main():
    memory = 2560 * 1024**2
    resource.setrlimit(resource.RLIMIT_AS, (memory, memory))
    resource.setrlimit(resource.RLIMIT_CPU, (160, 160))
    logging.disable(logging.CRITICAL)

    import cv2
    import numpy as np
    from PIL import Image
    from pypdfium2 import PdfiumError
    from rapidocr_onnxruntime import RapidOCR

    cv2.setNumThreads(1)
    path, output, limit = sys.argv[1:]
    remaining = int(limit)
    recognizer = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1, max_side_len=1600)
    try:
        with open(output, "w", encoding="utf-8") as file:
            for page, image in enumerate(document_images(path), 1):
                image.thumbnail((1600, 1600))
                lines, _ = recognizer(cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR))
                if not lines:
                    continue
                text = "\n".join(line[1] for line in lines)
                if path.endswith(".pdf"):
                    text = f"第 {page} 页\n{text}"
                chunk = (text + "\n")[:remaining]
                file.write(chunk)
                file.flush()
                remaining -= len(chunk)
                if remaining == 0:
                    break
    except (MemoryError, Image.DecompressionBombError):
        return 2
    except (PdfiumError, OSError, ValueError):
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
