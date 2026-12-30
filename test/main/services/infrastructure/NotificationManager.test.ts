import { Notification } from 'electron';
import type * as Fs from 'fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { checkToolResultTrigger } from '@main/services/error/ErrorTriggerChecker';
import { NotificationManager } from '@main/services/infrastructure/NotificationManager';
import { parseJsonlLine } from '@main/utils/jsonl';

vi.mock('electron', () => ({
  Notification: Object.assign(
    vi.fn(() => ({ on: vi.fn(), show: vi.fn() })),
    {
      isSupported: () => true,
    }
  ),
}));

vi.mock('fs', async (importOriginal) => ({
  ...(await importOriginal<typeof Fs>()),
  existsSync: () => true,
  writeFileSync: vi.fn(),
}));

vi.mock('@main/services/infrastructure/ConfigManager', () => ({
  ConfigManager: {
    getInstance: () => ({
      getConfig: () => ({
        notifications: { enabled: true, ignoredRegex: ['^<tool_use_error>quiet'] },
      }),
    }),
  },
}));

// Envelope shape from daaain/claude-code-log@a0e6cc4549b9c259b876b078c0fb499ee638e765,
// test/test_data/real_projects (JSONL blob 60284ef71cf5, line 53). All values are synthetic.
const toolResultEnvelope = {
  parentUuid: 'fixture-parent',
  isSidechain: false,
  userType: 'external',
  cwd: '/project',
  sessionId: 'session',
  version: '2.0.0',
  gitBranch: 'test-branch',
  type: 'user',
  uuid: 'fixture-result',
  timestamp: '2026-01-01T00:00:00.000Z',
  toolUseResult: 'Tool execution failed',
};

function detect(content: string | unknown[], toolUseId = 'call') {
  const message = parseJsonlLine(
    JSON.stringify({
      ...toolResultEnvelope,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: true, content }],
      },
    })
  )!;
  return checkToolResultTrigger(
    message,
    {
      id: 'errors',
      name: 'Tool Result Error',
      enabled: true,
      contentType: 'tool_result',
      mode: 'error_status',
      requireError: true,
    },
    new Map(),
    toolResultEnvelope.sessionId,
    '-project',
    'session.jsonl',
    1
  )!;
}

describe('tool result error notifications', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses tool_result content rather than toolUseResult for inbox and native alerts', async () => {
    const raw = '<tool_use_error>File has not been read yet.</tool_use_error>';
    const error = detect(raw);
    const stored = await new NotificationManager().addError(error);

    expect(stored?.message).toBe('File has not been read yet.');
    expect(Notification).toHaveBeenCalledWith(expect.objectContaining({ body: stored?.message }));
    expect(error.message).toBe(raw);
  });

  it('joins text blocks before unwrapping and preserves inner XML and whitespace', async () => {
    const error = detect([
      { type: 'text', text: '<tool_use_error>  First line' },
      { type: 'image' },
      { type: 'text', text: '  <path>a.xml</path>\nLast line  </tool_use_error>' },
    ]);
    const stored = await new NotificationManager().addError(error);
    expect(stored?.message).toBe('  First line\n  <path>a.xml</path>\nLast line  ');
  });

  it('removes only the outer pair before applying notification length limits', async () => {
    const body = `<tool_use_error>inner</tool_use_error>\n${'x'.repeat(500)}`;
    const error = detect(`<tool_use_error>${body}</tool_use_error>`);
    const stored = await new NotificationManager().addError(error);
    expect(stored?.message).toBe(`${body.slice(0, 500)}...`);
    expect(Notification).toHaveBeenCalledWith(
      expect.objectContaining({ body: body.slice(0, 200) })
    );
  });

  it.each([
    'File has not been read yet.',
    '<other>error</other>',
    '<tool_use_error>missing end',
    'missing start</tool_use_error>',
    'prefix <tool_use_error>example</tool_use_error>',
    '<tool_use_error>one</tool_use_error><tool_use_error>two</tool_use_error>',
  ])('leaves non-wrapper text unchanged: %s', async (text) => {
    const stored = await new NotificationManager().addError(detect(text));
    expect(stored?.message).toBe(text);
  });

  it('deduplicates by tool use ID, not the shared toolUseResult string', async () => {
    const manager = new NotificationManager();
    await manager.addError(detect('First failure', 'first'));
    await manager.addError(detect('Second failure', 'second'));
    await manager.addError(detect('Repeated result', 'first'));

    const { notifications } = await manager.getNotifications();
    expect(notifications.map((n) => n.message)).toEqual(['Second failure', 'First failure']);
  });

  it('keeps native ignore rules and throttling keyed on the original text', async () => {
    const manager = new NotificationManager();
    await manager.addError(detect('<tool_use_error>quiet</tool_use_error>'));
    expect(Notification).not.toHaveBeenCalled();
    await manager.addError(detect('<tool_use_error>failed</tool_use_error>', 'wrapped'));
    await manager.addError(detect('failed', 'plain'));
    expect(Notification).toHaveBeenCalledTimes(2);
  });
});
