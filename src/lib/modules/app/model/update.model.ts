/** A waiting worker is not evidence that this tab is out of date. Only SvelteKit's
 * version check decides that. Ask the latest worker to take over on explicit reload. */
export async function activateUpdate(registration?: ServiceWorkerRegistration) {
	if (!registration) return;
	await new Promise<void>((resolve, reject) => {
		let worker: ServiceWorker | null = null;
		let requested = false;
		let finished = false;
		const timer = setTimeout(() => finish(false), 15_000);
		function finish(success: boolean) {
			finished = true;
			clearTimeout(timer);
			worker?.removeEventListener('statechange', progress);
			if (success) resolve();
			else reject(new Error('Update did not activate'));
		}
		function progress() {
			if (!worker || finished) return;
			if (worker.state === 'activated') return finish(true);
			if (worker.state === 'redundant') return finish(false);
			if (worker.state !== 'installed' || requested) return;
			requested = true;
			try {
				worker.postMessage({ type: 'JIRO_ACTIVATE' });
			} catch {
				finish(false);
			}
		}
		registration.update().then(() => {
			// A stalled network check may complete after the user was offered a retry.
			if (finished) return;
			worker = registration.installing ?? registration.waiting;
			if (!worker) return finish(true);
			worker.addEventListener('statechange', progress);
			progress();
		}).catch(() => finish(false));
	});
}
