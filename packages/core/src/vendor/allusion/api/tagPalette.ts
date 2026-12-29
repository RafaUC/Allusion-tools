// Vendored from Allusion (feature/file-groups @ f1fa631). GPL-3.0-only. Do not edit directly; see packages/core/UPSTREAM.md.

import { ID } from './id.ts';

export type TagPaletteDTO = {
  id: ID;
  name: string;
  index: number;
  // in this case tags can appear multiple times in a pallete
  tags: ID[];
};
