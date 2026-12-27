import test from "node:test";
import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { setTimeout as wait } from "node:timers/promises";
import { server as local, approve } from "./fixture.js";

const button = (p, name) => p.getByRole("button", { name, exact: true });
const click = (p, name) => button(p, name).click();
const visible = (p, text) =>
  p.getByText(text, { exact: true }).first().waitFor();
const choose = (p, i) => p.locator(".tile").nth(i).click();
async function setup(t, port) {
  const { mf, url } = await local(port, true);
  t.after(() => mf.dispose());
  const chrome = await chromium.launch(),
    safari = await webkit.launch();
  t.after(async () => {
    await Promise.all([chrome.close(), safari.close()]);
  });
  const page = async (width, engine = chrome) => {
    const p = await engine.newPage({
      viewport: { width, height: 700 },
      isMobile: width < 600,
      hasTouch: width < 600,
    });
    p.setDefaultTimeout(6000);
    return p;
  };
  const h = await page(920),
    x = await page(320, safari),
    o = await page(1100),
    s = await page(1280),
    a = await page(360),
    b = await page(375);
  const all = (fn) => Promise.all([h, x, o, s, a, b].map(fn));
  await h.goto(url);
  await click(h, "Opret spil");
  await approve(h);
  const link = await h.getByText("Deltag selv").getAttribute("href");
  await s.goto(await h.getByText("Fælles skærm").getAttribute("href"));
  for (const [p, name, team] of [
    [x, "Anna", "X"],
    [o, "Bo", "O"],
    [a, "Carl", "X"],
    [b, "Dina", "O"],
  ]) {
    await p.goto(link);
    await p.getByPlaceholder("Dit navn").fill(name);
    await click(p, "Hold " + team);
    await h
      .locator(".teams")
      .getByText(name, { exact: true })
      .and(h.locator(".card > div"))
      .waitFor();
    if (p === x || p === o) {
      await h.getByLabel("Leder " + team).selectOption({ label: name });
      await visible(s, name + " · leder");
    }
  }
  async function start() {
    await click(h, "Gem opsætning");
    await click(h, "Start");
    await all((p) => visible(p, "Hold X har turen"));
  }
  await start();
  return { h, x, o, s, a, b, all, start };
}
async function reveal(p) {
  await click(p, "Vi har et svar");
  await click(p, "Se svar");
  await button(p, "Korrekt svar").waitFor();
}
test("T12 synlige svarknapper ved 320 og 1100 px", async (t) => {
  const { x, o, s, all } = await setup(t, 8796);
  for (const [p, i, correct] of [
    [x, 0, true],
    [o, 3, false],
  ]) {
    await choose(p, i);
    await reveal(p);
    for (const label of ["Korrekt svar", "Forkert svar"]) {
      const n = button(p, label);
      assert.equal(await n.innerText(), label);
      assert.ok(
        await n.evaluate((e) => {
          const css = getComputedStyle(e);
          const light = (color) =>
            color
              .match(/\d+/g)
              .slice(0, 3)
              .map((v) => v / 255)
              .map((v) =>
                v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
              )
              .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
          const colors = [light(css.color), light(css.backgroundColor)].sort(
            (a, b) => a - b,
          );
          return (
            (colors[1] + 0.05) / (colors[0] + 0.05) >= 4.5 &&
            e.scrollWidth <= e.clientWidth &&
            e.scrollHeight <= e.clientHeight &&
            e.getBoundingClientRect().right <= innerWidth
          );
        }),
      );
    }
    assert.equal(await button(p === x ? o : x, "Korrekt svar").count(), 0);
    await click(p, correct ? "Korrekt svar" : "Forkert svar");
    await all((p) =>
      visible(p, correct ? "Hold O har turen" : "Hold X har turen"),
    );
    await all((p) => checkTiles(p, "X--------"));
    assert.equal(
      await s.locator(".tile strong").nth(i).textContent(),
      correct ? "X" : String(i + 1),
    );
  }
});
test(
  "T13 synligt ur, fem sekunders pause, facit og reelt udløb",
  { timeout: 115000 },
  async (t) => {
    const { h, x, o, s, all } = await setup(t, 8797);
    const times = () => all((p) => p.locator("#timer").innerText());
    const same = async (value) =>
      assert.ok((await times()).every((time) => time === value));
    await choose(x, 0);
    await all((p) => visible(p, "Tid tilbage"));
    await same("01:00");
    await all((p) =>
      p.evaluate(() => {
        const q = document.querySelector(".prompt p");
        q.textContent = q.textContent.repeat(150);
        window.scrollTo(0, document.body.scrollHeight);
      }),
    );
    await wait(1400);
    await all(async (p) =>
      assert.ok(
        await p.locator("#clock").evaluate((e) => {
          const r = e.getBoundingClientRect();
          return (
            r.top >= 0 &&
            r.bottom <= innerHeight &&
            e.contains(document.elementFromPoint(innerWidth / 2, r.top + 10))
          );
        }),
      ),
    );
    assert.ok((await times()).every((v) => /^00:5[0-9]$/.test(v)));
    await click(h, "Pause");
    await all((p) => visible(p, "Pause · Hold X"));
    const frozen = await s.locator("#timer").innerText();
    await wait(5100);
    await same(frozen);
    await click(h, "Genoptag");
    await all((p) => visible(p, "Hold X har turen"));
    await wait(1200);
    assert.ok((await times()).every((v) => v < frozen));
    await click(x, "Vi har et svar");
    await all((p) => visible(p, "Sig svaret højt"));
    const stopped = await s.locator("#timer").innerText();
    await click(h, "Pause");
    await visible(s, "Pause · Hold X");
    await click(h, "Genoptag");
    await click(x, "Se svar");
    const capital = (await s.locator(".prompt p").first().innerText()).includes(
      "Norge",
    )
      ? "Oslo"
      : "Stockholm";
    await all((p) => visible(p, "Facit · " + capital));
    await wait(1250);
    await same(stopped);
    await click(x, "Korrekt svar");
    await choose(o, 1);
    await all((p) => visible(p, "Hold O har turen"));
    await s.locator(".prompt").waitFor();
    await s
      .getByText("Hold X har turen", { exact: true })
      .waitFor({ timeout: 66000 });
    await all((p) => visible(p, "Hold X har turen"));
    await same("00:00");
    await wait(1000);
    await all(async (p) => {
      await visible(p, "Hold X har turen");
      await checkTiles(p, "X--------");
    });
  },
);
test("T14 T15 X og O vinder, genopkobling, nyt spil og manuel afslutning", async (t) => {
  const { h, x, o, s, all, start } = await setup(t, 8798);
  for (const team of ["X", "O"]) {
    const sequence = team === "X" ? [0, 3, 1, 4, 2] : [0, 3, 1, 4, 8, 5];
    for (const [i, n] of sequence.entries()) {
      const p = i % 2 ? o : x;
      await choose(p, n);
      await reveal(p);
      await click(p, "Korrekt svar");
    }
    const title = "Hold " + team + " har vundet!";
    const verify = async (p) => {
      await p.getByRole("heading", { name: title, exact: true }).waitFor();
      // Ved genopkobling kan STATE erstatte hele pladen. Læs felter og
      // beregnede stilarter i samme browseropgave, mens elementerne er monteret.
      const snapshot = await p.evaluate(() => {
        const tiles = Array.from(document.querySelectorAll(".tile"));
        return {
          result: document.querySelector("#result[role=status]").textContent,
          clock: document.querySelector("#clock").getClientRects().length,
          text: document.querySelector("main").innerText,
          marked: tiles.flatMap((e, i) => (e.matches(".win") ? [i] : [])),
          frames: tiles
            .filter((e) => e.matches(".win"))
            .map((e) => getComputedStyle(e).borderStyle),
          pieces: Array.from(
            document.querySelectorAll(".win strong"),
            (e) => e.textContent,
          ),
          enabled: document.querySelectorAll(".tile:enabled").length,
        };
      });
      assert.equal(snapshot.result, title);
      assert.equal(snapshot.clock, 0);
      assert.doesNotMatch(snapshot.text, /har turen|aktiv leder/);
      assert.deepEqual(snapshot.marked, team === "X" ? [0, 1, 2] : [3, 4, 5]);
      assert.deepEqual(snapshot.frames, ["double", "double", "double"]);
      assert.deepEqual(snapshot.pieces, [team, team, team]);
      assert.equal(snapshot.enabled, 0);
    };
    await all(verify);
    await s.reload();
    await verify(s);
    await (team === "X" ? x : o).reload();
    await all(verify);
    await click(h, "Nyt spil");
    await all(async (p) => {
      await visible(p, "Gør klar til spil");
      assert.equal(await p.locator(".win,.victory").count(), 0);
      assert.equal(await p.locator("#result").textContent(), "");
    });
    if (team === "X") {
      for (const n of sequence) {
        await h.getByLabel("Niveau " + (n + 1)).selectOption("middel");
        await s.locator(".tile").nth(n).getByText("middel").waitFor();
      }
      await start();
    }
  }
  h.once("dialog", (d) => d.accept());
  await click(h, "Afslut spil");
  await all(async (p) => {
    await visible(p, "Afsluttet uden vinder");
    assert.equal(await p.locator(".win,.victory").count(), 0);
    assert.doesNotMatch(await p.locator("body").textContent(), /har vundet/);
  });
});

