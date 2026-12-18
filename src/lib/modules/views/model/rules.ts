import { api } from '#lib/shared/jira/api.ts';

/** A visual editor for a subset of JQL. Jira owns validation, execution and saved filters. */
export type Rule = { field: string; op: string; values: string[] };
export type RuleGroup = { join: 'AND' | 'OR'; rules: (Rule | RuleGroup)[] };
export type QueryRules = { root: RuleGroup; order: string };

const equality = ['=', '!=', 'IN', 'NOT IN'];
const empty = ['IS EMPTY', 'IS NOT EMPTY'];
const compare = ['>', '>=', '<', '<='];
const text = ['~', '!~'];
const dates = /^(created|updated|due|duedate|resolved|resolutiondate|lastviewed)$/i;

const common: Record<string, string> = {
	project: 'Space', issuetype: 'Type', status: 'Status', statusCategory: 'Status category', priority: 'Priority',
	assignee: 'Assignee', reporter: 'Reporter', labels: 'Labels', key: 'Key', parent: 'Parent', sprint: 'Sprint',
	resolution: 'Resolution', component: 'Component', fixVersion: 'Fix version', created: 'Created', updated: 'Updated',
	duedate: 'Due date', resolved: 'Resolved', text: 'Text', summary: 'Title', description: 'Description',
	comment: 'Comment', attachments: 'Attachments', watcher: 'Watcher'
};

