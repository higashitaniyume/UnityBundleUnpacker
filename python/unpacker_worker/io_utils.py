import io
import json
import os
import re
from pathlib import Path

INVALID_CHARS_RE = re.compile(r'[<>:"|?*\x00-\x1f]')
WINDOWS_RESERVED = {
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
}


def sanitize_segment(name: str) -> str:
    name = INVALID_CHARS_RE.sub("_", name).strip().rstrip(".")
    if not name or name in (".", ".."):
        return "_unnamed"
    if name.upper() in WINDOWS_RESERVED:
        name = "_" + name
    return name


def sanitize_rel_path(path_str: str) -> Path:
    parts = [sanitize_segment(p) for p in path_str.replace("\\", "/").split("/") if p and p not in (".", "..")]
    return Path(*parts) if parts else Path("_unnamed")


def write_bytes_atomic_unique(target: Path, path_id: int, data: bytes) -> Path:
    """Atomically reserves a unique filename and writes already-encoded bytes (binary-safe, zero 0-byte stubs)."""
    target.parent.mkdir(parents=True, exist_ok=True)
    flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_BINARY", 0)
    candidates = [target, target.with_name(f"{target.stem}_{path_id}{target.suffix}")]
    for cand in candidates:
        try:
            fd = os.open(str(cand), flags)
            with os.fdopen(fd, "wb") as fp:
                fp.write(data)
            return cand
        except FileExistsError:
            continue
    i = 2
    while True:
        cand = target.with_name(f"{target.stem}_{path_id}_{i}{target.suffix}")
        try:
            fd = os.open(str(cand), flags)
            with os.fdopen(fd, "wb") as fp:
                fp.write(data)
            return cand
        except FileExistsError:
            i += 1


def encode_png(image, compress_level: int) -> bytes:
    buf = io.BytesIO()
    image.save(buf, format="PNG", compress_level=compress_level)
    return buf.getvalue()


def make_json_safe(obj):
    if isinstance(obj, (bytes, bytearray, memoryview)):
        return f"<bytes len={len(obj)}>"
    if isinstance(obj, dict):
        return {str(k): make_json_safe(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        if len(obj) > 500 and all(isinstance(x, int) and 0 <= x <= 255 for x in obj[:32]):
            return f"<byte_list len={len(obj)}>"
        return [make_json_safe(x) for x in obj]
    return obj


def detect_text_ext(name: str, raw: bytes) -> str:
    lower = name.lower()
    for ext in (".json", ".txt", ".xml", ".bytes", ".lua", ".csv", ".yaml", ".yml", ".atlas", ".skel", ".fnt", ".shader", ".cginc", ".bin"):
        if lower.endswith(ext):
            return ""
    if raw.startswith(b"FGUI"):
        return ".bytes"
    if b"\x00" in raw[:4096]:
        return ".bytes"
    try:
        text = raw.decode("utf-8")
        stripped = text.lstrip()
        if stripped.startswith("{") or stripped.startswith("["):
            json.loads(text)
            return ".json"
        sample = text[:512]
        non_print = sum(1 for c in sample if ord(c) < 32 and c not in "\r\n\t")
        if len(sample) > 0 and non_print / len(sample) < 0.05:
            return ".txt"
    except Exception:
        pass
    return ".bytes"


def detect_video_ext(orig_path: str, raw: bytes) -> str:
    if raw.startswith(b"CRID"):
        return ".usm"
    if orig_path:
        ext = Path(orig_path).suffix.lower()
        if ext in (".webm", ".mp4", ".mov", ".ogv", ".avi", ".mkv", ".m4v", ".asf", ".wmv", ".mpg", ".mpeg", ".usm"):
            return ext
    if raw.startswith(b"\x1a\x45\xdf\xa3"):
        return ".webm"
    if len(raw) >= 12 and raw[4:8] == b"ftyp":
        return ".mp4"
    if raw.startswith(b"OggS"):
        return ".ogv"
    return ".bin"


def infer_bundle_group(bundle_name: str, relative_path: str, cat_entries: list) -> str:
    if not cat_entries:
        rel = relative_path.replace("\\", "/")
        p = Path(rel)
        stem = str(p.with_suffix("")).replace("\\", "/")
        return stem or f"_bundle_{bundle_name[:12]}"

    pks = sorted({e["primaryKey"] for e in cat_entries if e.get("primaryKey")})
    if len(pks) == 1:
        pk = pks[0].replace("\\", "/").removeprefix("Assets/")
        p = Path(pk)
        if p.suffix:
            pk = str(p.with_suffix("")).replace("\\", "/")
        return pk

    split_paths = [p.replace("\\", "/").removeprefix("Assets/").split("/") for p in pks]
    common = []
    for parts in zip(*split_paths):
        if len(set(parts)) == 1:
            common.append(parts[0])
        else:
            break
    if common:
        return "/".join(common)

    rts = {e.get("resourceType", "") for e in cat_entries}
    if rts == {"UnityEngine.TextAsset"} and len(pks) > 10:
        return "Configs"
    return f"{pks[0]}_etc_{bundle_name[:8]}"
