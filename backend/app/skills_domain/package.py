"""Skill package validation and permission-scoped file access."""
from io import BytesIO
from urllib.parse import quote
from pathlib import PurePosixPath
import stat
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile

from fastapi import HTTPException, Response
from sqlalchemy import select

from .models import SkillFile

MAX_ZIP_BYTES = 8 * 1024 * 1024
MAX_ZIP_ENTRIES = 256
MAX_ZIP_EXPANDED_BYTES = 16 * 1024 * 1024
MAX_PACKAGE_FILE_BYTES = 4 * 1024 * 1024
MAX_SKILL_BYTES = 256 * 1024
MAX_ZIP_RATIO = 100


def download_package(db, skill):
    buffer = BytesIO()
    with ZipFile(buffer, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr("SKILL.md", skill.content)
        for path, data in db.execute(select(SkillFile.path, SkillFile.data)
                                     .where(SkillFile.skill_id == skill.id).order_by(SkillFile.path)):
            archive.writestr(validate_path(path), data)
    filename = quote(f"{skill.name}.zip", safe="")
    return Response(buffer.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{filename}",
                             "Cache-Control": "private, no-store"})


def validate_path(name: str) -> str:
    normalized = name.replace(chr(92), "/").rstrip("/")
    parts = normalized.split("/")
    if (not normalized or len(normalized) > 512 or len(parts) > 32
            or any(part in {"", ".", ".."} or len(part) > 255 for part in parts)
            or any(ord(char) < 32 or char in ':<>|"?*' for char in normalized)
            or any(part.endswith((".", " ")) for part in parts)):
        raise HTTPException(400, "ZIP 文件路径无效")
    return normalized


def unpack_skill(raw: bytes) -> tuple[bytes, dict[str, bytes]]:
    if len(raw) > MAX_ZIP_BYTES:
        raise HTTPException(413, "ZIP 文件超过 8 MiB")
    try:
        with ZipFile(BytesIO(raw)) as archive:
            entries = archive.infolist()
            if not entries or len(entries) > MAX_ZIP_ENTRIES:
                raise HTTPException(400, "ZIP 文件条目数量无效")
            expanded = 0
            files = {}
            seen = set()
            directories = set()
            for entry in entries:
                path = validate_path(entry.filename)
                key = path.casefold()
                if key in seen:
                    raise HTTPException(400, "ZIP 包含重复文件路径")
                seen.add(key)
                parents = {parent.as_posix().casefold() for parent in PurePosixPath(path).parents
                           if parent.as_posix() != "."}
                directories.update(parents)
                file_type = stat.S_IFMT(entry.external_attr >> 16)
                if file_type not in {0, stat.S_IFREG, stat.S_IFDIR} or entry.flag_bits & 1:
                    raise HTTPException(400, "ZIP 不支持符号链接、特殊文件或加密文件")
                if entry.is_dir():
                    directories.add(key)
                    continue
                limit = MAX_SKILL_BYTES if path == "SKILL.md" else MAX_PACKAGE_FILE_BYTES
                expanded += entry.file_size
                if expanded > MAX_ZIP_EXPANDED_BYTES or entry.file_size > limit:
                    raise HTTPException(413, "ZIP 展开大小或单个文件大小超过限制")
                if entry.file_size and (not entry.compress_size or entry.file_size / entry.compress_size > MAX_ZIP_RATIO):
                    raise HTTPException(400, "ZIP 压缩数据或压缩比无效")
                with archive.open(entry) as stream:
                    data = stream.read(limit + 1)
                if len(data) != entry.file_size or len(data) > limit:
                    raise HTTPException(400, "ZIP 文件实际大小与目录信息不一致")
                files[path] = data
            if directories.intersection(path.casefold() for path in files):
                raise HTTPException(400, "ZIP 文件与目录路径发生冲突")
            if "SKILL.md" not in files:
                raise HTTPException(400, "ZIP 根目录必须包含 SKILL.md")
            return files.pop("SKILL.md"), files
    except (BadZipFile, RuntimeError, NotImplementedError, OSError):
        raise HTTPException(400, "ZIP 文件无效或压缩格式不受支持") from None


def attachment_manifest(db, skill_ids):
    result = {}
    if skill_ids:
        for skill_id, path, size in db.execute(select(SkillFile.skill_id, SkillFile.path, SkillFile.size)
                .where(SkillFile.skill_id.in_(skill_ids)).order_by(SkillFile.path)):
            result.setdefault(skill_id, []).append({"path": path, "size": size})
    return result


def package_manifest(db, skill):
    return [{"path": "SKILL.md", "size": len(skill.content.encode("utf-8"))},
            *attachment_manifest(db, [skill.id]).get(skill.id, [])]


def read_skill_file(db, skill, path: str, offset: int):
    if path == "SKILL.md":
        content = skill.content
    else:
        data = db.scalar(select(SkillFile.data).where(SkillFile.skill_id == skill.id, SkillFile.path == path))
        if data is None:
            raise HTTPException(404, "技能包文件不存在")
        try:
            content = data.decode("utf-8-sig")
            if chr(0) in content:
                raise UnicodeError
        except UnicodeError:
            raise HTTPException(422, "该技能附件不是 UTF-8 文本") from None
    if offset > len(content):
        raise HTTPException(422, "读取偏移超出文件范围")
    end = min(offset + 6000, len(content))
    return {"path": path, "text": content[offset:end], "next_offset": end if end < len(content) else None}
