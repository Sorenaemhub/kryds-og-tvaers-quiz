import { bank } from "./bank.js";
import { readdirSync, mkdirSync, writeFileSync, cpSync, rmSync } from "node:fs";
import { levels } from "../shared/game.js";
export function build(mode = "local", url = "", { examples = false } = {}) {
  if (!["local", "test", "production"].includes(mode))
    throw Error("Ukendt miljø");
  const prod = mode === "production";
  const name = prod ? "kryds-quiz-prod" : "kryds-quiz-test";
  if (
    mode === "local"
      ? url !== ""
      : !url.startsWith("https://" + name + ".") ||
        !/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(url)
  )
    throw Error("Ugyldig Worker-adresse");
  if (examples && mode !== "local")
    throw Error("Eksempler må kun bruges lokalt");
  const b = bank(!examples);
  console.log(mode, b.version);
  const write = (path, data) => writeFileSync(path, JSON.stringify(data));
  mkdirSync(".generated", { recursive: true });
  write(".generated/bank.json", b);
  rmSync("dist", { recursive: true, force: true });
  cpSync("web", "dist", { recursive: true });
  cpSync("shared/game.js", "dist/game.js");
  const source = examples ? "tests/bank" : "spoergsmaal";
  mkdirSync("dist/spoergsmaal");
  for (const f of readdirSync(source).filter((name) => name.endsWith(".json")))
    cpSync(source + "/" + f, "dist/spoergsmaal/" + f);
  write("dist/config.json", { url, mode });
  write("dist/manifest.json", {
    version: b.version,
    categories: b.categories.map((c) => ({
      name: c.kategori,
      ...Object.fromEntries(levels.map((l) => [l, c[l].length])),
    })),
  });
  return b.version;
}
if (import.meta.main) {
  if (process.argv[2] === "validate")
    console.log(bank(!process.argv.includes("--examples")).version);
  else build(...process.argv.slice(2));
}
