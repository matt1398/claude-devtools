import { Notification } from 'electron';
import type * as Fs from 'fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { checkToolResultTrigger } from '@main/services/error/ErrorTriggerChecker';
import { NotificationManager } from '@main/services/infrastructure/NotificationManager';
import { parseJsonlLine } from '@main/utils/jsonl';

vi.mock('electron', () => ({
  Notification: Object.assign(vi.fn(() => ({ on: vi.fn(), show: vi.fn() })), {
    isSupported: () => true,
  }),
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

function detect(content: string | unknown[], toolUseId = 'call') {
  const message = parseJsonlLine(
    JSON.stringify({
      type: 'user',
      uuid: 'result',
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
    'session',
    '-project',
    'session.jsonl',
    1
  )!;
}

describe('tool result error notifications', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('unwraps the inbox and native notification without changing the detected message', async () => {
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
    expect(Notification).toHaveBeenCalledWith(expect.objectContaining({ body: body.slice(0, 200) }));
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

  it('keeps native ignore rules and throttling keyed on the original text', async () => {
    const manager = new NotificationManager();
    await manager.addError(detect('<tool_use_error>quiet</tool_use_error>'));
    expect(Notification).not.toHaveBeenCalled();
    await manager.addError(detect('<tool_use_error>failed</tool_use_error>', 'wrapped'));
    await manager.addError(detect('failed', 'plain'));
    expect(Notification).toHaveBeenCalledTimes(2);
  });
});
