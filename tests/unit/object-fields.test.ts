import { expect, test } from 'bun:test';
import { editor } from '#lib/shared/jira/fields.ts';
import { accepts, confirmedObjects, editableObjects, objectEdit, objectKey, type ObjectIssue } from '#lib/modules/issue/model/object-fields.ts';

const workspace = '10000000-0000-0000-0000-000000000001';
const other = '10000000-0000-0000-0000-000000000002';
const id = 'customfield_14001';
const key = 'DEMO-1';
const ref = (id: string, workspaceId = workspace) => ({ id, workspaceId });
const record = (objectId: string, workspaceId = workspace) => ({ id: workspaceId + ':' + objectId, workspaceId, objectId });
const meta = { name: 'Equipment', operations: ['set'], required: false, schema: { custom: 'com.atlassian.jira.plugins.cmdb:cmdb-object-cftype' } };
function raw(values: unknown, override = {}): ObjectIssue {
	return { key, id: '1001', fields: { [id]: values }, editmeta: { fields: { [id]: { ...meta, ...override } } } };
}
const field = (values: unknown, override = {}) => editableObjects(raw(values, override), [id])[0];

test('the generic editor cannot reinterpret a native object field as labels or plain text', () => {
	expect(editor({ ...meta.schema, type: 'array', items: 'string' })).toBeNull();
	expect(editor({ ...meta.schema, type: 'string' })).toBeNull();
	expect(editor({ type: 'array', items: 'string' })).toBe('labels');
});

test('only known editable fields may be populated, including empty fields', () => {
	for (const values of [null, []]) {
		const blank = field(values);
		expect(blank.links).toEqual([]);
		expect(objectEdit(blank, blank, [ref('1')], [])?.body).toEqual({ update: { [id]: [{ set: [record('1')] }] } });
	}
	expect(editableObjects(raw(null), ['customfield_1234'])).toEqual([]);
	expect(field([], { schema: { custom: 'foreign-object' } })).toBeUndefined();
	expect(field([], { operations: ['add'] })).toBeUndefined();
	expect(field([], { operations: 'set' })).toBeUndefined();
	expect(editableObjects({ ...raw([]), editmeta: {} }, [id])).toEqual([]);
	expect(editableObjects({ ...raw([]), id: undefined }, [id])).toEqual([]);
});

test('missing, inconsistent or partially readable values cannot be overwritten', () => {
	const good = record('1');
	for (const values of [
		undefined, '', good, [good, null], [good, {}], [good, good], [record('0')], [record('1', 'other')], [good, record('2', other)],
		[good, { ...record('2'), id: workspace + ':3' }], [{ id: workspace + ':1' }]
	]) expect(field(values)).toBeUndefined();
});

test('one multi-object set preserves every prior link unless explicitly removed', () => {
	const original = field([record('1'), record('2')]);
	const more = objectEdit(original, original, [ref('3')], []);
	expect(more?.body).toEqual({ update: { [id]: [{ set: [record('1'), record('2'), record('3')] }] } });
	const changed = objectEdit(original, original, [ref('3')], [objectKey(ref('1'))]);
	expect(changed?.body).toEqual({ update: { [id]: [{ set: [record('2'), record('3')] }] } });
	expect(original.links).toEqual([ref('1'), ref('2')]);
	expect(objectEdit(original, original, [ref('1')], [])).toBeUndefined();
	expect(objectEdit(original, original, [], [])).toBeUndefined();
	expect(objectEdit(original, original, [], ['bogus'])).toBeUndefined();
});

test('required fields cannot be cleared, but can be deliberately replaced', () => {
	const one = [record('1')];
	const remove = [objectKey(ref('1'))];
	const optional = field(one);
	expect(objectEdit(optional, optional, [], remove)?.body).toEqual({ update: { [id]: [{ set: [] }] } });
	for (const required of [true, undefined]) {
		const checked = field(one, { required });
		expect(objectEdit(checked, checked, [], remove)).toBeUndefined();
		expect(objectEdit(checked, checked, [ref('2')], remove)?.expected).toEqual([ref('2')]);
	}
});

test('new objects must be valid, in scope and match any allowed values', () => {
	const scoped = field([record('1')], { allowedValues: [record('2')] });
	expect(accepts(scoped, ref('2'))).toBe(true);
	expect(objectEdit(scoped, scoped, [ref('2')], [])?.expected).toEqual([ref('1'), ref('2')]);
	for (const item of [ref('3'), ref('2', other), ref('2', 'invalid'), ref('3:4')])
		expect(objectEdit(scoped, scoped, [item], [])).toBeUndefined();
	const blank = field(null);
	expect(objectEdit(blank, blank, [ref('1'), ref('2', other)], [])).toBeUndefined();
	expect(objectEdit(blank, blank, [ref('1'), ref('1')], [])).toBeUndefined();
});

test('recheck native permissions, values and identity just before saving', () => {
	const original = field([record('1')]);
	for (const changed of [
		undefined, { ...original, name: 'New' }, { ...original, id: 'customfield_2' }, { ...original, issueId: '1002' },
		{ ...original, required: true }, field([record('1'), record('2')]), field(null), field([record('1')], { allowedValues: [record('3')] })
	]) expect(objectEdit(original, changed, [ref('2')], [])).toBeUndefined();
});

test('readback checks the same issue and complete set regardless of order', () => {
	const original = field([record('1')]);
	const expected = [ref('1'), ref('2')];
	expect(confirmedObjects(raw([record('2'), record('1')]), original, expected)).toBe(true);
	expect(confirmedObjects(raw([record('1')]), original, expected)).toBe(false);
	expect(confirmedObjects(raw([record('1'), record('2'), record('3')]), original, expected)).toBe(false);
	expect(confirmedObjects({ ...raw([record('1'), record('2')]), id: '1002' }, original, expected)).toBe(false);
	expect(confirmedObjects(raw(undefined), original, [])).toBe(false);
	expect(confirmedObjects(raw(null), original, [])).toBe(true);
});
