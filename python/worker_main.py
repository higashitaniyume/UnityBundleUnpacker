import os
import sys

# Windows embeddable Python (._pth mode) does not add the script directory to sys.path automatically.
_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

from unpacker_worker.protocol import main

if __name__ == "__main__":
    main()
