import { DurableObject } from "cloudflare:workers";

const portNumber = 3000;
const minute = 60_000;
const site = "https://app.syncora.workers.dev";
function canonical(env){
  const custom=env.PUBLIC_ORIGIN?.trim().replace(/\/$/,"");
  return custom&&/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(custom)?new URL(custom).origin:site;
}
const legacy = "https://syncora.syncora.workers.dev";
const discordCallback = "/api/auth/discord/callback";
const required = [
  "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_DATABASE_ID", "CLOUDFLARE_D1_TOKEN",
  "JWT_SECRET", "ENCRYPTION_KEY",
];
const optional = [
  "TWITCH_CLIENT_ID", "TWITCH_CLIENT_SECRET", "YOUTUBE_API_KEY", "RESEND_API_KEY", "REPORT_FROM",
  "STRIPE_SECRET_KEY","STRIPE_WEBHOOK_SECRET","STRIPE_PLUS_MONTH","STRIPE_PLUS_YEAR","STRIPE_PRO_MONTH","STRIPE_PRO_YEAR",
  "OPENAI_API_KEY", "OPENAI_MODEL", "TRUST_CF_COUNTRY",
  "INITIAL_ADMIN_EMAIL", "INITIAL_ADMIN_PASSWORD", "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET",
];

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    url.protocol = "https:";
    const primary=canonical(env);
    if (url.origin !== primary && url.origin !== site && url.origin !== legacy) return new Response("Geçersiz adres", { status: 403 });
    // Older WebView2 clients only allow their saved host. Already paired Python
    // helpers reject HTTP redirects, so keep their POST endpoints available.
    const oldDesktop = url.origin === legacy && request.headers.get("user-agent")?.includes("SyncoraDesktop/0.1");
    const helper = request.method === "POST" && /^\/api\/bots\/[\w-]+\/local\/(pair|report)$/.test(url.pathname);
    if (url.origin !== primary && !oldDesktop && !helper && !url.pathname.startsWith("/api/") && !request.headers.get("user-agent")?.includes("SyncoraDesktop/")) {
      url.hostname = new URL(primary).hostname;
      return new Response(null, { status: 307, headers: {
        "Location": url.href, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
      } });
    }
    if (!request.url.startsWith("https:")) return Response.redirect(url, 308);
    if (required.some(key => !env[key])) return new Response("Kurulum eksik.", { status: 503 });
    // One manager owns all Discord sessions, including requests from other regions.
    return env.APP.getByName("syncora").fetch(request);
  },
};

export class Syncora extends DurableObject {
  async ready(origin) {
    this.starting ??= this.start(origin).finally(() => { this.starting = undefined; });
    return this.starting;
  }

  async start(origin) {
    const container = this.ctx.container;
    const storage = this.ctx.storage;
    const version = this.env.VERSION.id;
    const previous = await storage.get("deployment");
    if (container.running && (previous?.version !== version || previous?.origin !== origin)) {
      await container.destroy();
    }
    if (!container.running) {
      const env = {
        WEB_ORIGIN: [...new Set([origin,site,legacy])].join(","), TRUST_PROXY: "1",
        GITHUB_CALLBACK_URL: origin + "/api/auth/github/callback",
        GOOGLE_CALLBACK_URL: origin + "/api/auth/google/callback",
        DISCORD_CALLBACK_URL: origin + discordCallback,
      };
      for (const key of [...required, ...optional]) {
        if (this.env[key]) env[key] = this.env[key];
      }
      await storage.put("deployment", { version, origin });
      container.start({
        image: container.images.base,
        instance: { vcpu: 0.25, memoryMib: 512, diskMb: 2000 },
        enableInternet: true, env,
      });
      // start() validates options before the platform allocates the instance.
      // Record asynchronous failures without logging request data or settings.
      this.ctx.waitUntil(container.monitor().catch(error => {
        console.error("Syncora container failed", error?.name, error?.code);
      }));
      this.readyPort = undefined;
    }
    await container.setInactivityTimeout(10 * minute);
    if (this.readyPort) return this.readyPort;
    const port = container.getTcpPort(portNumber);
    const deadline = Date.now() + 95_000;
    while (container.running && Date.now() < deadline) {
      try {
        const response = await port.fetch("http://container/health", { signal: AbortSignal.timeout(2000) });
        if (response.ok && (await response.json()).service === "syncora") {
          this.readyPort = port;
          return port;
        }
      } catch { /* Startup can include D1 initialization. Only retry the probe. */ }
      await scheduler.wait(500);
    }
    throw new Error("Syncora başlatılamadı. Container günlüklerini kontrol edin.");
  }

  async fetch(request) {
    const url = new URL(request.url);
    const port = await this.ready(canonical(this.env));
    if (await this.ctx.storage.getAlarm() === null) {
      await this.ctx.storage.setAlarm(Date.now() + 3 * minute);
    }
    const originHost = new URL(canonical(this.env)).host;
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    forwarded.headers.delete("forwarded");
    forwarded.headers.set("x-forwarded-for", request.headers.get("cf-connecting-ip") || "127.0.0.1");
    forwarded.headers.set("x-forwarded-proto", "https");
    forwarded.headers.set("x-forwarded-host", originHost);
    return port.fetch(forwarded);
  }

  async alarm() {
    // No browser is needed for an active bot. Stop polling when the panel is idle.
    const deployment = await this.ctx.storage.get("deployment");
    if (!deployment) return;
    const port = await this.ready(canonical(this.env));
    const response = await port.fetch("http://container/health", { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error("Syncora sağlık kontrolü başarısız.");
    const { activeBots, voicePending, scheduled, uptime } = await response.json();
    // On cold starts the health port can be available before Discord is ready.
    if (activeBots > 0 || voicePending || scheduled || uptime < 90) await this.ctx.storage.setAlarm(Date.now() + 3 * minute);
  }
}
