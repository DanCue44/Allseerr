import Spinner from '@app/assets/spinner.svg';
import Badge from '@app/components/Common/Badge';
import Button from '@app/components/Common/Button';
import LoadingSpinner from '@app/components/Common/LoadingSpinner';
import Modal from '@app/components/Common/Modal';
import PageTitle from '@app/components/Common/PageTitle';
import Table from '@app/components/Common/Table';
import useLocale from '@app/hooks/useLocale';
import useSettings from '@app/hooks/useSettings';

import useToasts from '@app/hooks/useToasts';
import globalMessages from '@app/i18n/globalMessages';
import defineMessages from '@app/utils/defineMessages';
import { formatBytes } from '@app/utils/numberHelpers';
import { Transition } from '@headlessui/react';
import { PlayIcon, StopIcon, TrashIcon } from '@heroicons/react/24/outline';
import { PencilIcon } from '@heroicons/react/24/solid';
import { MediaServerType } from '@server/constants/server';
import type {
  CacheItem,
  CacheResponse,
} from '@server/interfaces/api/settingsInterfaces';
import type { JobId } from '@server/lib/settings';
import axios from 'axios';
import cronstrue from 'cronstrue/i18n';
import humanizeDuration from 'humanize-duration';
import { Fragment, useReducer, useState } from 'react';
import type { MessageDescriptor } from 'react-intl';
import { FormattedRelativeTime, useIntl } from 'react-intl';
import useSWR from 'swr';

// One line under each job saying what it does, for admins working out which
// jobs matter to them
const jobDescriptions: { [jobId: string]: MessageDescriptor } = defineMessages(
  'components.Settings.SettingsJobsCache.descriptions',
  {
    'plex-recently-added-scan':
      'Checks what was added to Plex lately, so requests turn Available quickly.',
    'plex-full-scan':
      'Reads every Plex library to find what is available and what is gone.',
    'plex-watchlist-sync':
      'Turns titles on Plex watchlists into requests for users who allow it.',
    'plex-watched-sync':
      'Reads what each user has watched in Plex for the watched badges.',
    'plex-refresh-token':
      'Keeps the Plex sign-in of every user fresh so Plex keeps answering.',
    'jellyfin-recently-added-scan':
      'Checks what was added to the media server lately, so requests turn Available quickly.',
    'jellyfin-full-scan':
      'Reads every library on the media server to find what is available and what is gone.',
    'jellyfin-watched-sync':
      'Reads what each user has watched on the media server for the watched badges.',
    'availability-sync':
      'Checks that Available movies, series and albums still exist in the arrs and the media server, and marks deleted ones as no longer available.',
    'radarr-scan':
      'Reads every movie in Radarr to update what is available and being downloaded.',
    'sonarr-scan':
      'Reads every series in Sonarr to update what is available and being downloaded.',
    'lidarr-scan':
      'Reads every album in Lidarr to update what is available and being downloaded.',
    'lazylibrarian-scan':
      'Reads every book in LazyLibrarian to update what is available.',
    'chaptarr-scan':
      'Checks only the books Allseerr is waiting on (requested and not downloaded yet), so they turn Available within minutes.',
    'chaptarr-full-scan':
      'Reads the whole {service} library: books added there directly, and files that were removed.',
    'download-sync':
      'Reads the download queues of the arrs for the progress shown in Allseerr. Changes nothing in them.',
    'download-sync-reset':
      'Clears what Download Sync remembers about each server once a day, so it starts fresh.',
    'image-cache-cleanup':
      'Removes cached images nothing has asked for in a while.',
    'process-blocklisted-tags':
      'Blocklists movies and series that carry the keywords chosen to block, so they cannot be requested.',
    'recently-added-newsletter':
      'Emails users what was added since the last newsletter.',
    'followed-releases':
      'Looks for new releases from followed artists and authors.',
    'user-access-sync':
      "Keeps the accounts Allseerr manages in other apps in line with each person's access.",
    'nobookends-directory':
      'Keeps this server listed in the NoBookEnds directory for Sign in with Plex.',
    'request-not-found':
      'Marks approved requests that found nothing for the set number of days as not found.',
    'stack-health':
      'Checks that the connected apps answer, for the Stack page, and sends requests again that failed because their app was down.',
    'private-books-sync':
      'Hides private books in Audiobookshelf from everyone who has not requested them.',
    'grimmory-scan':
      'Marks requested books available once Grimmory has them, for the formats Grimmory serves.',
  }
);

