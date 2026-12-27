/**
 * ClaudeMdReader service - Reads CLAUDE.md files and calculates token counts.
 *
 * Responsibilities:
 * - Read CLAUDE.md files from various locations
 * - Calculate character counts and estimate token counts
 * - Handle file not found gracefully
 * - Support tilde (~) expansion to home directory
 */

import { encodePath, getClaudeBasePath } from '@main/utils/pathDecoder';
import { countTokens } from '@main/utils/tokenizer';
import { createLogger } from '@shared/utils/logger';
import { app } from 'electron';
import * as path from 'path';

import { LocalFileSystemProvider } from '../infrastructure/LocalFileSystemProvider';

import type { FileSystemProvider } from '../infrastructure/FileSystemProvider';

const logger = createLogger('Service:ClaudeMdReader');

const defaultProvider = new LocalFileSystemProvider();

// ===========================================================================
// Types
// ===========================================================================

export interface ClaudeMdFileInfo {
  path: string;
  exists: boolean;
  charCount: number;
  estimatedTokens: number; // charCount / 4
}

export interface ClaudeMdReadResult {
  files: Map<string, ClaudeMdFileInfo>;
}

// ===========================================================================
// Helper Functions
// ===========================================================================

/**
 * Expands tilde (~) in a path to the actual home directory.
 * @param filePath - Path that may contain ~
 * @returns Expanded path with ~ replaced by home directory
 */
function expandTilde(filePath: string): string {
  if (filePath.startsWith('~')) {
    const homeDir = app.getPath('home');
    return path.join(homeDir, filePath.slice(1));
  }
  return filePath;
}

// ===========================================================================
// Main Functions
// ===========================================================================

/**
 * Reads a single CLAUDE.md file and returns its info.
 * @param filePath - Path to the CLAUDE.md file (supports ~ expansion)
 * @param fsProvider - Optional filesystem provider (defaults to local)
 * @returns ClaudeMdFileInfo with file details
 */
async function readClaudeMdFile(
  filePath: string,
  fsProvider: FileSystemProvider = defaultProvider
): Promise<ClaudeMdFileInfo> {
  const expandedPath = expandTilde(filePath);

  try {
    if (!(await fsProvider.exists(expandedPath))) {
      return {
        path: expandedPath,
        exists: false,
        charCount: 0,
        estimatedTokens: 0,
      };
    }

    const content = await fsProvider.readFile(expandedPath);
    const charCount = content.length;
    const estimatedTokens = countTokens(content);

    return {
      path: expandedPath,
      exists: true,
      charCount,
      estimatedTokens,
    };
  } catch (error) {
    // Handle permission denied, file not readable, etc.
    logger.error(`Error reading CLAUDE.md file at ${expandedPath}:`, error);
    return {
      path: expandedPath,
      exists: false,
      charCount: 0,
      estimatedTokens: 0,
    };
  }
}

