// Bundles the extension into dist/. DEV=1 also lets it run on http://127.0.0.1 and localhost (for tests).
import esbuild from "esbuild";
import fs from "node:fs";

const dev = process.env.DEV === "1";

const ATS = [
  "https://*.greenhouse.io/*",
  "https://*.lever.co/*",
  "https://*.ashbyhq.com/*",
  "https://*.myworkdayjobs.com/*",
  "https://*.icims.com/*",
  "https://*.workable.com/*",
  "https://*.smartrecruiters.com/*",
  "https://*.recruitee.com/*",
  // Google and Microsoft Forms are left out on purpose: anyone can create one to collect your details,
  // so they are only filled after you click the toolbar icon.
];
const matches = dev ? [...ATS, "http://127.0.0.1/*", "http://localhost/*"] : ATS;

const manifest = {
  manifest_version: 3,
  name: "JobPilot (prototype)",
  version: "0.1.0",
  description: "Autofills job application forms from your local profile. Never submits. You review and click Submit.",
  permissions: ["storage", "activeTab", "scripting", "unlimitedStorage"],
  host_permissions: [...matches, "http://127.0.0.1:8765/*"],
  background: { service_worker: "background.js" },
  action: { default_title: "JobPilot: fill this page" },
  options_ui: { page: "options.html", open_in_tab: true },
  content_scripts: [{ matches, js: ["content.js"], all_frames: true, run_at: "document_idle" }],
};

fs.rmSync("dist", { recursive: true, force: true });
fs.mkdirSync("dist", { recursive: true });
await esbuild.build({
  entryPoints: { content: "src/content.ts", background: "src/background.ts", options: "src/options.ts", jobs: "src/jobs.ts", applications: "src/applications.ts", queue: "src/queue-page.ts" },
  outdir: "dist",
  bundle: true,
  format: "iife",
  target: "chrome110",
  minify: false,
  define: { __DEV__: String(dev) },
  logLevel: "info",
});
for (const page of ["options.html", "jobs.html", "applications.html", "queue.html"]) fs.copyFileSync(`src/${page}`, `dist/${page}`);
fs.writeFileSync("dist/manifest.json", JSON.stringify(manifest, null, 2));
console.log(`built dist/ (${dev ? "DEV: also matches localhost" : "production matches"})`);
