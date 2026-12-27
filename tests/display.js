import test from "node:test";
import assert from "node:assert/strict";
import { server as local, pin } from "./fixture.js";
import { chromium } from "playwright";
test(
  "T11 – 30 deltagervisninger og fællesskærm i Chromium",
  { timeout: 120000 },
  async (t) => {
    const { mf, url } = await local(8795, true);
    const browser = await chromium.launch();
    t.after(async () => {
      await browser.close();
      await mf.dispose();
    });
    const page = await browser.newPage({
      viewport: { width: 1600, height: 1200 },
    });
    await page.goto(url);
    const result = await page.evaluate(async (pin) => {
      const post = async (path, data) =>
        (
          await fetch(path, { method: "POST", body: JSON.stringify(data) })
        ).json();
      const auth = await post("/auth", { pin });
      const { gameId, screen, host } = await post("/games", auth);
      const sockets = new WebSocket(
        location.origin.replace("http", "ws") + "/ws",
      );
      let game;
      sockets.onopen = () =>
        sockets.send(
          JSON.stringify({
            type: "AUTH",
            gameId,
            token: host,
            session: auth.session,
          }),
        );
      sockets.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.game) game = m.game;
      };
      const wait = async (fn) => {
        for (let i = 0; i < 500; i++) {
          if (fn()) return;
          await new Promise((r) => setTimeout(r, 10));
        }
        throw Error("Mangler visning");
      };
      await wait(() => game);
      const frames = [];
      document.body.replaceChildren();
      document.body.style.cssText =
        "max-width:none;width:100%;display:grid;grid-template-columns:repeat(6,1fr)";
      for (let i = 0; i <= 30; i++) {
        const frame = document.createElement("iframe");
        frame.style.cssText = "width:380px;height:520px;zoom:0.36;border:none";
        if (i < 30) {
          const { token } = await post("/join", {
            gameId,
            name: "Deltager " + i,
            team: i < 18 ? "X" : "O",
          });
          localStorage.setItem("/:quiz:" + gameId, token);
        }
        frame.src = "/#spil=" + gameId + (i === 30 ? "&vis=" + screen : "");
        document.body.append(frame);
        frames.push(frame);
        await wait(() => frame.contentDocument?.querySelector(".tile"));
      }
      await wait(() => game.players.filter((p) => p.online).length === 30);
      const times = [],
        boards = frames.map((f) => f.contentDocument.querySelector("#app"));
      let start, minutes;
      const marks = new Map();
      boards.forEach((root, i) =>
        new MutationObserver(() => {
          if (root.innerText.includes(minutes + " min.") && !marks.has(i)) {
            marks.set(i, true);
            requestAnimationFrame(() =>
              requestAnimationFrame(() => {
                times.push(performance.now() - start);
              }),
            );
          }
        }).observe(root, { childList: true }),
      );
      const at = performance.now();
      const ping = setInterval(
        () => sockets.send(JSON.stringify({ type: "PING" })),
        10000,
      );
      for (let i = 0; i < 100; i++) {
        marks.clear();
        minutes = ((i + 1) % 5) + 1;
        start = performance.now();
        sockets.send(
          JSON.stringify({
            type: "EDIT_SETUP",
            session: auth.session,
            gameId,
            roundId: game.roundId,
            expectedVersion: game.version,
            actionId: crypto.randomUUID(),
            payload: { fields: game.fields, minutes },
          }),
        );
        await wait(
          () => times.length === 31 * (i + 1) && game.minutes === minutes,
        );
      }
      clearInterval(ping);
      return {
        duration: performance.now() - at,
        samples: times.length,
        p95: times.sort((a, b) => a - b)[2944],
        max: times.at(-1),
        unique: new Set(
          boards.map((r) => r.querySelector(".board").textContent),
        ).size,
      };
    }, pin);
    console.log(result);
    assert.equal(result.unique, 1);
    assert.equal(result.samples, 3100);
    assert.ok(result.p95 < 2000);
  },
);
