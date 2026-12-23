import { env } from 'node:process';

// Register subjects locally only after explicit approval. Outbound reporting
// requires its own opt-in and always includes the two local safeguards.
export const inventoryEnabled = () => env.JIRO_PRIVACY_REPORTING === '1' || env.JIRO_PRIVACY_INVENTORY === '1';
export const minimizeData = () => inventoryEnabled() || env.JIRO_PRIVACY_MINIMIZE === '1';
