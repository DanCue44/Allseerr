import { ANIME_KEYWORD_ID } from '@server/api/themoviedb/constants';
import type {
  TmdbKeyword,
  TmdbMovieDetails,
  TmdbTvDetails,
} from '@server/api/themoviedb/interfaces';
import { MediaType } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import OverrideRule from '@server/entity/OverrideRule';
import type { User } from '@server/entity/User';
import type { ProfileKinds } from '@server/lib/movieCopies';
import {
  getDefaultRadarr,
  servesBoth,
  takesRequests,
} from '@server/lib/movieCopies';
import { createRadarr, loadProfileKinds } from '@server/lib/movieCopyActions';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';

export type OverrideRulesResult = {
  rootFolder: string | null;
  profileId: number | null;
  tags: number[] | null;
};

export type OverrideRuleMatchContext = {
  mediaType: MediaType;
  // Music has no TMDB details, so only the user condition applies to it
  tmdbMedia?: TmdbMovieDetails | TmdbTvDetails;
  requestUser: User;
};

/**
 * Checks the conditions of a rule (users, genres, languages and keywords)
 * against the requested media and user
 */
export function matchesOverrideRule(
  rule: OverrideRule,
  { mediaType, tmdbMedia, requestUser }: OverrideRuleMatchContext
): boolean {
  if (!tmdbMedia) {
    return (
      !rule.genre &&
      !rule.language &&
      !rule.keywords &&
      (!rule.users ||
        rule.users
          .split(',')
          .some((userId) => Number(userId) === requestUser.id))
    );
  }

  const hasAnimeKeyword =
    'results' in tmdbMedia.keywords &&
    tmdbMedia.keywords.results.some(
      (keyword: TmdbKeyword) => keyword.id === ANIME_KEYWORD_ID
    );

  // Skip override rules if the media is an anime TV show as anime TV
  // is handled by default and override rules do not explicitly include
  // the anime keyword
  if (
    mediaType === MediaType.TV &&
    hasAnimeKeyword &&
    (!rule.keywords ||
      !rule.keywords.split(',').map(Number).includes(ANIME_KEYWORD_ID))
  ) {
    return false;
  }

  if (
    rule.users &&
    !rule.users.split(',').some((userId) => Number(userId) === requestUser.id)
  ) {
    return false;
  }
  if (
    rule.genre &&
    !rule.genre
      .split(',')
      .some((genreId) =>
        tmdbMedia.genres.map((genre) => genre.id).includes(Number(genreId))
      )
  ) {
    return false;
  }
  if (
    rule.language &&
    !rule.language
      .split('|')
      .some((languageId) => languageId === tmdbMedia.original_language)
  ) {
    return false;
  }
  if (
    rule.keywords &&
    !rule.keywords.split(',').some((keywordId) => {
      let keywordList: TmdbKeyword[] = [];

      if ('keywords' in tmdbMedia.keywords) {
        keywordList = tmdbMedia.keywords.keywords;
      } else if ('results' in tmdbMedia.keywords) {
        keywordList = tmdbMedia.keywords.results;
      }

      return keywordList
        .map((keyword: TmdbKeyword) => keyword.id)
        .includes(Number(keywordId));
    })
  ) {
    return false;
  }
  return true;
}

function getServices(mediaType: MediaType) {
  const settings = getSettings();

  switch (mediaType) {
    case MediaType.MOVIE:
      return settings.radarr;
    case MediaType.MUSIC:
      return settings.lidarr;
    default:
      return settings.sonarr;
  }
}

function getServiceIdField(
  mediaType: MediaType
): 'radarrServiceId' | 'sonarrServiceId' | 'lidarrServiceId' {
  switch (mediaType) {
    case MediaType.MOVIE:
      return 'radarrServiceId';
    case MediaType.MUSIC:
      return 'lidarrServiceId';
    default:
      return 'sonarrServiceId';
  }
}

function getDefaultServiceId(
  mediaType: MediaType,
  is4k: boolean
): number | undefined {
  if (mediaType === MediaType.MOVIE) {
    return getDefaultRadarr(getSettings().radarr, is4k)?.id;
  }

  // Lidarr servers have no 4K variant
  return getServices(mediaType).find(
    (service) =>
      (mediaType === MediaType.MUSIC || service.is4k === is4k) &&
      service.isDefault
  )?.id;
}

/**
 * What the profiles of a movie server are for, when it takes HD and 4K
 * requests and one of its rules sets a profile. Undefined otherwise.
 */
async function getProfileKinds(
  mediaType: MediaType,
  serviceId: number | undefined,
  rules: OverrideRule[]
): Promise<ProfileKinds | undefined> {
  const server =
    mediaType === MediaType.MOVIE
      ? getSettings().radarr.find((radarr) => radarr.id === serviceId)
      : undefined;

  return server &&
    servesBoth(server) &&
    rules.some((rule) => rule.profileId || rule.autoApprove)
    ? loadProfileKinds(createRadarr(server), server)
    : undefined;
}

