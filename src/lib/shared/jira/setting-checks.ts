// The same closed set of options is accepted in the browser and in personal storage.
export type Check = (value: unknown) => boolean;
export const flag: Check = (v) => typeof v === 'boolean';
export const oneOf = (allowed: readonly string[]): Check => (v) => typeof v === 'string' && allowed.includes(v);
export const listOf = (check: Check): Check => (v) => Array.isArray(v) && v.every(check) && new Set(v).size === v.length;

export function validOptions<T extends object>(data: unknown, checks: Record<keyof T, Check>): data is Partial<T> {
	return !!data && typeof data === 'object' && !Array.isArray(data) &&
		Object.entries(data).every(([key, value]) => Object.hasOwn(checks, key) && checks[key as keyof T](value));
}
