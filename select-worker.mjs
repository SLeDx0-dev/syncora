import { mkdirSync, writeFileSync } from "node:fs";

// Cloudflare builds both Workers from the same Git root. Select the frontend
// before Wrangler loads config so the app build never provisions a bot manager.
const target = process.env.WRANGLER_CI_OVERRIDE_NAME;
if (process.argv.includes("--check-backend")) {
  if (target && target !== "syncora") {
    throw new Error("This build targets " + target + ". Deploy the app Worker with wrangler deploy --config app.jsonc.");
  }
} else if (target === "app") {
  const dir = new URL("./.wrangler/deploy/", import.meta.url);
  mkdirSync(dir, { recursive: true });
  writeFileSync(new URL("config.json", dir), JSON.stringify({ configPath: "../../app.jsonc" }));
}