async function overrideRules({
  mediaType,
  is4k,
  tmdbMedia,
  requestUser,
  tags = null,
  serviceId,
}: {
  mediaType: MediaType;
  is4k: boolean;
  tmdbMedia?: TmdbMovieDetails | TmdbTvDetails;
  requestUser: User;
  tags?: number[] | null;
  serviceId?: number;
}): Promise<OverrideRulesResult> {
  let rootFolder: string | null = null;
  let profileId: number | null = null;

  const serviceIdField = getServiceIdField(mediaType);
  if (serviceId === undefined) {
    serviceId = getDefaultServiceId(mediaType, is4k);
  }

  const overrideRuleRepository = getRepository(OverrideRule);
  const rules =
    serviceId === undefined
      ? []
      : await overrideRuleRepository.find({
          where: { [serviceIdField]: serviceId },
        });

  const matchingRules = rules.filter(
    (rule) =>
      // Rules that only auto-approve have no settings to apply
      (rule.rootFolder || rule.profileId || rule.tags) &&
      matchesOverrideRule(rule, { mediaType, tmdbMedia, requestUser })
  );
  const kinds = await getProfileKinds(
    mediaType,
    serviceId,
    matchingRules
  ).catch((e) => {
    logger.warn(
      'Could not tell which override rules are for 4K, using those without a quality profile',
      { label: 'Override Rules', errorMessage: e.message }
    );
    return null;
  });
  // On a server for HD and 4K, a rule with a quality profile is for the
  // requests that the profile is for
  const appliedOverrideRules =
    kinds === undefined
      ? matchingRules
      : matchingRules.filter(
          (rule) => !rule.profileId || kinds?.allows(rule.profileId, is4k)
        );

  // hacky way to prioritize rules
  // TODO: make this better
  const hasSpecificOverrideValue = (
    rule: OverrideRule,
    key: keyof OverrideRule
  ) => {
    const value = rule[key];
    if (value == null) return false;
    return typeof value !== 'string' || value.trim() !== '';
  };
  const prioritizedRule = appliedOverrideRules.sort((a, b) => {
    const keys: (keyof OverrideRule)[] = ['genre', 'language', 'keywords'];
    const aSpecificity = keys.filter((key) =>
      hasSpecificOverrideValue(a, key)
    ).length;
    const bSpecificity = keys.filter((key) =>
      hasSpecificOverrideValue(b, key)
    ).length;
    // Take the rule with the most specific condition first
    return bSpecificity - aSpecificity;
  })[0];

  if (prioritizedRule) {
    if (prioritizedRule.rootFolder) {
      rootFolder = prioritizedRule.rootFolder;
    }
    if (prioritizedRule.profileId) {
      profileId = prioritizedRule.profileId;
    }
    if (prioritizedRule.tags) {
      tags = [
        ...new Set([
          ...(tags || []),
          ...prioritizedRule.tags.split(',').map((tag) => Number(tag)),
        ]),
      ];
    }
  }

  return { rootFolder, profileId, tags };
}

/**
 * Checks whether an auto-approve rule matches the request. Rules only apply
 * to the service they target, so a 4K request can only be auto-approved by a
 * rule on a 4K service. On a movie server for HD and 4K, a rule only approves
 * 4K requests when it sets a 4K quality profile, and then only those.
 */
export async function matchesAutoApproveRule({
  mediaType,
  is4k,
  tmdbMedia,
  requestUser,
  serviceId,
  seasonCount,
}: {
  mediaType: MediaType;
  is4k: boolean;
  tmdbMedia?: TmdbMovieDetails | TmdbTvDetails;
  requestUser: User;
  serviceId?: number;
  seasonCount?: number;
}): Promise<boolean> {
  if (serviceId === undefined) {
    serviceId = getDefaultServiceId(mediaType, is4k);
  }

  const service = getServices(mediaType).find((s) => s.id === serviceId);

  if (
    !service ||
    (mediaType === MediaType.MOVIE
      ? !takesRequests(service, is4k)
      : mediaType !== MediaType.MUSIC && service.is4k !== is4k)
  ) {
    return false;
  }

  const serviceIdField = getServiceIdField(mediaType);
  const overrideRuleRepository = getRepository(OverrideRule);
  const rules = await overrideRuleRepository.find({
    where: { [serviceIdField]: serviceId, autoApprove: true },
  });
  let kinds: ProfileKinds | undefined;

  try {
    kinds = await getProfileKinds(mediaType, serviceId, rules);
  } catch (e) {
    logger.warn(
      'Could not tell which auto-approve rules are for 4K, leaving the request for approval',
      { label: 'Override Rules', errorMessage: e.message }
    );
    return false;
  }

  return rules.some(
    (rule) =>
      matchesOverrideRule(rule, { mediaType, tmdbMedia, requestUser }) &&
      (!kinds ||
        (rule.profileId
          ? kinds.allows(rule.profileId, is4k)
          : // Set up when the server took HD requests only
            !is4k)) &&
      // The season limit only applies to series requests
      (mediaType !== MediaType.TV ||
        !rule.maxSeasons ||
        (seasonCount ?? 0) <= rule.maxSeasons)
  );
}

export default overrideRules;
