import type { JsonUrlValue } from './types.js';

/** A plain object, as opposed to an array, a primitive or null. */
export function isRecord(value: JsonUrlValue): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
