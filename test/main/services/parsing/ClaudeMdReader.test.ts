import { readAllClaudeMdFiles } from '@main/services/parsing/ClaudeMdReader';
import { setClaudeBasePathOverride } from '@main/utils/pathDecoder';
import { countTokens } from '@main/utils/tokenizer';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {} }));

describe('readAllClaudeMdFiles project rules', () => {
  let root: string;
  let rulesDir: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-md-reader-'));
    setClaudeBasePathOverride(path.join(root, 'user'));
    rulesDir = path.join(root, '.claude', 'rules');
    fs.mkdirSync(rulesDir, { recursive: true });
  });

  afterEach(() => {
    setClaudeBasePathOverride(null);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it.each([
    ['no frontmatter', '# General\nRun the tests.'],
    ['description only', '---\ndescription: General\n---\nRun the tests.'],
    ['nested paths', '---\nmetadata:\n  paths: ["src/**"]\n---\nGeneral'],
    ['paths in the body', '---\ndescription: Example\n---\npaths: ["src/**"]'],
    ['empty frontmatter', '---\n---\npaths: ["src/**"]\n---'],
    ['a later Markdown block', '# Example\n---\npaths: ["src/**"]\n---'],
    ['unclosed frontmatter', '---\npaths: ["src/**"]\n'],
    ['mismatched quoted paths', '---\n"paths\': ["src/**"]\n---\nGeneral'],
    ['paths nested in a flow mapping', '---\nmetadata: {\npaths: ["src/**"]\n}\n---\nGeneral'],
    ['paths in a multiline quoted description', '---\ndescription: "line one\npaths: not a key"\n---\nGeneral'],
    ['paths nested in a root flow mapping', '---\n{metadata: {paths: ["src/**"]}}\n---\nGeneral'],
    [
      'paths quoted after an apostrophe in a root flow mapping',
      "---\n{description: don't, other: 'example, paths: [src/**]'}\n---\nGeneral",
    ],
    [
      'paths in a comment in a root flow mapping',
      '---\n{description: General # example, paths: [src/**]\n}\n---\nGeneral',
    ],
  ])('counts an always-on rule with %s', async (_, content) => {
    fs.writeFileSync(path.join(rulesDir, 'general.md'), content);

    const { files } = await readAllClaudeMdFiles(root);
    expect(files.get('project-rules')).toEqual({
      path: rulesDir,
      exists: true,
      charCount: content.length,
      estimatedTokens: countTokens(content),
    });
  });

  it('reports no startup rules when every rule is scoped, including CRLF files', async () => {
    fs.writeFileSync(path.join(rulesDir, 'api.md'), '---\npaths:\n  - "api/**"\n---\nAPI');
    fs.writeFileSync(
      path.join(rulesDir, 'ui.md'),
      '---\r\ndescription: UI\r\npaths: ["ui/**"]\r\n---\r\nUI'
    );
    fs.writeFileSync(path.join(rulesDir, 'double.md'), '---\n"paths": ["double/**"]\n---\nDouble');
    fs.writeFileSync(path.join(rulesDir, 'single.md'), "---\n'paths': ['single/**']\n---\nSingle");
    fs.writeFileSync(path.join(rulesDir, 'indented.md'), '---\n  paths: ["indented/**"]\n---\nIndented');
    fs.writeFileSync(path.join(rulesDir, 'bom.md'), '\uFEFF---\npaths: ["bom/**"]\n---\nBom');
    fs.writeFileSync(path.join(rulesDir, 'flow.md'), '---\n{paths: ["flow/**"]}\n---\nFlow');
    fs.writeFileSync(
      path.join(rulesDir, 'comment-flow.md'),
      '---\n# note\n{paths: ["comment/**"]}\n---\nCommentFlow'
    );
    fs.writeFileSync(
      path.join(rulesDir, 'comma.md'),
      '---\ndescription: foo,"bar\npaths: ["comma/**"]\n---\nComma'
    );

    const { files } = await readAllClaudeMdFiles(root);
    expect(files.get('project-rules')).toEqual({
      path: rulesDir,
      exists: false,
      charCount: 0,
      estimatedTokens: 0,
    });
  });

  it('combines only always-on rules across subdirectories before estimating tokens', async () => {
    const plain = 'Test';
    const described = '---\ndescription: Style\n---\nLint.';
    fs.mkdirSync(path.join(rulesDir, 'nested'));
    fs.writeFileSync(path.join(rulesDir, 'test.md'), plain);
    fs.writeFileSync(path.join(rulesDir, 'nested', 'style.md'), described);
    fs.writeFileSync(path.join(rulesDir, 'nested', 'api.md'), '---\npaths: api/**\n---\nAPI');

    const { files } = await readAllClaudeMdFiles(root);
    expect(files.get('project-rules')).toEqual({
      path: rulesDir,
      exists: true,
      charCount: plain.length + described.length,
      estimatedTokens: countTokens([plain, described].join('\n')),
    });
  });

  it('keeps the project rule filter out of CLAUDE.md and user rules', async () => {
    const content = '---\npaths: api/**\n---\nAPI';
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), content);
    const userRules = path.join(root, 'user', 'rules');
    fs.mkdirSync(userRules, { recursive: true });
    fs.writeFileSync(path.join(userRules, 'api.md'), content);

    const { files } = await readAllClaudeMdFiles(root);
    expect(files.get('project')?.estimatedTokens).toBe(countTokens(content));
    expect(files.get('user-rules')?.estimatedTokens).toBe(countTokens(content));
  });
});
