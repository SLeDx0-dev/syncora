import { DurableObject } from "cloudflare:workers";

// Retain the namespace created by a previous automatic build. Only the
// backend Worker runs a bot manager. No incoming traffic is bound here.
export class Syncora extends DurableObject {}

// Only public, content-addressed Next.js assets can share an edge response.
// Documents, RSC payloads, API calls, downloads and sockets always go to the app.
const builtAsset = /^\/_next\/static\/(?:chunks\/[a-zA-Z0-9._~-]+\.(?:css|js)|media\/[a-zA-Z0-9._~-]+\.woff2)$/;
const mime = {
  js: /^(?:application|text)\/javascript(?:;|$)/i,
  css: /^text\/css(?:;|$)/i,
  woff2: /^font\/woff2(?:;|$)/i,
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method !== "GET" || url.origin !== "https://app.syncora.workers.dev" ||
        !builtAsset.test(url.pathname) || url.search || request.headers.has("Range") ||
        request.headers.has("Authorization") || request.headers.has("Upgrade")) {
      return env.SYNCORA.fetch(request);
    }
    const key = new Request(url.href);
    const cache = caches.default;
    const cached = await cache.match(key).catch(() => undefined);
    if (cached) return cached;

    // Fetch without visitor cookies, routing headers or authentication.
    const response = await env.SYNCORA.fetch(key);
    const policy = response.headers.get("cache-control") ?? "";
    const format = mime[url.pathname.split(".").pop()];
    if (response.status === 200 && format?.test(response.headers.get("content-type") ?? "") &&
        /\bpublic\b/i.test(policy) && /\bimmutable\b/i.test(policy) &&
        !/private|no-cache|no-store/i.test(policy) && !response.headers.has("set-cookie")) {
      ctx.waitUntil(cache.put(key, response.clone()).catch(() => {}));
    }
    return response;
  },
};
