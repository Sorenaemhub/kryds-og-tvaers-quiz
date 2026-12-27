// Åbn kun en godkendt testpakke under den konfigurerede testadresse.
// Playwright leverer statiske filer fra disk. API-kald går til test-Workeren.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
const dir = resolve(process.argv[2] || "dist");
const { worker, mode } = JSON.parse(readFileSync("config.json"));
const config = JSON.parse(readFileSync(resolve(dir, "config.json")));
assert.equal(mode, "test");
assert.equal(config.mode, "test");
assert.equal(config.url, worker);
assert.match(worker, /^https:\/\/kryds-quiz-test\.[a-z0-9-]+\.workers\.dev$/);
const pages = worker + "/";
const browser = await chromium.launch({ headless: false });
for (let i = 0; i < 4; i++) {
  const context = await browser.newContext();
  await context.route(pages + "**", (route) => {
    if (
      ["/auth", "/games", "/join", "/health"].includes(
        new URL(route.request().url()).pathname,
      )
    )
      return route.continue();
    const file =
      new URL(route.request().url()).pathname.slice(
        new URL(pages).pathname.length,
      ) || "index.html";
    if (!/^[\w.-]+\.(js|css|html|json)$/.test(file)) return route.abort();
    return route.fulfill({ path: resolve(dir, file) });
  });
  const p = await context.newPage();
  await p.goto(pages);
}
