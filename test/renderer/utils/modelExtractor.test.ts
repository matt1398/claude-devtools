import { resolve } from 'path';
import { beforeAll, describe, expect, it } from 'vitest';

import { ProjectScanner } from '@main/services/discovery/ProjectScanner';
import { SubagentResolver } from '@main/services/discovery/SubagentResolver';
import { extractSubagentModels } from '@renderer/utils/modelExtractor';
import { parseModelString } from '@shared/utils/modelParser';

import type { Process } from '@renderer/types/data';

describe('extractSubagentModels', () => {
  let processes: Process[];
  beforeAll(async () => {
    const projectsDir = resolve(__dirname, '../../fixtures');
    const todosDir = resolve(projectsDir, 'todos');
    const resolver = new SubagentResolver(new ProjectScanner(projectsDir, todosDir));
    processes = await resolver.resolveSubagents('project', 'session', []);
    expect(processes).toHaveLength(1);
  });

  it('uses the first recognized assistant model, even after an unknown model', () => {
    expect(extractSubagentModels([...processes, ...processes], null)).toEqual([
      parseModelString('MiniMax-M4'),
    ]);
  });

  it('keeps a subagent using the main model out of the list', () => {
    expect(extractSubagentModels(processes, parseModelString('MiniMax-M4'))).toEqual([]);
  });
});
