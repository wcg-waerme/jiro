// bun test: Jira Cloud's ADF through Tiptap and back
import { expect, test } from 'bun:test';
import { getSchema } from '@tiptap/core';
import { portableCard, smartCard } from '#lib/shared/jira/smart-link.ts';
import { plainDocument, captionDoc, mediaNode, toAdf, toPm, withCaption, type Adf, type File } from '#lib/shared/jira/adf.ts';
import { captionExtensions, extensions } from '#lib/shared/components/editor/schema.ts';
import { clipboardAdf } from '#lib/shared/components/editor/clipboard.ts';

const doc = (...content: Adf[]): Adf => ({ type: 'doc', version: 1, content });
const p = (...content: Adf[]): Adf => ({ type: 'paragraph', content });
const t = (text: string, ...marks: string[]): Adf => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });

// through Tiptap's own schema, as the editor holds it: an attribute the schema doesn't declare would be dropped here
const schema = getSchema(extensions());
const roundTrip = (adf: Adf, files: File[] = []) => toAdf(schema.nodeFromJSON(toPm(adf, files)).toJSON());

test('editing one caption keeps media, unknown siblings, marks, and inline atoms', () => {
	const media = { type: 'media', attrs: { id: 'm', collection: 'original', alt: 'shot.png' } };
	const future = { type: 'customNode', attrs: { opaque: true } };
	const caption = { type: 'caption', attrs: { localId: 'original' }, content: [
		t('Before', 'strong'), { type: 'inlineExtension', attrs: { extensionKey: 'opaque' } },
		{ type: 'text', text: ' link', marks: [{ type: 'link', attrs: { href: 'https://example.org/', title: 'Docs' } }] },
		{ type: 'text', text: ' colour', marks: [{ type: 'textColor', attrs: { color: '#004477' } }] }
	] };
	const source = { type: 'mediaSingle', content: [media, caption, future] };
	const captions = getSchema(captionExtensions());
	const value = captions.nodeFromJSON(captionDoc(source));
	value.check();
	expect(() => captions.nodeFromJSON(toPm(doc(p(t('one')), p(t('two'))))).check()).toThrow();
	const edited = value.toJSON();
	edited.content[0].content[0].text = 'After';
	expect(withCaption(source, edited).content).toEqual([
		media, { ...caption, content: [t('After', 'strong'), ...caption.content.slice(1)] }, future
	]);
	expect(withCaption(source, toPm(null)).content).toEqual([media, future]);
	expect(source.content[1]).toEqual(caption);
});

test('ADF paste keeps merged cells aligned and falls back on invalid spans', () => {
	const cell = (text: string, attrs?: Adf['attrs'], type = 'tableCell'): Adf =>
		({ type, ...(attrs && { attrs }), content: [p(t(text))] });
	const row = (...content: Adf[]) => ({ type: 'tableRow', content });
	const table = (colspan: number) => doc({ type: 'table', content: [
		row(cell('Heading', { colspan }, 'tableHeader')),
		row(cell('Section', { rowspan: 2 }), cell('First')),
		row(cell('Second'))
	] });
	const parsed = schema.nodeFromJSON(clipboardAdf(JSON.stringify(table(2))));
	parsed.check();
	expect(toAdf(parsed.toJSON())).toEqual(table(2));
	for (const bad of [0, -1, 1.5, 100000]) expect(clipboardAdf(JSON.stringify(table(bad)))).toBeUndefined();
});

test('ADF clipboard data retains portable text and lists, discards untrusted metadata and rejects foreign media', () => {
	const link = { type: 'text', text: 'Docs', marks: [{ type: 'link', attrs: { href: 'https://example.org/docs' } }] };
	const list = { type: 'orderedList', attrs: { order: 4 }, content: [{ type: 'listItem', content: [p(t('test', 'strong'), link)] }] };
	const data = doc(list, p({ type: 'text', text: 'unsafe', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }));
	const value = schema.nodeFromJSON(clipboardAdf(JSON.stringify(data)));
	value.check();
	expect(toAdf(value.toJSON())).toEqual(doc(list, p(t('unsafe'))));
	for (const source of [
		'{', JSON.stringify(doc({ type: 'mediaSingle' })), JSON.stringify(doc(p({ type: 'inlineCard', attrs: { url: 'javascript:bad' } }))),
		JSON.stringify(doc(p({ type: 'mention', attrs: { id: 'x', text: ['script'] } })))
	]) expect(clipboardAdf(source)).toBeUndefined();
});

