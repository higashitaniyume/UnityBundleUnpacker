import importlib.util
from pathlib import Path
from typing import Callable

from .lru_cache import ByteLruCache

UNITY_MAGICS = (b"UnityFS\x00", b"UnityWeb\x00", b"UnityRaw\x00", b"UnityArchive\x00")
_DEP_CACHE = ByteLruCache()
_PLUGIN_CACHE: dict[str, Callable[[bytes, str], bytes]] = {}


def load_decrypt_plugin(plugin_path: str | None) -> Callable[[bytes, str], bytes] | None:
    if not plugin_path:
        return None
    if plugin_path in _PLUGIN_CACHE:
        return _PLUGIN_CACHE[plugin_path]
    spec = importlib.util.spec_from_file_location("custom_bundle_decryptor", plugin_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Cannot load decrypt plugin: {plugin_path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    fn = getattr(mod, "transform_bundle", None)
    if not callable(fn):
        raise RuntimeError(f"Plugin {plugin_path} does not define callable transform_bundle(data, path)")
    _PLUGIN_CACHE[plugin_path] = fn
    return fn


def read_stripped_bundle_bytes(
    path: str,
    header_offset: int,
    decrypt_fn: Callable[[bytes, str], bytes] | None,
    use_cache: bool = False,
) -> bytes:
    cache_key = f"{path}|{header_offset}|{id(decrypt_fn)}"
    if use_cache:
        cached = _DEP_CACHE.get(cache_key)
        if cached is not None:
            return cached

    raw = Path(path).read_bytes()
    if decrypt_fn is not None:
        transformed = decrypt_fn(raw, path)
        if not isinstance(transformed, (bytes, bytearray, memoryview)):
            raise TypeError("transform_bundle must return bytes")
        raw = bytes(transformed)
        head = raw[:4096]
        for magic in UNITY_MAGICS:
            idx = head.find(magic)
            if idx >= 0:
                raw = raw[idx:]
                break
    elif header_offset > 0:
        raw = raw[header_offset:]

    if use_cache:
        _DEP_CACHE.put(cache_key, raw)
    return raw
