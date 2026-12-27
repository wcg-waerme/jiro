// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		// interface Error {}
		// interface Locals {}
		// interface PageData {}
		interface PageState {
			/** the issue was opened from its view's list, so closing it is Back */
			fromList?: boolean;
			inApp?: boolean;
			planningField?: string;
			planningKey?: string;
			planningFrom?: string;
			/** Number of our own history entries above the compact menu. */
			menuDepth?: number;
		}
		// interface Platform {}
	}
}

export {};