test('what Tiptap has a node for goes there and back unchanged', () => {
	const adf = doc(
		{ type: 'heading', attrs: { level: 2 }, content: [t('Goal')] },
		p(t('plain '), t('bold', 'strong'), t(' and '), { type: 'text', text: 'a link', marks: [{ type: 'link', attrs: { href: 'https://x.dev' } }] }),
		{ type: 'bulletList', content: [{ type: 'listItem', content: [p(t('one'))] }] },
		{ type: 'orderedList', attrs: { order: 3 }, content: [{ type: 'listItem', content: [p(t('three'))] }] },
		{ type: 'codeBlock', attrs: { language: 'ts' }, content: [t('let a = 1')] },
		{ type: 'blockquote', content: [p(t('quoted', 'em'))] },
		{ type: 'rule' },
		p(t('line'), { type: 'hardBreak' }, t('next'), { type: 'mention', attrs: { id: 'acc-1', text: '@Ann Lee' } }),
		{
			type: 'table',
			attrs: { isNumberColumnEnabled: false, layout: 'default' },
			content: [
				{ type: 'tableRow', content: [{ type: 'tableHeader', content: [p(t('Name'))] }, { type: 'tableHeader', attrs: { colwidth: [120] }, content: [p(t('Role'))] }] },
				{ type: 'tableRow', content: [{ type: 'tableCell', attrs: { background: '#deebff', colspan: 2 }, content: [p(t('Ann'))] }] }
			]
		}
	);
	expect(roundTrip(adf)).toEqual(adf);
});

test('what Tiptap has no node for comes back exactly as it came', () => {
	const adf = doc(
		{ type: 'mediaSingle', attrs: { layout: 'center' }, content: [{ type: 'media', attrs: { type: 'file', id: 'u-1', alt: 'shot.png', collection: '' } }] },
		{ type: 'panel', attrs: { panelType: 'info' }, content: [p(t('Heads up'))] },
		p(t('ok '), { type: 'emoji', attrs: { shortName: ':+1:', text: '👍' } }, { type: 'text', text: 'red', marks: [{ type: 'strong' }, { type: 'textColor', attrs: { color: '#ff0000' } }] }),
		{ type: 'paragraph', marks: [{ type: 'alignment', attrs: { align: 'center' } }], content: [t('centred')] },
		{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'codeBlock', content: [t('x')] }] }] }
	);
	expect(roundTrip(adf, [{ id: '7', name: 'shot.png', mime: 'image/png' }])).toEqual(adf);
});

test('a media shows its attachment by file name', () => {
	const pm = toPm(doc({ type: 'mediaSingle', content: [{ type: 'media', attrs: { alt: 'a.mov' } }] }), [{ id: '9', name: 'a.mov', mime: 'video/quicktime' }]);
	expect(pm.content![0].attrs!.view.files[0].id).toBe('9');
});

test('unsafe links are never links; code keeps only a link; empty is null', () => {
	const pm = toPm(doc(p({ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] })));
	// kept for Jira as an unknown mark, never rendered as a link
	expect(pm.content![0].content![0].marks).toEqual([{ type: 'adfMarks', attrs: { marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] } }]);
	expect(toAdf({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'c', marks: [{ type: 'bold' }, { type: 'code' }] }] }] })).toEqual(doc(p(t('c', 'code'))));
	expect(toAdf({ type: 'doc', content: [{ type: 'paragraph' }] })).toBeNull();
	expect(toPm(null)).toEqual({ type: 'doc', content: [{ type: 'paragraph' }] });
});

test('mediaNode: an attached file goes to Jira as a media node by its media id, and shows from the file', () => {
	const png = { id: '7', name: 'a.png', mime: 'image/png' };
	const doc = { type: 'doc', content: [mediaNode(png, 'uuid-1'), mediaNode({ id: '8', name: 'log.txt', mime: 'text/plain' }, 'uuid-2')] };
	expect(doc.content[0].attrs?.view).toEqual({ files: [png] });
	expect(toAdf(doc)?.content).toEqual([
		{ type: 'mediaSingle', attrs: { layout: 'center' }, content: [{ type: 'media', attrs: { type: 'file', id: 'uuid-1', collection: '', alt: 'a.png' } }] },
		{ type: 'mediaGroup', content: [{ type: 'media', attrs: { type: 'file', id: 'uuid-2', collection: '', alt: 'log.txt' } }] }
	]);
});

test('media show the file whose media id they name, else the file of their name', () => {
	const media = (id: string, alt?: string): Adf => ({ type: 'mediaSingle', content: [{ type: 'media', attrs: { type: 'file', id, collection: '', ...(alt && { alt }) } }] });
	const shot = { id: '7', name: 'shot.png', mime: 'image/png', mediaId: 'uuid-7' };
	const named = { id: '8', name: 'named.png', mime: 'image/png' };
	const views = toPm(doc(media('uuid-7'), media('uuid-x', 'named.png'), media('uuid-gone')), [shot, named]).content!.map((n) => n.attrs?.view);
	expect(views).toEqual([{ files: [shot] }, { files: [named] }, { text: 'attachment', kind: 'missing' }]);
});

