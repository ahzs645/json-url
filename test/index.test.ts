import { Buffer } from 'buffer';
import { describe, expect, it } from 'vitest';
import { validate } from '../src/main/safe64.js';

import createClient from '../src/main/index.js';
import { cleanEncodedInput } from '../src/main/decode-utils.js';
import samples from './samples.json';

describe('edge cases', () => {
	const algorithms = ['pack', 'lzw', 'lzma', 'lzstring'] as const;

	it('handles an empty object', async () => {
		for (const alg of algorithms) {
			const client = createClient(alg);
			const compressed = await client.compress({});
			const decompressed = await client.decompress(compressed);
			expect(decompressed).toEqual({});
		}
	});

	it('handles an empty array', async () => {
		for (const alg of algorithms) {
			const client = createClient(alg);
			const compressed = await client.compress([]);
			const decompressed = await client.decompress(compressed);
			expect(decompressed).toEqual([]);
		}
	});

	it('handles deeply nested objects', async () => {
		let nested: Record<string, unknown> = { value: 'leaf' };
		for (let i = 0; i < 20; i++) {
			nested = { child: nested };
		}
		for (const alg of algorithms) {
			const client = createClient(alg);
			const compressed = await client.compress(nested);
			const decompressed = await client.decompress(compressed);
			expect(decompressed).toEqual(nested);
		}
	});

	it('handles special Unicode characters', async () => {
		const data = {
			emoji: '\u{1F600}\u{1F680}\u{1F30D}',
			cjk: '\u4F60\u597D\u4E16\u754C',
			arabic: '\u0645\u0631\u062D\u0628\u0627',
			mixed: 'hello \u4E16\u754C \u{1F600}'
		};
		for (const alg of algorithms) {
			const client = createClient(alg);
			const compressed = await client.compress(data);
			const decompressed = await client.decompress(compressed);
			expect(decompressed).toEqual(data);
		}
	});

	it('handles values with special JSON types', async () => {
		const data = {
			nullValue: null,
			boolTrue: true,
			boolFalse: false,
			zero: 0,
			negative: -42,
			float: 3.14159,
			emptyString: '',
			emptyArray: [],
			emptyObject: {}
		};
		for (const alg of algorithms) {
			const client = createClient(alg);
			const compressed = await client.compress(data);
			const decompressed = await client.decompress(compressed);
			expect(decompressed).toEqual(data);
		}
	});

	it('handles a large payload', async () => {
		const largeArray = Array.from({ length: 500 }, (_, i) => ({
			id: i,
			name: `item-${i}`,
			active: i % 2 === 0
		}));
		for (const alg of algorithms) {
			const client = createClient(alg);
			const compressed = await client.compress(largeArray);
			const decompressed = await client.decompress(compressed);
			expect(decompressed).toEqual(largeArray);
		}
	});

	it('handles strings with URL-unsafe characters', async () => {
		const data = {
			url: 'https://example.com/path?q=hello+world&foo=bar#section',
			encoded: '%20%3D%26',
			slashes: '////',
			plus: 'a+b+c'
		};
		for (const alg of algorithms) {
			const client = createClient(alg);
			const compressed = await client.compress(data);
			expect(validate(compressed)).toBe(true);
			const decompressed = await client.decompress(compressed);
			expect(decompressed).toEqual(data);
		}
	});
});

describe('json-url', () => {
	for (const sample of samples) {
		describe(`When attempting to compress ${JSON.stringify(sample).slice(0, 50)}...`, () => {
			for (const algorithm of ['pack', 'lzw', 'lzma', 'lzstring']) {
				describe(`using the ${algorithm} algorithm`, () => {
					const client = createClient(algorithm);

					it('compresses JSON via #compress to base64 format', async () => {
						const compressed = await client.compress(sample);
						expect(validate(compressed)).toBe(true);
					});

					it('can decompress JSON compressed via #compress using #decompress', async () => {
						const compressed = await client.compress(sample);
						const decompressed = await client.decompress(compressed);
						expect(decompressed).toEqual(sample);
					});

					it('returns stats { rawencoded, compressedencoded, compression } via #stats', async () => {
						const result = await client.stats(sample);
						expect(result.rawencoded).toBeTruthy();
						expect(result.compressedencoded).toBeTruthy();
						expect(result.compression).toBeTruthy();
					});
				});
			}
		});
	}
});

