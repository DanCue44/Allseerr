import type { User } from '@server/entity/User';
import type { UserAppAccount } from '@server/entity/UserAppAccount';
import { Permission } from '@server/lib/permissions';
import { getSettings } from '@server/lib/settings';

/**
 * Whether new app accounts may download files, on unless turned off
 */
export const newAccountsMayDownload = (): boolean =>
  getSettings().userAccess.allowDownloads !== false;

/**
 * Whether a person may download files in an app. A choice made for them
 * always counts. Without one an account they already have may, and a new
 * one follows the setting, which leaves admins out.
 */
export const mayDownload = (
  user: User,
  account: Pick<UserAppAccount, 'canDownload' | 'remoteUserId'> | null
): boolean =>
  account?.canDownload ??
  (!!account?.remoteUserId ||
    user.hasPermission(Permission.ADMIN) ||
    newAccountsMayDownload());

/**
 * Forgets that a person was allowed to download once their account is gone,
 * so the next one follows the setting again. Being kept from downloading
 * stays.
 */
export const clearDownloadAllowance = (account: UserAppAccount): void => {
  if (account.canDownload) {
    account.canDownload = null;
  }
};