test('media UUIDs ignore case, ambiguous filenames fall back to Jira without editing the original ADF', () => {
	const id = '3134fbe3-efd7-4c8f-9604-6bd9bf4d62a6';
	const file = { id: '7', name: 'shot.png', mime: 'image/png', mediaId: id };
	const single = (value: string) => ({ type: 'mediaSingle', content: [{ type: 'media', attrs: { id: value, type: 'file', alt: file.name } }] });
	const source = doc(single(id.toUpperCase()), single('unresolved'));
	const href = 'https://demo.atlassian.net/browse/A-1';
	const pm = toPm(source, [file, { ...file, id: '8', mediaId: undefined }], href);
	expect(pm.content![0].attrs?.view.files).toEqual([file]);
	expect(pm.content![1].attrs?.view).toEqual({ kind: 'missing', text: 'Open shot.png in Jira', href });
	expect(toAdf(pm)).toEqual(source);
});

test('Jira’s task lists are Tiptap’s and back, their ids and states kept; a nested one rides inside its item', () => {
	const adf: Adf = doc({
		type: 'taskList',
		attrs: { localId: 'l1' },
		content: [
			{ type: 'taskItem', attrs: { localId: 'a', state: 'DONE' }, content: [t('ship it')] },
			{ type: 'taskList', attrs: { localId: 'l2' }, content: [{ type: 'taskItem', attrs: { localId: 'b', state: 'TODO' }, content: [t('tests')] }] },
			{ type: 'taskItem', attrs: { localId: 'c', state: 'TODO' } }
		]
	});
	const pm = toPm(adf);
	expect(pm.content![0].type).toBe('taskList');
	expect(pm.content![0].content![0].attrs!.checked).toBe(true);
	expect(pm.content![0].content![0].content![1].type).toBe('taskList');
	schema.nodeFromJSON(pm).check();
	// through the editor's schema: its checked state and ids survive
	expect(roundTrip(adf)).toEqual(adf);
});

test('Jira’s panels and expands hold their blocks, edited as any; their type, title and extras come back', () => {
	const adf: Adf = doc(
		{ type: 'panel', attrs: { panelType: 'warning' }, content: [p(t('careful', 'strong')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('one'))] }] }] },
		{ type: 'panel', attrs: { panelType: 'custom', panelColor: '#abcdef', panelIcon: ':star:' }, content: [p(t('custom'))] },
		{ type: 'expand', attrs: { title: 'Logs' }, content: [{ type: 'codeBlock', content: [t('x = 1')] }] }
	);
	const pm = toPm(adf);
	expect(pm.content!.map((n) => n.type)).toEqual(['panel', 'panel', 'expand']);
	schema.nodeFromJSON(pm).check();
	expect(roundTrip(adf)).toEqual(adf);
	// an expand in a table cell stays a nested one
	const cell: Adf = doc({ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'nestedExpand', attrs: { title: 'More' }, content: [p(t('in'))] }] }] }] });
	expect(roundTrip(cell)).toEqual(cell);
});

test('pasting a Jira task keeps the original id and gives its copy its own', () => {
	const task = { type: 'taskItem', attrs: { localId: 'original', state: 'TODO' }, content: [t('Test')] };
	const list = { type: 'taskList', attrs: { localId: 'list' }, content: [task, task] };
	const [a, b] = roundTrip(doc(list))!.content![0].content!;
	expect(a).toEqual(task);
	expect(b.attrs?.localId).toBeTruthy();
	expect(b.attrs?.localId).not.toBe('original');
});

test('editing adjacent text keeps Jira metadata, inline media, smart links and unknown extensions', () => {
	const source = doc(
		{ type: 'paragraph', attrs: { localId: 'p' }, content: [
			t('Before'),
			{ type: 'mention', attrs: { id: 'm', text: '@Sam', accessLevel: 'CONTAINER', userType: 'DEFAULT' } },
			{ type: 'text', text: 'Read more', marks: [{ type: 'link', attrs: { href: 'https://example.org/', title: 'Docs' } }] },
			{ type: 'inlineCard', attrs: { url: 'https://example.org/issue' } },
			{ type: 'mediaInline', attrs: { type: 'file', id: 'img', collection: '' } },
			{ type: 'status', attrs: { text: 'Waiting', color: 'green', localId: 'status' } },
			{ type: 'date', attrs: { timestamp: '1633046400000' } },
			{ type: 'inlineExtension', attrs: { extensionType: 'acme', extensionKey: 'work' } }
		] },
		{ type: 'codeBlock', attrs: { language: 'python', localId: 'code' }, content: [t('print(1)')] },
		{ type: 'extension', attrs: { extensionType: 'acme', extensionKey: 'work' } }
	);
	const pm = toPm(source, [{ id: '1', name: 'file.png', mime: 'image/png', mediaId: 'img' }]);
	expect(pm.content![0].content![4].attrs?.view.files[0].name).toBe('file.png');
	pm.content![0].content![0].text = 'After';
	const changed = structuredClone(source);
	changed.content![0].content![0].text = 'After';
	const value = schema.nodeFromJSON(pm);
	value.check();
	expect(toAdf(value.toJSON())).toEqual(changed);
});