describe('json-url engine', () => {
	it('exposes engine helpers on the default export', () => {
		expect(Array.isArray(createClient.availableCodecs)).toBe(true);
		expect(createClient.availableCodecs).toContain('hgz');
		expect(createClient.availableCodecs).toContain('hbr');
		expect(typeof createClient.createEngine).toBe('function');
		expect(typeof createClient.createNamedCodec).toBe('function');
		expect(typeof createClient.createWebShareEngine).toBe('function');
	});

	it('supports the built-in web share codecs', async () => {
		const sample = {
			builderName: 'Untitled',
			builderFields: [{ id: 'q1', type: 'text', label: 'Name' }],
			layoutDrafts: []
		};

		for (const algorithm of ['raw', 'gz', 'df', 'zl', 'br', 'lz']) {
			const codec = createClient(algorithm);
			const token = await codec.compress(sample);
			const decompressed = await codec.decompress(token);

			expect(decompressed).toEqual(sample);
			if (algorithm !== 'lz') {
				expect(validate(token)).toBe(true);
			}
		}
	});

	it('can clean URI-encoded or whitespace-polluted tokens on decode', async () => {
		const engine = createClient.createWebShareEngine();
		const sample = {
			builderName: 'Untitled',
			builderFields: [{ id: 'q1', type: 'text', label: 'Name' }]
		};
		const detailed = await engine.compressDetailed(sample);
		const dirtyToken = ` \n${encodeURIComponent(detailed.token)} \r`;

		const decoded = await engine.decompress(dirtyToken, { deURI: true });
		expect(decoded).toEqual(sample);
	});

	it('keeps lz plus characters intact after URLSearchParams parsing with deURI', async () => {
		const engine = createClient.createWebShareEngine({
			codecs: ['lz']
		});
		const sample = { s: 'x\u{1F600}1', arr: [1, 1, 'abc'] };
		const token = await engine.compress(sample);
		const queryValue = new URLSearchParams(`value=${token}`).get('value');

		expect(queryValue).not.toBeNull();
		expect(queryValue).not.toBe(token);
		await expect(engine.decompress(queryValue as string, { deURI: true })).resolves.toEqual(
			sample
		);
	});

	it('keeps single-codec lz plus characters intact after URLSearchParams parsing with deURI', async () => {
		const codec = createClient('lz');
		const sample = { s: 'x\u{1F600}1', arr: [1, 1, 'abc'] };
		const token = await codec.compress(sample);
		const queryValue = new URLSearchParams(`value=${token}`).get('value');

		expect(queryValue).not.toBeNull();
		expect(queryValue).not.toBe(token);
		await expect(codec.decompress(queryValue as string, { deURI: true })).resolves.toEqual(
			sample
		);
	});

	it('applies transforms for the single-codec client API', async () => {
		const codec = createClient('lzstring', {
			transforms: [
				{
					id: 'wrap',
					encode: (value) => ({ payload: value, compacted: true }),
					decode: (value) => (value as { payload: unknown }).payload
				}
			]
		});
		const sample = {
			hotspot: { mapLibraryId: 'homunculus_joint_selection' },
			flags: [true, false]
		};
		const compressed = await codec.compress(sample);
		const decompressed = await codec.decompress(compressed);
		const stats = await codec.stats(sample);

		expect(decompressed).toEqual(sample);
		expect(stats.transforms).toEqual(['wrap']);
	});

	it('can encode known payloads as compact reference transforms', async () => {
		const preset = {
			builderName: 'MoCA Blind',
			builderFields: [
				{ id: 'section', type: 'section', label: 'MoCA Blind' },
				{ id: 'score', type: 'number', label: 'Score' }
			],
			layoutDrafts: []
		};
		const editedPreset = {
			...preset,
			builderName: 'MoCA Blind Edited'
		};
		const engine = createClient.createWebShareEngine<typeof preset>({
			codecs: ['raw'],
			transforms: [
				createClient.createReferenceTransform({
					id: 'fixture-ref',
					refKey: 'fixture',
					entries: [{ key: 'moca-blind', value: preset }]
				})
			]
		});

		const referenced = await engine.compressDetailed(preset);
		const edited = await engine.compressDetailed(editedPreset);
		const decoded = await engine.decompress(referenced.token);

		expect(referenced.transformed).toBe(JSON.stringify({ fixture: 'moca-blind' }).length);
		expect(referenced.compressedencoded).toBeLessThan(edited.compressedencoded);
		expect(decoded).toEqual(preset);
	});

	it('throws when a reference transform cannot resolve a key', async () => {
		const codec = createClient('raw', {
			transforms: [
				createClient.createReferenceTransform({
					entries: [{ key: 'known', value: { ok: true } }]
				})
			]
		});
		const token = await createClient('raw').compress({ $ref: 'missing' });

		await expect(codec.decompress(token)).rejects.toThrow(/Unknown reference transform key/);
	});

	it('provides tryDecompress fallbacks for codec clients', async () => {
		const codec = createClient<{ fallback: boolean }>('raw');
		const decoded = await codec.tryDecompress('%7Bbad', { fallback: true }, { deURI: true });

		expect(decoded).toEqual({ fallback: true });
	});

	it('rejects malformed base64url payloads before permissive decoding', async () => {
		const codec = createClient('raw');
		const token = await codec.compress({ ok: true });

		await expect(codec.decompress(`!${token}`)).rejects.toThrow(/valid base64url/);
		await expect(codec.decompress(`${token}....`)).rejects.toThrow(/valid base64url/);
	});

	it('rejects lzstring payloads that decompress to null', async () => {
		const codec = createClient('lzstring');

		await expect(codec.decompress('__8')).rejects.toThrow(/Unable to decode lzstring/);
	});

	it('selects the shortest codec candidate and decodes prefixed tokens', async () => {
		const sample = { embedded: { id: 'asset_1', payload: 'very large thing' } };
		const shortCodec = {
			id: 'short',
			async compress(value: unknown) {
				return `s${Buffer.from(JSON.stringify(value)).toString('base64')}`;
			},
			async decompress(token: string) {
				return JSON.parse(Buffer.from(token.slice(1), 'base64').toString('utf8'));
			}
		};
		const longCodec = {
			id: 'verylong',
			async compress(value: unknown) {
				return `this-is-a-much-longer-token:${Buffer.from(JSON.stringify(value)).toString('base64')}`;
			},
			async decompress(token: string) {
				return JSON.parse(
					Buffer.from(token.slice('this-is-a-much-longer-token:'.length), 'base64').toString(
						'utf8'
					)
				);
			}
		};
		const engine = createClient.createEngine({
			codecs: [longCodec, shortCodec],
			transforms: [
				{
					id: 'stable-ref',
					encode: (value) => {
						const input = value as { embedded: { id: string } };
						return {
							...input,
							embedded: { ref: input.embedded.id }
						};
					},
					decode: (value) => {
						const input = value as { embedded: { ref: string } };
						return {
							...input,
							embedded: { id: input.embedded.ref, payload: 'resolved' }
						};
					}
				}
			]
		});

		const detailed = await engine.compressDetailed(sample);
		const decompressed = await engine.decompress(detailed.token);

		expect(detailed.codec).toBe('short');
		expect(detailed.token.startsWith('1.short.')).toBe(true);
		expect(decompressed).toEqual({
			embedded: { id: 'asset_1', payload: 'resolved' }
		});
		expect(detailed.candidates).toHaveLength(2);
		expect(detailed.candidates[0].tokenLength).toBeLessThanOrEqual(
			detailed.candidates[1].tokenLength
		);
	});

	it('rejects ambiguous unprefixed tokens for multi-codec engines', async () => {
		const engine = createClient.createEngine({
			codecs: [
				{
					id: 'a',
					async compress(value: unknown) {
						return JSON.stringify(value);
					},
					async decompress(token: string) {
						return JSON.parse(token);
					}
				},
				{
					id: 'b',
					async compress(value: unknown) {
						return JSON.stringify(value);
					},
					async decompress(token: string) {
						return JSON.parse(token);
					}
				}
			]
		});

		await expect(engine.decompress('{"ok":true}')).rejects.toThrow(
			/missing a version\/codec prefix/
		);
	});

	it('creates a web share engine with prefixed default codecs and a max length', async () => {
		const engine = createClient.createWebShareEngine();
		const decodedSample = {
			builderName: 'Untitled',
			builderFields: [{ id: 'q1', type: 'text', label: 'Name' }]
		};
		const detailed = await engine.compressDetailed(decodedSample);
		const decoded = await engine.decompress(detailed.token);

		expect(engine.codecs).toEqual(['raw', 'gz', 'df', 'zl', 'br', 'lz']);
		expect(engine.version).toBe('1');
		expect(engine.skipUnsupportedCodecs).toBe(true);
		expect(detailed.token.startsWith('1.')).toBe(true);
		expect(detailed.compressedencoded).toBeLessThanOrEqual(12000);
		expect(decoded).toEqual(decodedSample);
	});

	it('provides tryDecodeToken fallbacks for engine clients', async () => {
		const engine = createClient.createWebShareEngine<{ fallback: boolean }>();
		const decoded = await engine.tryDecodeToken('%7Bbad', { fallback: true }, { deURI: true });

		expect(decoded).toEqual({ fallback: true });
	});

	it('rejects malformed base64url payloads in prefixed engine tokens', async () => {
		const engine = createClient.createWebShareEngine({
			codecs: ['raw']
		});
		const token = await engine.compress({ ok: true });

		await expect(engine.decompress(`${token}....`)).rejects.toThrow(/valid base64url/);
	});
});

