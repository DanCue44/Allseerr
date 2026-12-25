import defineMessages from '@app/utils/defineMessages';
import { formatBytes } from '@app/utils/numberHelpers';
import type {
  ArrInspection,
  StackProfile,
  StackRootFolder,
} from '@server/lib/stack/inspect';
import { fourKProfileInUse, profileInUse } from '@server/lib/stack/suggest';
import type { ReactNode } from 'react';
import { useId } from 'react';
import { useIntl } from 'react-intl';
import { rowControl } from './parts';
import type { AppChoice } from './plan';
import { bookOptions, canTake4kToo, requestsOf, with4kToo } from './plan';

const messages = defineMessages('components.Settings.ConnectStack', {
  connectThis: 'Connect {app} to Allseerr',
  folder: 'Folder',
  quality: 'Quality',
  metadata: 'Metadata profile',
  is4k: 'This one is for 4K',
  also4k: 'Use it for 4K too',
  quality4k: 'Quality for 4K',
  ebooks: 'Ebooks',
  audiobooks: 'Audiobooks',
  formatOff: 'Do not use it for these',
  freeSpace: '{path} ({size} free)',
});

const Pick = ({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string | number;
  onChange: (value: string) => void;
  children: ReactNode;
}) => {
  const id = useId();

  return (
    <div className="min-w-0">
      <label
        htmlFor={id}
        className="mb-2 text-[15px] font-semibold text-as-ink-muted sm:mb-1.5 sm:text-sm"
      >
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`truncate ${rowControl}`}
      >
        {children}
      </select>
    </div>
  );
};

const Tick = ({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) => {
  const id = useId();

  return (
    <div className="flex min-h-[44px] items-center gap-3 sm:min-h-0">
      <input
        type="checkbox"
        id={id}
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <label
        htmlFor={id}
        className="mb-0 flex-1 cursor-pointer py-2.5 text-base font-semibold text-as-ink-soft sm:py-0 sm:text-sm"
      >
        {label}
      </label>
    </div>
  );
};

/** "Change": the folder and quality an app is connected with */
const AppChoices = ({
  name,
  arr,
  choice,
  onChange,
}: {
  name: string;
  arr: ArrInspection;
  choice: AppChoice;
  onChange: (choice: AppChoice) => void;
}) => {
  const intl = useIntl();
  const { suggested } = arr;
  const requests = requestsOf(arr.kind);
  const set = (part: AppChoice) => onChange({ ...choice, ...part });
  const profile4k = fourKProfileInUse(arr, choice);
  const { fourK } = arr;

  const folders = (options: StackRootFolder[]) =>
    options.map((folder) => (
      <option key={folder.id} value={folder.path}>
        {folder.freeSpace > 0
          ? intl.formatMessage(messages.freeSpace, {
              path: folder.path,
              size: formatBytes(folder.freeSpace, 1),
            })
          : folder.path}
      </option>
    ));
  const profiles = (options: StackProfile[]) =>
    options.map((profile) => (
      <option key={profile.id} value={profile.id}>
        {profile.name}
      </option>
    ));

  const metadata = (
    options: StackProfile[],
    value: number | undefined,
    key: 'metadataProfileId' | 'audiobookMetadataProfileId'
  ) =>
    // One profile is no choice
    options.length > 1 && (
      <Pick
        label={intl.formatMessage(messages.metadata)}
        value={value ?? ''}
        onChange={(picked) => set({ [key]: Number(picked) })}
      >
        {profiles(options)}
      </Pick>
    );

  const bookFormat = (format: 'ebook' | 'audiobook') => {
    const options = bookOptions(arr, format);
    if (options.rootFolders.length === 0) {
      return null;
    }
    const [folderKey, profileKey, metadataKey] =
      format === 'ebook'
        ? (['rootFolder', 'profileId', 'metadataProfileId'] as const)
        : ([
            'audiobookRootFolder',
            'audiobookProfileId',
            'audiobookMetadataProfileId',
          ] as const);
    const folder =
      choice[folderKey] === undefined
        ? suggested[folderKey]
        : choice[folderKey];

    return (
      <fieldset key={format}>
        <legend className="mb-3 text-base font-bold text-as-ink sm:text-sm">
          {intl.formatMessage(
            format === 'ebook' ? messages.ebooks : messages.audiobooks
          )}
        </legend>
        <div className="grid gap-4 sm:grid-cols-2 sm:gap-3.5">
          <Pick
            label={intl.formatMessage(messages.folder)}
            value={folder ?? ''}
            onChange={(picked) => set({ [folderKey]: picked || null })}
          >
            <option value="">{intl.formatMessage(messages.formatOff)}</option>
            {folders(options.rootFolders)}
          </Pick>
          {folder && (
            <>
              <Pick
                label={intl.formatMessage(messages.quality)}
                value={choice[profileKey] ?? suggested[profileKey] ?? ''}
                onChange={(picked) => set({ [profileKey]: Number(picked) })}
              >
                {profiles(options.qualityProfiles)}
              </Pick>
              {metadata(
                options.metadataProfiles,
                choice[metadataKey] ?? suggested[metadataKey],
                metadataKey
              )}
            </>
          )}
        </div>
      </fieldset>
    );
  };

  return (
    <div className="space-y-5 sm:space-y-4">
      <Tick
        label={intl.formatMessage(messages.connectThis, { app: name })}
        checked={!choice.leaveOut}
        onChange={(checked) => set({ leaveOut: !checked })}
      />
      {!choice.leaveOut &&
        (requests === 'books' ? (
          <>
            {bookFormat('ebook')}
            {bookFormat('audiobook')}
          </>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2 sm:gap-3.5">
              <Pick
                label={intl.formatMessage(messages.folder)}
                value={choice.rootFolder ?? suggested.rootFolder ?? ''}
                onChange={(rootFolder) => set({ rootFolder })}
              >
                {folders(arr.rootFolders)}
              </Pick>
              <Pick
                label={intl.formatMessage(messages.quality)}
                value={profileInUse(arr, choice) ?? ''}
                onChange={(picked) => set({ profileId: Number(picked) })}
              >
                {profiles(
                  profile4k === undefined
                    ? arr.qualityProfiles
                    : arr.qualityProfiles.filter(({ id }) =>
                        fourK?.hdProfileIds.includes(id)
                      )
                )}
              </Pick>
              {profile4k !== undefined && (
                <Pick
                  label={intl.formatMessage(messages.quality4k)}
                  value={profile4k}
                  onChange={(picked) => set({ fourKProfileId: Number(picked) })}
                >
                  {profiles(fourK?.profiles ?? [])}
                </Pick>
              )}
              {requests === 'music' &&
                metadata(
                  arr.metadataProfiles ?? [],
                  choice.metadataProfileId ?? suggested.metadataProfileId,
                  'metadataProfileId'
                )}
            </div>
            {canTake4kToo(arr) && !(choice.is4k ?? suggested.is4k) && (
              <Tick
                label={intl.formatMessage(messages.also4k)}
                checked={profile4k !== undefined}
                onChange={(on) => onChange(with4kToo(arr, choice, on))}
              />
            )}
            {/* One that takes both is not a 4K server */}
            {requests !== 'music' && profile4k === undefined && (
              <Tick
                label={intl.formatMessage(messages.is4k)}
                checked={choice.is4k ?? suggested.is4k}
                // The quality that goes with it is suggested again
                onChange={(is4k) => set({ is4k, profileId: undefined })}
              />
            )}
          </>
        ))}
    </div>
  );
};

export default AppChoices;
