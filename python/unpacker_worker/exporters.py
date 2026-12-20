import json
import time
import traceback
from pathlib import Path
from typing import Callable

import UnityPy

from .io_utils import (
    detect_text_ext,
    detect_video_ext,
    encode_png,
    infer_bundle_group,
    make_json_safe,
    sanitize_rel_path,
    sanitize_segment,
    write_bytes_atomic_unique,
)
from .plugins import load_decrypt_plugin, read_stripped_bundle_bytes


_UNITY_TYPE_TO_EXPORT_KEY = {
    "Texture2D": "Texture2D",
    "Sprite": "Sprite",
    "Cubemap": "Cubemap",
    "VideoClip": "VideoClip",
    "TextAsset": "TextAsset",
    "AudioClip": "Audio",
    "Font": "Font",
    "Mesh": "Mesh",
    "Shader": "Shader",
    "AnimationClip": "AnimationClip",
    "Material": "Material",
}


def _extract_crid_bytes(val) -> bytes | None:
    """Returns raw bytes if val starts with CRIWARE USM 'CRID' magic (0x43 0x52 0x49 0x44)."""
    if isinstance(val, (bytes, bytearray, memoryview)):
        if len(val) >= 32 and bytes(val[:4]) == b"CRID":
            return bytes(val)
        return None
    if isinstance(val, list) and len(val) >= 32:
        if val[0] == 67 and val[1] == 82 and val[2] == 73 and val[3] == 68:
            try:
                return bytes(val)
            except (TypeError, ValueError):
                return None
    return None


def _find_crid_bytes_in_typetree(tree: dict) -> bytes | None:
    """Inspects MonoBehaviour typetree for CRIWARE CriManaUsmAsset / serialized CRID byte buffers."""
    if not isinstance(tree, dict):
        return None

    refs = tree.get("references")
    if isinstance(refs, dict):
        ref_ids = refs.get("RefIds")
        if isinstance(ref_ids, list):
            for ref in ref_ids:
                if not isinstance(ref, dict):
                    continue
                rdata = ref.get("data")
                if isinstance(rdata, dict):
                    for key in ("data", "RawData", "rawData", "bytes", "m_Data"):
                        hit = _extract_crid_bytes(rdata.get(key))
                        if hit is not None:
                            return hit

    for key in ("RawData", "rawData", "data", "bytes", "usmData", "m_Data"):
        hit = _extract_crid_bytes(tree.get(key))
        if hit is not None:
            return hit

    return None


def _strip_usm_suffix(name: str) -> str:
    lower = name.lower()
    if lower.endswith(".usm.bytes"):
        return name[:-10] or name
    if lower.endswith(".usm"):
        return name[:-4] or name
    if lower.endswith(".bytes"):
        return name[:-6] or name
    return name


