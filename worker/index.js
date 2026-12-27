import { createHash, randomBytes } from "node:crypto";
import bank from "../.generated/bank.json";
import {
  check,
  initial,
  join,
  transition,
  tick,
  missing,
  levels,
  ttl,
} from "../shared/game.js";
const key = () => randomBytes(32).toString("hex");
const digest = (s) => createHash("sha256").update(s).digest("hex");
const clock = () => Date.now();
const failure = (e) => ({
  type: "ERROR",
  code: e.code === "STALE" || e.code === "DENIED" ? e.code : "INVALID",
  message: ["STALE", "INVALID", "DENIED"].includes(e.code)
    ? e.message
    : "Kunne ikke behandle kaldet. Prøv igen.",
});
export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    const origin = req.headers.get("Origin");
    if (origin !== env.ORIGIN && !(path === "/health" && !origin))
      return new Response("Adgang afvist", { status: 403 });
    if (!["/games", "/join", "/health", "/ws"].includes(path))
      return new Response(null, { status: 404 });
    const headers = {
      "Access-Control-Allow-Origin": env.ORIGIN,
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Cache-Control": "no-store",
    };
    if (req.method === "OPTIONS") return new Response(null, { headers });
    const stub = env.GAME.get(env.GAME.idFromName("singleton"));
    const res = await stub.fetch(req);
    if (res.webSocket) return res;
    return new Response(res.body, {
      status: res.status,
      headers: { ...headers, "Content-Type": "application/json" },
    });
  },
};
export class GameRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.store = ctx.storage;
    this.sql = this.store.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS snapshot(id INTEGER PRIMARY KEY, data TEXT); CREATE TABLE IF NOT EXISTS game(id INTEGER PRIMARY KEY, data TEXT); CREATE TABLE IF NOT EXISTS history(host TEXT,q TEXT,PRIMARY KEY(host,q)) WITHOUT ROWID; CREATE TABLE IF NOT EXISTS actions(sender TEXT,id TEXT,PRIMARY KEY(sender,id)) WITHOUT ROWID",
    );
    this.data = JSON.parse(
      this.sql.exec("SELECT data FROM game WHERE id=1").toArray()[0]?.data ||
        "null",
    );
    if (this.data && !this.data.bank)
      this.data.bank = JSON.parse(
        this.sql
          .exec("SELECT data FROM snapshot ORDER BY id")
          .toArray()
          .map((r) => r.data)
          .join(""),
      );
    this.used = new Set(
      this.data
        ? this.sql
            .exec("SELECT q FROM history WHERE host=?", this.data.host)
            .toArray()
            .map((r) => r.q)
        : [],
    );
    this.limits = new Map();
    // En genstart eller tilbageførsel må aldrig lukke det næste spil.
    if (env.MODE === "test" && /^\d+$/.test(env.CLOSE_TEST_RUN)) {
      this.sql.exec(
        "CREATE TABLE IF NOT EXISTS closed_runs(run_id TEXT PRIMARY KEY)",
      );
      if (
        !this.sql
          .exec("SELECT 1 FROM closed_runs WHERE run_id=?", env.CLOSE_TEST_RUN)
          .toArray().length
      ) {
        if (this.g) this.clear();
        this.sql.exec("INSERT INTO closed_runs VALUES (?)", env.CLOSE_TEST_RUN);
      }
    }
    this.refresh(clock());
    this.schedule();
  }
  get g() {
    return this.data?.g;
  }
  sockets() {
    return this.ctx.getWebSockets().filter((s) => s.readyState === 1);
  }
  schedule() {
    if (!this.g) {
      this.store.deleteAlarm();
      return;
    }
    const times = [this.g.activity + ttl, this.g.deadline ?? Infinity];
    for (const s of this.sockets()) {
      const a = s.deserializeAttachment();
      if (a?.at) times.push(a.at + 30000);
    }
    this.store.setAlarm(Math.min(...times));
  }
  clear() {
    this.store.transactionSync(() => {
      this.sql.exec("DELETE FROM game");
      this.sql.exec("DELETE FROM snapshot");
      this.sql.exec("DELETE FROM actions");
    });
    this.data = null;
    this.used.clear();
    for (const s of this.sockets()) s.close(4001, "Spillet er lukket");
    this.schedule();
  }
  save(data, action, question) {
    this.store.transactionSync(() => {
      if (action) this.sql.exec("INSERT INTO actions VALUES (?,?)", ...action);
      if (question)
        this.sql.exec("INSERT INTO history VALUES (?,?)", data.host, question);
      if (
        !this.data ||
        !this.sql.exec("SELECT 1 FROM snapshot LIMIT 1").toArray().length
      ) {
        const text = JSON.stringify(data.bank);
        for (let i = 0; i < text.length; ) {
          let end = Math.min(text.length, i + 250000);
          if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
          this.sql.exec(
            "INSERT INTO snapshot VALUES (?,?)",
            i,
            text.slice(i, end),
          );
          i = end;
        }
      }
      this.sql.exec(
        "INSERT OR REPLACE INTO game VALUES (1,?)",
        JSON.stringify({ ...data, bank: undefined }),
      );
    });
    if (question) this.used.add(question);
    this.data = data;
    this.schedule();
    this.broadcast();
  }
  refresh(now) {
    if (!this.g) return;
    if (now >= this.g.activity + ttl) {
      this.clear();
      return;
    }
    const last = new Map();
    for (const s of this.sockets()) {
      const a = s.deserializeAttachment();
      if (!a) continue;
      if (a.user) last.set(a.user, Math.max(a.at, last.get(a.user) || 0));
      if (now >= a.at + 30000) s.close(4002, "Forbindelsen udløb");
    }
    let g = structuredClone(this.g);
    const cutoff = last.get(g.leaders[g.active]) + 30000;
    if (
      cutoff <= now &&
      cutoff < g.deadline &&
      cutoff > g.deadline - g.minutes * 60000
    ) {
      g.players.find((p) => p.id === g.leaders[g.active]).online = false;
      g = tick(g, cutoff);
    }
    for (const p of g.players) p.online = last.get(p.id) + 30000 > now;
    g = tick(g, now);
    if (
      g.version !== this.g.version ||
      g.players.some((p, i) => p.online !== this.g.players[i].online)
    ) {
      g.version = this.g.version + 1;
      this.save({ ...this.data, g });
    }
  }
  alarm() {
    this.refresh(clock());
    this.schedule();
  }
  state() {
    const g = this.g,
      b = this.data.bank;
    const catalog = b.categories.map((c) => ({
      name: c.kategori,
      ...Object.fromEntries(
        levels.map((l) => [l, c[l].filter((q) => !this.used.has(q.id)).length]),
      ),
    }));
    const visible = ["REVEALED", "SELECT_PIECE"].includes(
      g.previous || g.phase,
    );
    return {
      type: "STATE",
      now: clock(),
      catalog,
      missing: missing(g, b, this.used),
      game: {
        ...g,
        q: g.q && { text: g.q.text, answer: visible ? g.q.answer : undefined },
      },
    };
  }
  send(s, state = this.state()) {
    const a = s.deserializeAttachment();
    if (a?.gameId === this.g.gameId && a.user)
      s.send(JSON.stringify({ ...state, user: a.user }));
  }
  broadcast() {
    const state = this.state();
    for (const s of this.sockets()) {
      try {
        this.send(s, state);
      } catch {
        s.close(1011);
      }
    }
  }
  async fetch(req) {
    const path = new URL(req.url).pathname;
    try {
      const ip = req.headers.get("CF-Connecting-IP") || "local";
      const now = clock();
      this.refresh(now);
      for (const [k, v] of this.limits)
        if (v.until <= now) this.limits.delete(k);
      if (!this.limits.has(ip))
        this.limits.set(ip, { count: 0, until: now + 60000 });
      check(
        ++this.limits.get(ip).count <= 180,
        "For mange kald. Prøv igen om et minut.",
      );
      if (path === "/health" && req.method === "GET")
        return Response.json({
          version: "1.0.3",
          bank: bank.version,
          mode: this.env.MODE,
          active:
            !!this.g &&
            (this.env.MODE !== "test" || this.g.phase !== "FINISHED"),
          ...(this.env.MODE === "local"
            ? { bytes: this.sql.databaseSize }
            : {}),
        });
      if (
        path === "/ws" &&
        req.headers.get("Upgrade")?.toLowerCase() === "websocket"
      ) {
        check(this.sockets().length < 100, "Intet ledigt spil");
        const [client, s] = Object.values(new WebSocketPair());
        this.ctx.acceptWebSocket(s);
        s.serializeAttachment({ at: now });
        if (!this.g) s.close(4001, "Intet aktivt spil");
        else this.schedule();
        return new Response(null, { status: 101, webSocket: client });
      }
      check(
        req.method === "POST" &&
          Number(req.headers.get("Content-Length") ?? Infinity) <= 4096,
      );
      const body = await req.json();
      const time = clock();
      this.refresh(time);
      if (path === "/games") {
        check(
          !this.g || this.g.phase === "FINISHED",
          "Der er allerede et spil i gang",
        );
        check(
          !body.host ||
            (typeof body.host === "string" && /^[a-f0-9]{64}$/.test(body.host)),
          "Ugyldig værtskode",
        );
        const secret = body.host || key(),
          host = digest(secret),
          screen = key(),
          gameId = key();
        if (this.g) this.clear();
        this.used = new Set(
          this.sql
            .exec("SELECT q FROM history WHERE host=?", host)
            .toArray()
            .map((r) => r.q),
        );
        this.save({
          host,
          screen: digest(screen),
          tokens: {},
          bank,
          g: initial(gameId, key(), bank, time),
        });
        return Response.json({ host: secret, screen, gameId });
      }
      check(
        path === "/join" && this.g && body.gameId === this.g.gameId,
        "Linket er udløbet",
      );
      const token = key(),
        id = crypto.randomUUID();
      const g = join(this.g, body.name, body.team, id, time);
      this.save({
        ...this.data,
        g,
        tokens: { ...this.data.tokens, [digest(token)]: id },
      });
      return Response.json({ token });
    } catch (e) {
      return Response.json(failure(e), { status: 400 });
    }
  }
  webSocketMessage(s, raw) {
    try {
      const now = clock();
      this.refresh(now);
      check(
        this.g &&
          s.readyState === 1 &&
          typeof raw === "string" &&
          raw.length <= 8192 &&
          new TextEncoder().encode(raw).length <= 8192,
      );
      const a = s.deserializeAttachment();
      if (!a.window || now >= a.window) {
        a.window = now + 10000;
        a.count = 0;
      }
      if (++a.count > 120) {
        s.close(4003, "For mange beskeder");
        return;
      }
      s.serializeAttachment(a);
      const m = JSON.parse(raw);
      if (!a.user) {
        check(
          m.type === "AUTH" &&
            typeof m.token === "string" &&
            m.gameId === this.g.gameId,
          "Ugyldigt link",
        );
        const h = digest(m.token);
        a.user =
          h === this.data.host
            ? "host"
            : h === this.data.screen
              ? "screen"
              : this.data.tokens[h];
        check(a.user, "Ugyldig adgang");
        a.gameId = m.gameId;
        a.at = now;
        s.serializeAttachment(a);
        this.refresh(now);
        this.send(s);
        this.schedule();
        return;
      }
      check(a.gameId === this.g.gameId);
      if (m.type === "PING") {
        a.at = now;
        s.serializeAttachment(a);
        s.send('{"type":"PONG"}');
        return;
      }
      check(
        typeof m.actionId === "string" &&
          /^[a-zA-Z0-9_-]{1,80}$/.test(m.actionId),
      );
      const pair = [a.user, m.actionId];
      if (
        this.sql
          .exec("SELECT 1 FROM actions WHERE sender=? AND id=?", ...pair)
          .toArray().length
      ) {
        this.send(s);
        return;
      }
      const g = transition(
        this.g,
        m,
        a.user,
        this.data.bank,
        this.used,
        now,
        Math.random(),
        crypto.randomUUID(),
      );
      this.save(
        { ...this.data, g },
        pair,
        m.type === "SELECT_FIELD" ? g.q.id : null,
      );
    } catch (e) {
      if (s.readyState !== 1) return;
      s.send(JSON.stringify(failure(e)));
      if (!s.deserializeAttachment()?.user) s.close(4001, "Adgang afvist");
      else if (this.g) this.send(s);
    }
  }
  webSocketClose(s) {
    try {
      s.close(1000);
    } catch {
      /* Allerede lukket */
    }
    this.refresh(clock());
    this.schedule();
  }
  webSocketError(s) {
    this.webSocketClose(s);
  }
}