const messages: { [messageName: string]: MessageDescriptor } = defineMessages(
  'components.Settings.SettingsJobsCache',
  {
    jobsandcache: 'Jobs & Cache',
    jobs: 'Jobs',
    jobsDescription:
      'Allseerr performs certain maintenance tasks as regularly-scheduled jobs, but they can also be manually triggered below. Manually running a job will not alter its schedule.',
    jobname: 'Job Name',
    jobtype: 'Type',
    progressLibrary: 'Reading the library: {done} of {total}',
    progressOpenLibrary: 'Matching books with OpenLibrary: {done} of {total}',
    nextexecution: 'Next Execution',
    runnow: 'Run Now',
    canceljob: 'Cancel Job',
    jobstarted: '{jobname} started.',
    jobcancelled: '{jobname} canceled.',
    process: 'Process',
    command: 'Command',
    cache: 'Cache',
    cacheDescription:
      'Allseerr caches requests to external API endpoints to optimize performance and avoid making unnecessary API calls.',
    cacheflushed: '{cachename} cache flushed.',
    cachename: 'Cache Name',
    cachehits: 'Hits',
    cachemisses: 'Misses',
    cachekeys: 'Total Keys',
    cacheksize: 'Key Size',
    cachevsize: 'Value Size',
    flushcache: 'Flush Cache',
    dnsCache: 'DNS Cache',
    dnsCacheDescription:
      'Allseerr caches DNS lookups to optimize performance and avoid making unnecessary API calls.',
    dnscacheflushed: '{hostname} dns cache flushed.',
    dnscachename: 'Hostname',
    dnscacheactiveaddress: 'Active Address',
    dnscachehits: 'Hits',
    dnscachemisses: 'Misses',
    dnscacheage: 'Age',
    flushdnscache: 'Flush DNS Cache',
    dnsCacheGlobalStats: 'Global DNS Cache Stats',
    dnsCacheGlobalStatsDescription:
      'These stats are aggregated across all DNS cache entries.',
    dnsNoCacheEntries: 'No DNS lookups have been cached yet.',
    size: 'Size',
    hits: 'Hits',
    misses: 'Misses',
    failures: 'Failures',
    ipv4Fallbacks: 'IPv4 Fallbacks',
    hitRate: 'Hit Rate',
    unknownJob: 'Unknown Job',
    'plex-recently-added-scan': 'Plex Recently Added Scan',
    'plex-full-scan': 'Plex Full Library Scan',
    'plex-watchlist-sync': 'Plex Watchlist Sync',
    'plex-watched-sync': 'Plex Watched Sync',
    'plex-refresh-token': 'Plex Refresh Token',
    'jellyfin-full-scan': 'Jellyfin Full Library Scan',
    'jellyfin-recently-added-scan': 'Jellyfin Recently Added Scan',
    'jellyfin-watched-sync': 'Jellyfin Watched Sync',
    'availability-sync': 'Media Availability Sync',
    'radarr-scan': 'Radarr Scan',
    'sonarr-scan': 'Sonarr Scan',
    'lidarr-scan': 'Lidarr Scan',
    'lazylibrarian-scan': 'LazyLibrarian Scan',
    'chaptarr-scan': 'Chaptarr Recent Scan',
    'chaptarr-full-scan': 'Chaptarr Full Library Scan',
    talearrScan: 'Talearr Recent Scan',
    talearrFullScan: 'Talearr Full Library Scan',
    'download-sync': 'Download Sync',
    'download-sync-reset': 'Download Sync Reset',
    'image-cache-cleanup': 'Image Cache Cleanup',
    'process-blocklisted-tags': 'Process Blocklisted Tags',
    'recently-added-newsletter': 'Recently Added Newsletter',
    'followed-releases': 'Followed Artist and Author Releases',
    'user-access-sync': 'User Access Sync',
    'nobookends-directory': 'NoBookEnds Directory',
    'request-not-found': 'Request Not Found Check',
    'stack-health': 'Stack Health Check',
    'private-books-sync': 'Private Books Sync',
    'grimmory-scan': 'Grimmory Scan',
    editJobSchedule: 'Modify Job',
    jobScheduleEditSaved: 'Job edited successfully!',
    jobScheduleEditFailed: 'Something went wrong while saving the job.',
    editJobScheduleCurrent: 'Current Frequency',
    editJobSchedulePrompt: 'New Frequency',
    editJobScheduleSelectorDays:
      'Every {jobScheduleDays, plural, one {day} other {{jobScheduleDays} days}}',
    editJobScheduleSelectorHours:
      'Every {jobScheduleHours, plural, one {hour} other {{jobScheduleHours} hours}}',
    editJobScheduleSelectorMinutes:
      'Every {jobScheduleMinutes, plural, one {minute} other {{jobScheduleMinutes} minutes}}',
    editJobScheduleSelectorSeconds:
      'Every {jobScheduleSeconds, plural, one {second} other {{jobScheduleSeconds} seconds}}',
    imagecache: 'Image Cache',
    imagecacheDescription:
      'When enabled in settings, Allseerr will proxy and cache images from pre-configured external sources. Cached images are saved into your config folder. You can find the files in <code>{appDataPath}/cache/images</code>.',
    imagecachecount: 'Images Cached',
    imagecachesize: 'Total Cache Size',
    usersavatars: "Users' Avatars",
  }
);