/** Custom fields vary by site. Only offer operators the schema supports when its type is known. */
export function operators(field: string, type?: string): string[] {
	if (/^attachments$/i.test(field)) return empty;
	if (/^(text|comment)$/i.test(field)) return text;
	if (/^(summary|description)$/i.test(field) || type === 'string') return [...text, ...empty];
	if (/^(key|issuekey|issue)$/i.test(field)) return [...equality, ...compare];
	if (/^(parent|statuscategory)$/i.test(field)) return equality;
	if (dates.test(field) || type === 'date' || type === 'datetime') return ['=', '!=', ...compare, ...equality.slice(2), ...empty];
	if (/^(priority|fixversion)$/i.test(field) || type === 'number') return [...equality, ...compare, ...empty];
	if (/^cf\[/i.test(field) && !type) return [...equality, ...empty, ...compare, ...text];
	return [...equality, ...empty];
}

export type RuleField = { id: string; label: string; ops: string[]; type?: string };
export type JiraField = { value: string; cfid?: string; displayName?: string; operators?: string[]; types?: string[]; searchable?: string | boolean };

/** Project-specific names can repeat. Send the field ID to Jira and use its display name only in labels. */
export function ruleFields(site: JiraField[] = []): RuleField[] {
	const known = new Map<string, RuleField>();
	for (const [id, label] of Object.entries(common)) known.set(id.toLowerCase(), { id, label, ops: operators(id) });
	const supported = [...equality, ...compare, ...text, ...empty];
	for (const f of site) {
		const id = f.cfid || f.value;
		if (!id || !/^(?:[a-z][\w-]*|cf\[\d+\])$/i.test(id) || String(f.searchable) === 'false') continue;
		const ops = (f.operators ?? []).map((s) => s.toUpperCase()).map((op) => /^(IS|IS NOT)$/.test(op) ? op + ' EMPTY' : op).filter((op) => supported.includes(op));
		if (!ops.length) continue;
		const field = known.get(id.toLowerCase());
		const type = f.types?.some((t) => /\.(Date|Timestamp)$/.test(t)) ? 'date' : f.types?.some((t) => /User$/.test(t)) ? 'user' : undefined;
		known.set(id.toLowerCase(), { id: field?.id ?? id, label: field?.label ?? f.displayName ?? id, ops, type });
	}
	return [...known.values()];
}

/** No site or account data in storage. The common fields still work when autocomplete is unavailable. */
export async function loadRuleFields(): Promise<RuleField[]> {
	try {
		const data = await api<{ visibleFieldNames?: JiraField[] }>('GET', 'api/2/jql/autocompletedata');
		return ruleFields(data.visibleFieldNames);
	} catch {
		return ruleFields();
	}
}

const dateFunctions = ['now()', 'startOfDay()', 'endOfDay()', 'startOfWeek()', 'endOfWeek()', 'startOfMonth()', 'endOfMonth()'];
const sprints = ['openSprints()', 'futureSprints()', 'closedSprints()'];
const sprintFunction = (v: string) => sprints.some((f) => f.toLowerCase() === v.toLowerCase());
export const multiple = (op: string) => op === 'IN' || op === 'NOT IN';
export function functions(field: string, op: string, type?: string): string[] {
	if (empty.includes(op)) return [];
	if (dates.test(field) || type === 'date' || type === 'datetime') return multiple(op) ? [] : dateFunctions;
	if (/^(assignee|reporter|creator|watcher)$/i.test(field) || type === 'user') return ['currentUser()'];
	if (/^sprint$/i.test(field) && multiple(op)) return sprints;
	return [];
}

/** Values are JQL tokens. Keep untouched quotes, escapes, relative dates and function calls verbatim. */
export const valueText = (token: string) => /^["']/.test(token) ? token.slice(1, -1).replace(/\\(["'\\])/g, '$1') : token;
export function ruleValue(value: string, allowed: string[]) {
	if (!value.trim()) return '';
	// No free-form JQL interpolation. Only a known function can be written without quotes.
	return allowed.find((f) => f.toLowerCase() === value.toLowerCase()) ?? '"' + value.replace(/["\\]/g, '\\$&') + '"';
}

export function newRule(field = 'project', type?: string): Rule {
	const op = operators(field, type)[0];
	return { field, op, values: empty.includes(op) ? [] : [''] };
}

/** Changing an operator may leave extra values. Keep them until the user removes them explicitly. */
export function rulesJql({ root, order }: QueryRules): string | null {
	function render(node: Rule | RuleGroup): string | null {
		if ('join' in node) {
			const children = node.rules.map(render);
			if (!children.length || children.includes(null)) return null;
			const body = children.join(' ' + node.join + ' ');
			return node === root ? body : '(' + body + ')';
		}
		const { field, op, values } = node;
		const clause = field + ' ' + op;
		if (empty.includes(op)) return clause;
		if (!values.length || values.some((v) => !valueText(v).trim())) return null;
		// A sprint function already returns a list. IN openSprints(), never IN (openSprints(), "…").
		if (values.some(sprintFunction)) return multiple(op) && values.length === 1 ? clause + ' ' + values[0] : null;
		if (multiple(op)) return clause + ' (' + values.join(', ') + ')';
		return values.length === 1 ? clause + ' ' + values[0] : null;
	}
	const where = render(root);
	return where && order ? where + ' ' + order : where;
}

/**
 * Read the entire expression or leave it to the JQL input. Quoted tokens include their escapes, so an
 * AND in a title, a comma in a label or an ORDER BY inside a string cannot split the query.
 */
export function parseRules(jql: string): QueryRules | null {
	if (!jql.trim()) return { root: { join: 'AND', rules: [newRule()] }, order: '' };
	const tokens = [...jql.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|!=|!~|>=|<=|[=~<>(),]|[^\s"'=~<>!(),]+|\S/g)];
	let i = 0;
	const peek = () => tokens[i]?.[0] ?? '';
	function accept(s: string) {
		if (peek().toUpperCase() !== s) return false;
		i++;
		return true;
	}
	const require = (ok: boolean) => { if (!ok) throw new SyntaxError(); };
	const quoted = (s: string) => s.length >= 2 && /^["']/.test(s);
	function field() {
		const name = peek();
		require(quoted(name) || /^(?:[a-z][\w-]*|cf\[\d+\])$/i.test(name));
		i++;
		return name;
	}
	function value() {
		const v = peek();
		require(quoted(v) || (/^[\p{L}\d_.-]+$/u.test(v) && !/^(?:AND|OR|NOT|ORDER|BY|IN|IS)$/i.test(v)));
		i++;
		if (!accept('(')) return v;
		require(accept(')') && [...dateFunctions, ...sprints, 'currentUser()'].some((f) => f.toLowerCase() === v.toLowerCase() + '()'));
		return v + '()';
	}
	function clause(): Rule {
		const name = field();
		if (accept('IS')) {
			const op = accept('NOT') ? 'IS NOT EMPTY' : 'IS EMPTY';
			require(accept('EMPTY') || accept('NULL'));
			return { field: name, op, values: [] };
		}
		const op = accept('NOT') ? 'NOT IN' : peek().toUpperCase();
		if (op === 'NOT IN') require(accept('IN'));
		else {
			require([...equality, ...compare, ...text].includes(op));
			i++;
		}
		const list = multiple(op) && accept('(');
		const values = [value()];
		if (list) {
			while (accept(',')) values.push(value());
			require(accept(')'));
		}
		require(values.some(sprintFunction) ? multiple(op) && !list : !multiple(op) || list);
		return { field: name, op, values };
	}
	// Jira evaluates AND before OR. Represent mixed expressions with explicit nested groups.
	function expression(depth: number): Rule | RuleGroup {
		require(depth <= 12);
		const alternatives: (Rule | RuleGroup)[] = [];
		do {
			const terms: (Rule | RuleGroup)[] = [];
			do {
				if (accept('(')) {
					const nested = expression(depth + 1);
					require(accept(')'));
					terms.push('join' in nested ? nested : { join: 'AND', rules: [nested] });
				} else terms.push(clause());
			} while (accept('AND'));
			alternatives.push(terms.length === 1 ? terms[0] : { join: 'AND', rules: terms });
		} while (accept('OR'));
		return alternatives.length === 1 ? alternatives[0] : { join: 'OR', rules: alternatives };
	}
	try {
		const expr = expression(0);
		let order = '';
		if (accept('ORDER')) {
			order = jql.slice(tokens[i - 1].index);
			require(accept('BY'));
			do {
				field();
				if (!accept('ASC')) accept('DESC');
			} while (accept(','));
		}
		require(i === tokens.length);
		return { root: 'join' in expr ? expr : { join: 'AND', rules: [expr] }, order };
	} catch (error) {
		if (error instanceof SyntaxError) return null;
		throw error;
	}
}
