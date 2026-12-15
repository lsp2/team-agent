"""Generate the three blank Office packages shipped with the native host."""
from pathlib import Path
import sys

from docx import Document
from openpyxl import Workbook
from pptx import Presentation


def main(output: Path):
    output.mkdir(parents=True, exist_ok=True)
    Document().save(output / "word.docx")
    Workbook().save(output / "excel.xlsx")
    slides = Presentation()
    slide = slides.slides.add_slide(slides.slide_layouts[1])
    slide.shapes.title.text = ""
    slide.placeholders[1].text = ""
    slides.save(output / "slides.pptx")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