interface Job {
  id: JobId;
  name: string;
  type: 'process' | 'command';
  interval: 'seconds' | 'minutes' | 'hours' | 'days' | 'fixed';
  cronSchedule: string;
  nextExecutionTime: string;
  running: boolean;
  // What a running job is doing, when it says
  progress?: { step: string; done?: number; total?: number } | null;
}

type JobModalState = {
  isOpen?: boolean;
  job?: Job;
  scheduleDays: number;
  scheduleHours: number;
  scheduleMinutes: number;
  scheduleSeconds: number;
};

type JobModalAction =
  | {
      type: 'set';
      days?: number;
      hours?: number;
      minutes?: number;
      seconds?: number;
    }
  | {
      type: 'close';
    }
  | { type: 'open'; job?: Job };

const jobModalReducer = (
  state: JobModalState,
  action: JobModalAction
): JobModalState => {
  switch (action.type) {
    case 'close':
      return {
        ...state,
        isOpen: false,
      };

    case 'open':
      return {
        isOpen: true,
        job: action.job,
        scheduleDays: 1,
        scheduleHours: 1,
        scheduleMinutes: 5,
        scheduleSeconds: 30,
      };

    case 'set':
      return {
        ...state,
        scheduleDays: action.days ?? state.scheduleDays,
        scheduleHours: action.hours ?? state.scheduleHours,
        scheduleMinutes: action.minutes ?? state.scheduleMinutes,
        scheduleSeconds: action.seconds ?? state.scheduleSeconds,
      };
  }
};

