import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from unpacker_worker.exporters import _find_crid_bytes_in_typetree, handle_unpack_job
from unpacker_worker.io_utils import (
    detect_text_ext,
    detect_video_ext,
    sanitize_segment,
    write_bytes_atomic_unique,
)
from unpacker_worker.lru_cache import ByteLruCache


class WorkerPackageTests(unittest.TestCase):
    def test_lru_cache_eviction(self):
        cache = ByteLruCache(max_bytes=100)
        cache.put("a", b"x" * 40)
        cache.put("b", b"y" * 40)
        self.assertIsNotNone(cache.get("a"))  # refresh 'a'
        cache.put("c", b"z" * 40)             # evicts 'b'
        self.assertIsNotNone(cache.get("a"))
        self.assertIsNone(cache.get("b"))
        self.assertIsNotNone(cache.get("c"))

    def test_sanitize_reserved_windows_names(self):
        self.assertEqual(sanitize_segment("CON"), "_CON")
        self.assertEqual(sanitize_segment("bad:name*?.png"), "bad_name__.png")
        self.assertEqual(sanitize_segment("..."), "_unnamed")

    def test_detect_extensions(self):
        self.assertEqual(detect_text_ext("Setting_fui", b"FGUI\x00\x00\x00\x06"), ".bytes")
        self.assertEqual(detect_text_ext("meta", b'{"a": 1}'), ".json")
        self.assertEqual(detect_text_ext("readme", b"hello world\n"), ".txt")
        self.assertEqual(detect_video_ext("Assets/V.webm", b"\x1a\x45\xdf\xa3"), ".webm")
        self.assertEqual(detect_video_ext("", b"\x00\x00\x00\x18ftypmp42"), ".mp4")
        self.assertEqual(detect_video_ext("", b"CRID" + b"\x00" * 32), ".usm")

    def test_find_crid_bytes_in_typetree(self):
        crid_bytes = b"CRID" + b"\x00" * 40
        # CriWare.Assets.CriManaUsmAsset serialized RefIds layout (list[int])
        tree_refs = {
            "m_Name": "VSkill_Hero117_Max",
            "references": {
                "version": 2,
                "RefIds": [
                    {
                        "rid": 1000,
                        "type": {"class": "CriSerializedBytesAssetImpl"},
                        "data": {"data": list(crid_bytes)},
                    }
                ],
            },
        }
        self.assertEqual(_find_crid_bytes_in_typetree(tree_refs), crid_bytes)
        # Direct RawData layout
        self.assertEqual(_find_crid_bytes_in_typetree({"RawData": crid_bytes}), crid_bytes)
        # Non-CRID MonoBehaviour returns None
        self.assertIsNone(_find_crid_bytes_in_typetree({"RawData": b"BKHD" + b"\x00" * 40}))

    def test_atomic_unique_write_handles_collisions(self):
        with tempfile.TemporaryDirectory() as td:
            p = Path(td) / "icon.png"
            # Includes LF (0x0A) and CRLF to guard against Windows text-mode newline translation
            payload1 = b"\x89PNG\r\n\x1a\n\x00\x0a\xff"
            payload2 = b"BKHD\x0a\x00\x0a\x0d"
            p1 = write_bytes_atomic_unique(p, 100, payload1)
            p2 = write_bytes_atomic_unique(p, 200, payload2)
            self.assertEqual(p1.name, "icon.png")
            self.assertEqual(p2.name, "icon_200.png")
            self.assertEqual(p1.read_bytes(), payload1)
            self.assertEqual(p2.read_bytes(), payload2)

    def test_worker_ndjson_handshake_and_shutdown(self):
        proc = subprocess.run(
            [sys.executable, "-u", str(ROOT / "worker_main.py")],
            input='{"type":"shutdown"}\n',
            text=True,
            capture_output=True,
            timeout=15,
            check=True,
        )
        lines = [json.loads(line) for line in proc.stdout.strip().splitlines()]
        self.assertEqual(lines[0]["type"], "ready")
        self.assertEqual(lines[1]["type"], "bye")

    def test_unpack_job_returns_provenance_fields(self):
        with tempfile.TemporaryDirectory() as td:
            fake_bundle = Path(td) / "empty.bundle"
            fake_bundle.write_bytes(b"not_a_real_bundle")
            out_dir = Path(td) / "out"
            progress_events = []
            res = handle_unpack_job(
                {
                    "jobId": 1,
                    "bundlePath": str(fake_bundle),
                    "bundleName": "empty.bundle",
                    "relativePath": "empty.bundle",
                    "outRoot": str(out_dir),
                    "exportTypes": ["Sprite", "Texture2D"],
                },
                on_progress=progress_events.append,
            )
            self.assertEqual(res["type"], "result")
            self.assertGreaterEqual(len(progress_events), 1)
            self.assertEqual(progress_events[0]["type"], "progress")
            self.assertEqual(progress_events[0]["stage"], "load")
            self.assertIn("exportedFiles", res)
            self.assertIn("extractedUsms", res)
            self.assertIn("outputDirs", res)
            self.assertIn("exportedFilesTruncated", res)
            self.assertIsInstance(res["exportedFiles"], list)
            self.assertIsInstance(res["extractedUsms"], list)
            self.assertIsInstance(res["outputDirs"], list)
            self.assertFalse(res["exportedFilesTruncated"])


if __name__ == "__main__":
    unittest.main()
