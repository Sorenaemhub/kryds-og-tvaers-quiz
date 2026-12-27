import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { build } from "./build.js";
import { bank } from "./bank.js";
import assert from "node:assert/strict";
import WebSocket from "ws";
const mode = process.argv[2],
  env = process.env;
assert.ok(["test", "production"].includes(mode), "Angiv test eller production");
const c = JSON.parse(env.QUIZ_CONFIG || readFileSync("config.json", "utf8"));
assert.equal(c.mode, mode);
assert.equal(
  env.GITHUB_ACTIONS,
  "true",
  "Udgiv kun fra beskyttet GitHub-miljø",
);
assert.equal(env.GITHUB_REPOSITORY, c.repository);
assert.equal(env.GITHUB_REF, "refs/heads/main");
assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
assert.match(c.account, /^[a-f0-9]{32}$/);
assert.equal(c.account, env.CLOUDFLARE_ACCOUNT_ID);
assert.ok(env.CLOUDFLARE_API_TOKEN);
const [owner, repo] = c.repository.split("/");
assert.equal(
  c.pages,
  "https://" + owner.toLowerCase() + ".github.io/" + repo + "/",
);
const origin = mode === "test" ? c.worker : new URL(c.pages).origin;
const name = JSON.parse(readFileSync("wrangler.jsonc")).env[mode].name;
assert.ok(c.worker.startsWith("https://" + name + "."));
const version = build(mode, c.worker);
assert.equal(version, bank(mode === "production").version);
const health = async () => {
  const r = await fetch(c.worker + "/health", {
    headers: { origin },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  assert.ok(r.ok);
  return r.json();
};
const closeTest = env.CLOSE_TEST_GAME === "true";
if (closeTest) {
  assert.equal(mode, "test");
  assert.equal(name, "kryds-quiz-test");
  assert.match(env.GITHUB_RUN_ID, /^\d+$/);
}
if (c.firstDeploy === true) {
  const list = await fetch(
    "https://api.cloudflare.com/client/v4/accounts/" +
      c.account +
      "/workers/scripts",
    { headers: { authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN } },
  );
  const response = await list.json();
  assert.ok(
    response.success &&
      Array.isArray(response.result) &&
      !response.result.some((s) => s.id === name),
    "Worker findes allerede eller kunne ikke kontrolleres",
  );
} else {
  const old = await health();
  if (!closeTest)
    assert.equal(old.active, false, "Afvent udløb af det eksisterende spil");
  assert.equal(old.mode, mode);
}
writeFileSync(
  "dist/release.json",
  JSON.stringify({
    commit: env.GITHUB_SHA,
    version: "1.0.4",
    bank: version,
  }),
);
execFileSync(
  "node_modules/.bin/wrangler",
  [
    "deploy",
    "--keep-vars",
    "--env",
    mode,
    "--var",
    "ORIGIN:" + origin,
    "--var",
    "MODE:" + mode,
    ...(closeTest ? ["--var", "CLOSE_TEST_RUN:" + env.GITHUB_RUN_ID] : []),
  ],
  { stdio: "inherit" },
);
for (let attempt = 0; ; attempt++) {
  try {
    const result = await health();
    assert.equal(result.bank, version);
    assert.equal(result.mode, mode);
    assert.equal(result.version, "1.0.4");
    assert.equal(
      result.hostConfigured,
      true,
      "Kontrollér HOST_PIN i Cloudflare",
    );

    if (mode === "test") {
      const release = await fetch(c.worker + "/release.json", {
        signal: AbortSignal.timeout(10000),
        redirect: "error",
      });
      assert.equal((await release.json()).commit, env.GITHUB_SHA);
    }
    break;
  } catch (error) {
    if (attempt >= 15) throw error;
    await new Promise((resolve) => setTimeout(resolve, 4000));
  }
}
await new Promise((resolve, reject) => {
  const socket = new WebSocket(c.worker.replace("https:", "wss:") + "/ws", {
    origin,
    handshakeTimeout: 10000,
  });
  socket.once("error", reject);
  socket.once("open", () => {
    socket.close();
    resolve();
  });
});
