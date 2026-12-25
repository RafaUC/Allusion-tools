// Vendored from Allusion (feature/write-grant @ 39191d0). GPL-3.0-only. Do not edit directly; see packages/core/UPSTREAM.md.

import { SearchConjunction } from './data-storage-search.ts';
import { ID } from './id.ts';
import { SearchCriteria } from './search-criteria.ts';

export type FileSearchDTO = {
  id: ID;
  name: string;
  index: number;
  rootGroup: SearchGroupDTO;
};

export type SearchGroupDTO = {
  id: ID;
  name: string;
  conjunction: SearchConjunction;
  children: Array<SearchGroupDTO | SearchCriteria>;
};
