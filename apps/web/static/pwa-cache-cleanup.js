// Workers built before SvelteKit 3 import this script, so it stays served for
// their update checks. Current workers do not load it; pwa-manager.svelte
// deletes the cache when the app registers its worker.
// Run only after the old worker has released its clients and can no longer
// recreate its unrestricted navigation cache.
self.addEventListener('activate', (event) => {
	event.waitUntil(caches.delete('openpost-pages-1'));
});
