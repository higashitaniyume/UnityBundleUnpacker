import json
import logging
import os
import sys

# Reserve stdout strictly for NDJSON protocol frames; redirect print/logging to stderr
_REAL_STDOUT = sys.stdout
sys.stdout = sys.stderr

logging.basicConfig(
    stream=sys.stderr,
    level=logging.WARNING,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)

import PIL
import UnityPy

from .exporters import handle_unpack_job
from .fast_sprite import install_patch


def emit(payload: dict) -> None:
    line = json.dumps(payload, ensure_ascii=False)
    _REAL_STDOUT.write(line + "\n")
    _REAL_STDOUT.flush()


def main() -> None:
    install_patch()
    emit({
        "type": "ready",
        "pid": os.getpid(),
        "unitypy": getattr(UnityPy, "__version__", "unknown"),
        "pillow": getattr(PIL, "__version__", "unknown"),
    })

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception as ex:
            emit({"type": "protocol_error", "message": str(ex)})
            continue

        mtype = msg.get("type")
        if mtype == "shutdown":
            emit({"type": "bye"})
            break
        elif mtype == "unpack":
            emit(handle_unpack_job(msg, on_progress=emit))
        else:
            emit({"type": "protocol_error", "message": f"Unknown message type: {mtype}"})