def handle_unpack_job(job: dict, on_progress: Callable[[dict], None] | None = None) -> dict:
    job_id = job["jobId"]
    bundle_path = job["bundlePath"]
    bundle_name = job["bundleName"]
    relative_path = job.get("relativePath", bundle_name)
    header_offset = int(job.get("headerOffset", 0))
    deps = job.get("deps", [])
    cat_entries = job.get("catalogEntries", [])
    out_root = Path(job["outRoot"])
    export_types = set(job.get("exportTypes", []))
    png_compress = int(job.get("pngCompress", 3))
    keep_stripped = bool(job.get("keepStrippedBundles", False))
    decrypt_plugin = job.get("decryptPlugin")

    exported: dict[str, int] = {}
    skipped: dict[str, int] = {}
    object_types: dict[str, int] = {}
    extracted_banks: list[str] = []
    extracted_usms: list[str] = []
    exported_files: list[str] = []
    exported_files_truncated = False
    output_dirs: list[str] = []
    output_dirs_seen: set[str] = set()
    errors: list[dict] = []
    exported_total = 0
    last_progress_emit = 0.0

    max_tracked_files = 500

    def emit_progress(
        stage: str,
        completed: int,
        total: int,
        current_asset: str | None = None,
        detail: str | None = None,
        force: bool = False,
    ) -> None:
        nonlocal last_progress_emit
        if on_progress is None:
            return
        now = time.monotonic()
        if not force and (now - last_progress_emit) < 0.12:
            return
        last_progress_emit = now
        on_progress({
            "type": "progress",
            "jobId": job_id,
            "bundle": relative_path,
            "stage": stage,
            "completed": completed,
            "total": total,
            "exported": exported_total,
            "currentAsset": current_asset,
            "detail": detail,
        })

    def inc(d: dict, k: str, n: int = 1):
        nonlocal exported_total
        d[k] = d.get(k, 0) + n
        if d is exported:
            exported_total += n

    def track_output(saved_path: Path):
        nonlocal exported_files_truncated
        try:
            rel = saved_path.relative_to(out_root).as_posix()
        except ValueError:
            rel = saved_path.name
        if "/" in rel:
            folder = rel.rsplit("/", 1)[0]
            if folder and folder not in output_dirs_seen:
                output_dirs_seen.add(folder)
                output_dirs.append(folder)
        if len(exported_files) < max_tracked_files:
            exported_files.append(rel)
        else:
            exported_files_truncated = True

    try:
        decrypt_fn = load_decrypt_plugin(decrypt_plugin)
        emit_progress("load", 0, 0, bundle_name, f"正在读取并解析 Bundle: {bundle_name}", force=True)
        primary_bytes = read_stripped_bundle_bytes(bundle_path, header_offset, decrypt_fn, use_cache=False)

        if keep_stripped:
            rel_strip = sanitize_rel_path(relative_path)
            strip_out = out_root / "stripped_bundles" / rel_strip
            strip_out.parent.mkdir(parents=True, exist_ok=True)
            strip_out.write_bytes(primary_bytes)

        env = UnityPy.Environment()
        env.find_file = lambda name, is_dependency=True, _env=env: _env.get_cab(
            name.replace("\\", "/").rsplit("/", 1)[-1].lower()
        )

        env.load_file(primary_bytes, name=bundle_name)
        primary_bundle_files: dict[str, object] = {}
        primary_objects = []

        for bf in env.files.values():
            if hasattr(bf, "files") and isinstance(bf.files, dict):
                for fname, fobj in bf.files.items():
                    primary_bundle_files[fname] = fobj
                    if hasattr(fobj, "objects"):
                        primary_objects.extend(fobj.objects.values())
            elif hasattr(bf, "objects"):
                primary_objects.extend(bf.objects.values())

        for dep_idx, dep in enumerate(deps, 1):
            dep_path = dep["path"]
            dep_off = int(dep.get("headerOffset", 0))
            emit_progress(
                "deps",
                dep_idx - 1,
                len(deps),
                Path(dep_path).name,
                f"正在加载链式依赖 ({dep_idx}/{len(deps)}): {Path(dep_path).name}",
                force=(dep_idx == 1),
            )
            try:
                dep_bytes = read_stripped_bundle_bytes(dep_path, dep_off, decrypt_fn, use_cache=True)
                env.load_file(dep_bytes, name=Path(dep_path).name, is_dependency=True)
            except Exception as dex:
                errors.append({"assetType": "Dependency", "pathId": None, "message": f"Failed dep {Path(dep_path).name}: {dex}"})

        pid_to_container: dict[int, str] = {}
        diced_sprite_atlas_map: dict[int, str] = {}

        total_primary_objects = len(primary_objects)
        emit_progress("scan", 0, total_primary_objects, bundle_name, f"正在解析对象表 (共 {total_primary_objects} 个对象)...", force=True)

        for scan_idx, o in enumerate(primary_objects, 1):
            tname = o.type.name
            inc(object_types, tname)
            if tname == "AssetBundle":
                try:
                    ab = o.read()
                    for ckey, asset_info in ab.m_Container:
                        if asset_info.asset.file_id == 0:
                            pid_to_container.setdefault(asset_info.asset.path_id, ckey)
                except Exception as ex:
                    errors.append({"assetType": "AssetBundle", "pathId": str(o.path_id), "message": str(ex)})
            elif tname == "MonoBehaviour":
                try:
                    tree = o.read_typetree()
                    handled_mb = False
                    if "sprites" in tree and "textures" in tree and isinstance(tree.get("sprites"), list):
                        atlas_name = tree.get("m_Name") or f"atlas_{o.path_id}"
                        for sp_ptr in tree["sprites"]:
                            if isinstance(sp_ptr, dict) and sp_ptr.get("m_FileID", 0) == 0:
                                diced_sprite_atlas_map[sp_ptr["m_PathID"]] = atlas_name
                        handled_mb = True

                    if not handled_mb and "Audio" in export_types and "RawData" in tree and isinstance(tree["RawData"], (list, bytes, bytearray)):
                        raw_data = bytes(tree["RawData"]) if isinstance(tree["RawData"], list) else bytes(tree["RawData"])
                        if raw_data.startswith(b"BKHD"):
                            bnk_name = sanitize_segment(tree.get("m_Name") or f"bank_{o.path_id}")
                            bnk_target = out_root / "Audio" / "WwiseSoundBanks" / f"{bnk_name}.bnk"
                            saved_bnk = write_bytes_atomic_unique(bnk_target, o.path_id, raw_data)
                            extracted_banks.append(str(saved_bnk))
                            track_output(saved_bnk)
                            inc(exported, "WwiseSoundBank(.bnk)")
                            emit_progress(
                                "scan",
                                scan_idx,
                                total_primary_objects,
                                f"{bnk_name}.bnk",
                                f"已提取 Wwise SoundBank: {bnk_name}.bnk",
                            )
                            ev_names = tree.get("eventNames")
                            if ev_names:
                                ev_json = json.dumps(
                                    {"name": bnk_name, "language": tree.get("language"), "eventNames": ev_names},
                                    ensure_ascii=False,
                                    indent=2,
                                ).encode("utf-8")
                                saved_bnk.with_suffix(".events.json").write_bytes(ev_json)
                            handled_mb = True

                    if not handled_mb and "VideoClip" in export_types:
                        crid_bytes = _find_crid_bytes_in_typetree(tree)
                        if crid_bytes is not None:
                            raw_name = tree.get("m_Name") or f"usm_{o.path_id}"
                            usm_stem = sanitize_segment(_strip_usm_suffix(raw_name))
                            usm_target = out_root / "VideoClip" / "CRI_USM" / f"{usm_stem}.usm"
                            saved_usm = write_bytes_atomic_unique(usm_target, o.path_id, crid_bytes)
                            extracted_usms.append(str(saved_usm))
                            track_output(saved_usm)
                            inc(exported, "CriUsm(.usm)")
                            emit_progress(
                                "scan",
                                scan_idx,
                                total_primary_objects,
                                saved_usm.name,
                                f"已提取 CRI USM 视频: {saved_usm.name}",
                                force=True,
                            )
                except Exception:
                    pass
            if scan_idx % 200 == 0:
                emit_progress("scan", scan_idx, total_primary_objects, bundle_name, f"正在解析对象表 ({scan_idx}/{total_primary_objects})...")

        iid_to_pks: dict[str, list] = {}
        for ce in cat_entries:
            iid_to_pks.setdefault(ce.get("internalId", ""), []).append(ce)

        bundle_group = infer_bundle_group(bundle_name, relative_path, cat_entries)
        bundle_group_rel = sanitize_rel_path(bundle_group)
        tex_count = object_types.get("Texture2D", 0)
        text_count = object_types.get("TextAsset", 0)

        export_targets = [
            o for o in primary_objects
            if _UNITY_TYPE_TO_EXPORT_KEY.get(o.type.name) in export_types
            or (o.type.name == "TextAsset" and "VideoClip" in export_types)
        ]
        export_total = len(export_targets)
        if export_total > 0:
            emit_progress("export", 0, export_total, bundle_name, f"开始导出 {export_total} 个匹配资产...", force=True)

        for exp_idx, o in enumerate(export_targets, 1):
            tname = o.type.name
            last_asset_label: str | None = None
            try:
                if tname == "Texture2D" and "Texture2D" in export_types:
                    tex = o.read()
                    if tex.m_Width <= 0 or tex.m_Height <= 0:
                        inc(skipped, "Texture2D_empty")
                        continue
                    png_bytes = encode_png(tex.image, png_compress)
                    ckey = pid_to_container.get(o.path_id)
                    matched_pk = None
                    if ckey and ckey in iid_to_pks:
                        for ce in iid_to_pks[ckey]:
                            if ce.get("resourceType") == "UnityEngine.Texture2D":
                                matched_pk = ce.get("primaryKey")
                                break
                    if not matched_pk and tex_count == 1 and len(cat_entries) == 1 and cat_entries[0].get("resourceType") == "UnityEngine.Texture2D":
                        matched_pk = cat_entries[0].get("primaryKey")

                    if matched_pk:
                        rel_str = matched_pk.replace("\\", "/").removeprefix("Assets/")
                        rel = sanitize_rel_path(rel_str)
                        if rel.suffix.lower() != ".png":
                            rel = rel.with_name(rel.name + ".png")
                        target = out_root / "Texture2D" / rel
                    else:
                        t_name = sanitize_segment(tex.m_Name or f"tex_{o.path_id}")
                        target = out_root / "Texture2D" / "_embedded" / bundle_group_rel / f"{t_name}.png"

                    saved = write_bytes_atomic_unique(target, o.path_id, png_bytes)
                    track_output(saved)
                    inc(exported, "Texture2D(.png)")
                    last_asset_label = f"Texture2D: {saved.name}"

                elif tname == "Sprite" and "Sprite" in export_types:
                    spr = o.read()
                    png_bytes = encode_png(spr.image, png_compress)
                    s_name = sanitize_segment(spr.m_Name or f"sprite_{o.path_id}")
                    atlas_name = diced_sprite_atlas_map.get(o.path_id)
                    if atlas_name:
                        target = out_root / "Sprite" / bundle_group_rel / sanitize_segment(atlas_name) / f"{s_name}.png"
                    else:
                        target = out_root / "Sprite" / bundle_group_rel / f"{s_name}.png"
                    saved = write_bytes_atomic_unique(target, o.path_id, png_bytes)
                    track_output(saved)
                    inc(exported, "Sprite(.png)")
                    last_asset_label = f"Sprite: {saved.name}"

                elif tname == "Cubemap" and "Cubemap" in export_types:
                    cm = o.read()
                    if getattr(cm, "m_Width", 0) <= 0 or getattr(cm, "m_Height", 0) <= 0:
                        inc(skipped, "Cubemap_empty")
                        continue
                    png_bytes = encode_png(cm.image, png_compress)
                    c_name = sanitize_segment(cm.m_Name or f"cubemap_{o.path_id}")
                    target = out_root / "Cubemap" / bundle_group_rel / f"{c_name}.png"
                    saved = write_bytes_atomic_unique(target, o.path_id, png_bytes)
                    track_output(saved)
                    inc(exported, "Cubemap(.png)")
                    last_asset_label = f"Cubemap: {saved.name}"

                elif tname == "VideoClip" and "VideoClip" in export_types:
                    vc = o.read()
                    ext_res = vc.m_ExternalResources
                    if not ext_res or not ext_res.m_Source:
                        inc(skipped, "VideoClip_no_source")
                        continue
                    res_name = ext_res.m_Source.split("/")[-1]
                    res_obj = primary_bundle_files.get(res_name)
                    if res_obj is None:
                        errors.append({"assetType": "VideoClip", "pathId": str(o.path_id), "message": f"Missing stream resource {res_name}"})
                        continue
                    buf = res_obj.bytes if hasattr(res_obj, "bytes") else res_obj.read()
                    raw_vid = bytes(buf[ext_res.m_Offset : ext_res.m_Offset + ext_res.m_Size])
                    ext = detect_video_ext(getattr(vc, "m_OriginalPath", ""), raw_vid)
                    v_name = sanitize_segment(vc.m_Name or bundle_group.split("/")[-1] or f"video_{o.path_id}")
                    if ext == ".usm":
                        usm_stem = sanitize_segment(_strip_usm_suffix(v_name))
                        target = out_root / "VideoClip" / "CRI_USM" / f"{usm_stem}.usm"
                        saved = write_bytes_atomic_unique(target, o.path_id, raw_vid)
                        extracted_usms.append(str(saved))
                        track_output(saved)
                        inc(exported, "CriUsm(.usm)")
                        last_asset_label = f"CriUsm: {saved.name}"
                    else:
                        target = out_root / "VideoClip" / f"{v_name}{ext}"
                        saved = write_bytes_atomic_unique(target, o.path_id, raw_vid)
                        track_output(saved)
                        inc(exported, f"VideoClip({ext})")
                        last_asset_label = f"VideoClip: {saved.name}"

                elif tname == "TextAsset":
                    ta = o.read()
                    raw_bytes = ta.m_Script.encode("utf-8", "surrogateescape")
                    t_name = sanitize_segment(ta.m_Name or f"text_{o.path_id}")
                    if "VideoClip" in export_types and len(raw_bytes) >= 32 and raw_bytes.startswith(b"CRID"):
                        usm_stem = sanitize_segment(_strip_usm_suffix(t_name))
                        target = out_root / "VideoClip" / "CRI_USM" / f"{usm_stem}.usm"
                        saved = write_bytes_atomic_unique(target, o.path_id, raw_bytes)
                        extracted_usms.append(str(saved))
                        track_output(saved)
                        inc(exported, "CriUsm(.usm)")
                        last_asset_label = f"CriUsm: {saved.name}"
                    elif "TextAsset" in export_types:
                        ext = detect_text_ext(t_name, raw_bytes)
                        if raw_bytes.startswith(b"FGUI") or t_name.endswith("_fui"):
                            sub = Path("FGUI")
                        elif bundle_group == "Configs":
                            sub = Path("Configs")
                        elif text_count == 1 and len(cat_entries) == 1 and cat_entries[0].get("resourceType") == "UnityEngine.TextAsset":
                            sub = Path(".")
                        else:
                            sub = Path("_other") / bundle_group_rel
                        target = out_root / "TextAsset" / sub / f"{t_name}{ext}"
                        saved = write_bytes_atomic_unique(target, o.path_id, raw_bytes)
                        track_output(saved)
                        inc(exported, f"TextAsset({ext or Path(t_name).suffix or '.raw'})")
                        last_asset_label = f"TextAsset: {saved.name}"

                elif tname == "AudioClip" and "Audio" in export_types:
                    ac = o.read()
                    samples = ac.samples
                    if not samples:
                        inc(skipped, "AudioClip_empty")
                        continue
                    for sname, sdata in samples.items():
                        target = out_root / "Audio" / "AudioClip" / bundle_group_rel / sanitize_segment(sname)
                        saved = write_bytes_atomic_unique(target, o.path_id, sdata)
                        track_output(saved)
                        inc(exported, "AudioClip")
                        last_asset_label = f"AudioClip: {saved.name}"

                elif tname == "Font" and "Font" in export_types:
                    ft = o.read()
                    fdata = getattr(ft, "m_FontData", None)
                    if not fdata:
                        inc(skipped, "Font_empty")
                        continue
                    raw_font = bytes(fdata)
                    ext = ".otf" if raw_font.startswith(b"OTTO") else ".ttf"
                    f_name = sanitize_segment(ft.m_Name or f"font_{o.path_id}")
                    target = out_root / "Font" / f"{f_name}{ext}"
                    saved = write_bytes_atomic_unique(target, o.path_id, raw_font)
                    track_output(saved)
                    inc(exported, f"Font({ext})")
                    last_asset_label = f"Font: {saved.name}"

                elif tname == "Mesh" and "Mesh" in export_types:
                    mesh = o.read()
                    obj_str = mesh.export()
                    if not obj_str:
                        inc(skipped, "Mesh_empty")
                        continue
                    m_name = sanitize_segment(mesh.m_Name or f"mesh_{o.path_id}")
                    target = out_root / "Mesh" / bundle_group_rel / f"{m_name}.obj"
                    saved = write_bytes_atomic_unique(target, o.path_id, obj_str.encode("utf-8"))
                    track_output(saved)
                    inc(exported, "Mesh(.obj)")
                    last_asset_label = f"Mesh: {saved.name}"

                elif tname == "Shader" and "Shader" in export_types:
                    sh = o.read()
                    try:
                        sh_txt = sh.export()
                    except Exception:
                        sh_txt = None
                    if not sh_txt:
                        inc(skipped, "Shader_unexportable")
                        continue
                    s_name = sanitize_segment(sh.m_Name or getattr(getattr(sh, "m_ParsedForm", None), "m_Name", None) or f"shader_{o.path_id}")
                    target = out_root / "Shader" / bundle_group_rel / f"{s_name}.shader"
                    saved = write_bytes_atomic_unique(target, o.path_id, sh_txt.encode("utf-8"))
                    track_output(saved)
                    inc(exported, "Shader(.shader)")
                    last_asset_label = f"Shader: {saved.name}"

                elif tname == "AnimationClip" and "AnimationClip" in export_types:
                    tree = o.read_typetree()
                    a_name = sanitize_segment(tree.get("m_Name") or f"anim_{o.path_id}")
                    data = json.dumps(make_json_safe(tree), ensure_ascii=False, indent=2).encode("utf-8")
                    target = out_root / "AnimationClip" / bundle_group_rel / f"{a_name}.json"
                    saved = write_bytes_atomic_unique(target, o.path_id, data)
                    track_output(saved)
                    inc(exported, "AnimationClip(.json)")
                    last_asset_label = f"AnimationClip: {saved.name}"

                elif tname == "Material" and "Material" in export_types:
                    tree = o.read_typetree()
                    m_name = sanitize_segment(tree.get("m_Name") or f"mat_{o.path_id}")
                    data = json.dumps(make_json_safe(tree), ensure_ascii=False, indent=2).encode("utf-8")
                    target = out_root / "Material" / bundle_group_rel / f"{m_name}.json"
                    saved = write_bytes_atomic_unique(target, o.path_id, data)
                    track_output(saved)
                    inc(exported, "Material(.json)")
                    last_asset_label = f"Material: {saved.name}"

            except Exception as ex:
                errors.append({"assetType": tname, "pathId": str(o.path_id), "message": str(ex)})

            asset_desc = last_asset_label or f"{tname} #{o.path_id}"
            emit_progress(
                "export",
                exp_idx,
                export_total,
                asset_desc,
                f"正在导出 ({exp_idx}/{export_total}): {asset_desc}",
                force=(exp_idx == export_total),
            )

    except Exception as ex:
        errors.append({"assetType": "BUNDLE_LOAD", "pathId": None, "message": f"{ex}\n{traceback.format_exc(limit=3)}"})

    return {
        "type": "result",
        "jobId": job_id,
        "bundle": relative_path,
        "exported": exported,
        "skipped": skipped,
        "objectTypes": object_types,
        "extractedBanks": extracted_banks,
        "extractedUsms": extracted_usms,
        "exportedFiles": exported_files,
        "outputDirs": output_dirs,
        "exportedFilesTruncated": exported_files_truncated,
        "errors": errors,
    }
