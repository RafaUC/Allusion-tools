export const ExtraPropertyType = {
  text: 'text',
  number: 'number',
  //timestamp = 'timestamp',
} as const;
export type ExtraPropertyType = (typeof ExtraPropertyType)[keyof typeof ExtraPropertyType];
