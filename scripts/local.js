import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
function localStore() {
  const id = createHash("sha256")
    .update(process.cwd())
    .digest("hex")
    .slice(0, 20);
  const dir = join(tmpdir(), "kryds-quiz-" + id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { buildSync } from "esbuild";
import { build } from "./build.js";
export async function local(
  port = 8787,
  test = false,
  storage,
  bindings = {},
  options = {},
) {
  build("local", "", options);
  const url = "http://127.0.0.1:" + port;
  const bundle = buildSync({
    entryPoints: ["worker/index.js"],
    format: "esm",
    bundle: true,
    external: ["node:crypto"],
    write: false,
    define: test ? { "Date.now": "globalThis.quizClock" } : {},
  }).outputFiles[0].text;
  const prefix = test
    ? "let offset=0;globalThis.quizClock=()=>Date.now()+offset;"
    : "";
  const script =
    prefix +
    (test
      ? bundle.replace(
          "const ip =",
          'offset += Number(req.headers.get("x-step")||0); const ip = req.headers.get("x-test-source") ||',
        )
      : bundle);
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      host: "127.0.0.1",
      port,
      modules: true,
      script,
      compatibilityDate: "2026-06-01",
      compatibilityFlags: ["nodejs_compat"],
      bindings: {
        ORIGIN: url,
        MODE: "local",
        HOST_PIN: process.env.HOST_PIN || "",
        ...bindings,
      },
      durableObjects: { GAME: { className: "GameRoom", useSQLite: true } },
      resourcePersistencePath: storage ?? (test ? undefined : localStore()),
      assets: {
        directory: "dist",
        routerConfig: {
          has_user_worker: true,
          invoke_user_worker_ahead_of_assets: false,
        },
      },
    }),
  );
  await mf.ready;
  return { mf, url };
}
if (import.meta.main) {
  const { url } = await local();
  console.log(url);
}
