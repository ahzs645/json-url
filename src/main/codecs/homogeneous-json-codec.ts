import { compressTextWithStreamCodec, decompressTextWithStreamCodec } from './stream-codec.js';
import type { CodecAlgorithmConfig } from '../types.js';

const RAW_PREFIX = 'HP0:';
const PACKED_PREFIX = 'HP1:';

// Self-identifying marker placed at index 0 of a packed homogeneous array. The schema
// records *paths* that contain at least one packed array, but sibling arrays at the same
// path may not have been packed (packing is conditional on shrinking the payload). The
// sentinel lets unpack tell a packed array from an unpacked sibling and skip the latter
// instead of misreading its first elements as a header. The NUL prefix never occurs in
// real JSON form data.
const PACK_SENTINEL = "\u0000hp";

const MOST_EMPTY_ROWS = 10_000;

interface PackedEnvelope {
	schema: string[];
	data: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function mergeSchema(target: Set<string>, source: Set<string>) {
	for (const path of source) {
		target.add(path);
	}
}

function encodePath(path: string[]): string {
	if (path.length === 0) return '';
	return path.map((segment) => segment.replaceAll('~', '~0').replaceAll('/', '~1')).join('/');
}

function decodePath(path: string): string[] {
	if (!path) return [];
	return path.split('/').map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'));
}

function pathDepth(path: string): number {
	if (!path) return 0;
	return path.split('/').length;
}

function sortByPathDepthDescending(paths: string[]): string[] {
	return [...paths].sort((a, b) => pathDepth(b) - pathDepth(a));
}

function sortByPathDepthAscending(paths: string[]): string[] {
	return [...paths].sort((a, b) => pathDepth(a) - pathDepth(b));
}

function isHomogeneousObjectArray(value: unknown): value is Array<Record<string, unknown>> {
	if (!Array.isArray(value) || value.length === 0) {
		return false;
	}

	if (!value.every((item) => isPlainObject(item))) {
		return false;
	}

	const keys = Object.keys(value[0]);
	for (let index = 1; index < value.length; index += 1) {
		const candidateKeys = Object.keys(value[index]);
		if (candidateKeys.length !== keys.length) {
			return false;
		}

		for (let keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
			if (candidateKeys[keyIndex] !== keys[keyIndex]) {
				return false;
			}
		}
	}

	return true;
}

function packHomogeneousArray(value: Array<Record<string, unknown>>): unknown[] {
	const keys = value.length > 0 ? Object.keys(value[0]) : [];
	const packed = new Array<unknown>(3 + keys.length + value.length * keys.length);
	let offset = 0;

	packed[offset] = PACK_SENTINEL;
	offset += 1;
	packed[offset] = keys.length;
	offset += 1;
	packed[offset] = value.length;
	offset += 1;

	for (const key of keys) {
		packed[offset] = key;
		offset += 1;
	}

	for (const item of value) {
		for (const key of keys) {
			packed[offset] = item[key];
			offset += 1;
		}
	}

	return packed;
}

function readPackedRows(
	keyCount: number,
	rowCount: number,
	cells: unknown[]
): Array<Record<string, unknown>> {
	const keys = cells.slice(0, keyCount);
	if (!keys.every((key) => typeof key === 'string')) {
		throw new Error('Packed homogeneous array keys must be strings');
	}

	const rows = new Array<Record<string, unknown>>(rowCount);
	let offset = keyCount;
	for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
		const row: Record<string, unknown> = {};
		for (const key of keys as string[]) {
			row[key] = cells[offset];
			offset += 1;
		}
		rows[rowIndex] = row;
	}

	return rows;
}

function isCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** The rows of an array that starts with the sentinel, or null for one that was left unpacked. */
function unpackMarkedArray(value: unknown[]): Array<Record<string, unknown>> | null {
	if (value.length < 3 || value[0] !== PACK_SENTINEL) {
		return null;
	}

	const [, keyCount, rowCount] = value;
	if (!isCount(keyCount) || !isCount(rowCount)) {
		throw new Error('Invalid packed homogeneous array header');
	}

	if (value.length !== 3 + keyCount + rowCount * keyCount) {
		throw new Error('Packed homogeneous array length mismatch');
	}

	return readPackedRows(keyCount, rowCount, value.slice(3));
}

/**
 * The same for the layout up to 4.2.0, `[keyCount, rowCount, ...keys, ...values]`, which nothing marks. An
 * array counts as packed only when its header, length and keys agree and packing it made it shorter, as the
 * writer required; anything else is a sibling that was left unpacked.
 *
 * `[0, 3]` can be three empty rows or two numbers, and nothing tells them apart. It is read as rows, as 4.2.0
 * read it, unless there would be more than anyone shares: `[0, 1700000000]` must not fill the memory.
 */
function unpackUnmarkedArray(value: unknown[]): Array<Record<string, unknown>> | null {
	const [keyCount, rowCount] = value;
	if (!isCount(keyCount) || !isCount(rowCount) || rowCount === 0) {
		return null;
	}

	if (keyCount === 0 && rowCount > MOST_EMPTY_ROWS) {
		return null;
	}

	const keys = value.slice(2, 2 + keyCount);
	if (
		value.length !== 2 + keyCount + rowCount * keyCount ||
		!keys.every((key) => typeof key === 'string') ||
		new Set(keys).size !== keyCount
	) {
		return null;
	}

	const rows = readPackedRows(keyCount, rowCount, value.slice(2));
	return JSON.stringify(value).length < JSON.stringify(rows).length ? rows : null;
}