describe('homogeneous codecs', () => {
	for (const algorithm of ['hgz', 'hbr'] as const) {
		it(`round-trips homogeneous object arrays with ${algorithm}`, async () => {
			const codec = createClient(algorithm);
			const sample = Array.from({ length: 60 }, (_, index) => ({
				id: index,
				label: `Item ${index}`,
				active: index % 2 === 0,
				nested: {
					fields: Array.from({ length: 3 }, (__, childIndex) => ({
						name: `field-${childIndex}`,
						value: `${index}-${childIndex}`
					}))
				}
			}));

			const compressed = await codec.compress(sample);
			const decompressed = await codec.decompress(compressed);

			expect(validate(compressed)).toBe(true);
			expect(decompressed).toEqual(sample);
		});

		it(`does not corrupt heterogeneous arrays with ${algorithm}`, async () => {
			const codec = createClient(algorithm);
			const sample = {
				rows: [{ a: 1, b: 2 }, { a: 3, c: 5 }],
				mixed: [{ a: 1 }, 2, { a: 3 }],
				primitives: [1, 2, 3],
				oneItem: [{ only: true }],
				zeroKeyRows: Array.from({ length: 5 }, () => ({}))
			};

			const compressed = await codec.compress(sample);
			const decompressed = await codec.decompress(compressed);

			expect(decompressed).toEqual(sample);
		});

		it(`supports keys containing dots or slashes with ${algorithm}`, async () => {
			const codec = createClient(algorithm);
			const sample = {
				'field.with.dot': [
					{
						'value/one': [
							{ 'nested.key': 'a', 'nested/slash': 1 },
							{ 'nested.key': 'b', 'nested/slash': 2 }
						]
					},
					{
						'value/one': [
							{ 'nested.key': 'c', 'nested/slash': 3 },
							{ 'nested.key': 'd', 'nested/slash': 4 }
						]
					}
				]
			};

			const compressed = await codec.compress(sample);
			const decompressed = await codec.decompress(compressed);

			expect(decompressed).toEqual(sample);
		});

		it(`leaves unpacked sibling arrays at a shared path intact with ${algorithm}`, async () => {
			const codec = createClient(algorithm);
			// `fields[].options` all live at schema path "fields/options". The first packs
			// (large + homogeneous), the others do not (too small / heterogeneous). Decode
			// must only unpack the one that was actually packed, not its raw siblings.
			const sample = {
				fields: [
					{ id: 'a', options: Array.from({ length: 40 }, (_, i) => ({ key: `k${i}`, score: i })) },
					{ id: 'b', options: [{ key: 'x', score: 1 }] },
					{ id: 'c', options: [{ key: 'y' }, { score: 2 }] }
				]
			};

			const compressed = await codec.compress(sample);
			const decompressed = await codec.decompress(compressed);

			expect(decompressed).toEqual(sample);
		});
	}

	// Written by the published 4.2.0, before packed arrays carried a marker.
	const TOKENS_OF_4_2_0 = {
		hgz: {
			rows:
				'H4sIAAAAAAAAAxXMKw6EMABF0b1c_UzLN6xgJJ4gmqETmgBieI6wd4I76nzGMFyc3zXviWGCWSzJr6N6UZZ8uPxK_iNcvGUUhAOKwhFVwhWqhWvUCDeoFW5RJ9zxPu6Z7wfeiwuDbQAAAA',
			nest:
				'H4sIAAAAAAAAA23LOwrDMAAE0btMvY3lLzpByvRChYkVInBSxNsZ3z0YtymH4d3uTdzZHq_ynomJtW4mi2X2TNyvjikF9aIu5eP6rOWLcPVaUCPcoCAcUCvcok644yTuyUrhHP_0IDygUXhEk_BEzsfxAyDm2-2XAAAA',
			mix:
				'H4sIAAAAAAAAA0WNSw6CQBQE71LrTmQG8TMncOl-MgsEjOSpGHGhIdzdQPxsK9XVu70LA311ai4lIXJsm3PdL7rbo-2uPfoAkqjLR0kYviREr1y0NeKvlyh6OS-seSH6qrs3CMtQJswhJ8yjScmZErZES2EFKoSt0ErYGq2FbdBG2BZtp3mG3NyZQi6JA4rDfBZ4_g6DG5OoUMzl5FMaxze5V-BU6gAAAA',
			pairs:
				'H4sIAAAAAAAAAz2Myw6CMBRE_2XWk9gLlEe_wKX7pgsCNZKrYiwbQ_h3U4LObk7mzPkibkUabvHRw3lcp3gf02l-LdP8TOABEIixX3q49UecF5bEf-kLSkFo_IBIw_yOINSAhlABhdACzJMS2dQKrAi1oCW0BmtCG7AhtAVbQjuwy7oBZf_JRxLoDaUxR_ZqQ9i2Lzl1jmDOAAAA'
		},
		hbr: {
			rows:
				'G2wAaI3TZbbQeq0RKh024MjjZB1o3NxGqV--sv2YqqwUsYkwBqcFNphO-qDTONu58ICSMjxNY08fohfWBoZYCrXv4e0DQR5QxBWooRqm4wZhkhZlVzMf',
			nest:
				'G5YAIBwH7r4T4h2nQ4SL5pCkNumgkJpFp6sv2OCIfGDXT55YGtTq9HYmxhTCgLMKNKcH-xpgypDpi8Zjclo95YcW3TAQwf65XZP4v3tA8YdAMDA4OaEgO5nA4ZSKVjM5pfYD',
			mix:
				'G-kAKCwO7DbWb5RzryBkgPlpUiFBETMOiCvaPchQBocyqMwjfLPoiHQlKjeVX2HIpVCUfgtGMNHJCdDx-m9fgAFAnmEguY0tn9ulIa1qpu38UlmJY4ToOJm08aq6wb2w1lBdDt-Pj-9DoyEEnY7BwGRisXBy4uLCzY2HB2mTQTLZU2o3ne_OpTNqCPMv',
			pairs:
				'G80AABwJ5fbErLggwyflGhSSro1SX15gIH6pekRL8kyRlzyI3OkdqP32HKZBi5K2lgQ55Ty8UudMNKOjtR-qH_bBi6UTFc2uiFSzHyKwxCD0P0454Y4o9kIw0FakcJ0waDbSpNsZDqaT5dpkoIzqVfEYNWykNbPqfw'
		}
	};

	for (const algorithm of ['hgz', 'hbr'] as const) {
		const tokens = TOKENS_OF_4_2_0[algorithm];
		const rows = Array.from({ length: 8 }, (_, i) => ({ identifier: i + 1, title: `t${i + 1}` }));

		it(`reads rows that 4.2.0 packed with ${algorithm}`, async () => {
			expect(await createClient(algorithm).decompress(tokens.rows)).toEqual(rows);
		});

		it(`reads tokens 4.2.0 wrote with ${algorithm} but could not read itself`, async () => {
			const codec = createClient(algorithm);
			expect(await codec.decompress(tokens.nest)).toEqual({
				list: [rows.slice(0, 5), rows.slice(5)]
			});
			// The last list of numbers was never packed, though it sits at the path of lists that were.
			expect(await codec.decompress(tokens.mix)).toEqual({
				fields: [
					{ id: 'a', options: Array.from({ length: 12 }, (_, i) => ({ key: `k${i}`, score: i })) },
					{ id: 'b', options: [{ key: 'x', score: 1 }] },
					{ id: 'c', options: [3, 1, 2] }
				]
			});
		});

		it(`tells a pair of numbers from empty rows in tokens of 4.2.0 with ${algorithm}`, async () => {
			const decoded = await createClient(algorithm).decompress(tokens.pairs);
			expect((decoded as { fields: Array<{ options: unknown }> }).fields.slice(1)).toEqual([
				{ options: [0, 1700000000] },
				{ options: [{}, {}, {}, {}, {}] }
			]);
		});

		it(`round-trips lists of rows inside a list with ${algorithm}`, async () => {
			const codec = createClient(algorithm);
			const sample = { list: [rows, [rows, 'text'], [1, 2]], other: [[rows]] };
			expect(await codec.decompress(await codec.compress(sample))).toEqual(sample);
		});
	}

	it('lets the engine prefer hgz over gz when packing helps', async () => {
		const engine = createClient.createEngine({
			codecs: ['gz', 'hgz']
		});
		// Gzip already folds repeated keys, so packing needs a few hundred rows to win: at 100 rows of
		// this shape both tokens are equally long, and the engine keeps the codec listed first.
		const sample = Array.from({ length: 500 }, (_, index) => ({
			id: index,
			name: `item-${index}`,
			active: index % 2 === 0,
			tags: ['a', 'b', 'c']
		}));

		const detailed = await engine.compressDetailed(sample);
		const decompressed = await engine.decompress(detailed.token);

		expect(detailed.codec).toBe('hgz');
		expect(decompressed).toEqual(sample);
	});
});

