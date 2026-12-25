import { DurableObject } from "cloudflare:workers";

// Retain the namespace created by a previous automatic build. Only the
// backend Worker runs a bot manager. No incoming traffic is bound here.
export class Syncora extends DurableObject {}

// Keep the original URL, including the host, and use the existing bot manager.
export default {
  fetch(request, env) {
    return env.SYNCORA.fetch(request);
  },
};
