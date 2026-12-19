import { useEffect, useState } from 'react';

import { confirm } from '@renderer/components/common/ConfirmDialog';

import { SettingRow, SettingsSelect } from '../components';

import type { ConfigAPI } from '@shared/types/api';

const periods = [
  { value: 0, label: 'Off' },
  { value: 90, label: '90 days' },
  { value: 365, label: '1 year' },
  { value: 3650, label: '10 years' },
];

export const ArchiveSetting = ({
  archive,
  customRoot,
}: {
  archive: NonNullable<ConfigAPI['sessionArchive']>;
  customRoot: boolean;
}): React.JSX.Element => {
  const [days, setDays] = useState<number>();
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void archive()
      .then((result) => {
        setDays(result.days);
        if (result.failed)
          setMessage(
            'Some sessions could not be archived. Check folder permissions and free space.'
          );
      })
      .catch(() => setMessage('Could not read archive settings.'));
  }, [archive]);

  async function update(action: number | 'open'): Promise<void> {
    if (typeof action === 'number' && action > 0 && (!days || action < days)) {
      const proceed = await confirm({
        title: days ? 'Shorten archive retention?' : 'Archive local sessions?',
        message: days
          ? 'Older archived copies with no original may be removed on the next scan.'
          : 'The app will copy top-level session logs from all projects in ~/.claude/projects to your local app folder as plain text. Files may contain secrets. Copies without originals expire from the last backup date. Turning this off leaves existing copies in place.',
        confirmLabel: days ? 'Shorten retention' : 'Enable archive',
      });
      if (!proceed) return;
    }
    setSaving(true);
    try {
      const status = await archive(action);
      setDays(status.days);
      setMessage(
        status.failed
          ? 'Some sessions could not be archived. Check folder permissions and free space.'
          : ''
      );
    } catch {
      setMessage('Could not access the archive. Check folder permissions.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <SettingRow
        label="Session archive"
        description={
          customRoot
            ? 'Paused while using a custom root.'
            : 'Save local sessions every 15 minutes while open.'
        }
      >
        <div className="flex items-center gap-3">
          <button
            className="text-xs hover:underline"
            disabled={saving}
            onClick={() => void update('open')}
          >
            Open folder
          </button>
          <SettingsSelect
            options={customRoot ? periods.filter((p) => !p.value || p.value === days) : periods}
            value={days ?? 0}
            onChange={(value) => void update(value)}
            disabled={days === undefined || saving || (customRoot && !days)}
          />
        </div>
      </SettingRow>
      {message && (
        <p role="alert" className="text-xs text-red-400">
          {message}
        </p>
      )}
    </>
  );
};
