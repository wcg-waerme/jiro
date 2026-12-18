import { expect, test } from 'bun:test';
import { activateUpdate } from '#lib/modules/app/model/update.model.ts';
import { holdUpdate, updateLocks } from '#lib/shared/helpers/update-lock.ts';

class Worker extends EventTarget {
	messages: unknown[] = [];
	constructor(public state: ServiceWorkerState) {
		super();
	}
	postMessage(message: unknown) {
		this.messages.push(message);
	}
	enter(state: ServiceWorkerState) {
		this.state = state;
		this.dispatchEvent(new Event('statechange'));
	}
}

function registration(waiting: Worker | null, installing: Worker | null = null) {
	return { waiting, installing, update: async () => {} } as unknown as ServiceWorkerRegistration;
}

test('reloading also works without a worker or when another tab already activated it', async () => {
	await activateUpdate();
	await activateUpdate(registration(null));
});

test('an already waiting worker must activate before the requesting tab reloads', async () => {
	const waiting = new Worker('installed');
	let ready = false;
	const update = activateUpdate(registration(waiting)).then(() => (ready = true));
	await Promise.resolve();
	expect(waiting.messages).toEqual([{ type: 'JIRO_ACTIVATE' }]);
	waiting.enter('activating');
	await Promise.resolve();
	expect(ready).toBe(false);
	waiting.enter('activated');
	await update;
	expect(ready).toBe(true);
});

test('prefer the new installation over an old waiting worker and stop on failure', async () => {
	const old = new Worker('installed');
	const next = new Worker('installing');
	const update = activateUpdate(registration(old, next));
	await Promise.resolve();
	expect(next.messages).toEqual([]);
	next.enter('installed');
	next.enter('installed');
	expect(old.messages).toEqual([]);
	expect(next.messages).toEqual([{ type: 'JIRO_ACTIVATE' }]);
	next.enter('redundant');
	await expect(update).rejects.toThrow('Update did not activate');
});

test('overlapping writes and attachments must all release their own locks', () => {
	const upload = holdUpdate();
	const save = holdUpdate();
	expect(updateLocks.get()).toBe(2);
	upload();
	upload();
	expect(updateLocks.get()).toBe(1);
	save();
	expect(updateLocks.get()).toBe(0);
});
