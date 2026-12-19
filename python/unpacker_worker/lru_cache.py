from collections import OrderedDict


class ByteLruCache:
    """Bounded byte cache for dependency bundle payloads inside a persistent worker."""

    def __init__(self, max_bytes: int = 256 * 1024 * 1024):
        self.max_bytes = max_bytes
        self.total_bytes = 0
        self._items: OrderedDict[str, bytes] = OrderedDict()

    def __len__(self) -> int:
        return len(self._items)

    def get(self, key: str) -> bytes | None:
        val = self._items.get(key)
        if val is not None:
            self._items.move_to_end(key)
        return val

    def put(self, key: str, data: bytes) -> None:
        size = len(data)
        if size > self.max_bytes // 2:
            return
        if key in self._items:
            self.total_bytes -= len(self._items.pop(key))
        while self._items and self.total_bytes + size > self.max_bytes:
            _, evicted = self._items.popitem(last=False)
            self.total_bytes -= len(evicted)
        self._items[key] = data
        self.total_bytes += size
