import type { QualityProfile, RootFolder, Tag } from '@server/api/servarr/base';
import type { LanguageProfile } from '@server/api/servarr/sonarr';
import type { ProfileKind } from '@server/lib/movieCopies';

export interface ServiceCommonServer {
  id: number;
  name: string;
  is4k: boolean;
  isDefault: boolean;
  activeProfileId: number;
  activeDirectory: string;
  activeLanguageProfileId?: number;
  activeAnimeProfileId?: number;
  activeAnimeDirectory?: string;
  activeAnimeLanguageProfileId?: number;
  activeTags: number[];
  activeAnimeTags?: number[];
  // Only on a Radarr server that takes HD and 4K requests
  serves4k?: boolean;
  active4kProfileId?: number;
}

export interface ServiceCommonServerWithDetails {
  server: ServiceCommonServer;
  // kind: what a profile takes, only on a Radarr server that takes HD and 4K
  // requests
  profiles: (QualityProfile & { kind?: ProfileKind })[];
  rootFolders: Partial<RootFolder>[];
  languageProfiles?: LanguageProfile[];
  tags: Tag[];
}
