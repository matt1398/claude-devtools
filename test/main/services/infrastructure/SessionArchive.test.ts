import { mkdtemp, mkdir, writeFile, readFile, stat, rm, symlink, utimes } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SessionArchive } from '@main/services/infrastructure/SessionArchive';

const id = '781edffa-d80b-47a5-b11d-a28af2396c9b';
const message = '{"type":"user","message":{"content":"synthetic"}}\n';
let root: string;
let original: string;
let backup: string;
let project: string;
let archive: SessionArchive;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'archive-test-'));
  project = join(root, 'projects', '-example');
  await mkdir(project, { recursive: true });
  original = join(project, id + '.jsonl');
  await writeFile(original, message);
  archive = new SessionArchive(join(root, 'projects'), join(root, 'copies'));
  backup = join(archive.folder, '-example', id + '.archive.jsonl');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('SessionArchive', () => {
  it('does nothing until the user opts in and refuses unknown intervals', async () => {
    await archive.sync();
    await expect(stat(archive.folder)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(archive.configure(-1)).rejects.toThrow();
    await expect(archive.configure(10)).rejects.toThrow();
  });
  it('backs up only main sessions and keeps a complete copy on truncation or removal', async () => {
    await archive.configure(3650);
    await writeFile(join(project, 'unrelated.jsonl'), message);
    const restored = new SessionArchive(join(root, 'projects'), archive.folder);
    await restored.sync();
    expect(await restored.status()).toEqual({ days: 3650, failed: false });
    expect(await readFile(backup, 'utf8')).toBe(message);
    if (process.platform !== 'win32') expect((await stat(backup)).mode & 0o777).toBe(0o600);
    await expect(
      stat(join(archive.folder, '-example', 'unrelated.archive.jsonl'))
    ).rejects.toThrow();
    await writeFile(original, message.repeat(2));
    await restored.sync();
    await writeFile(original, message);
    await restored.sync();
    expect(await readFile(backup, 'utf8')).toBe(message.repeat(2));
    await rm(original);
    await restored.sync();
    expect(await readFile(backup, 'utf8')).toBe(message.repeat(2));
  });
  it('expires missing sessions only while enabled and leaves other files alone', async () => {
    await archive.configure(90);
    await archive.sync();
    const other = join(archive.folder, '-example', 'notes.jsonl');
    await writeFile(other, message);
    await rm(original);
    await utimes(backup, 1, 1);
    await utimes(other, 1, 1);
    await archive.configure(0);
    await archive.sync();
    expect(await readFile(backup, 'utf8')).toBe(message);
    await archive.configure(90);
    await archive.sync();
    await expect(stat(backup)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(other, 'utf8')).toBe(message);
  });
  it.skipIf(process.platform === 'win32')('skips symlinks on either side', async () => {
    await archive.configure(365);
    await symlink(project, join(root, 'projects', 'link'));
    await symlink(project, join(archive.folder, '-example'));
    await archive.sync();
    expect((await archive.status()).failed).toBe(true);
    await expect(stat(backup)).rejects.toThrow();
    await expect(stat(join(archive.folder, 'link'))).rejects.toThrow();
    expect(await readFile(original, 'utf8')).toBe(message);
  });
});
