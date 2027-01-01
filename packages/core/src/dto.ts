// Public Allusion DTO, search criteria and helper re-exports.

export { generateId } from './vendor/allusion/api/id.ts';
export type { ID } from './vendor/allusion/api/id.ts';

export { ROOT_LOCATIONS_TAG_ID, ROOT_TAG_ID } from './vendor/allusion/api/tag.ts';
export type { TagDTO } from './vendor/allusion/api/tag.ts';

export { FILE_TAGS_SORTING, IMG_EXTENSIONS } from './vendor/allusion/api/file.ts';
export type {
  FILE_TAGS_SORTING_TYPE,
  IMG_EXTENSIONS_TYPE,
  FileDTO,
  FileStats,
} from './vendor/allusion/api/file.ts';

export type { LocationDTO, SubLocationDTO } from './vendor/allusion/api/location.ts';

export {
  ExtraPropertyType,
  detectExtraPropertyType,
  getExtraPropertyDefaultValue,
  normalizeExtraPropertyDTO,
} from './vendor/allusion/api/extraProperty.ts';
export type {
  ExtraProperties,
  ExtraPropertyDTO,
  ExtraPropertyValue,
  GroupFileRankOptions,
  GroupFileRankUpdate,
} from './vendor/allusion/api/extraProperty.ts';

export type { TagPaletteDTO } from './vendor/allusion/api/tagPalette.ts';

export { BinaryOperators, TagOperators } from './vendor/allusion/api/search-criteria.ts';
export type {
  BinaryOperatorType,
  CriteriaValueType,
  IBaseSearchCriteria,
  IDateSearchCriteria,
  IExtraProperySearchCriteria,
  INumberSearchCriteria,
  IStringSearchCriteria,
  ITagSearchCriteria,
  OperatorType,
  SearchCriteria,
  TagOperatorType,
} from './vendor/allusion/api/search-criteria.ts';

export {
  ArrayOperators,
  ExtraPropertyOperators,
  NumberOperators,
  OrderDirection,
  SearchConjunctions,
  StringOperators,
  isExtraPropertyOperatorType,
  isNumberOperator,
  isStringOperator,
} from './vendor/allusion/api/data-storage-search.ts';
export type {
  ArrayConditionDTO,
  ArrayOperatorType,
  ConditionDTO,
  ConditionGroupDTO,
  Cursor,
  DateConditionDTO,
  ExtraPropertyOperatorType,
  IndexSignatureConditionDTO,
  IndexableType,
  NumberConditionDTO,
  NumberOperatorType,
  OrderBy,
  PaginationDirection,
  PropertyKeys,
  SearchConjunction,
  StringConditionDTO,
  StringOperatorType,
  StringProperties,
} from './vendor/allusion/api/data-storage-search.ts';

export type { FileSearchDTO, SearchGroupDTO } from './vendor/allusion/api/file-search.ts';