const SettingsJobs = () => {
  const intl = useIntl();
  const { locale } = useLocale();
  const { addToast } = useToasts();
  const {
    data,
    error,
    mutate: revalidate,
  } = useSWR<Job[]>('/api/v1/settings/jobs', {
    refreshInterval: 5000,
  });
  const { data: appData } = useSWR('/api/v1/status/appdata');
  const { data: cacheData, mutate: cacheRevalidate } = useSWR<CacheResponse>(
    '/api/v1/settings/cache',
    {
      refreshInterval: 10000,
    }
  );

  const [jobModalState, dispatch] = useReducer(jobModalReducer, {
    isOpen: false,
    scheduleDays: 1,
    scheduleHours: 1,
    scheduleMinutes: 5,
    scheduleSeconds: 30,
  });
  const [isSaving, setIsSaving] = useState(false);
  const settings = useSettings();

  if (settings.currentSettings.mediaServerType === MediaServerType.EMBY) {
    messages['jellyfin-recently-added-scan'] = {
      id: 'jellyfin-recently-added-scan',
      defaultMessage: 'Emby Recently Added Scan',
    };
  }

  if (settings.currentSettings.mediaServerType === MediaServerType.EMBY) {
    messages['jellyfin-full-scan'] = {
      id: 'jellyfin-full-scan',
      defaultMessage: 'Emby Full Library Scan',
    };
  }

  // Talearr is a Chaptarr server to Allseerr, so the same jobs scan either
  const isTalearr = settings.currentSettings.bookService === 'talearr';
  const jobMessage = (id: JobId) =>
    isTalearr && id === 'chaptarr-scan'
      ? messages.talearrScan
      : isTalearr && id === 'chaptarr-full-scan'
        ? messages.talearrFullScan
        : (messages[id] ?? messages.unknownJob);

  if (!data && !error) {
    return <LoadingSpinner />;
  }

  const runJob = async (job: Job) => {
    await axios.post(`/api/v1/settings/jobs/${job.id}/run`);
    addToast(
      intl.formatMessage(messages.jobstarted, {
        jobname: intl.formatMessage(jobMessage(job.id)),
      }),
      {
        appearance: 'success',
        autoDismiss: true,
      }
    );
    revalidate();
  };

  const cancelJob = async (job: Job) => {
    await axios.post(`/api/v1/settings/jobs/${job.id}/cancel`);
    addToast(
      intl.formatMessage(messages.jobcancelled, {
        jobname: intl.formatMessage(jobMessage(job.id)),
      }),
      {
        appearance: 'error',
        autoDismiss: true,
      }
    );
    revalidate();
  };

  const flushCache = async (cache: CacheItem) => {
    await axios.post(`/api/v1/settings/cache/${cache.id}/flush`);
    addToast(
      intl.formatMessage(messages.cacheflushed, { cachename: cache.name }),
      {
        appearance: 'success',
        autoDismiss: true,
      }
    );
    cacheRevalidate();
  };

  const flushDnsCache = async (hostname: string) => {
    await axios.post(`/api/v1/settings/cache/dns/${hostname}/flush`);
    addToast(
      intl.formatMessage(messages.dnscacheflushed, { hostname: hostname }),
      {
        appearance: 'success',
        autoDismiss: true,
      }
    );
    cacheRevalidate();
  };

  const scheduleJob = async () => {
    const jobScheduleCron = ['0', '0', '*', '*', '*', '*'];

    try {
      if (jobModalState.job?.interval === 'seconds') {
        jobScheduleCron.splice(0, 2, `*/${jobModalState.scheduleSeconds}`, '*');
      } else if (jobModalState.job?.interval === 'minutes') {
        jobScheduleCron[1] = `*/${jobModalState.scheduleMinutes}`;
      } else if (jobModalState.job?.interval === 'hours') {
        jobScheduleCron[2] = `*/${jobModalState.scheduleHours}`;
      } else if (jobModalState.job?.interval === 'days') {
        jobScheduleCron[2] = '1';
        jobScheduleCron[3] = `*/${jobModalState.scheduleDays}`;
      } else {
        // jobs with interval: fixed should not be editable
        throw new Error();
      }

      setIsSaving(true);
      await axios.post(
        `/api/v1/settings/jobs/${jobModalState.job.id}/schedule`,
        {
          schedule: jobScheduleCron.join(' '),
        }
      );

      addToast(intl.formatMessage(messages.jobScheduleEditSaved), {
        appearance: 'success',
        autoDismiss: true,
      });

      dispatch({ type: 'close' });
      revalidate();
    } catch {
      addToast(intl.formatMessage(messages.jobScheduleEditFailed), {
        appearance: 'error',
        autoDismiss: true,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const formatAge = (milliseconds: number): string => {
    return humanizeDuration(milliseconds, {
      units: ['m', 's'],
      round: true,
      language: locale,
    });
  };

  return (
    <>
      <PageTitle
        title={[
          intl.formatMessage(messages.jobsandcache),
          intl.formatMessage(globalMessages.settings),
        ]}
      />
      <Transition
        as={Fragment}
        enter="transition-opacity duration-300"
        enterFrom="opacity-0"
        enterTo="opacity-100"
        leave="transition-opacity duration-300"
        leaveFrom="opacity-100"
        leaveTo="opacity-0"
        show={jobModalState.isOpen}
      >
        <Modal
          title={intl.formatMessage(messages.editJobSchedule)}
          okText={
            isSaving
              ? intl.formatMessage(globalMessages.saving)
              : intl.formatMessage(globalMessages.save)
          }
          onCancel={() => dispatch({ type: 'close' })}
          okDisabled={isSaving}
          onOk={() => scheduleJob()}
        >
          <div className="section">
            <form className="mb-6">
              <div className="form-row">
                <label className="text-label">
                  {intl.formatMessage(messages.editJobScheduleCurrent)}
                </label>
                <div className="form-input-area mb-1 mt-2">
                  <div>
                    {jobModalState.job &&
                      cronstrue.toString(jobModalState.job.cronSchedule, {
                        locale,
                      })}
                  </div>
                  <div className="text-sm text-gray-500">
                    {jobModalState.job?.cronSchedule}
                  </div>
                </div>
              </div>
              <div className="form-row">
                <label htmlFor="jobSchedule" className="text-label">
                  {intl.formatMessage(messages.editJobSchedulePrompt)}
                </label>
                <div className="form-input-area">
                  {jobModalState.job?.interval === 'seconds' ? (
                    <select
                      name="jobScheduleSeconds"
                      className="inline"
                      value={jobModalState.scheduleSeconds}
                      onChange={(e) =>
                        dispatch({
                          type: 'set',
                          seconds: Number(e.target.value),
                        })
                      }
                    >
                      {[30, 45, 60].map((v) => (
                        <option value={v} key={`jobScheduleSeconds-${v}`}>
                          {intl.formatMessage(
                            messages.editJobScheduleSelectorSeconds,
                            {
                              jobScheduleSeconds: v,
                            }
                          )}
                        </option>
                      ))}
                    </select>
                  ) : jobModalState.job?.interval === 'minutes' ? (
                    <select
                      name="jobScheduleMinutes"
                      className="inline"
                      value={jobModalState.scheduleMinutes}
                      onChange={(e) =>
                        dispatch({
                          type: 'set',
                          minutes: Number(e.target.value),
                        })
                      }
                    >
                      {[3, 5, 10, 15, 20, 30, 60].map((v) => (
                        <option value={v} key={`jobScheduleMinutes-${v}`}>
                          {intl.formatMessage(
                            messages.editJobScheduleSelectorMinutes,
                            {
                              jobScheduleMinutes: v,
                            }
                          )}
                        </option>
                      ))}
                    </select>
                  ) : jobModalState.job?.interval === 'days' ? (
                    <select
                      name="jobScheduleDays"
                      className="inline"
                      value={jobModalState.scheduleDays}
                      onChange={(e) =>
                        dispatch({
                          type: 'set',
                          days: Number(e.target.value),
                        })
                      }
                    >
                      {[1, 2, 3, 4, 5, 6, 7, 10, 14, 21].map((v) => (
                        <option value={v} key={`jobScheduleDays-${v}`}>
                          {intl.formatMessage(
                            messages.editJobScheduleSelectorDays,
                            {
                              jobScheduleDays: v,
                            }
                          )}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <select
                      name="jobScheduleHours"
                      className="inline"
                      value={jobModalState.scheduleHours}
                      onChange={(e) =>
                        dispatch({
                          type: 'set',
                          hours: Number(e.target.value),
                        })
                      }
                    >
                      {[1, 2, 3, 4, 6, 8, 12, 24, 48, 72].map((v) => (
                        <option value={v} key={`jobScheduleHours-${v}`}>
                          {intl.formatMessage(
                            messages.editJobScheduleSelectorHours,
                            {
                              jobScheduleHours: v,
                            }
                          )}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>
            </form>
          </div>
        </Modal>
      </Transition>

      <div className="mb-6">
        <h3 className="heading">{intl.formatMessage(messages.jobs)}</h3>
        <p className="description">
          {intl.formatMessage(messages.jobsDescription)}
        </p>
      </div>
      <div className="section">
        <Table>
          <thead>
            <tr>
              <Table.TH>{intl.formatMessage(messages.jobname)}</Table.TH>
              <Table.TH>{intl.formatMessage(messages.jobtype)}</Table.TH>
              <Table.TH>{intl.formatMessage(messages.nextexecution)}</Table.TH>
              <Table.TH />
            </tr>
          </thead>
          <Table.TBody>
            {data?.map((job) => (
              <tr key={`job-list-${job.id}`}>
                <Table.TD>
                  <div className="flex items-center text-sm leading-5 text-white">
                    <span>{intl.formatMessage(jobMessage(job.id))}</span>
                    {job.running && <Spinner className="ml-2 h-5 w-5" />}
                  </div>
                  {job.running && job.progress?.total ? (
                    <div className="mt-0.5 text-xs leading-4 text-gray-300">
                      {intl.formatMessage(
                        job.progress.step === 'openlibrary'
                          ? messages.progressOpenLibrary
                          : messages.progressLibrary,
                        {
                          done: intl.formatNumber(job.progress.done ?? 0),
                          total: intl.formatNumber(job.progress.total),
                        }
                      )}
                    </div>
                  ) : null}
                  {jobDescriptions[job.id] && (
                    <div className="mt-0.5 max-w-md text-xs leading-4 text-gray-400">
                      {intl.formatMessage(jobDescriptions[job.id], {
                        service: isTalearr ? 'Talearr' : 'Chaptarr',
                      })}
                    </div>
                  )}
                </Table.TD>
                <Table.TD>
                  <Badge
                    badgeType={job.type === 'process' ? 'primary' : 'warning'}
                    className="uppercase"
                  >
                    {job.type === 'process'
                      ? intl.formatMessage(messages.process)
                      : intl.formatMessage(messages.command)}
                  </Badge>
                </Table.TD>
                <Table.TD>
                  <div className="text-sm leading-5 text-white">
                    <FormattedRelativeTime
                      value={Math.floor(
                        (new Date(job.nextExecutionTime).getTime() -
                          Date.now()) /
                          1000
                      )}
                      updateIntervalInSeconds={1}
                      numeric="auto"
                    />
                  </div>
                </Table.TD>
                <Table.TD alignText="right">
                  {job.interval !== 'fixed' && (
                    <Button
                      className="mr-2"
                      buttonType="warning"
                      onClick={() => dispatch({ type: 'open', job })}
                    >
                      <PencilIcon />
                      <span>{intl.formatMessage(globalMessages.edit)}</span>
                    </Button>
                  )}
                  {job.running ? (
                    <Button buttonType="danger" onClick={() => cancelJob(job)}>
                      <StopIcon />
                      <span>{intl.formatMessage(messages.canceljob)}</span>
                    </Button>
                  ) : (
                    <Button buttonType="primary" onClick={() => runJob(job)}>
                      <PlayIcon />
                      <span>{intl.formatMessage(messages.runnow)}</span>
                    </Button>
                  )}
                </Table.TD>
              </tr>
            ))}
          </Table.TBody>
        </Table>
      </div>
      <div>
        <h3 className="heading">{intl.formatMessage(messages.cache)}</h3>
        <p className="description">
          {intl.formatMessage(messages.cacheDescription)}
        </p>
      </div>
      <div className="section">
        <Table>
          <thead>
            <tr>
              <Table.TH>{intl.formatMessage(messages.cachename)}</Table.TH>
              <Table.TH>{intl.formatMessage(messages.cachehits)}</Table.TH>
              <Table.TH>{intl.formatMessage(messages.cachemisses)}</Table.TH>
              <Table.TH>{intl.formatMessage(messages.cachekeys)}</Table.TH>
              <Table.TH>{intl.formatMessage(messages.cacheksize)}</Table.TH>
              <Table.TH>{intl.formatMessage(messages.cachevsize)}</Table.TH>
              <Table.TH />
            </tr>
          </thead>
          <Table.TBody>
            {cacheData?.apiCaches?.map((cache) => (
              <tr key={`cache-list-${cache.id}`}>
                <Table.TD>{cache.name}</Table.TD>
                <Table.TD>{intl.formatNumber(cache.stats.hits)}</Table.TD>
                <Table.TD>{intl.formatNumber(cache.stats.misses)}</Table.TD>
                <Table.TD>{intl.formatNumber(cache.stats.keys)}</Table.TD>
                <Table.TD>{formatBytes(cache.stats.ksize)}</Table.TD>
                <Table.TD>{formatBytes(cache.stats.vsize)}</Table.TD>
                <Table.TD alignText="right">
                  <Button buttonType="danger" onClick={() => flushCache(cache)}>
                    <TrashIcon />
                    <span>{intl.formatMessage(messages.flushcache)}</span>
                  </Button>
                </Table.TD>
              </tr>
            ))}
          </Table.TBody>
        </Table>
      </div>
      {cacheData?.dnsCache != null && (
        <>
          <div>
            <h3 className="heading">{intl.formatMessage(messages.dnsCache)}</h3>
            <p className="description">
              {intl.formatMessage(messages.dnsCacheDescription)}
            </p>
          </div>
          <div className="section">
            <Table>
              <thead>
                <tr>
                  <Table.TH>
                    {intl.formatMessage(messages.dnscachename)}
                  </Table.TH>
                  <Table.TH>
                    {intl.formatMessage(messages.dnscacheactiveaddress)}
                  </Table.TH>
                  <Table.TH>
                    {intl.formatMessage(messages.dnscachehits)}
                  </Table.TH>
                  <Table.TH>
                    {intl.formatMessage(messages.dnscachemisses)}
                  </Table.TH>
                  <Table.TH>
                    {intl.formatMessage(messages.dnscacheage)}
                  </Table.TH>
                  <Table.TH />
                </tr>
              </thead>
              <Table.TBody>
                {(() => {
                  if (!cacheData) {
                    return (
                      <tr>
                        <Table.TD colSpan={6} alignText="center">
                          <LoadingSpinner />
                        </Table.TD>
                      </tr>
                    );
                  }

                  const entries = Object.entries(
                    cacheData.dnsCache?.entries ?? {}
                  );

                  if (entries.length === 0) {
                    return (
                      <tr>
                        <Table.TD colSpan={6} alignText="center">
                          {intl.formatMessage(messages.dnsNoCacheEntries)}
                        </Table.TD>
                      </tr>
                    );
                  }

                  return entries.map(([hostname, data]) => (
                    <tr key={`cache-list-${hostname}`}>
                      <Table.TD>{hostname}</Table.TD>
                      <Table.TD>{data.activeAddress}</Table.TD>
                      <Table.TD>{intl.formatNumber(data.hits)}</Table.TD>
                      <Table.TD>{intl.formatNumber(data.misses)}</Table.TD>
                      <Table.TD>{formatAge(data.age)}</Table.TD>
                      <Table.TD alignText="right">
                        <Button
                          buttonType="danger"
                          onClick={() => flushDnsCache(hostname)}
                        >
                          <TrashIcon />
                          <span>
                            {intl.formatMessage(messages.flushdnscache)}
                          </span>
                        </Button>
                      </Table.TD>
                    </tr>
                  ));
                })()}
              </Table.TBody>
            </Table>
          </div>
          <div>
            <h3 className="heading">
              {intl.formatMessage(messages.dnsCacheGlobalStats)}
            </h3>
            <p className="description">
              {intl.formatMessage(messages.dnsCacheGlobalStatsDescription)}
            </p>
          </div>
          <div className="section">
            {!cacheData ? (
              <LoadingSpinner />
            ) : (
              <Table>
                <thead>
                  <tr>
                    {Object.entries(cacheData.dnsCache?.stats ?? {})
                      .filter(([statName]) => statName !== 'maxSize')
                      .map(([statName]) => (
                        <Table.TH key={`dns-stat-header-${statName}`}>
                          {messages[statName]
                            ? intl.formatMessage(messages[statName])
                            : statName}
                        </Table.TH>
                      ))}
                  </tr>
                </thead>
                <Table.TBody>
                  <tr>
                    {Object.entries(cacheData.dnsCache?.stats ?? {})
                      .filter(([statName]) => statName !== 'maxSize')
                      .map(([statName, statValue]) => (
                        <Table.TD key={`dns-stat-${statName}`}>
                          {statName === 'hitRate'
                            ? intl.formatNumber(statValue, {
                                style: 'percent',
                                maximumFractionDigits: 2,
                              })
                            : intl.formatNumber(statValue)}
                        </Table.TD>
                      ))}
                  </tr>
                </Table.TBody>
              </Table>
            )}
          </div>
        </>
      )}
      <div className="break-words">
        <h3 className="heading">{intl.formatMessage(messages.imagecache)}</h3>
        <p className="description">
          {intl.formatMessage(messages.imagecacheDescription, {
            code: (msg: React.ReactNode) => (
              <code key="code-block" className="bg-gray-800/50">
                {msg}
              </code>
            ),
            appDataPath: appData ? appData.appDataPath : '/app/config',
          })}
        </p>
      </div>
      <div className="section">
        <Table>
          <thead>
            <tr>
              <Table.TH>{intl.formatMessage(messages.cachename)}</Table.TH>
              <Table.TH>
                {intl.formatMessage(messages.imagecachecount)}
              </Table.TH>
              <Table.TH>{intl.formatMessage(messages.imagecachesize)}</Table.TH>
            </tr>
          </thead>
          <Table.TBody>
            <tr>
              <Table.TD>The Movie Database (tmdb)</Table.TD>
              <Table.TD>
                {intl.formatNumber(cacheData?.imageCache.tmdb.imageCount ?? 0)}
              </Table.TD>
              <Table.TD>
                {formatBytes(cacheData?.imageCache.tmdb.size ?? 0)}
              </Table.TD>
            </tr>
            <tr>
              <Table.TD>
                {intl.formatMessage(messages.usersavatars)} (avatar)
              </Table.TD>
              <Table.TD>
                {intl.formatNumber(
                  cacheData?.imageCache.avatar.imageCount ?? 0
                )}
              </Table.TD>
              <Table.TD>
                {formatBytes(cacheData?.imageCache.avatar.size ?? 0)}
              </Table.TD>
            </tr>
          </Table.TBody>
        </Table>
      </div>
    </>
  );
};

export default SettingsJobs;
