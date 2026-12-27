import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { server as local, approve } from "./fixture.js";
test(
  "T03 T06 T08 T09 T10 – mobilkamp og skærm",
  { timeout: 90000 },
  async (t) => {
    const { mf, url } = await local(8792, true);
    const chrome = await chromium.launch(),
      safari = await webkit.launch();
    t.after(async () => {
      await Promise.all([chrome.close(), safari.close(), mf.dispose()]);
    });
    const errors = [];
    async function page(engine, width, mobile = true) {
      const p = await engine.newPage({
        viewport: { width, height: 780 },
        isMobile: mobile,
        hasTouch: mobile,
      });
      p.on("pageerror", (e) => errors.push(e.message));
      p.setDefaultTimeout(5000);
      return p;
    }
    const h = await page(chrome, 320),
      x = await page(safari, 320),
      o = await page(chrome, 360),
      s = await page(chrome, 1280, false);
    const button = (p, name) => p.getByRole("button", { name, exact: true });
    const click = async (p, name) => button(p, name).click();
    const wait = (p, text) =>
      p.getByText(text, { exact: true }).first().waitFor();
    const fits = async (p) =>
      assert.ok(
        await p.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        p.url().split("#")[0],
      );
    await h.goto(url);
    await click(h, "Opret spil");
    await approve(h);
    const join = await h.getByText("Deltag selv").getAttribute("href");
    const view = await h.getByText("Fælles skærm").getAttribute("href");
    const code = await h.getByLabel("Privat værtskode").inputValue();
    assert.ok(!join.includes(code) && !view.includes(code));
    await s.goto(view);
    await wait(s, "Gør klar til spil");
    for (const [p, team, name] of [
      [x, "X", "<b>Anna</b>"],
      [o, "O", "Bo"],
    ]) {
      await p.goto(join);
      await p.getByPlaceholder("Dit navn").fill(name);
      await button(p, "Hold " + team).tap();
      await wait(p, "Gør klar til spil");
      await fits(p);
      await h
        .locator(".teams")
        .getByText(name, { exact: true })
        .and(h.locator(".card > div"))
        .waitFor();
      await h.getByLabel("Leder " + team).selectOption({ label: name });
      await wait(s, name + " · leder");
    }
    await fits(h);
    assert.equal(await s.locator(".teams b").count(), 0);
    await o.context().setOffline(true);
    await o.waitForFunction(() => document.querySelector("#app").inert);
    await o.context().setOffline(false);
    await o.waitForFunction(() => !document.querySelector("#app").inert);
    await wait(h, "Bo · leder");
    assert.equal(await s.locator("button").count(), 0);
    await click(h, "Gem opsætning");
    await click(h, "Start");
    await wait(x, "Vælg et ledigt felt");
    await x.setViewportSize({ width: 740, height: 320 });
    await fits(x);
    await x.setViewportSize({ width: 320, height: 740 });
    await o.addStyleTag({ content: "html {font-size: 200%}" });
    await fits(o);
    await h.keyboard.press("Tab");
    assert.ok(await h.locator(":focus-visible").count());
    for (const [i, n] of [0, 3, 1, 4, 2].entries()) {
      const p = i % 2 ? o : x;
      await p.locator(".tile").nth(n).tap();
      await s.locator(".prompt").waitFor();
      if (i === 0) {
        await click(h, "Pause");
        await wait(s, "Pause · Hold X");
        await click(h, "Genoptag");
        await button(x, "Vi har et svar").waitFor();
        await x.reload();
        await wait(x, "Pause · Hold X");
        await wait(h, "<b>Anna</b> · leder");
        await click(h, "Genoptag");
        await wait(s, "Hold X har turen");
        assert.equal(await s.getByText(/Oslo|Stockholm/).count(), 0);
      }
      await click(p, "Vi har et svar");
      await click(p, "Se svar");
      await s.getByText(/^Facit/).waitFor();
      if (!i) {
        const norway = (
          await s.locator(".prompt p").first().innerText()
        ).includes("Norge");
        await wait(s, "Facit · " + (norway ? "Oslo" : "Stockholm"));
      }
      await click(p, "Korrekt svar");
      await s.locator(".prompt").waitFor({ state: "detached" });
    }
    for (const p of [x, o, h, s]) {
      await wait(p, "Hold X har vundet!");
      assert.equal(await p.locator(".win").count(), 3);
      await fits(p);
    }
    await click(h, "Nyt spil");
    await wait(s, "Gør klar til spil");
    h.once("dialog", (d) => d.accept());
    await click(h, "Afslut spil");
    await wait(s, "Afsluttet uden vinder");
    const other = await page(safari, 375);
    await other.goto(url);
    await other.getByText("Gendan værtsadgang").click();
    await other.getByPlaceholder("Privat gendannelseskode").fill(code);
    await click(other, "Importér kode");
    await approve(other);
    await click(other, "Opret spil");
    await wait(other, "Gør klar til spil");
    for (let i = 1; i <= 9; i++) {
      const remaining = await other
        .getByLabel("Niveau " + i, { exact: true })
        .locator("option:checked")
        .innerText();
      assert.equal(remaining, i <= 5 ? "let · 1" : "let · 2");
    }
    assert.deepEqual(errors, []);
  },
);

test("Ejerbank – alle kategorier i værtsrummet og nyt valg efter genindlæsning", async (t) => {
  const { local: serve } = await import("../scripts/local.js");
  const { bank } = await import("../scripts/bank.js");
  const { pin } = await import("./fixture.js");
  const owner = bank(true);
  const { mf, url } = await serve(8831, true, undefined, { HOST_PIN: pin });
  t.after(() => mf.dispose());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const h = await browser.newPage({
    viewport: { width: 320, height: 680 },
    isMobile: true,
    hasTouch: true,
  });
  h.setDefaultTimeout(8000);
  await h.goto(url);
  await h.getByRole("button", { name: "Opret spil" }).click();
  await approve(h);
  const choices = h.getByLabel("Kategori 1", { exact: true });
  await choices.waitFor();
  const names = owner.categories.map((c) => c.kategori);
  for (let i = 1; i <= 9; i++) {
    assert.deepEqual(
      await h
        .getByLabel("Kategori " + i, { exact: true })
        .locator("option")
        .allTextContents(),
      names,
    );
  }
  const last = owner.categories.at(-1);
  await choices.selectOption({ label: last.kategori });
  const tile = h.locator(".tile").first();
  await tile.getByText(last.kategori, { exact: true }).waitFor();
  await h.reload();
  await tile.getByText(last.kategori, { exact: true }).waitFor();
  assert.equal(await choices.inputValue(), last.kategori);
  const counts = await h
    .getByLabel("Niveau 1", { exact: true })
    .locator("option")
    .allTextContents();
  assert.deepEqual(counts, [
    "let · " + last.let.length,
    "middel · " + last.middel.length,
    "svær · " + last.svaer.length,
  ]);
});