async function checkTiles(p, expected) {
  const tiles = await p.evaluate(() => {
    const luminance = (color) =>
      color
        .match(/\d+/g)
        .slice(0, 3)
        .map((v) => v / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    return Array.from(document.querySelectorAll(".tile"), (tile) => {
      const piece = tile.querySelector(".piece");
      const category = tile.querySelector("span");
      const difficulty = tile.querySelector("small");
      const background = luminance(getComputedStyle(tile).backgroundColor);
      const content = [category, difficulty, ...(piece ? [piece] : [])];
      return {
        mark: piece?.innerText ?? "-",
        label: tile.getAttribute("aria-label"),
        category: category.innerText,
        difficulty: difficulty.innerText,
        size: piece ? parseFloat(getComputedStyle(piece).fontSize) : null,
        contrast: Math.min(
          ...content.map(
            (e) =>
              (background + 0.05) /
              (luminance(getComputedStyle(e).color) + 0.05),
          ),
        ),
        bounds: content.map((e) => [
          e.scrollHeight,
          e.clientHeight,
          e.scrollWidth,
          e.clientWidth,
        ]),
        fits:
          content.every(
            (e) =>
              e.clientHeight > 0 &&
              e.scrollWidth <= e.clientWidth + 1 &&
              e.scrollHeight <= e.clientHeight + 1,
          ) && tile.getBoundingClientRect().right <= innerWidth + 1,
      };
    });
  });
  assert.equal(tiles.map((t) => t.mark).join(""), expected);
  const role = (await p.locator("body.screen").count()) ? "group" : "button";
  for (const [i, tile] of tiles.entries()) {
    const owner = expected[i] === "-" ? "Ledigt" : "Hold " + expected[i];
    assert.ok(tile.category);
    assert.match(tile.difficulty, /^(let|middel|svær)/);
    const name = [
      "Felt " + (i + 1),
      owner,
      tile.category,
      tile.difficulty,
    ].join(", ");
    assert.ok(
      tile.label === name || tile.label === name + ", Vinderlinje",
      tile.label,
    );
    assert.ok(tile.fits && tile.contrast >= 4.5, JSON.stringify(tile));
    if (expected[i] !== "-") assert.ok(tile.size >= 40);
  }
  assert.equal(
    await p
      .getByRole(role, { name: /^Felt [1-9], (Hold [XO]|Ledigt), / })
      .count(),
    9,
  );
}

test("T16 brikker på seks visninger, flytning, genindlæsning og nulstilling", async (t) => {
  const { h, x, o, all } = await setup(t, 8799);
  const board = Array(9).fill("-");
  const verify = () => all((p) => checkTiles(p, board.join("")));
  await verify();
  for (const [turn, index] of [0, 3, 1, 5, 8, 6].entries()) {
    const player = turn % 2 ? o : x;
    await choose(player, index);
    await reveal(player);
    await click(player, "Korrekt svar");
    board[index] = turn % 2 ? "O" : "X";
    await all((p) =>
      visible(p, turn % 2 ? "Hold X har turen" : "Hold O har turen"),
    );
    await verify();
  }
  assert.equal(board.join(""), "XX-O-OO-X");
  await choose(x, 2);
  await reveal(x);
  await click(x, "Korrekt svar");
  await all((p) => visible(p, "Vælg en af holdets brikker"));
  await verify();
  // Registrér hver synlig plade fra valg af kilde til afsluttet træk.
  await all((p) =>
    p.evaluate(() => {
      window.boards = [];
      const observer = new MutationObserver(() => {
        const view = Array.from(
          document.querySelectorAll(".tile"),
          (e) => e.querySelector(".piece")?.textContent ?? "-",
        ).join("");
        window.boards.push(view);
      });
      observer.observe(document.querySelector("#app"), {
        childList: true,
        subtree: true,
      });
    }),
  );
  await choose(x, 8);
  board[8] = "-";
  board[2] = "X";
  await all(async (p) => {
    await visible(p, "Hold X har vundet!");
    const states = await p.evaluate(() => window.boards);
    assert.ok(
      states.length > 0 && states.every((v) => v === "XXXO-OO--"),
      JSON.stringify(states),
    );
    assert.deepEqual(await p.locator(".win .piece").allTextContents(), [
      "X",
      "X",
      "X",
    ]);
  });
  await verify();
  await all((p) => p.reload());
  await all((p) => visible(p, "Hold X har vundet!"));
  await verify();
  await click(h, "Nyt spil");
  await all((p) => visible(p, "Gør klar til spil"));
  board.fill("-");
  await verify();
});

for (const undo of [true, false]) {
  test(
    undo
      ? "T17 samme hold kan vælge igen efter Fortryd"
      : "T18 forkert svar frigiver straks feltet til modstanderen",
    async (t) => {
      const { h, x, o, s, all } = await setup(t, undo ? 8801 : 8802);
      // Begge hold har allerede en brik, når vi afprøver frigivelsen.
      for (const [p, index] of [
        [x, 1],
        [o, 2],
      ]) {
        await choose(p, index);
        await reveal(p);
        await click(p, "Korrekt svar");
      }
      const before = "-XO------";
      const open = async (p, index) => {
        await choose(p, index);
        await all(async (page) => {
          await page.locator(".prompt").waitFor();
          await visible(page, "01:00");
          assert.equal(
            await page
              .locator(".tile")
              .nth(index)
              .evaluate((e) => e.classList.contains("target")),
            true,
          );
          assert.equal(await page.locator(".release").count(), 0);
        });
        const questions = await all((page) =>
          page.locator(".prompt p").first().innerText(),
        );
        assert.equal(new Set(questions).size, 1);
        return questions[0];
      };
      const release = async (p, team, exhausted) => {
        if (undo) await click(p, "Fortryd");
        else {
          await reveal(p);
          if (!exhausted) {
            // Simulér både en genlevering og et ekstra tryk med ny identitet.
            await p.evaluate(() => {
              const original = WebSocket.prototype.send;
              WebSocket.prototype.send = function (data) {
                const m = JSON.parse(data);
                original.call(this, data);
                if (m.type === "JUDGE" && !m.payload.correct) {
                  WebSocket.prototype.send = original;
                  original.call(this, data);
                  original.call(
                    this,
                    JSON.stringify({ ...m, actionId: crypto.randomUUID() }),
                  );
                }
              };
            });
          }
          await click(p, "Forkert svar");
        }
        await all(async (page) => {
          await visible(page, "Hold " + team + " har turen");
          await page.locator(".release").waitFor();
          assert.match(
            await page.locator(".release").innerText(),
            exhausted ? /Felt 1 mangler spørgsmål/ : /Felt 1 kan vælges igen/,
          );
          assert.equal(await page.locator(".target,.prompt").count(), 0);
          assert.equal(await page.locator("#clock").isVisible(), false);
          await checkTiles(page, before);
          const active = page === (team === "X" ? x : o);
          assert.equal(
            await page.locator(".tile:enabled").count(),
            active ? (exhausted ? 6 : 7) : 0,
          );
          if (page !== s)
            assert.equal(
              await page.locator(".tile").first().isEnabled(),
              active && !exhausted,
            );
        });
      };
      const first = await open(x, 0);
      await visible(x, "00:59");
      await release(x, undo ? "X" : "O", false);
      const second = await open(undo ? x : o, 0);
      assert.notEqual(first, second);
      await release(undo ? x : o, "X", true);
      // X kan fortsætte et andet sted uden at afvente værten.
      await open(x, 3);
      await click(x, "Fortryd");
      await all((page) => page.locator(".release").waitFor());
      const picker = h.getByLabel("Skift felt 1", { exact: true });
      if (!(await picker.isVisible()))
        await h.getByText("Skift kategori eller niveau").click();
      const category = undo ? "Geografi" : "Musik";
      await picker.selectOption({
        label: category + (undo ? " · middel" : " · let"),
      });
      await all(async (page) => {
        const tile = page.locator(".tile").first();
        await tile.getByText(category, { exact: true }).waitFor();
        await tile
          .getByText(undo ? "middel" : "let", { exact: true })
          .waitFor();
        await checkTiles(page, before);
      });
      const third = await open(x, 0);
      assert.ok(![first, second].includes(third));
    },
  );
}

test("T19 eget hold og tur ved rulning, pause og genopkobling", async (t) => {
  const { h, x, o, s, a, b, all } = await setup(t, 8819);
  const players = [
    [x, "X"],
    [o, "O"],
    [a, "X"],
    [b, "O"],
  ];
  async function checkStatus(team) {
    for (const p of [h, s]) {
      assert.equal(await p.getByText(/^Du er på hold/).count(), 0);
    }
    await Promise.all(
      players.map(async ([p, own]) => {
        await visible(p, "Du er på hold " + own);
        await visible(p, "Hold " + team + " har turen");
        await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await p.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => resolve())),
        );
        for (const id of ["#own-team", "#turn"]) {
          assert.ok(
            await p.locator(id).evaluate((e) => {
              const r = e.getBoundingClientRect();
              return (
                r.width > 0 &&
                r.height > 0 &&
                r.left >= 0 &&
                r.right <= innerWidth &&
                r.top >= 0 &&
                r.bottom <= innerHeight &&
                e.contains(
                  document.elementFromPoint(
                    r.left + r.width / 2,
                    r.top + r.height / 2,
                  ),
                )
              );
            }),
            id + " på hold " + own,
          );
        }
      }),
    );
  }
  await checkStatus("X");
  for (const [p] of players)
    await p.setViewportSize({ width: 320, height: 640 });
  await checkStatus("X");
  await choose(x, 0);
  await all((p) => p.locator(".prompt").waitFor());
  await checkStatus("X");
  await reveal(x);
  await all((p) => p.getByText(/^Facit/).waitFor());
  await checkStatus("X");
  await click(x, "Forkert svar");
  await checkStatus("O");
  await choose(o, 1);
  await all((p) => p.locator(".prompt").waitFor());
  await click(h, "Pause");
  await all((p) => visible(p, "Pause · Hold O"));
  await checkStatus("O");
  await a.reload();
  await visible(a, "Pause · Hold O");
  await checkStatus("O");
  await click(h, "Genoptag");
  await button(o, "Vi har et svar").waitFor();
  await checkStatus("O");
});

