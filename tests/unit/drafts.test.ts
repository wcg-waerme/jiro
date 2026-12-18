import { expect, test } from 'bun:test';
import { draftsFor, forgetDrafts } from '#lib/modules/issue/model/drafts.model.ts';
import { kept } from '#lib/shared/helpers/ui.ts';

test('unsent comments are isolated by Jira site, user and issue, including across tabs and sign-out', () => {
	const account = 'https://one.invalid';
	const first = draftsFor(account, 'member')!;
	const second = draftsFor(account, 'member')!;
	const otherUser = draftsFor(account, 'member-2')!;
	const otherSite = draftsFor('https://two.invalid', 'member')!;
	const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'first' }] }] };
	first.setKey('APP-1', doc);
	second.setKey('APP-2', 'second');
	otherUser.setKey('APP-1', 'another member');
	otherSite.setKey('APP-1', 'another site');
	expect(draftsFor(account, 'member')!.get()).toEqual({ 'APP-1': doc, 'APP-2': 'second' });
	second.setKey('APP-2', undefined);
	expect(draftsFor(account, 'member')!.get()).toEqual({ 'APP-1': doc });
	forgetDrafts(account, 'member');
	expect(draftsFor(account, 'member')!.get()).toEqual({});
	expect(draftsFor(account, 'member-2')!.get()).toEqual({ 'APP-1': 'another member' });
	expect(draftsFor('https://two.invalid', 'member')!.get()).toEqual({ 'APP-1': 'another site' });
});

test('missing identities and legacy unscoped drafts are never assumed to be the current user', () => {
	const legacy = kept<Record<string, string>>('drafts', {});
	legacy.set({ 'DEMO-1': 'old draft' });
	expect(draftsFor('', 'member')).toBeNull();
	expect(draftsFor('https://demo.invalid')).toBeNull();
	expect(draftsFor('https://demo.invalid', 'member')!.get()).toEqual({});
	forgetDrafts('https://demo.invalid', 'member');
	expect(kept('drafts', {}).get()).toEqual({ 'DEMO-1': 'old draft' });
	legacy.set({});
});
