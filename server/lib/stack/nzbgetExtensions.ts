import logger from '@server/logger';
import axios from 'axios';

/**
 * NZBGet's official extension list, the one its own Extension Manager page
 * reads. Allseerr takes an extension's version and download address from it
 * and lets NZBGet do the download, the way the button on that page does.
 */

export const NZBGET_EXTENSION_LIST =
  'https://raw.githubusercontent.com/nzbgetcom/nzbget-extensions/main/extensions.json';

export interface NzbgetExtensionRelease {
  name: string;
  version: string;
  url: string;
  /** The oldest NZBGet it runs on */
  minVersion?: string;
}

const LIST_LIFETIME = 60 * 60 * 1000;
const LIST_TIMEOUT = 5000;
const MAX_LIST_BYTES = 1024 * 1024;

/** Only releases of the NZBGet project itself are ever installed */
const isOfficialAddress = (address: unknown): address is string => {
  if (typeof address !== 'string') {
    return false;
  }
  try {
    const url = new URL(address);
    return (
      url.protocol === 'https:' &&
      url.host === 'github.com' &&
      !url.username &&
      !url.password &&
      url.pathname.startsWith('/nzbgetcom/')
    );
  } catch {
    return false;
  }
};

/** The usable entries of the list; anything unexpected is left out */
export const parseExtensionList = (data: unknown): NzbgetExtensionRelease[] =>
  (Array.isArray(data) ? data : []).flatMap((entry) => {
    const { name, version, url, nzbgetMinVersion } = (entry ?? {}) as Record<
      string,
      unknown
    >;
    return typeof name === 'string' &&
      name &&
      typeof version === 'string' &&
      version &&
      isOfficialAddress(url)
      ? [
          {
            name,
            version,
            url,
            minVersion:
              typeof nzbgetMinVersion === 'string'
                ? nzbgetMinVersion
                : undefined,
          },
        ]
      : [];
  });

let cached: { list: NzbgetExtensionRelease[]; until: number } | undefined;

/** The official list, or undefined when it cannot be read right now */
export const officialExtensions = async (): Promise<
  NzbgetExtensionRelease[] | undefined
> => {
  if (cached && cached.until > Date.now()) {
    return cached.list;
  }

  try {
    const response = await axios.get<unknown>(NZBGET_EXTENSION_LIST, {
      timeout: LIST_TIMEOUT,
      maxContentLength: MAX_LIST_BYTES,
    });
    const list = parseExtensionList(response.data);
    if (list.length === 0) {
      return undefined;
    }
    cached = { list, until: Date.now() + LIST_LIFETIME };
    return list;
  } catch (e) {
    logger.warn('The list of NZBGet extensions could not be read', {
      label: 'Stack',
      errorMessage: e instanceof Error ? e.message : String(e),
    });
    return undefined;
  }
};
