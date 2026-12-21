import type { View } from './api.ts';

export const symbols = ['People', 'Target', 'Flag', 'Calendar', 'Inbox', 'Rocket'] as const;
export type SymbolName = typeof symbols[number];
export type TeamView = View & { symbol: SymbolName; revision: string; owner: boolean; favourite: boolean };