/** Claude Code defers path-scoped rules until it accesses a matching file. */
function isPathScopedRule(content: string): boolean {
  const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(content);
  if (!opening) return false;

  const rest = content.slice(opening[0].length);
  const end = rest.search(/^---[ \t]*$/m);
  if (end === -1) return false;
  // Leading blank and comment lines do not change the root node.
  const frontmatter = rest.slice(0, end).replace(/^(?:[ \t]*(?:#[^\r\n]*)?\r?\n)*/, '');

  // A root flow mapping ({paths: [...]}) is a single YAML node; only keys at
  // its top level count, so scan it as a whole rather than line by line.
  if (frontmatter.trimStart().startsWith('{')) {
    let depth = 0;
    let quote: string | null = null;
    let expectingKey = false;
    let prev = '';
    for (let i = 0; i < frontmatter.length; i++) {
      const ch = frontmatter[i];
      if (quote) {
        if (quote === '"' && ch === '\\') i++;
        else if (ch === quote) {
          if (quote === "'" && frontmatter[i + 1] === "'") i++;
          else {
            quote = null;
            prev = ch;
          }
        }
        continue;
      }
      // A comment runs to the end of the line; a `#` glued to a plain scalar
      // (C#, a URL fragment) is part of the scalar, not a comment.
      if (ch === '#' && i > 0 && ' \t\r\n{[,?'.includes(frontmatter[i - 1])) {
        while (i < frontmatter.length && frontmatter[i] !== '\n') i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        // Quotes only open a scalar at a scalar boundary; an apostrophe in
        // a plain scalar (don't) or a quote mid-scalar is literal text.
        if (prev !== '' && '{[,?:'.includes(prev)) {
          if (depth === 1 && expectingKey) {
            const key = /^(['"]?)paths\1[ \t]*:/.exec(frontmatter.slice(i));
            if (key) return true;
            expectingKey = false;
          }
          quote = ch;
        }
      } else if (ch === '{' || ch === '[') {
        depth++;
        if (depth === 1) expectingKey = true;
      } else if (ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) break;
      } else if (depth === 1 && ch === ',') {
        expectingKey = true;
      } else if (
        depth === 1 &&
        expectingKey &&
        ch !== ' ' &&
        ch !== '\t' &&
        ch !== '\n' &&
        ch !== '\r'
      ) {
        if (/^paths[ \t]*:/.test(frontmatter.slice(i))) return true;
        expectingKey = false;
      }
      if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') prev = ch;
    }
    return false;
  }

  let rootIndent: number | null = null;
  let flowDepth = 0;
  let quote: string | null = null;
  let blockIndent: number | null = null;

  // Track flow collections and multiline quoted scalars so a `paths:` line
  // inside one is not mistaken for a top-level key. Quotes and brackets only
  // count at a scalar start, so apostrophes and brackets in plain text are
  // left alone.
  const scan = (line: string): void => {
    let prev = '';
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote) {
        if (quote === '"' && ch === '\\') i++;
        else if (ch === quote) {
          if (quote === "'" && line[i + 1] === "'") i++;
          else quote = null;
        }
        continue;
      }
      if (ch === '#') break;
      const scalarStart =
        prev === '' || ':-[{'.includes(prev) || (prev === ',' && flowDepth > 0);
      if ((ch === '"' || ch === "'") && ((scalarStart && prev !== '') || flowDepth > 0)) {
        quote = ch;
      } else if ((ch === '{' || ch === '[') && (scalarStart || flowDepth > 0)) {
        flowDepth++;
      } else if ((ch === '}' || ch === ']') && flowDepth > 0) {
        flowDepth--;
      }
      if (ch !== ' ' && ch !== '\t') prev = ch;
    }
  };

  for (const line of frontmatter.split(/\r?\n/)) {
    const trimmed = line.trimStart();
    const indent = line.length - trimmed.length;
    if (quote || flowDepth > 0) {
      scan(line);
      continue;
    }
    if (blockIndent !== null) {
      if (!trimmed || indent > blockIndent) continue;
      blockIndent = null;
    }
    if (!trimmed || trimmed.startsWith('#')) continue;
    rootIndent ??= indent;
    if (indent === rootIndent && /^(['"]?)paths\1[ \t]*:/.test(trimmed)) return true;
    if (/[:-][ \t]*[|>][+-]?\d*[ \t]*(#.*)?$/.test(line)) blockIndent = indent;
    else scan(line);
  }
  return false;
}

/**
 * Reads .md files in a rules directory and returns combined info.
 * @param dirPath - Path to the directory (supports ~ expansion)
 * @param fsProvider - Optional filesystem provider (defaults to local)
 * @param skipFile - Exclude rules that do not contribute to the initial context
 */
async function readDirectoryMdFiles(
  dirPath: string,
  fsProvider: FileSystemProvider = defaultProvider,
  skipFile?: (content: string) => boolean
): Promise<ClaudeMdFileInfo> {
  const expandedPath = expandTilde(dirPath);

  try {
    if (!(await fsProvider.exists(expandedPath))) {
      return {
        path: expandedPath,
        exists: false,
        charCount: 0,
        estimatedTokens: 0,
      };
    }

    const stats = await fsProvider.stat(expandedPath);
    if (!stats.isDirectory()) {
      return {
        path: expandedPath,
        exists: false,
        charCount: 0,
        estimatedTokens: 0,
      };
    }

    const mdFiles = await collectMdFiles(expandedPath, fsProvider);

    let totalCharCount = 0;
    const allContent: string[] = [];

    for (const filePath of mdFiles) {
      try {
        const content = await fsProvider.readFile(filePath);
        if (skipFile?.(content)) continue;

        totalCharCount += content.length;
        allContent.push(content);
      } catch {
        // Skip files we can't read
        continue;
      }
    }

    // Count tokens on combined content for accuracy
    const estimatedTokens = countTokens(allContent.join('\n'));

    return {
      path: expandedPath,
      // Unfiltered directories still report files on disk even if a read failed.
      exists: skipFile ? allContent.length > 0 : mdFiles.length > 0,
      charCount: totalCharCount,
      estimatedTokens,
    };
  } catch (error) {
    logger.error(`Error reading directory ${expandedPath}:`, error);
    return {
      path: expandedPath,
      exists: false,
      charCount: 0,
      estimatedTokens: 0,
    };
  }
}

/**
 * Recursively collect all .md files in a directory tree.
 */
async function collectMdFiles(
  dir: string,
  fsProvider: FileSystemProvider = defaultProvider
): Promise<string[]> {
  const mdFiles: string[] = [];
  try {
    const entries = await fsProvider.readdir(dir);
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      try {
        if (entry.isFile() && entry.name.endsWith('.md')) {
          mdFiles.push(fullPath);
        } else if (entry.isDirectory()) {
          mdFiles.push(...(await collectMdFiles(fullPath, fsProvider)));
        }
      } catch {
        continue;
      }
    }
  } catch {
    // Directory not readable
  }
  return mdFiles;
}

/**
 * Returns the platform-specific enterprise CLAUDE.md path.
 */
function getEnterprisePath(): string {
  switch (process.platform) {
    case 'win32':
      return 'C:\\Program Files\\ClaudeCode\\CLAUDE.md';
    case 'darwin':
      return '/Library/Application Support/ClaudeCode/CLAUDE.md';
    default:
      return '/etc/claude-code/CLAUDE.md';
  }
}

/**
 * Reads auto memory MEMORY.md file for a project.
 * Only reads the first 200 lines, matching Claude Code behavior.
 */
async function readAutoMemoryFile(
  projectRoot: string,
  fsProvider: FileSystemProvider = defaultProvider
): Promise<ClaudeMdFileInfo> {
  const expandedRoot = expandTilde(projectRoot);
  const encoded = encodePath(expandedRoot);
  const memoryPath = path.join(getClaudeBasePath(), 'projects', encoded, 'memory', 'MEMORY.md');

  try {
    if (!(await fsProvider.exists(memoryPath))) {
      return { path: memoryPath, exists: false, charCount: 0, estimatedTokens: 0 };
    }

    const content = await fsProvider.readFile(memoryPath);
    // Only first 200 lines, matching Claude Code behavior
    const lines = content.split('\n');
    const truncated = lines.slice(0, 200).join('\n');
    const charCount = truncated.length;
    const estimatedTokens = countTokens(truncated);

    return { path: memoryPath, exists: true, charCount, estimatedTokens };
  } catch (error) {
    logger.error(`Error reading auto memory at ${memoryPath}:`, error);
    return { path: memoryPath, exists: false, charCount: 0, estimatedTokens: 0 };
  }
}

/**
 * Reads all potential CLAUDE.md locations for a project.
 * @param projectRoot - The root directory of the project
 * @param fsProvider - Optional filesystem provider (defaults to local)
 * @returns ClaudeMdReadResult with Map of path -> ClaudeMdFileInfo
 */
export async function readAllClaudeMdFiles(
  projectRoot: string,
  fsProvider: FileSystemProvider = defaultProvider
): Promise<ClaudeMdReadResult> {
  const files = new Map<string, ClaudeMdFileInfo>();
  const expandedProjectRoot = expandTilde(projectRoot);

  // 1. Enterprise CLAUDE.md (platform-specific path)
  const enterprisePath = getEnterprisePath();
  files.set('enterprise', await readClaudeMdFile(enterprisePath, fsProvider));

  // 2. User memory: <Claude root>/CLAUDE.md
  const userMemoryPath = path.join(getClaudeBasePath(), 'CLAUDE.md');
  files.set('user', await readClaudeMdFile(userMemoryPath, fsProvider));

  // 3. Project memory: ${projectRoot}/CLAUDE.md
  const projectMemoryPath = path.join(expandedProjectRoot, 'CLAUDE.md');
  files.set('project', await readClaudeMdFile(projectMemoryPath, fsProvider));

  // 4. Project memory alt: ${projectRoot}/.claude/CLAUDE.md
  const projectMemoryAltPath = path.join(expandedProjectRoot, '.claude', 'CLAUDE.md');
  files.set('project-alt', await readClaudeMdFile(projectMemoryAltPath, fsProvider));

  // 5. Project rules: ${projectRoot}/.claude/rules/*.md
  const projectRulesPath = path.join(expandedProjectRoot, '.claude', 'rules');
  files.set(
    'project-rules',
    await readDirectoryMdFiles(projectRulesPath, fsProvider, isPathScopedRule)
  );

  // 6. Project local: ${projectRoot}/CLAUDE.local.md
  const projectLocalPath = path.join(expandedProjectRoot, 'CLAUDE.local.md');
  files.set('project-local', await readClaudeMdFile(projectLocalPath, fsProvider));

  // 7. User rules: <Claude root>/rules/**/*.md
  const userRulesPath = path.join(getClaudeBasePath(), 'rules');
  files.set('user-rules', await readDirectoryMdFiles(userRulesPath, fsProvider));

  // 8. Auto memory: ~/.claude/projects/<encoded>/memory/MEMORY.md
  files.set('auto-memory', await readAutoMemoryFile(projectRoot, fsProvider));

  return { files };
}

/**
 * Reads a specific directory's CLAUDE.md file.
 * Used for directory-specific CLAUDE.md detected from file reads.
 * @param dirPath - Path to the directory (supports ~ expansion)
 * @param fsProvider - Optional filesystem provider (defaults to local)
 * @returns ClaudeMdFileInfo for the CLAUDE.md file in that directory
 */
export async function readDirectoryClaudeMd(
  dirPath: string,
  fsProvider: FileSystemProvider = defaultProvider
): Promise<ClaudeMdFileInfo> {
  const expandedDirPath = expandTilde(dirPath);
  const claudeMdPath = path.join(expandedDirPath, 'CLAUDE.md');
  return readClaudeMdFile(claudeMdPath, fsProvider);
}
