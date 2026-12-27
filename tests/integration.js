import test from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { server as local, pin } from "./fixture.js";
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
  let auth = await request("/auth", { pin });
  const games = await Promise.all([
    request("/games", auth),
    request("/games", auth),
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
        ws.send(
          JSON.stringify(
            token === auth.host ? { ...m, session: auth.session } : m,
          ),
        );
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
  auth = await request("/auth", { host, pin });
  const second = await request("/games", auth);
  gameId = second.gameId;
  const recovered = await connect(host);
  assert.equal(recovered.m.catalog[0].let, 1);
  h = recovered;
  await act(recovered, "END");
  auth = await request("/auth", { pin });
  const other = await request("/games", auth);
  gameId = other.gameId;
  assert.equal((await connect(other.host)).m.catalog[0].let, 2);
});

test("T22 T24 T25 sessionsbevis, kildeblokering, udløb og forældet bekræftelse", async (t) => {
  const { mf, url } = await local(8825, true);
  t.after(() => mf.dispose());
  async function request(path, data, step = 0, source = "one") {
    return (
      await fetch(url + path, {
        method: "POST",
        headers: {
          origin: url,
          "x-step": String(step),
          "x-test-source": source,
        },
        body: JSON.stringify(data),
      })
    ).json();
  }
  const login = (data = {}, step = 0, source) =>
    request("/auth", { pin, ...data }, step, source);
  assert.equal((await login({ pin: pin.slice(1) })).code, "INVALID");
  const a = await login();
  assert.ok(a.session);
  const first = await request("/games", a);
  assert.ok(first.gameId);
  const wrong = "1" + pin.slice(1);
  for (let i = 1; i <= 5; i++)
    assert.equal(
      (await login({ pin: wrong })).code,
      i === 5 ? "LOCKED" : "INVALID",
    );
  assert.equal((await login()).code, "LOCKED");
  const b = await login({}, 0, "two");
  assert.ok(b.session);
  assert.equal(
    (await request("/games", { host: a.host, replace: first.gameId })).code,
    "PIN",
  );
  assert.equal(
    (await request("/games", { host: a.host, session: b.session })).code,
    "PIN",
  );
  const busy = await request("/games", b);
  assert.equal(busy.code, "BUSY");
  assert.equal((await login({}, 890000)).code, "LOCKED");
  assert.ok((await login({}, 11000)).session);
  const second = await request("/games", { ...b, replace: busy.gameId });
  assert.ok(second.gameId && second.gameId !== first.gameId);
  assert.equal(
    (await request("/games", { ...a, replace: first.gameId })).code,
    "BUSY",
  );
  assert.equal(
    (await request("/join", { gameId: first.gameId, team: "X", name: "Tabt" }))
      .type,
    "ERROR",
  );
  const join = await request(
    "/join",
    { gameId: second.gameId, name: "Anna", team: "X" },
    13500000,
  );
  assert.ok(join.token);
  const authSocket = async (session) => {
    const ws = new WebSocket(url.replace("http", "ws") + "/ws", {
      origin: url,
    });
    t.after(() => ws.terminate());
    const reply = new Promise((resolve, reject) => {
      ws.once("message", (m) => resolve(JSON.parse(m)));
      ws.once("error", reject);
    });
    ws.once("open", () =>
      ws.send(
        JSON.stringify({
          type: "AUTH",
          gameId: second.gameId,
          token: b.host,
          session,
        }),
      ),
    );
    return { ws, msg: await reply };
  };
  assert.equal((await authSocket()).msg.code, "PIN");
  const current = await authSocket(b.session);
  assert.equal(current.msg.game.players.length, 1);
  await request(
    "/join",
    { gameId: second.gameId, name: "Bo", team: "O" },
    901000,
  );
  assert.equal(
    (await request("/games", { ...b, replace: second.gameId })).code,
    "PIN",
  );
  assert.equal((await authSocket(b.session)).msg.code, "PIN");
  const renewed = await login({ host: b.host });
  const { msg, ws } = await authSocket(renewed.session);
  assert.equal(msg.game.players.length, 2);
  const denied = new Promise((resolve) =>
    ws.once("message", (m) => resolve(JSON.parse(m))),
  );
  ws.send(
    JSON.stringify({
      type: "END",
      payload: {},
      actionId: "end",
      gameId: second.gameId,
      roundId: msg.game.roundId,
      expectedVersion: msg.game.version,
    }),
  );
  assert.equal((await denied).code, "PIN");
  assert.equal((await request("/games", renewed)).code, "BUSY");
});