test('media display keeps captions and sizing, and never guesses between two files of the same name', () => {
	const file = { id: '42', name: 'pasted.png', mime: 'image/png' };
	const a = { ...file, mediaId: 'm' };
	const b = { ...file, id: '43', mediaId: 'n' };
	const single = (id: string) => ({
		type: 'mediaSingle', attrs: { layout: 'center', width: 65, widthType: 'percentage' },
		content: [
			{ type: 'media', attrs: { type: 'file', id, collection: '', alt: file.name, width: 100, height: 100 } },
			{ type: 'caption', content: [t('A useful caption')] }
		]
	});
	const source = doc(single('n'), single('elsewhere'));
	const [first, second] = toPm(source, [a, b]).content!;
	expect(first.attrs?.view).toEqual({ files: [b], caption: 'A useful caption', width: 65 });
	expect(second.attrs?.view.kind).toBe('missing');
	const duplicateId = { ...a, name: 'first.png', mediaId: 'n' };
	expect(toPm(doc(single('n')), [duplicateId, b]).content![0].attrs?.view.files[0].id).toBe('43');
	expect(toPm(doc(single('unknown')), [file, { ...file, id: '44' }]).content![0].attrs?.view.kind).toBe('missing');
	expect(roundTrip(source, [a, b])).toEqual(source);
});

test('a partially resolved media group keeps the working preview and a route to the rest', () => {
	const file = { id: '7', name: 'shot.png', mime: 'image/png', mediaId: 'known' };
	const source = doc({ type: 'mediaGroup', content: ['known', 'missing'].map((id) => ({ type: 'media', attrs: { id, type: 'file' } })) });
	const href = 'https://jira.invalid/browse/DEMO-1';
	expect(toPm(source, [file], href).content![0].attrs?.view).toMatchObject({ files: [file], href });
	expect(roundTrip(source, [file])).toEqual(source);
});

test('plain drafts keep empty lines when switching editors', () => {
	const value = plainDocument('One\r\n\r\nTwo\n');
	expect(value.content?.map((row) => row.content)).toEqual([[t('One')], [], [t('Two')], []]);
});

test('Smart Links preserve provider data on edit and only carry safe, portable links across documents', () => {
	const url = 'https://docs.example.org/a?x=1#notes';
	const data = { data: { name: 'Design', summary: 'Plan', url: [{ href: url }] }, meta: { auth: 'private' } };
	const block = { type: 'blockCard', attrs: { data, localId: 'original' } };
	const list = { type: 'blockCard', attrs: { url, datasource: { id: 'list', parameters: { query: 'example' } } } };
	const embed = { type: 'embedCard', attrs: { url, layout: 'wide', width: 75, originalHeight: 900 } };
	expect(smartCard(block)).toMatchObject({ title: 'Design', summary: 'Plan', url, structured: true });
	expect(smartCard(list)?.list).toBe(true);
	expect(roundTrip(doc(block, list, embed))).toEqual(doc(block, list, embed));
	expect(toAdf(clipboardAdf(JSON.stringify(doc(block, embed)))!)).toEqual(doc(
		{ type: 'blockCard', attrs: { url } }, { type: 'embedCard', attrs: { url, layout: 'wide', width: 75 } }
	));
	expect(portableCard({ type: 'embedCard', attrs: { url, layout: 'unexpected', width: 120 } })?.attrs).toEqual({ url, layout: 'center' });
	for (const bad of ['javascript:alert(1)', 'https://user@site.test', 'https://a.test/\nb', 'https://a.test\\host', ['https://a.test', 'https://b.test']]) {
		const opaque = { type: 'inlineCard', attrs: { data: { name: 'Title', url: bad } } };
		expect(smartCard(opaque)?.url).toBeUndefined();
		expect(clipboardAdf(JSON.stringify(doc(p(opaque))))).toBeUndefined();
		expect(roundTrip(doc(p(opaque)))).toEqual(doc(p(opaque)));
	}
});
