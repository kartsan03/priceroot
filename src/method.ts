export type Method = 'v1' | 'v2';
export function methodVersion(value = 'v2'): Method {
  if (value !== 'v1' && value !== 'v2') throw new Error('Use --method v1 or v2');
  return value;
}
