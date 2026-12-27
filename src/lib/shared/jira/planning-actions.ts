import type { PlanningItem, PlanningKind } from './planning-directory.ts';

export type PlanningAction =
	| { action: 'create'; kind: 'goal'; name: string; goalType: string; targetDate?: string }
	| { action: 'create'; kind: 'project'; name: string; targetDate?: string }
	| {
		action: 'edit';
		kind: PlanningKind;
		id: string;
		name: string;
		previousName: string;
		targetDate?: string;
		previousDate?: string;
	}
	| { action: 'link'; goal: string; project: string };

export type PlanningActionResult = { item: PlanningItem };
