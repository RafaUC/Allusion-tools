// Vendored from Allusion (feature/file-groups @ f1fa631). GPL-3.0-only. Do not edit directly; see packages/core/UPSTREAM.md.

import { ID } from './id.ts';

export type LocationDTO = {
  id: ID;
  path: string;
  dateAdded: Date;
  subLocations: SubLocationDTO[];
  tags: ID[];
  index: number;
  isWatchingFiles: boolean;
};

export type SubLocationDTO = {
  id: ID;
  path: string;
  isExcluded: boolean;
  subLocations: SubLocationDTO[];
  tags: ID[];
};
