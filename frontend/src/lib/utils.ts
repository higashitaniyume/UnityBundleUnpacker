import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function splitFileName(name: string): [string, string] {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return [name, ''];
  return [name.slice(0, dot), name.slice(dot)];
}

const STRIP_OUTPUT_EXTS = ['.zip', '.bundle', '.unity3d', '.ab', '.assets', '.bnk', '.pck', '.wem', '.usm'];

export function suggestOutputDir(src: string): string {
  const clean = src.replace(/[\\/]+$/, '');
  const lower = clean.toLowerCase();
  for (const ext of STRIP_OUTPUT_EXTS) {
    if (lower.endsWith(ext) && clean.length > ext.length) {
      return `${clean.slice(0, -ext.length)}_unpacked`;
    }
  }
  return `${clean}_unpacked`;
}

export function splitPathLeaf(fullPath: string): { leaf: string; parent: string } {
  const clean = fullPath.replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('\\'), clean.lastIndexOf('/'));
  if (idx < 0) return { leaf: clean, parent: '' };
  return {
    leaf: clean.slice(idx + 1) || clean,
    parent: clean.slice(0, idx),
  };
}

export function formatShortTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  const diffMin = Math.floor((Date.now() - dt.getTime()) / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  return dt.toLocaleDateString();
}

export function isWwiseAudioExt(ext?: string | null): boolean {
  if (!ext) return false;
  const lower = ext.toLowerCase();
  return lower === '.bnk' || lower === '.pck' || lower === '.wem';
}

export function isCriUsmExt(ext?: string | null): boolean {
  if (!ext) return false;
  return ext.toLowerCase() === '.usm';
}

export function joinWindowsPath(root: string, relativePath: string): string {
  const base = root.replace(/[\\/]+$/, '');
  const rel = relativePath.replace(/^[\\/]+/, '').replace(/\//g, '\\');
  return rel ? `${base}\\${rel}` : base;
}
