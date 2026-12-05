"""File formats supported by the platform's personal file preview."""
from pathlib import PurePath

TEXT_EXTENSIONS = frozenset({
    "txt", "log", "md", "csv", "tsv", "json", "xml", "yaml", "yml",
    "py", "js", "jsx", "ts", "tsx", "css", "html", "sql", "sh", "ps1",
    "java", "go", "rs", "cpp", "c", "cs",
})
PREVIEW_EXTENSIONS = TEXT_EXTENSIONS | {
    "pdf", "docx", "xls", "xlsx", "pptx", "ods", "png", "jpg", "jpeg", "gif", "webp", "bmp",
}


def extension(name):
    return PurePath(name).suffix.lower().lstrip(".")


def supports_personal_upload(name):
    return extension(name) in PREVIEW_EXTENSIONS
