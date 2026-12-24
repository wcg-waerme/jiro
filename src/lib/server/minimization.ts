import { env } from 'node:process';

// Register subjects locally only after explicit approval. Outbound reporting
// requires its own opt-in and always includes the two local safeguards.
export type InventoryConfig = { JIRO_PRIVACY_REPORTING?: string; JIRO_PRIVACY_INVENTORY?: string };
export const inventoryEnabled = (config: InventoryConfig = env) =>
	config.JIRO_PRIVACY_REPORTING === '1' || config.JIRO_PRIVACY_INVENTORY === '1';
export const minimizeData = () => inventoryEnabled() || env.JIRO_PRIVACY_MINIMIZE === '1';
