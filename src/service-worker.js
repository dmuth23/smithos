/// <reference types="@sveltejs/kit" />
// Minimal PWA service worker (increment 6, A2HS).
//
// Strategy: cache-first ONLY for build-immutable assets (hashed filenames) and
// static files; everything else — pages and every /api/* call — goes straight
// to the network. The cockpit is a live instrument: stale estate/limits data
// presented as fresh would be worse than an error, so we never cache dynamic
// responses. Offline = the shell loads, cards show the fetch failure.
import { build, files, version } from '$service-worker';

const CACHE = `claude-os-${version}`;
const ASSETS = new Set([...build, ...files]);

self.addEventListener('install', (event) => {
	event.waitUntil(
		caches
			.open(CACHE)
			.then((cache) => cache.addAll([...ASSETS]))
			.then(() => self.skipWaiting())
	);
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
			.then(() => self.clients.claim())
	);
});

self.addEventListener('fetch', (event) => {
	const { request } = event;
	if (request.method !== 'GET') return;
	const url = new URL(request.url);
	if (url.origin !== self.location.origin || !ASSETS.has(url.pathname)) return;

	event.respondWith(
		caches.open(CACHE).then(async (cache) => {
			const hit = await cache.match(request);
			if (hit) return hit;
			const res = await fetch(request);
			if (res.ok) cache.put(request, res.clone());
			return res;
		})
	);
});
