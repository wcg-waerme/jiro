import type { Ref } from './api.ts';
import type { PlanningLink } from './planning.ts';

export type PlanningKind = PlanningLink['kind'];
export type PlanningItem = {
	kind: PlanningKind;
	id: string;
	label: string;
	field?: string;
	key?: string;
	status?: string;
	targetDate?: string;
	description?: string;
	progress?: number;
};

export type Section = 'updates' | 'risks';
export type ActivityPage = { notes: { summary: string; date?: string; description?: string }[]; next?: string };
export type GraphPage = { items: PlanningItem[]; next?: string; source?: PlanningItem };
export type PlanningRow = { issue: Ref; links: PlanningLink[] };
export type JiraPage = { rows: PlanningRow[]; next?: string; missing?: boolean };

export type PlanningEntry = PlanningItem & {
	done: number;
	total: number;
	direct?: boolean;
};

export type PlanningFeed = { loading?: boolean; more?: boolean; unavailable?: boolean; missing?: boolean };
export type PlanningState = {
	kind: PlanningKind;
	detail: boolean;
	selected?: PlanningEntry;
	parent?: PlanningItem;
	items: PlanningEntry[];
	rows: PlanningRow[];
	related: PlanningEntry[];
	children: PlanningItem[];
	jira: PlanningFeed;
	graph: PlanningFeed;
	childrenFeed: PlanningFeed;
	native: boolean;
	connect?: boolean;
	activity?: Record<Section, { notes: ActivityPage['notes']; feed: PlanningFeed }>;
};

export type PlanningOptions = {
	scope?: 'mine' | 'starred';
	query?: string;
	tab?: 'overview' | 'issues' | 'activity';
	sort?: 'name' | 'status' | 'date' | 'issues';
	desc?: boolean;
	status?: string;
	related?: string;
	group?: boolean;
	active?: boolean;
	openIssues?: boolean;
};
