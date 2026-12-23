import { expect, test } from 'bun:test';
import { hasWorkReference, resolveWork, UnresolvedPerson, workJson } from '#lib/shared/db/work-data.ts';
import { fieldIds } from '#lib/shared/db/db.ts';

const id = 'member';
const profile = { accountId: id, displayName: 'Former name', avatarUrls: { small: 'legacy' }, emailAddress: 'example@example.org' };
const mention = { type: 'mention', attrs: { id, label: profile.displayName, text: '@Former name', adf: { attrs: profile } } };
const text = { type: 'text', text: 'An authored note with @someone and names' };
const media = { type: 'media', attrs: { id, collection: 'files' } };
const body = { fields: { assignee: profile, description: { type: 'doc', content: [text, mention, media] } } };

test('only structured profiles are minimized, one fresh lookup replaces duplicate labels at delivery', async () => {
	const copy = JSON.parse(workJson(body));
	expect(copy.fields.assignee).toEqual({ accountId: id });
	expect(copy.fields.description.content).toEqual([text, { type: 'mention', attrs: { id } }, media]);
	expect(workJson(copy)).toBe(JSON.stringify(copy));
	const ids: string[] = [];
	const resolved = await resolveWork(copy, async accountId => {
		ids.push(accountId);
		return { accountId, active: true, displayName: 'Current name' };
	});
	expect(ids).toEqual([id]);
	expect(resolved.fields.description.content[1].attrs).toEqual({ id, text: '@Current name' });
	expect(copy.fields.description.content[1].attrs).toEqual({ id });
	expect(body.fields.assignee).toEqual(profile);
	expect(hasWorkReference({ content: [text, media] })).toBe(false);
	expect(hasWorkReference(copy, true)).toBe(true);
});

test('missing, closed, inaccessible and mismatched references are never flattened into text', async () => {
	for (const result of [undefined, profile, { ...profile, active: false }, { ...profile, active: true, accountId: 'other' }])
		await expect(resolveWork(body, async () => result)).rejects.toBeInstanceOf(UnresolvedPerson);
	await expect(resolveWork({ type: 'mention', attrs: {} }, async () => profile)).rejects.toBeInstanceOf(UnresolvedPerson);
	expect(await resolveWork(text, async () => { throw new Error('Unexpected request'); })).toBe(text);
});

test('only an exact tuple of numeric Jira custom fields or absent fields is reusable', () => {
	for (const bad of [[], [null, null], [id, null, null, null], [profile, null, null, null], ['customfield_member', null, null, null]])
		expect(fieldIds(bad)).toBe(false);
	expect(fieldIds(['customfield_10', null, 'customfield_42', null])).toBe(true);
});

test('editor media stores only attachment references, never the uploading profile', async () => {
	const { attachment } = await import('#lib/shared/jira/api.ts');
	const { toPm, mediaNode } = await import('#lib/shared/jira/adf.ts');
	const file = attachment({ id: 27, filename: 'report.png', mimeType: 'image/png', author: profile });
	expect(file.author?.name).toBe('Former name');
	const node = { type: 'media', attrs: { id: 'media-id', alt: file.name, type: 'file' } };
	const restored = toPm({ type: 'doc', content: [{ type: 'mediaSingle', content: [node] }] }, [file]);
	for (const editor of [restored, mediaNode(file, 'media-id')]) {
		const serialized = workJson(editor);
		expect(serialized).toContain('"files":[{"id":"27","name":"report.png","mime":"image/png"}]');
		expect(serialized).not.toContain('Former name');
		expect(serialized).not.toContain('author');
		expect(workJson(JSON.parse(serialized))).toEqual(serialized);
	}
});

test('mention metadata survives editor roundtrip and non-person mentions stay on hold', async () => {
	const { toPm, toAdf } = await import('#lib/shared/jira/adf.ts');
	for (const type of ['SPECIAL', 'APP', 'TEAM', 'DEFAULT']) {
		const attrs = { id, text: '@Former name', accessLevel: 'CONTAINER', userType: type };
		const pm = toPm({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs }] }] });
		const value = toAdf(JSON.parse(workJson(pm)));
		const lookup = async () => ({ ...profile, active: true });
		if (type !== 'DEFAULT') await expect(resolveWork(value, lookup)).rejects.toBeInstanceOf(UnresolvedPerson);
		else expect(JSON.stringify(await resolveWork(value, lookup))).toContain('"accessLevel":"CONTAINER"');
	}
});
