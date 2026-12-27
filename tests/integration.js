import test from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { local } from "../scripts/local.js";
import { setTimeout as delay } from "node:timers/promises";
async function until(fn) {
  for (let i = 0; i < 500; i++) {
    if (fn()) return;
    await delay(5);
  }
  throw Error("Ventetid overskredet: " + fn);
}
test("T01 T02 T06 T08 T09 T11 – SQLite, WebSocket og belastning", async (t) => {
  const { mf, url } = await local(8791, true);
  const clients = [];
  t.after(async () => {
    for (const c of clients) c.ws.terminate();
    await mf.dispose();
  });
  let calls = 0,
    messages = 0;
  const request = async (path, body, step = 0) => {
    calls++;
    return (
      await fetch(url + path, {
        headers: { origin: url, "x-step": String(step) },
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      })
    ).json();
  };
  assert.equal(
    (
      await fetch(url + "/health", {
        headers: { origin: "https://example.org" },
      })
    ).status,
    403,
  );
  const games = await Promise.all([
    request("/games", {}),
    request("/games", {}),
  ]);
  assert.equal(games.filter((g) => g.host).length, 1);
  let { gameId, host, screen } = games.find((g) => g.host);
  async function connect(token) {
    const ws = new WebSocket(url.replace("http", "ws") + "/ws", {
      origin: url,
    });
    calls++;
    const c = {
      ws,
      token,
      errors: [],
      send(m) {
        messages++;
        ws.send(JSON.stringify(m));
      },
    };
    clients.push(c);
    ws.on("open", () => c.send({ type: "AUTH", gameId, token }));
    ws.on("message", (raw) => {
      const m = JSON.parse(raw);
      if (m.type === "STATE") {
        c.g = m.game;
        c.m = m;
        c.time = performance.now();
      }
      if (m.type === "ERROR") c.errors.push(m);
    });
    await until(() => c.g || c.errors.length);
    return c;
  }
  let h = await connect(host);
  const s = await connect(screen);
  assert.equal((await connect("bad")).errors.length, 1);
  const join = (i) =>
    request("/join", { gameId, name: "P" + i, team: i < 18 ? "X" : "O" });
  const players = [];
  for (let i = 0; i < 30; i++)
    players.push(await connect((await join(i)).token));
  assert.equal((await join(30)).type, "ERROR");
  await until(() => h.g.players.filter((p) => p.online).length === 30);
  const [x, y] = players,
    o = players[18];
  const msg = (type, payload = {}) => ({
    type,
    payload,
    gameId,
    roundId: h.g.roundId,
    expectedVersion: h.g.version,
    actionId: crypto.randomUUID(),
  });
  async function act(c, type, payload = {}) {
    const m = msg(type, payload),
      n = c.errors.length;
    c.send(m);
    await until(() => h.g.version > m.expectedVersion || c.errors.length > n);
    assert.equal(c.errors.length, n, JSON.stringify(c.errors.at(-1)));
  }
  async function reject(c, m) {
    const n = c.errors.length;
    c.send(m);
    await until(() => c.errors.length > n);
  }
  await act(y, "SWITCH_TEAM", { team: "O" });
  await act(y, "SWITCH_TEAM", { team: "X" });
  await reject(s, msg("SAVE_SETUP"));
  await act(h, "SET_LEADER", { team: "X", id: x.m.user });
  await act(h, "SET_LEADER", { team: "O", id: o.m.user });
  const samples = [],
    start = performance.now(),
    before = await request("/health"),
    prev = calls,
    count = messages;
  for (let i = 0; i < 100; i++) {
    const a = msg("EDIT_SETUP", { fields: h.g.fields, minutes: (i % 5) + 1 });
    const at = performance.now();
    h.send(a);
    await until(() =>
      [h, s, ...players].every((c) => c.g.version === a.expectedVersion + 1),
    );
    for (const c of [s, ...players]) {
      samples.push(c.time - at);
      assert.deepEqual(c.g.fields, h.g.fields);
      assert.equal(c.g.minutes, (i % 5) + 1);
    }
  }
  const ms = performance.now() - start;
  const after = await request("/health");
  console.log({
    ms,
    p95: samples.sort((a, b) => a - b)[2944],
    max: samples.at(-1),
    samples: samples.length,
    bytes: [before.bytes, after.bytes],
    http: calls - prev,
    ws: messages - count,
    setupCalls: prev,
    setupMessages: count,
  });
  assert.ok(samples[2944] < 2000);
  await act(h, "EDIT_SETUP", { fields: h.g.fields, minutes: 1 });
  await act(h, "SAVE_SETUP");
  await act(h, "START");
  await reject(y, msg("SWITCH_TEAM", { team: "O" }));
  await reject(o, msg("SELECT_FIELD", { field: 0 }));
  await reject(h, msg("SELECT_FIELD", { field: 0 }));
  await reject(x, { ...msg("SELECT_FIELD", { field: 0 }), roundId: "forkert" });
  const a = msg("SELECT_FIELD", { field: 0 });
  x.send(a);
  x.send(a);
  x.send({ ...a, actionId: "b", payload: { field: 1 } });
  await until(() => x.errors.length === 2 && x.errors.at(-1)?.code === "STALE");
  assert.equal(x.g.version, a.expectedVersion + 1);
  assert.equal(x.g.q.answer, undefined);
  await request("/health", null, 15000);
  x.ws.close();
  await until(() => h.g.phase === "PAUSED");
  assert.ok(Math.abs(h.g.remaining - 45000) < 2000);
  const x2 = await connect(x.token);
  assert.equal(x2.g.players.length, 30);
  assert.equal(x2.g.q.text, x.g.q.text);
  await until(() => h.g.version === x2.g.version);
  await act(h, "RESUME");
  await request("/health", null, 16000);
  await until(() => s.ws.readyState === 3);
  const h2 = await connect(host);
  await request("/health", null, 15000);
  await until(() => h2.g.phase === "PAUSED");
  assert.ok(h2.g.remaining > 12000);
  await request("/health", null, 14400000);
  assert.equal((await join(0)).type, "ERROR");
  const second = await request("/games", { host });
  gameId = second.gameId;
  const recovered = await connect(host);
  assert.equal(recovered.m.catalog[0].let, 1);
  h = recovered;
  await act(recovered, "END");
  const other = await request("/games", {});
  gameId = other.gameId;
  assert.equal((await connect(other.host)).m.catalog[0].let, 2);
});
