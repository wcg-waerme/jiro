import { expect, test } from 'bun:test';
import { policyLinks } from '#lib/shared/helpers/links.ts';

test('policy links pass through only explicitly configured public HTTPS documents', () => {
	const privacy = 'https://docs.example.invalid/privacy';
	const terms = 'https://docs.example.invalid/terms';
	expect(policyLinks()).toEqual({});
	expect(policyLinks(privacy, terms)).toEqual({ privacy, terms });
	expect(policyLinks(undefined, terms)).toEqual({ terms });
	expect(policyLinks(privacy)).toEqual({ privacy });
});

test('bad policy links never expose a credential or disable the other document', () => {
	const terms = 'https://docs.example.invalid/terms';
	for (const url of [
		'', 'https://', 'http://example.invalid/privacy', '//example.invalid', 'javascript:alert(1)',
		'https://user:pass@example.invalid', 'https://docs.example.invalid/?token=test',
		'https://docs.example.invalid/#access_token=test', 'https://docs.example.invalid/\r\n', 42
	]) {
		expect(policyLinks(url, terms)).toEqual({ terms });
		expect(policyLinks(url, url)).toEqual({});
	}
});
