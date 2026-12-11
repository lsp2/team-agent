"""Store Chrome 1.x.y release order in the existing integer columns."""

VERSION_PATTERN = r"^1\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,4})$"
PATCH_RANGE = 65536


def version_order(version: str) -> int:
    _, minor, patch = map(int, version.split("."))
    if patch >= PATCH_RANGE:
        raise ValueError("Chrome extension patch is out of range")
    return minor * PATCH_RANGE + patch


def release_number(order: int) -> str:
    minor, patch = divmod(order, PATCH_RANGE)
    return f"1.{minor}.{patch}"


def next_release_number(order: int) -> str | None:
    return release_number(order + 1) if order % PATCH_RANGE < PATCH_RANGE - 1 else None
