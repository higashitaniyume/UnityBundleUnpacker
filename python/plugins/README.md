# Custom Bundle Decryptor Plugins

Place any `.py` script in this folder to transform custom-encrypted or obfuscated Unity AssetBundles before unpacking.

## Plugin Interface

Define a function `transform_bundle(data: bytes, path: str) -> bytes`:

```python
def transform_bundle(data: bytes, path: str) -> bytes:
    # Example: strip a custom prefix or XOR first 256 bytes
    return data
```

You can also optionally define `PLUGIN_NAME = "My Game Decryptor"` and `PLUGIN_DESCRIPTION = "..."`.
The app discovers all `.py` files in this folder automatically without recompiling C#.