test("T20 T21 T23 gentagne skift, Ved ikke og tab af brik på seks skærme", async (t) => {
  const { h, x, o, all } = await setup(t, 8822);
  async function edit(label) {
    const picker = h.getByLabel("Skift felt 1", { exact: true });
    if (!(await picker.isVisible()))
      await h.getByText("Skift kategori eller niveau").click();
    await picker.selectOption({ label });
    const [name, level] = label.split(" · ");
    await all(async (p) => {
      await p
        .locator(".tile")
        .first()
        .getByText(name, { exact: true })
        .waitFor();
      await p
        .locator(".tile")
        .first()
        .getByText(level, { exact: true })
        .waitFor();
      assert.equal(await p.locator(".tile").count(), 9);
    });
    assert.equal(await h.getByLabel(/^Skift felt /).count(), 9);
  }
  await edit("Musik · middel");
  await edit("Musik · svær");
  await h.reload();
  await visible(h, "Hold X har turen");
  await edit("Geografi · let");
  for (const [p, n] of [
    [x, 0],
    [o, 3],
    [x, 1],
    [o, 5],
  ]) {
    await choose(p, n);
    await reveal(p);
    await click(p, "Korrekt svar");
  }
  await choose(x, 2);
  await button(x, "Ved ikke").waitFor();
  assert.equal(await button(o, "Ved ikke").count(), 0);
  const old = await x.locator(".prompt p").first().innerText();
  await button(x, "Ved ikke").evaluate((e) => {
    e.click();
    e.click();
  });
  await all(async (p) => {
    await visible(p, "Hold O har turen");
    await checkTiles(p, "XX-O-O---");
    assert.equal(await p.locator("#clock").isVisible(), false);
  });
  await choose(o, 2);
  await button(o, "Ved ikke").waitFor();
  assert.notEqual(await o.locator(".prompt p").first().innerText(), old);
  await click(o, "Ved ikke");
  await choose(x, 8);
  await reveal(x);
  await click(x, "Korrekt svar");
  await choose(o, 4);
  await click(o, "Ved ikke");
  await choose(x, 7);
  await click(x, "Ved ikke");
  await all(async (p) => {
    await visible(p, "Hold X skal fjerne én af sine tre brikker");
    assert.equal(await p.locator(".removable").count(), 3);
    assert.equal(await p.locator(".tile:enabled").count(), p === x ? 3 : 0);
  });
  await x.reload();
  await visible(h, "Pause · Hold X");
  await visible(x, "Pause · Hold X");
  await click(h, "Genoptag");
  await choose(x, 8);
  await all(async (p) => {
    await visible(p, "Hold O har turen");
    await checkTiles(p, "XX-O-O---");
  });
});
test("T22 T24 pinkode, annullering og udskiftning under pause", async (t) => {
  const { h, x, all } = await setup(t, 8823);
  const second = await h
    .context()
    .browser()
    .newPage({ viewport: { width: 320, height: 680 } });
  second.setDefaultTimeout(7000);
  await second.goto(new URL(h.url()).origin);
  await click(second, "Opret spil");
  const input = second.getByLabel("Værts-PIN", { exact: true });
  assert.equal(await input.getAttribute("type"), "password");
  assert.equal(await input.getAttribute("inputmode"), "numeric");
  await input.fill("1");
  await click(second, "Godkend");
  await visible(second, "Indtast præcis seks cifre.");
  await click(second, "Annuller");
  await click(second, "Opret spil");
  await approve(second);
  await visible(second, "Luk eksisterende spil og opret nyt");
  await click(second, "Annuller");
  await choose(x, 0);
  await click(h, "Pause");
  await visible(x, "Pause · Hold X");
  await click(second, "Opret spil");
  await click(second, "Luk og opret nyt");
  await visible(second, "Gør klar til spil");
  await checkTiles(second, "---------");
  await all((p) => visible(p, "Spillet er lukket, eller adgangen er udløbet."));
});
