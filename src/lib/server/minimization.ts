import { env } from 'node:process';

// An installation can reduce retained data before it has permission to send reports.
export const minimizeData = () => env.JIRO_PRIVACY_REPORTING === '1' || env.JIRO_PRIVACY_MINIMIZE === '1';
