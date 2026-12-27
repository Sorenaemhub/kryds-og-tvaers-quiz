import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
export const hash = (s) => createHash("sha256").update(s).digest("hex");
const norm = (s) =>
  s.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("da");
export function validate(files, map = {}) {
  if (
    !map ||
    Array.isArray(map) ||
    typeof map !== "object" ||
    !Object.entries(map).every((pair) =>
      pair.every((v) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v)),
    )
  )
    throw Error("Ugyldigt id-kort.json");
  const categories = [],
    seen = new Set(),
    names = new Set(),
    texts = new Set();
  for (const [file, data] of Object.entries(files)) {
    let where = file + " / rod / 0";
    function check(ok, msg) {
      if (!ok) throw Error(where + " – " + msg);
    }
    let obj;
    try {
      obj = JSON.parse(data);
    } catch (e) {
      check(false, "Ugyldig JSON " + e.message);
    }
    const valid = (s) => typeof s === "string" && s.trim();
    check(
      valid(obj?.kategori) && !names.has(norm(obj.kategori)),
      "Ugyldig eller gentaget kategori",
    );
    names.add(norm(obj.kategori));
    const cat = { kategori: obj.kategori.trim() };
    for (const level of ["let", "middel", "svaer"]) {
      where = file + " / " + level + " / 0";
      check(Array.isArray(obj[level]), "Liste mangler");
      cat[level] = obj[level].map((q, i) => {
        where = file + " / " + level + " / " + (i + 1);
        check(
          valid(q?.sporgsmaal) && valid(q.svar),
          "Spørgsmål eller svar mangler",
        );
        const key = hash(norm(q.sporgsmaal)),
          id = map[key] ?? key;
        check(
          typeof id === "string" &&
            /^[a-f0-9]{64}$/.test(id) &&
            !seen.has(id) &&
            !texts.has(key),
          "Ugyldigt id eller dublet",
        );
        seen.add(id);
        texts.add(key);
        return { id, text: q.sporgsmaal, answer: q.svar };
      });
    }
    categories.push(cat);
  }
  if (
    categories.filter((c) => c.let.length + c.middel.length + c.svaer.length)
      .length < 9
  )
    throw Error("Kræver ni spilbare kategorier");
  return { version: hash(JSON.stringify(categories)), categories };
}
export function bank(prod = false) {
  const path = prod ? "spoergsmaal" : "tests/bank";
  const b = validate(
    Object.fromEntries(
      readdirSync(path)
        .sort()
        .filter((f) => f.endsWith(".json"))
        .map((f) => {
          try {
            return [
              f,
              new TextDecoder("utf-8", { fatal: true }).decode(
                readFileSync(path + "/" + f),
              ),
            ];
          } catch {
            throw Error(f + " / rod / 0 – Kan ikke læse UTF-8");
          }
        }),
    ),
    prod ? JSON.parse(readFileSync("id-kort.json")) : {},
  );

  if (prod && b.version === bank().version)
    throw Error("Testbanken må ikke udgives");
  return b;
}
