import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { server as local, approve, pin } from "./fixture.js";
import { chromium } from "playwright";
import assert from "node:assert/strict";
test("T06 T14 D5 genstart fra SQLite og genspilning med samme version", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quiz-"));
  let { mf, url } = await local(8794, false, dir);
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    await mf.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  const h = await browser.newPage(),
    x = await browser.newPage(),
    o = await browser.newPage();
  for (const p of [x, o, h]) p.setDefaultTimeout(7500);
  const click = (p, name) =>
    p.getByRole("button", { name, exact: true }).click();
  await h.goto(url);
  await click(h, "Opret spil");
  await approve(h);
  const link = await h.getByText("Deltag selv").getAttribute("href");
  for (const [p, team] of [
    [x, "X"],
    [o, "O"],
  ]) {
    await p.goto(link);
    await p.getByPlaceholder("Dit navn").fill(team + "1");
    await click(p, "Hold " + team);
    await h
      .locator(".teams")
      .getByText(team + "1", { exact: true })
      .and(h.locator(".card > div"))
      .waitFor();
    await h.getByLabel("Leder " + team).selectOption({ label: team + "1" });
    await p.getByText(team + "1 · leder", { exact: true }).waitFor();
  }
  await click(h, "Gem opsætning");
  await click(h, "Start");
  await x.locator(".tile").first().click();
  await h.locator(".prompt").waitFor();
  await click(h, "Pause");
  await x.getByText("Pause · Hold X").waitFor();
  const text = await x.locator(".prompt p").textContent();
  await mf.dispose();
  mf = (await local(8794, false, dir)).mf;
  for (const p of [h, x, o]) {
    await p.reload();
    await p.getByText("Pause · Hold X").waitFor();
  }
  assert.equal(await x.locator(".prompt p").textContent(), text);
  await click(h, "Genoptag");
  await click(x, "Vi har et svar");
  await click(x, "Se svar");
  await click(x, "Korrekt svar");
  await o.getByText("Hold O har turen").waitFor();

  // Et korrekt svar på felt 2 kræver nu en flytning fra felt 8.
  for (const [p, i] of [
    [o, 3],
    [x, 1],
    [o, 5],
    [x, 8],
    [o, 6],
    [x, 2],
  ]) {
    await p.locator(".tile").nth(i).click();
    await click(p, "Vi har et svar");
    await click(p, "Se svar");
    await click(p, "Korrekt svar");
  }
  await x.getByText("Vælg en af holdets brikker").waitFor();
  await x.evaluate(() => {
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      send.call(this, data);
      if (JSON.parse(data).type === "MOVE_PIECE") send.call(this, data);
    };
  });
  await x.locator(".tile").nth(8).click();
  const checkFinal = async (p) => {
    await p.getByRole("heading", { name: "Hold X har vundet!" }).waitFor();
    assert.deepEqual(await p.locator(".tile strong").allTextContents(), [
      "X",
      "X",
      "X",
      "O",
      "5",
      "O",
      "O",
      "8",
      "9",
    ]);
    assert.equal(await p.locator(".win").count(), 3);
    assert.equal(await p.locator("#clock").isVisible(), false);
  };
  for (const p of [x, o, h]) await checkFinal(p);
  await mf.dispose();
  mf = (await local(8794, false, dir)).mf;
  for (const p of [x, o, h]) {
    await p.reload();
    await checkFinal(p);
  }
});

test("Kun testmiljøet kan lukke spillet én gang pr. valgt udgivelse", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quiz-close-"));
  let instance;
  t.after(async () => {
    await instance?.mf.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  async function launch(mode, run) {
    await instance?.mf.dispose();
    instance = await local(8820, false, dir, {
      MODE: mode,
      CLOSE_TEST_RUN: run,
    });
    return (await (await fetch(instance.url + "/health")).json()).active;
  }
  async function create() {
    const auth = await (
      await fetch(instance.url + "/auth", {
        method: "POST",
        headers: { origin: instance.url },
        body: JSON.stringify({ pin }),
      })
    ).json();
    const res = await fetch(instance.url + "/games", {
      method: "POST",
      headers: { origin: instance.url },
      body: JSON.stringify(auth),
    });
    assert.ok((await res.json()).gameId);
  }
  assert.equal(await launch("test", ""), false);
  await create();
  assert.equal(await launch("production", "42"), true);
  assert.equal(await launch("test", ""), true);
  assert.equal(await launch("test", "42"), false);
  await create();
  assert.equal(await launch("test", "42"), true);
});

test("T26 konfigurationsfejl, vedvarende spærring og ændret PIN", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quiz-pin-"));
  let server;
  t.after(async () => {
    await server?.mf.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  async function launch(value) {
    await server?.mf.dispose();
    server = await local(8826, false, dir, { HOST_PIN: value });
  }
  async function post(data, path = "/auth") {
    return (
      await fetch(server.url + path, {
        method: "POST",
        headers: { origin: server.url },
        body: JSON.stringify(data),
      })
    ).json();
  }
  for (const value of ["", pin.slice(1)]) {
    await launch(value);
    assert.equal((await post({ pin })).code, "CONFIG");
  }
  await launch(pin);
  const a = await post({ pin });
  assert.ok(a.session);
  const other = "1" + pin.slice(1);
  await launch(other);
  assert.equal((await post(a, "/games")).code, "PIN");
  const renewed = await post({ host: a.host, pin: other });
  assert.ok((await post(renewed, "/games")).gameId);
  for (let i = 0; i < 5; i++) await post({ pin });
  await launch(other);
  assert.equal((await post({ pin: other })).code, "LOCKED");
});