/** Unpacks an array found at a schema path, or those in it when it is itself a list of arrays. */
function unpackHomogeneousArray(
	value: unknown,
	unpack: (value: unknown[]) => Array<Record<string, unknown>> | null
): unknown {
	if (!Array.isArray(value)) {
		return value;
	}

	return (
		unpack(value) ??
		value.map((item) => (Array.isArray(item) ? unpackHomogeneousArray(item, unpack) : item))
	);
}

function preparePackedValue(
	value: unknown,
	path: string[] = []
): { data: unknown; schema: Set<string> } {
	if (Array.isArray(value)) {
		const schema = new Set<string>();
		const preparedItems = value.map((item) => {
			const prepared = preparePackedValue(item, path);
			mergeSchema(schema, prepared.schema);
			return prepared.data;
		});

		if (isHomogeneousObjectArray(preparedItems)) {
			const packed = packHomogeneousArray(preparedItems);
			if (JSON.stringify(packed).length < JSON.stringify(preparedItems).length) {
				schema.add(encodePath(path));
				return {
					data: packed,
					schema
				};
			}
		}

		return {
			data: preparedItems,
			schema
		};
	}

	if (isPlainObject(value)) {
		const schema = new Set<string>();
		const preparedObject: Record<string, unknown> = {};
		for (const key of Object.keys(value)) {
			const prepared = preparePackedValue(value[key], [...path, key]);
			mergeSchema(schema, prepared.schema);
			preparedObject[key] = prepared.data;
		}

		return {
			data: preparedObject,
			schema
		};
	}

	return {
		data: value,
		schema: new Set<string>()
	};
}

function applyPathVisitor(
	value: unknown,
	segments: string[],
	index: number,
	visitor: (input: unknown) => unknown
): unknown {
	if (index === segments.length) {
		return visitor(value);
	}

	if (Array.isArray(value)) {
		for (let itemIndex = 0; itemIndex < value.length; itemIndex += 1) {
			value[itemIndex] = applyPathVisitor(value[itemIndex], segments, index, visitor);
		}
		return value;
	}

	if (!isPlainObject(value)) {
		return value;
	}

	const segment = segments[index];
	if (!Object.prototype.hasOwnProperty.call(value, segment)) {
		return value;
	}

	value[segment] = applyPathVisitor(value[segment], segments, index + 1, visitor);
	return value;
}

function unpackWithSchema(value: unknown, schema: string[], marked: boolean): unknown {
	const unpack = marked ? unpackMarkedArray : unpackUnmarkedArray;
	const orderedSchema = sortByPathDepthAscending(schema);
	let unpacked = value;
	for (const path of orderedSchema) {
		const segments = decodePath(path);
		unpacked = applyPathVisitor(unpacked, segments, 0, (found) =>
			unpackHomogeneousArray(found, unpack)
		);
	}
	return unpacked;
}

function encodePackedPayload(value: unknown): string {
	const prepared = preparePackedValue(value);
	const schema = [...prepared.schema];

	if (schema.length === 0) {
		return `${RAW_PREFIX}${JSON.stringify(value)}`;
	}

	return `${PACKED_PREFIX}${JSON.stringify({
		schema: sortByPathDepthDescending(schema),
		data: prepared.data
	} satisfies PackedEnvelope)}`;
}

function decodePackedPayload(text: string): string {
	if (text.startsWith(RAW_PREFIX)) {
		return text.slice(RAW_PREFIX.length);
	}

	if (!text.startsWith(PACKED_PREFIX)) {
		throw new Error('Invalid homogeneous codec payload prefix');
	}

	const envelope = JSON.parse(text.slice(PACKED_PREFIX.length)) as PackedEnvelope;
	if (!envelope || !Array.isArray(envelope.schema)) {
		throw new Error('Invalid homogeneous codec payload envelope');
	}

	if (!envelope.schema.every((path) => typeof path === 'string')) {
		throw new Error('Invalid homogeneous codec schema');
	}

	// Every packed payload since the sentinel holds at least one, so a payload without any is older.
	const marked = text.includes(JSON.stringify(PACK_SENTINEL));
	const unpacked = unpackWithSchema(envelope.data, envelope.schema, marked);

	return JSON.stringify(unpacked);
}

export function createHomogeneousJsonCodec(
	format: 'gzip' | 'brotli',
	codecId: string
): CodecAlgorithmConfig {
	return {
		pack: false,
		encode: true,
		async compress(value) {
			const text = typeof value === 'string' ? value : new TextDecoder().decode(value);
			const packed = encodePackedPayload(JSON.parse(text));
			return compressTextWithStreamCodec(packed, format, codecId);
		},
		async decompress(buffer) {
			const decompressed = await decompressTextWithStreamCodec(
				typeof buffer === 'string' ? new TextEncoder().encode(buffer) : buffer,
				format,
				codecId
			);
			return decodePackedPayload(decompressed);
		}
	};
}