describe('cleanEncodedInput', () => {
	it('strips whitespace characters', () => {
		expect(cleanEncodedInput(' hello ')).toBe('hello');
		expect(cleanEncodedInput('\thello\t')).toBe('hello');
		expect(cleanEncodedInput('\nhello\r')).toBe('hello');
		expect(cleanEncodedInput('\0hello\0')).toBe('hello');
	});

	it('strips unicode line/paragraph separators', () => {
		expect(cleanEncodedInput('\u2028hello\u2029')).toBe('hello');
		expect(cleanEncodedInput('\u00a0hello\u00a0')).toBe('hello');
	});

	it('decodes percent-encoded segments and strips resulting whitespace', () => {
		expect(cleanEncodedInput('hello%20world')).toBe('helloworld');
		expect(cleanEncodedInput('hello%2Dworld')).toBe('hello-world');
	});

	it('handles multiple percent-encoded segments efficiently', () => {
		expect(cleanEncodedInput('%48%65%6C%6C%6F')).toBe('Hello');
	});

	it('handles mixed percent-encoding and whitespace', () => {
		expect(cleanEncodedInput(' %48ello \n')).toBe('Hello');
		expect(cleanEncodedInput('%61%62%63')).toBe('abc');
	});

	it('returns the input unchanged when clean', () => {
		expect(cleanEncodedInput('abc123')).toBe('abc123');
	});
});

describe('error paths', () => {
	it('throws on invalid codec algorithm', () => {
		expect(() => createClient('nonexistent')).toThrow('No such algorithm');
	});

	it('throws on empty token for decompress', async () => {
		const codec = createClient('raw');
		await expect(codec.decompress('')).rejects.toThrow();
	});

	it('throws on unsupported token version in engine decompress', async () => {
		const engine = createClient.createWebShareEngine();
		await expect(engine.decompress('99.gz.payload')).rejects.toThrow(/Unsupported token version/);
	});

	it('throws on unsupported codec in engine decompress', async () => {
		const engine = createClient.createWebShareEngine();
		await expect(engine.decompress('1.nonexistent.payload')).rejects.toThrow(/Unsupported codec/);
	});

	it('throws on duplicate codec ids in engine', () => {
		expect(() =>
			createClient.createEngine({ codecs: ['gz', 'gz'] })
		).toThrow(/Duplicate codec id/);
	});

	it('throws on invalid maxLength', () => {
		expect(() =>
			createClient.createEngine({ codecs: ['raw'], maxLength: -1 })
		).toThrow(/positive finite number/);
	});

	it('throws when encoded token exceeds maxLength', async () => {
		const engine = createClient.createEngine({
			codecs: ['raw'],
			maxLength: 5
		});
		await expect(engine.compress({ key: 'value' })).rejects.toThrow(/exceeds maxLength/);
	});
});

describe('compressConditional and plainTextThreshold', () => {
	it('returns null when raw encoded size is within threshold', async () => {
		const engine = createClient.createEngine({
			codecs: ['raw'],
			plainTextThreshold: 100000
		});
		const result = await engine.compressConditional({ small: true });
		expect(result).toBeNull();
	});

	it('compresses when raw encoded size exceeds threshold', async () => {
		const engine = createClient.createEngine({
			codecs: ['raw'],
			plainTextThreshold: 5
		});
		const result = await engine.compressConditional({ data: 'this is a longer payload' });
		expect(result).not.toBeNull();
		expect(typeof result).toBe('string');
	});

	it('always compresses when plainTextThreshold is not set', async () => {
		const engine = createClient.createEngine({ codecs: ['raw'] });
		const result = await engine.compressConditional({ tiny: 1 });
		expect(result).not.toBeNull();
	});
});

describe('zl (deflate) codec', () => {
	it('round-trips data with the zl codec', async () => {
		const codec = createClient('zl');
		const sample = { deflate: true, nested: { values: [1, 2, 3] } };
		const compressed = await codec.compress(sample);
		const decompressed = await codec.decompress(compressed);

		expect(validate(compressed)).toBe(true);
		expect(decompressed).toEqual(sample);
	});

	it('produces stats for the zl codec', async () => {
		const codec = createClient('zl');
		const stats = await codec.stats({ test: 'value' });

		expect(stats.rawencoded).toBeTruthy();
		expect(stats.compressedencoded).toBeTruthy();
		expect(stats.compression).toBeTruthy();
		expect(stats.algorithm).toBe('zl');
	});
});

