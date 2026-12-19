import { randomUUID } from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';

import type { Stats } from 'fs';

const session = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.jsonl$/i;
const suffix = '.archive.jsonl';
const day = 86_400_000;

async function stat(file: string): Promise<Stats | undefined> {
  try {
    return await fs.lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function privateFolder(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await fs.lstat(dir)).isDirectory()) throw new Error('Invalid archive directory');
}

// Keep the previous complete snapshot if a write fails or the app quits mid-copy.
async function replace(file: string, write: (temp: string) => Promise<void>): Promise<void> {
  const temp = path.join(path.dirname(file), randomUUID() + '.tmp');
  try {
    await write(temp);
    await fs.chmod(temp, 0o600);
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

/** One desktop user's opt-in archive. No paths come from the renderer. */
export class SessionArchive {
  private readonly preference: string;
  private running = false;
  private failed = false;

  constructor(
    private readonly source: string,
    readonly folder: string
  ) {
    this.preference = path.join(folder, 'retention-days');
  }

  private async days(): Promise<number> {
    if (!(await stat(this.folder))?.isDirectory()) return 0;
    const file = await stat(this.preference);
    if (!file?.isFile()) return 0;
    const value = Number(await fs.readFile(this.preference, 'utf8'));
    return [90, 365, 3650].includes(value) ? value : 0;
  }

  async status(): Promise<{ days: number; failed: boolean }> {
    return { days: await this.days(), failed: this.failed };
  }

  async ensureFolder(): Promise<void> {
    await privateFolder(this.folder);
  }

  async configure(days: number): Promise<void> {
    if (![0, 90, 365, 3650].includes(days)) throw new Error('Invalid archive period');
    await privateFolder(this.folder);
    await replace(this.preference, (temp) =>
      fs.writeFile(temp, String(days), { flag: 'wx', mode: 0o600 })
    );
    this.failed = false;
  }

  async sync(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const days = await this.days();
      if (!days) return;
      await privateFolder(this.folder);
      if (
        !(await fs.lstat(path.dirname(this.source))).isDirectory() ||
        !(await fs.lstat(this.source)).isDirectory()
      )
        throw new Error('Invalid Claude root');
      const projects = await fs.readdir(this.source, { withFileTypes: true });
      const cutoff = Date.now() - days * day;
      this.failed = false;
      for (const project of projects) {
        if (!project.isDirectory()) continue;
        if ((await this.days()) !== days) return;
        const from = path.join(this.source, project.name);
        const to = path.join(this.folder, project.name);
        try {
          const files = (await fs.readdir(from, { withFileTypes: true })).filter(
            (f) => f.isFile() && session.test(f.name)
          );
          if (!files.length) continue;
          await privateFolder(to);
          for (const file of files) {
            const src = path.join(from, file.name);
            const dest = path.join(to, file.name.replace(/\.jsonl$/i, suffix));
            const original = await stat(src);
            const copy = await stat(dest);
            if (
              !original?.isFile() ||
              !original.size ||
              (copy &&
                (!copy.isFile() ||
                  original.size < copy.size ||
                  (original.size === copy.size && original.mtimeMs <= copy.mtimeMs)))
            )
              continue;
            if ((await this.days()) !== days) return;
            await replace(dest, (temp) => fs.copyFile(src, temp, fs.constants.COPYFILE_EXCL));
          }
        } catch {
          this.failed = true;
        }
      }
      // Expire only managed copies whose original no longer exists. Never touch the source.
      for (const project of await fs.readdir(this.folder, { withFileTypes: true })) {
        if (!project.isDirectory()) continue;
        const dir = path.join(this.folder, project.name);
        for (const file of await fs.readdir(dir, { withFileTypes: true })) {
          if (!file.isFile() || !file.name.endsWith(suffix)) continue;
          const name = file.name.slice(0, -suffix.length) + '.jsonl';
          if (!session.test(name)) continue;
          const archived = path.join(dir, file.name);
          if ((await fs.lstat(archived)).mtimeMs >= cutoff) continue;
          const original = path.join(this.source, project.name, name);
          if (!(await stat(original)) && (await this.days()) === days) await fs.unlink(archived);
        }
      }
    } catch {
      this.failed = true;
    } finally {
      this.running = false;
    }
  }
}
