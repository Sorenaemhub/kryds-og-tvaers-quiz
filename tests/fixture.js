import { randomInt } from "node:crypto";
import { local } from "../scripts/local.js";
export const pin = String(randomInt(100000)).padStart(6, "0");
export const server = (port, test, dir, bindings) =>
  local(port, test, dir, { HOST_PIN: pin, ...bindings }, { examples: true });
export async function approve(p) {
  await p.getByLabel("Værts-PIN", { exact: true }).fill(pin);
  await p.getByRole("button", { name: "Godkend", exact: true }).click();
  await p
    .getByRole("dialog", { name: "Indtast værts-PIN" })
    .waitFor({ state: "detached" });
}