describe('maxDecompressedSize guard', () => {
	it('rejects decompressed payloads exceeding the limit for named codec', async () => {
		const codec = createClient('raw', { maxDecompressedSize: 10 });
		const largePayload = { data: 'this string is definitely longer than 10 bytes' };
		const compressed = await codec.compress(largePayload);

		await expect(codec.decompress(compressed)).rejects.toThrow(/exceeds maxDecompressedSize/);
	});

	it('allows decompressed payloads within the limit for named codec', async () => {
		const codec = createClient('raw', { maxDecompressedSize: 100000 });
		const sample = { ok: true };
		const compressed = await codec.compress(sample);
		const decompressed = await codec.decompress(compressed);

		expect(decompressed).toEqual(sample);
	});

	it('rejects decompressed payloads exceeding the limit for engine', async () => {
		const engine = createClient.createEngine({
			codecs: ['raw'],
			maxDecompressedSize: 10
		});
		const largePayload = { data: 'this is too large for the limit' };
		const compressed = await engine.compress(largePayload);

		await expect(engine.decompress(compressed)).rejects.toThrow(/exceeds maxDecompressedSize/);
	});

	it('allows decompressed payloads within the limit for engine', async () => {
		const engine = createClient.createEngine({
			codecs: ['raw'],
			maxDecompressedSize: 100000
		});
		const sample = { ok: true };
		const compressed = await engine.compress(sample);
		const decompressed = await engine.decompress(compressed);

		expect(decompressed).toEqual(sample);
	});

	it('returns fallback via tryDecompress when size limit exceeded', async () => {
		const codec = createClient<{ fallback: boolean }>('raw', { maxDecompressedSize: 10 });
		const largePayload = { data: 'too large for the size limit' };
		const compressed = await codec.compress(largePayload as never);

		const result = await codec.tryDecompress(compressed, { fallback: true });
		expect(result).toEqual({ fallback: true });
	});

	it('rejects named codec payloads that exceed the limit after decode transforms', async () => {
		const codec = createClient('raw', {
			maxDecompressedSize: 20,
			transforms: [
				{
					id: 'expand',
					decode: (value) =>
						value === 'small' ? { data: 'x'.repeat(1000) } : value
				}
			]
		});
		const compressed = await createClient('raw').compress('small');

		await expect(codec.decompress(compressed)).rejects.toThrow(/exceeds maxDecompressedSize/);
	});

	it('rejects engine payloads that exceed the limit after decode transforms', async () => {
		const engine = createClient.createEngine({
			codecs: ['raw'],
			alwaysPrefix: true,
			maxDecompressedSize: 20,
			transforms: [
				{
					id: 'expand',
					decode: (value) =>
						value === 'small' ? { data: 'x'.repeat(1000) } : value
				}
			]
		});
		const compressed = await createClient
			.createEngine({ codecs: ['raw'], alwaysPrefix: true })
			.compress('small');

		await expect(engine.decompress(compressed)).rejects.toThrow(/exceeds maxDecompressedSize/);
	});
});

describe('engine stats', () => {
	it('returns detailed stats from the engine stats method', async () => {
		const engine = createClient.createWebShareEngine();
		const sample = { test: 'data', count: 42 };
		const stats = await engine.stats(sample);

		expect(stats.codec).toBeTruthy();
		expect(stats.token).toBeTruthy();
		expect(stats.raw).toBeGreaterThan(0);
		expect(stats.rawencoded).toBeGreaterThan(0);
		expect(stats.compressedencoded).toBeGreaterThan(0);
		expect(stats.compression).toBeGreaterThan(0);
		expect(Array.isArray(stats.candidates)).toBe(true);
		expect(stats.candidates.length).toBeGreaterThan(0);
	});
});

describe('single-codec engine without prefix', () => {
	it('omits prefix for single-codec engines when alwaysPrefix is false', async () => {
		const engine = createClient.createEngine({
			codecs: ['raw'],
			alwaysPrefix: false
		});
		const sample = { single: true };
		const compressed = await engine.compress(sample);

		expect(compressed.startsWith('1.')).toBe(false);
		const decompressed = await engine.decompress(compressed);
		expect(decompressed).toEqual(sample);
	});
});

describe('custom codec in engine', () => {
	it('works with a custom codec that uses JSON + base64', async () => {
		const engine = createClient.createEngine({
			codecs: [
				{
					id: 'custom',
					async compress(value: unknown) {
						return Buffer.from(JSON.stringify(value)).toString('base64');
					},
					async decompress(token: string) {
						return JSON.parse(Buffer.from(token, 'base64').toString('utf8'));
					}
				}
			]
		});

		const sample = { custom: true, data: [1, 2, 3] };
		const compressed = await engine.compress(sample);
		const decompressed = await engine.decompress(compressed);

		expect(decompressed).toEqual(sample);
	});
});

describe('url helpers', () => {
	const sample = { shared: true, items: [1, 2, 3], note: 'hello world' };

	it('round-trips through a query parameter on an engine', async () => {
		const engine = createClient.createWebShareEngine();
		const url = await engine.compressToUrl(sample, 'https://app.example.com/share');

		const parsed = new URL(url);
		expect(parsed.searchParams.get('data')).toBeTruthy();

		const decoded = await engine.decompressFromUrl(url);
		expect(decoded).toEqual(sample);
	});

	it('round-trips through a hash fragment with a custom param', async () => {
		const engine = createClient.createWebShareEngine();
		const url = await engine.compressToUrl(sample, 'https://app.example.com/share', {
			param: 's',
			location: 'hash'
		});

		expect(new URL(url).hash.startsWith('#s=')).toBe(true);

		const decoded = await engine.decompressFromUrl(url, { param: 's' });
		expect(decoded).toEqual(sample);
	});

	it('round-trips on a named codec client', async () => {
		const codec = createClient('lzstring');
		const url = await codec.compressToUrl(sample, 'https://app.example.com/');
		const decoded = await codec.decompressFromUrl(url);
		expect(decoded).toEqual(sample);
	});

	it('round-trips the lz codec through URL serialization', async () => {
		const engine = createClient.createEngine({ codecs: ['lz'] });
		const url = await engine.compressToUrl(sample, 'https://app.example.com/');
		const decoded = await engine.decompressFromUrl(url);
		expect(decoded).toEqual(sample);
	});

	it('preserves existing query parameters and hash params', async () => {
		const engine = createClient.createWebShareEngine();
		const url = await engine.compressToUrl(sample, 'https://app.example.com/?lang=en#tab=settings', {
			location: 'hash'
		});

		const parsed = new URL(url);
		expect(parsed.searchParams.get('lang')).toBe('en');
		const hashParams = new URLSearchParams(parsed.hash.slice(1));
		expect(hashParams.get('tab')).toBe('settings');
		expect(hashParams.get('data')).toBeTruthy();

		const decoded = await engine.decompressFromUrl(url);
		expect(decoded).toEqual(sample);
	});

	it('finds the token in the hash without a location hint', async () => {
		const engine = createClient.createWebShareEngine();
		const url = await engine.compressToUrl(sample, 'https://app.example.com/', { location: 'hash' });
		const decoded = await engine.decompressFromUrl(url);
		expect(decoded).toEqual(sample);
	});

	it('throws when the parameter is missing and supports try fallback', async () => {
		const engine = createClient.createWebShareEngine();
		await expect(engine.decompressFromUrl('https://app.example.com/')).rejects.toThrow(
			/No token found/
		);

		const fallback = { ok: false };
		expect(await engine.tryDecompressFromUrl('https://app.example.com/', fallback)).toEqual(fallback);
		expect(await engine.tryDecompressFromUrl('not a url', fallback)).toEqual(fallback);
		expect(
			await engine.tryDecompressFromUrl('https://app.example.com/?data=%7Bbad', fallback)
		).toEqual(fallback);
	});

	it('rejects invalid base URLs and option values', async () => {
		const engine = createClient.createWebShareEngine();
		await expect(engine.compressToUrl(sample, 'not a url')).rejects.toThrow(/absolute URL/);
		await expect(
			engine.compressToUrl(sample, 'https://app.example.com/', { param: '  ' })
		).rejects.toThrow(/non-empty string/);
		await expect(
			engine.compressToUrl(sample, 'https://app.example.com/', {
				location: 'path' as unknown as 'query'
			})
		).rejects.toThrow(/"query" or "hash"/);
	});

	it('exposes buildShareUrl and extractTokenFromUrl as standalone helpers', () => {
		const url = createClient.buildShareUrl('https://app.example.com/', '1.raw.eyJvayI6dHJ1ZX0');
		expect(createClient.extractTokenFromUrl(url)).toBe('1.raw.eyJvayI6dHJ1ZX0');
		expect(createClient.extractTokenFromUrl('https://app.example.com/')).toBeNull();
	});
});

