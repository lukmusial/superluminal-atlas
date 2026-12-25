// Threads need a page that is closed off from others, which takes two headers that not every host can send: this adds them.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
	const { request } = e;
	if (new URL(request.url).origin !== location.origin || request.cache === "only-if-cached" && request.mode !== "same-origin") return;
	// Pieces of the packed files go straight through; the browser keeps them itself, as their names never change their meaning.
	if (request.headers.has("range")) return;
	e.respondWith(fetch(request).then(r => {
		if (r.status === 0 || r.headers.get("Cross-Origin-Embedder-Policy")) return r;
		const headers = new Headers(r.headers);
		headers.set("Cross-Origin-Opener-Policy", "same-origin");
		headers.set("Cross-Origin-Embedder-Policy", "require-corp");
		headers.set("Cross-Origin-Resource-Policy", "same-origin");
		return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
	}));
});
