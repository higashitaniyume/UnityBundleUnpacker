import type { BundleFileEntry, BundleOutputRecord, OutputFileItem } from '@/lib/bridge';

export const ALL_EXPORT_TYPE_KEYS = [
  'Texture2D',
  'Sprite',
  'Audio',
  'VideoClip',
  'TextAsset',
  'Font',
  'Mesh',
  'Cubemap',
  'Shader',
  'AnimationClip',
  'Material',
] as const;

export const EXPORT_TYPE_PRESETS: ReadonlyArray<{ id: string; label: string; keys: readonly string[] }> = [
  { id: 'all', label: '全部资源', keys: ALL_EXPORT_TYPE_KEYS },
  { id: 'images', label: '仅图像', keys: ['Texture2D', 'Sprite', 'Cubemap'] },
  { id: 'audio', label: '仅音频', keys: ['Audio'] },
  { id: 'text', label: '仅文本/配置', keys: ['TextAsset'] },
  { id: 'media', label: '仅音视频', keys: ['Audio', 'VideoClip'] },
];

export interface BundleOutputLookup {
  bySource: Map<string, BundleOutputRecord>;
  byRel: Map<string, BundleOutputRecord>;
}

export function normalizeSourceKey(path: string | null | undefined): string {
  if (!path) return '';
  return path.trim().replace(/\//g, '\\').toLowerCase();
}

export function normalizeRelKey(path: string | null | undefined): string {
  if (!path) return '';
  return path.trim().replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
}

export function buildBundleOutputLookup(records: readonly BundleOutputRecord[]): BundleOutputLookup {
  const bySource = new Map<string, BundleOutputRecord>();
  const byRel = new Map<string, BundleOutputRecord>();
  for (const r of records) {
    const sk = normalizeSourceKey(r.sourcePath);
    if (sk) bySource.set(sk, r);
    const rk = normalizeRelKey(r.relativePath);
    if (rk) byRel.set(rk, r);
  }
  return { bySource, byRel };
}

export function findBundleOutputRecord(
  bundle: Pick<BundleFileEntry, 'sourcePath' | 'relativePath' | 'fromZip'>,
  lookup: BundleOutputLookup
): BundleOutputRecord | null {
  if (!bundle.fromZip) {
    const sk = normalizeSourceKey(bundle.sourcePath);
    if (sk) {
      const hit = lookup.bySource.get(sk);
      if (hit) return hit;
    }
  }
  const rk = normalizeRelKey(bundle.relativePath);
  if (rk) {
    const hit = lookup.byRel.get(rk);
    if (hit) return hit;
  }
  return null;
}

export function isPartialExportFilter(exportTypes: readonly string[]): boolean {
  const active = new Set(exportTypes.map((x) => x.toLowerCase()));
  return ALL_EXPORT_TYPE_KEYS.some((k) => !active.has(k.toLowerCase()));
}

export function formatExportFilterSummary(exportTypes: readonly string[]): string {
  if (exportTypes.length === 0) return '未选';
  if (!isPartialExportFilter(exportTypes)) return `全部 (${ALL_EXPORT_TYPE_KEYS.length})`;
  if (exportTypes.length <= 2) return exportTypes.join(' + ');
  return `${exportTypes.slice(0, 2).join(' + ')} 等 ${exportTypes.length} 项`;
}

export function findExcludedObjectTypes(
  objectTypes: Record<string, number>,
  exportTypesUsed: readonly string[]
): string[] {
  const enabled = new Set(exportTypesUsed.map((x) => x.toLowerCase()));
  const pairs: ReadonlyArray<[string, string]> = [
    ['Sprite', 'Sprite'],
    ['Texture2D', 'Texture2D'],
    ['TextAsset', 'TextAsset'],
    ['AudioClip', 'Audio'],
    ['VideoClip', 'VideoClip'],
    ['Font', 'Font'],
    ['Mesh', 'Mesh'],
    ['Cubemap', 'Cubemap'],
    ['Shader', 'Shader'],
    ['AnimationClip', 'AnimationClip'],
    ['Material', 'Material'],
  ];
  const excluded: string[] = [];
  for (const [objType, key] of pairs) {
    const cnt = objectTypes[objType] ?? 0;
    if (cnt > 0 && !enabled.has(key.toLowerCase())) {
      excluded.push(`${objType}×${cnt}`);
    }
  }
  return excluded;
}

export function findCommonParentFolder(relativePaths: readonly string[]): string | null {
  const dirs = relativePaths
    .map((p) => {
      const norm = p.replace(/\\/g, '/');
      const idx = norm.lastIndexOf('/');
      return idx > 0 ? norm.slice(0, idx) : '';
    })
    .filter(Boolean);
  if (dirs.length === 0) return null;

  let parts = dirs[0].split('/');
  for (let i = 1; i < dirs.length; i++) {
    const next = dirs[i].split('/');
    let match = 0;
    while (match < parts.length && match < next.length && parts[match].toLowerCase() === next[match].toLowerCase()) {
      match++;
    }
    parts = parts.slice(0, match);
    if (parts.length === 0) return null;
  }
  return parts.join('/');
}

export function collectAncestorFolders(relativePath: string, isFolder = false): string[] {
  const norm = relativePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!norm) return [];
  const segs = norm.split('/');
  const limit = isFolder ? segs.length : segs.length - 1;
  const out: string[] = [];
  for (let i = 1; i <= limit; i++) {
    out.push(segs.slice(0, i).join('/'));
  }
  return out;
}

export function matchBundleOutputFiles(
  record: BundleOutputRecord,
  browserFiles: readonly OutputFileItem[]
): OutputFileItem[] {
  if (browserFiles.length === 0) return [];
  const fileSet = new Set(record.outputFiles.map(normalizeRelKey));
  const dirPrefixes = record.outputFilesTruncated
    ? record.outputDirs.map((d) => `${normalizeRelKey(d)}/`)
    : [];

  return browserFiles.filter((f) => {
    const key = normalizeRelKey(f.relativePath);
    if (fileSet.has(key)) return true;
    if (dirPrefixes.length > 0 && dirPrefixes.some((pref) => key.startsWith(pref))) return true;
    return false;
  });
}