describe('key map transform', () => {
	const keys = {
		builderName: 'bn',
		builderFields: 'bf',
		fieldLabel: 'fl'
	};

	it('shortens known keys recursively and restores them on decode', async () => {
		const engine = createClient.createWebShareEngine({
			transforms: [createClient.createKeyMapTransform({ keys })]
		});

		const sample = {
			builderName: 'MoCA Blind',
			builderFields: [
				{ fieldLabel: 'Name', value: 'a' },
				{ fieldLabel: 'Score', nested: { builderName: 'inner' } }
			],
			untouched: true
		};

		const token = await engine.compress(sample);
		const decoded = await engine.decompress(token);
		expect(decoded).toEqual(sample);
	});

	it('produces shorter raw codec tokens than the untransformed payload', async () => {
		const plain = createClient.createEngine({ codecs: ['raw'] });
		const mapped = createClient.createEngine({
			codecs: ['raw'],
			transforms: [createClient.createKeyMapTransform({ keys })]
		});

		const sample = {
			builderFields: Array.from({ length: 10 }, (_, i) => ({ fieldLabel: `Field ${i}` }))
		};

		const plainToken = await plain.compress(sample);
		const mappedToken = await mapped.compress(sample);
		expect(mappedToken.length).toBeLessThan(plainToken.length);
	});

	it('works standalone in both directions', async () => {
		const transform = createClient.createKeyMapTransform({ keys });
		const encoded = await transform.encode!({ builderName: 'x', list: [{ fieldLabel: 'y' }] });
		expect(encoded).toEqual({ bn: 'x', list: [{ fl: 'y' }] });

		const decoded = await transform.decode!(encoded);
		expect(decoded).toEqual({ builderName: 'x', list: [{ fieldLabel: 'y' }] });
	});

	it('throws when renaming would collide with an existing key', async () => {
		const transform = createClient.createKeyMapTransform({ keys });
		await expect(async () =>
			transform.encode!({ builderName: 'x', bn: 'y' })
		).rejects.toThrow(/duplicate key "bn"/);
	});

	it('rejects invalid mappings', () => {
		expect(() =>
			createClient.createKeyMapTransform({ keys: { a: 'a' } })
		).toThrow(/maps to itself/);
		expect(() =>
			createClient.createKeyMapTransform({ keys: { a: 'c', b: 'c' } })
		).toThrow(/Duplicate key map transform short key/);
		expect(() =>
			createClient.createKeyMapTransform({ keys: { a: 'b', b: 'c' } })
		).toThrow(/must not chain/);
		expect(() =>
			createClient.createKeyMapTransform({ keys: { a: '' } })
		).toThrow(/non-empty string/);
		expect(() =>
			createClient.createKeyMapTransform({ keys: [] as unknown as Record<string, string> })
		).toThrow(/must be an object/);
	});
});

