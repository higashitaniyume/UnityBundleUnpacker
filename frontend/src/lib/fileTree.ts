export interface TreeFolderNode<T> {
  kind: 'folder';
  path: string;
  name: string;
  folders: TreeFolderNode<T>[];
  files: TreeFileNode<T>[];
  fileCount: number;
  totalBytes: number;
}

export interface TreeFileNode<T> {
  kind: 'file';
  path: string;
  name: string;
  sizeBytes: number;
  item: T;
}

export type FlatTreeRow<T> =
  | {
      kind: 'folder';
      path: string;
      name: string;
      depth: number;
      fileCount: number;
      totalBytes: number;
      expanded: boolean;
    }
  | {
      kind: 'file';
      path: string;
      name: string;
      depth: number;
      sizeBytes: number;
      item: T;
    };

export function normalizeRelPath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
}

export function folderContainsPath(folderPath: string | null, itemRelPath: string): boolean {
  if (!folderPath) return true;
  const normFolder = normalizeRelPath(folderPath);
  if (!normFolder) return true;
  const normItem = normalizeRelPath(itemRelPath);
  return normItem === normFolder || normItem.startsWith(`${normFolder}/`);
}

export function buildFileTree<T>(
  items: T[],
  getRelPath: (item: T) => string,
  getSize: (item: T) => number
): TreeFolderNode<T> {
  const root: TreeFolderNode<T> = {
    kind: 'folder',
    path: '',
    name: '',
    folders: [],
    files: [],
    fileCount: 0,
    totalBytes: 0,
  };

  const folderMap = new Map<string, TreeFolderNode<T>>([['', root]]);

  for (const item of items) {
    const norm = normalizeRelPath(getRelPath(item));
    const parts = norm.split('/').filter(Boolean);
    if (parts.length === 0) continue;

    let parent = root;
    let accPath = '';
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i];
      accPath = accPath ? `${accPath}/${seg}` : seg;
      let next = folderMap.get(accPath);
      if (!next) {
        next = {
          kind: 'folder',
          path: accPath,
          name: seg,
          folders: [],
          files: [],
          fileCount: 0,
          totalBytes: 0,
        };
        folderMap.set(accPath, next);
        parent.folders.push(next);
      }
      parent = next;
    }

    const fileName = parts[parts.length - 1];
    parent.files.push({
      kind: 'file',
      path: norm,
      name: fileName,
      sizeBytes: getSize(item),
      item,
    });
  }

  function finalize(node: TreeFolderNode<T>): { count: number; bytes: number } {
    node.folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    node.files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));

    let count = node.files.length;
    let bytes = node.files.reduce((sum, f) => sum + f.sizeBytes, 0);
    for (const sub of node.folders) {
      const child = finalize(sub);
      count += child.count;
      bytes += child.bytes;
    }
    node.fileCount = count;
    node.totalBytes = bytes;
    return { count, bytes };
  }

  finalize(root);
  return root;
}

export function collectAllFolderPaths<T>(root: TreeFolderNode<T>): string[] {
  const out: string[] = [];
  function walk(node: TreeFolderNode<T>) {
    for (const sub of node.folders) {
      out.push(sub.path);
      walk(sub);
    }
  }
  walk(root);
  return out;
}

export function collectTopFolderPaths<T>(root: TreeFolderNode<T>, maxDepth = 1): string[] {
  const out: string[] = [];
  function walk(node: TreeFolderNode<T>, depth: number) {
    if (depth > maxDepth) return;
    for (const sub of node.folders) {
      out.push(sub.path);
      walk(sub, depth + 1);
    }
  }
  walk(root, 1);
  return out;
}

export function flattenVisibleTree<T>(
  root: TreeFolderNode<T>,
  expandedFolders: ReadonlySet<string>,
  forceExpandAll = false
): FlatTreeRow<T>[] {
  const rows: FlatTreeRow<T>[] = [];

  function walk(node: TreeFolderNode<T>, depth: number) {
    for (const sub of node.folders) {
      const expanded = forceExpandAll || expandedFolders.has(sub.path);
      rows.push({
        kind: 'folder',
        path: sub.path,
        name: sub.name,
        depth,
        fileCount: sub.fileCount,
        totalBytes: sub.totalBytes,
        expanded,
      });
      if (expanded) {
        walk(sub, depth + 1);
      }
    }
    for (const file of node.files) {
      rows.push({
        kind: 'file',
        path: file.path,
        name: file.name,
        depth,
        sizeBytes: file.sizeBytes,
        item: file.item,
      });
    }
  }

  walk(root, 0);
  return rows;
}