describe('createDefaultsTransform', () => {
	it('strips root-level defaults on encode and restores them on decode', async () => {
		const transform = createClient.createDefaultsTransform({
			rules: [
				{
					defaults: {
						version: 1,
						paginationEnabled: false,
						pageCount: 1,
						branchingRules: {},
						fieldLinkRules: []
					}
				}
			]
		});

		const full = {
			version: 1,
			builderName: 'Form',
			paginationEnabled: false,
			pageCount: 1,
			branchingRules: {},
			fieldLinkRules: [],
			keep: 'me'
		};

		const encoded = (await transform.encode!(full)) as Record<string, unknown>;
		expect(encoded).toEqual({ builderName: 'Form', keep: 'me' });

		const decoded = await transform.decode!(encoded);
		expect(decoded).toEqual(full);
	});

	it('keeps non-default values untouched', async () => {
		const transform = createClient.createDefaultsTransform({
			rules: [{ defaults: { pageCount: 1, paginationEnabled: false } }]
		});
		const encoded = (await transform.encode!({ pageCount: 3, paginationEnabled: true })) as Record<
			string,
			unknown
		>;
		expect(encoded).toEqual({ pageCount: 3, paginationEnabled: true });
	});

	it('applies node rules to every matching record via a match predicate', async () => {
		const transform = createClient.createDefaultsTransform({
			rules: [
				{
					match: (node) => typeof node.type === 'string' && typeof node.id === 'string',
					defaults: { required: false, hidden: false }
				}
			]
		});

		const sample = {
			builderFields: [
				{ id: 'a', type: 'text', required: false, hidden: false, label: 'A' },
				{ id: 'b', type: 'text', required: true, hidden: false, label: 'B' }
			],
			// not a field node — must be left alone even though it has a required key
			meta: { required: false }
		};

		const encoded = (await transform.encode!(sample)) as typeof sample;
		expect(encoded.builderFields[0]).toEqual({ id: 'a', type: 'text', label: 'A' });
		expect(encoded.builderFields[1]).toEqual({ id: 'b', type: 'text', required: true, label: 'B' });
		expect(encoded.meta).toEqual({ required: false });

		const decoded = await transform.decode!(encoded);
		expect(decoded).toEqual(sample);
	});

	it('supports function-valued defaults resolved from the node', async () => {
		const transform = createClient.createDefaultsTransform({
			rules: [
				{
					match: (node) => node.kind === 'opt',
					defaults: { value: (node: Record<string, unknown>) => node.label }
				}
			]
		});

		const encoded = (await transform.encode!({ kind: 'opt', label: 'Yes', value: 'Yes' })) as Record<
			string,
			unknown
		>;
		expect(encoded).toEqual({ kind: 'opt', label: 'Yes' });
		const decoded = await transform.decode!(encoded);
		expect(decoded).toEqual({ kind: 'opt', label: 'Yes', value: 'Yes' });
	});

	it('round-trips through a web-share engine and shrinks the token', async () => {
		const transform = createClient.createDefaultsTransform({
			rules: [{ defaults: { paginationEnabled: false, pageCount: 1, branchingRules: {} } }]
		});
		const plain = createClient.createEngine({ codecs: ['raw'] });
		const compact = createClient.createEngine({ codecs: ['raw'], transforms: [transform] });

		const sample = { builderName: 'Form', paginationEnabled: false, pageCount: 1, branchingRules: {} };
		const plainToken = await plain.compress(sample);
		const compactToken = await compact.compress(sample);
		expect(compactToken.length).toBeLessThan(plainToken.length);
		expect(await compact.decompress(compactToken)).toEqual(sample);
	});

	it('omits the decode handler when restore is false (lossy)', () => {
		const transform = createClient.createDefaultsTransform({
			restore: false,
			rules: [{ defaults: { a: 1 } }]
		});
		expect(typeof transform.encode).toBe('function');
		expect(transform.decode).toBeUndefined();
	});

	it('strips and restores defaults inside an `into` sub-object, creating it on decode', async () => {
		const transform = createClient.createDefaultsTransform({
			rules: [
				{
					match: (node) => node.type === 'textarea',
					into: 'textareaConfig',
					defaults: { rows: 4, multiline: true }
				}
			]
		});

		// All-default config is stripped to nothing on encode...
		const encoded = (await transform.encode!({
			type: 'textarea',
			textareaConfig: { rows: 4, multiline: true }
		})) as Record<string, unknown>;
		expect(encoded).toEqual({ type: 'textarea', textareaConfig: {} });

		// ...and a missing config is recreated and filled on decode.
		const decoded = await transform.decode!({ type: 'textarea' });
		expect(decoded).toEqual({ type: 'textarea', textareaConfig: { rows: 4, multiline: true } });

		// Non-default values survive.
		const kept = (await transform.encode!({
			type: 'textarea',
			textareaConfig: { rows: 8, multiline: true }
		})) as Record<string, unknown>;
		expect(kept).toEqual({ type: 'textarea', textareaConfig: { rows: 8 } });
	});

	it('drops a whole sub-object via dropWhen and restores it in full on decode', async () => {
		const transform = createClient.createDefaultsTransform({
			rules: [
				{
					match: (node) => node.type === 'section',
					into: 'sectionConfig.authorshipPolicy',
					dropWhen: (policy) => policy.enabled === false,
					defaults: { enabled: false, granularity: 'field', lockOn: 'save' }
				}
			]
		});

		// Disabled policy → the entire authorshipPolicy object is dropped.
		const encoded = (await transform.encode!({
			type: 'section',
			sectionConfig: { authorshipPolicy: { enabled: false, granularity: 'field', lockOn: 'save' } }
		})) as { sectionConfig: Record<string, unknown> };
		expect(encoded.sectionConfig.authorshipPolicy).toBeUndefined();

		// Decode restores the full default object.
		const decoded = (await transform.decode!(encoded)) as { sectionConfig: { authorshipPolicy: unknown } };
		expect(decoded.sectionConfig.authorshipPolicy).toEqual({
			enabled: false,
			granularity: 'field',
			lockOn: 'save'
		});

		// Enabled policy is kept, with its own defaults stripped.
		const enabled = (await transform.encode!({
			type: 'section',
			sectionConfig: { authorshipPolicy: { enabled: true, granularity: 'field', lockOn: 'save' } }
		})) as { sectionConfig: { authorshipPolicy: Record<string, unknown> } };
		expect(enabled.sectionConfig.authorshipPolicy).toEqual({ enabled: true });
	});

	it('prunes an emptied `into` sub-object when pruneEmptyInto is set', async () => {
		const transform = createClient.createDefaultsTransform({
			rules: [
				{
					match: (node) => node.type === 'section',
					into: 'sectionConfig',
					pruneEmptyInto: true,
					defaults: { gridColumns: 2 }
				}
			]
		});

		const encoded = (await transform.encode!({
			type: 'section',
			sectionConfig: { gridColumns: 2 }
		})) as Record<string, unknown>;
		expect(encoded).toEqual({ type: 'section' });
	});

	it('throws when rules are missing or malformed', () => {
		expect(() =>
			createClient.createDefaultsTransform({} as never)
		).toThrow(/rules array/);
		expect(() =>
			createClient.createDefaultsTransform({ rules: [{} as never] })
		).toThrow(/defaults object/);
		expect(() =>
			createClient.createDefaultsTransform({ rules: [{ dropWhen: () => true, defaults: { a: 1 } } as never] })
		).toThrow(/dropWhen requires an into path/);
	});
});

describe('createResolverReferenceTransform', () => {
	const library: Record<string, Record<string, unknown>> = {
		map_1: { image: 'data:svg', hotspots: [{ x: 1 }, { x: 2 }] }
	};

	function makeTransform() {
		return createClient.createResolverReferenceTransform({
			id: 'hotspot-ref',
			match: (node) => node.kind === 'hotspot' && typeof node.image === 'string',
			toRef: (node) => ({ kind: 'hotspot', mapRef: node.mapId }),
			fromRef: (node) => {
				if (node.kind !== 'hotspot' || typeof node.mapRef !== 'string') return node;
				return { kind: 'hotspot', mapId: node.mapRef, ...library[node.mapRef] };
			}
		});
	}

	it('compacts an embedded node to a reference and rehydrates it', async () => {
		const transform = makeTransform();
		const embedded = {
			fields: [
				{ kind: 'hotspot', mapId: 'map_1', image: 'data:svg', hotspots: [{ x: 1 }, { x: 2 }] },
				{ kind: 'text', label: 'Untouched' }
			]
		};

		const encoded = (await transform.encode!(embedded)) as { fields: Array<Record<string, unknown>> };
		expect(encoded.fields[0]).toEqual({ kind: 'hotspot', mapRef: 'map_1' });
		expect(encoded.fields[1]).toEqual({ kind: 'text', label: 'Untouched' });

		const decoded = await transform.decode!(encoded);
		expect(decoded).toEqual(embedded);
	});

	it('supports async resolvers', async () => {
		const transform = createClient.createResolverReferenceTransform({
			match: (node) => node.kind === 'hotspot' && typeof node.image === 'string',
			toRef: (node) => ({ kind: 'hotspot', mapRef: node.mapId }),
			fromRef: async (node) => {
				if (node.kind !== 'hotspot' || typeof node.mapRef !== 'string') return node;
				await Promise.resolve();
				return { kind: 'hotspot', mapId: node.mapRef, ...library[node.mapRef as string] };
			}
		});

		const token = 'map_1';
		const decoded = await transform.decode!({ kind: 'hotspot', mapRef: token });
		expect(decoded).toEqual({ kind: 'hotspot', mapId: 'map_1', image: 'data:svg', hotspots: [{ x: 1 }, { x: 2 }] });
	});

	it('round-trips through a web-share engine', async () => {
		const engine = createClient.createWebShareEngine({ transforms: [makeTransform()] });
		const sample = {
			fields: [{ kind: 'hotspot', mapId: 'map_1', image: 'data:svg', hotspots: [{ x: 1 }, { x: 2 }] }]
		};
		const token = await engine.compress(sample);
		expect(await engine.decompress(token)).toEqual(sample);
	});

	it('throws when required handlers are missing', () => {
		expect(() =>
			createClient.createResolverReferenceTransform({ match: () => true } as never)
		).toThrow(/match and toRef/);
	});
});

describe('packed binary codecs (pbr, pdf)', () => {
	const sample = {
		builderName: 'MoCA Blind',
		rows: Array.from({ length: 8 }, (_, i) => ({ id: i, score: i * 1.5, label: `Row ${i}` }))
	};

	it('round-trips through the named codec clients', async () => {
		for (const alg of ['pbr', 'pdf'] as const) {
			const codec = createClient(alg);
			const token = await codec.compress(sample);
			expect(validate(token)).toBe(true);
			expect(await codec.decompress(token)).toEqual(sample);
		}
	});

	it('round-trips through an engine with codec auto-detection', async () => {
		const engine = createClient.createEngine({ codecs: ['pbr', 'pdf', 'br'] });
		const token = await engine.compress(sample);
		expect(await engine.decompress(token)).toEqual(sample);
	});

	it('is competitive with the text-based brotli codec', async () => {
		const br = createClient('br');
		const pbr = createClient('pbr');
		const brToken = await br.compress(sample);
		const pbrToken = await pbr.compress(sample);
		// Not asserting strict improvement (payload-dependent), but it should be close.
		expect(pbrToken.length).toBeLessThanOrEqual(brToken.length * 1.1);
	});
});

describe('token checksum', () => {
	const sample = { ok: true, items: [1, 2, 3], note: 'checksummed' };

	it('appends a verifiable checksum segment and round-trips', async () => {
		const engine = createClient.createWebShareEngine({ checksum: true });
		expect(engine.checksum).toBe(true);

		const token = await engine.compress(sample);
		expect(token.split('.').length).toBe(4);
		expect(token).toMatch(/\.[0-9a-z]{7}$/);
		expect(await engine.decompress(token)).toEqual(sample);
	});

	it('rejects truncated and tampered tokens', async () => {
		const engine = createClient.createWebShareEngine({ checksum: true });
		const token = await engine.compress(sample);

		await expect(engine.decompress(token.slice(0, -10))).rejects.toThrow(/checksum/);

		const tampered = `${token.slice(0, 8)}${token[8] === 'A' ? 'B' : 'A'}${token.slice(9)}`;
		await expect(engine.decompress(tampered)).rejects.toThrow(/checksum mismatch/);

		const noChecksum = token.slice(0, token.lastIndexOf('.'));
		await expect(engine.decompress(noChecksum)).rejects.toThrow(/missing a checksum/);
	});

	it('survives URL round-trips and tryDecompress fallback', async () => {
		const engine = createClient.createWebShareEngine({ checksum: true });
		const url = await engine.compressToUrl(sample, 'https://app.example.com/');
		expect(await engine.decompressFromUrl(url)).toEqual(sample);

		const fallback = { ok: false };
		expect(await engine.tryDecompress('1.raw.bogus.zzzzzzz', fallback)).toEqual(fallback);
	});

	it('does not affect engines without the option and rejects bad config', async () => {
		const engine = createClient.createWebShareEngine();
		expect(engine.checksum).toBe(false);
		const token = await engine.compress(sample);
		expect(token.split('.').length).toBe(3);

		expect(() =>
			createClient.createEngine({ codecs: ['raw'], checksum: true, alwaysPrefix: false })
		).toThrow(/checksum requires prefixed tokens/);
	});

	it('defaults a single-codec checksum engine to prefixed tokens', async () => {
		const engine = createClient.createEngine({ codecs: ['raw'], checksum: true });
		const token = await engine.compress(sample);
		expect(token.startsWith('1.raw.')).toBe(true);
		expect(await engine.decompress(token)).toEqual(sample);
	});
});

describe('maxUrlLength guard', () => {
	const sample = { data: 'x'.repeat(200) };

	it('throws when the built URL exceeds maxUrlLength', async () => {
		const engine = createClient.createWebShareEngine();
		await expect(
			engine.compressToUrl(sample, 'https://app.example.com/', { maxUrlLength: 50 })
		).rejects.toThrow(/exceeds maxUrlLength/);
	});

	it('passes when the URL fits and rejects invalid limits', async () => {
		const engine = createClient.createWebShareEngine();
		const url = await engine.compressToUrl(sample, 'https://app.example.com/', {
			maxUrlLength: 10000
		});
		expect(url.length).toBeLessThanOrEqual(10000);

		await expect(
			engine.compressToUrl(sample, 'https://app.example.com/', { maxUrlLength: -1 })
		).rejects.toThrow(/positive finite number/);
	});
});

describe('number precision transform', () => {
	it('rounds floats recursively while leaving other values alone', async () => {
		const transform = createClient.createNumberPrecisionTransform({ decimals: 2 });
		const encoded = await transform.encode!({
			pi: 3.14159265,
			coords: [12.000001, -45.6789],
			count: 7,
			label: 'x',
			nested: { ratio: 0.333333 },
			weird: [Infinity, NaN]
		});

		expect(encoded).toEqual({
			pi: 3.14,
			coords: [12, -45.68],
			count: 7,
			label: 'x',
			nested: { ratio: 0.33 },
			weird: [Infinity, NaN]
		});
	});

	it('shrinks tokens through an engine', async () => {
		const noisy = {
			points: Array.from({ length: 20 }, (_, i) => ({
				x: i + 0.123456789012345,
				y: i * 1.987654321098765
			}))
		};

		const plain = createClient.createEngine({ codecs: ['raw'] });
		const trimmed = createClient.createEngine({
			codecs: ['raw'],
			transforms: [createClient.createNumberPrecisionTransform({ decimals: 3 })]
		});

		const plainToken = await plain.compress(noisy);
		const trimmedToken = await trimmed.compress(noisy);
		expect(trimmedToken.length).toBeLessThan(plainToken.length);

		const decoded = await trimmed.decompress(trimmedToken) as typeof noisy;
		expect(decoded.points[1].x).toBe(1.123);
	});

	it('rejects invalid decimals', () => {
		expect(() => createClient.createNumberPrecisionTransform({ decimals: -1 })).toThrow(
			/between 0 and 15/
		);
		expect(() => createClient.createNumberPrecisionTransform({ decimals: 1.5 })).toThrow(
			/between 0 and 15/
		);
		expect(() =>
			createClient.createNumberPrecisionTransform({ decimals: 16 })
		).toThrow(/between 0 and 15/);
	});
});
