import test from "node:test";
import assert from "node:assert/strict";
import { bank, validate } from "../scripts/bank.js";
import {
  initial,
  transition,
  join,
  tick,
  win,
  lines,
  ttl,
  schema,
} from "../shared/game.js";
const b = bank();
let g, u, now;
function reset() {
  now = 100;
  u = new Set();
  g = initial("g", "r", b, now);
  for (const t of ["X", "O"]) {
    g = join(g, t, t, t, now);
    g.players.at(-1).online = true;
  }
}
function act(
  type,
  payload = {},
  user = schema[type][0] === "host" ? "host" : g.active,
) {
  g = transition(
    g,
    {
      type,
      payload,
      gameId: "g",
      roundId: g.roundId,
      expectedVersion: g.version,
    },
    user,
    b,
    u,
    now,
    0,
    "r2",
  );
  if (type === "SELECT_FIELD") u.add(g.q.id);
}
function start(minutes = 1) {
  reset();
  act("EDIT_SETUP", { fields: g.fields, minutes });
  for (const team of ["X", "O"]) act("SET_LEADER", { team, id: team });
  act("SAVE_SETUP");
  act("START");
}
const field = (field) => act("SELECT_FIELD", { field });
function answer(correct = true) {
  act("ANSWER_READY");
  act("REVEAL");
  act("JUDGE", { correct });
}
function full() {
  start();
  for (const n of [0, 3, 1, 5, 8, 6]) {
    field(n);
    answer();
  }
  field(2);
  answer();
}
const board = () => g.fields.map((f) => f.piece || "-").join("");
test("T01 navne og skift", () => {
  reset();
  for (const name of [" ", " x "])
    assert.throws(() => join(g, name, "X", "a", now));
  act("SWITCH_TEAM", { team: "O" });
  assert.equal(g.players[0].team, "O");
  start();
  assert.throws(() => act("SWITCH_TEAM", { team: "O" }));
});
test("T02 opsætning", () => {
  reset();
  assert.throws(() =>
    act("EDIT_SETUP", { fields: g.fields.slice(1), minutes: 1 }),
  );
  assert.throws(() => act("SAVE_SETUP", {}, "X"));
  act("SAVE_SETUP");
  assert.throws(() => act("START"));
  for (const team of ["X", "O"]) act("SET_LEADER", { team, id: team });
  for (const q of b.categories[0].let) u.add(q.id);
  assert.throws(() => act("START"));
  for (let i = 1; i <= 5; i++) {
    start(i);
    field(2);
    assert.equal(g.deadline - now, i * 60000);
  }
});
test("T03 alle linjer", () => {
  for (const t of ["X", "O"])
    for (const line of lines) {
      const a = [];
      line.forEach((i) => (a[i] = t));
      assert.deepEqual(win(a, t), line);
    }
  start();
  for (const i of [0, 3, 1, 4, 2]) {
    field(i);
    answer();
  }
  assert.equal(g.winner, "X");
  assert.deepEqual(g.line, [0, 1, 2]);
  assert.throws(() => field(7));
});
test("T04 flytning", () => {
  full();
  assert.throws(() => act("MOVE_PIECE", { field: 3 }));
  act("MOVE_PIECE", { field: 8 });
  assert.equal(board(), "XXXO-OO--");
  assert.equal(g.winner, "X");
});
test("T05 tid og fortrydelse", () => {
  for (const delta of [-1, 0, 1]) {
    start();
    field(0);
    now = g.deadline + delta;
    if (delta < 0) {
      answer(false);
    } else {
      assert.throws(() => act("ANSWER_READY"));
      g = tick(g, now);
    }
    assert.equal(g.active, "O");
    assert.equal(board(), "---------");
    assert.throws(() => act("UNDO", {}, "X"));
  }
  start();
  u.add(b.categories[0].let[1].id);
  field(0);
  now++;
  act("UNDO");
  assert.throws(() => field(0));
  field(1);
  assert.equal(g.deadline - now, 60000);
  act("ANSWER_READY");
  act("REVEAL");
  act("UNDO");
  assert.equal(u.size, 3);
  full();
  act("UNDO");
  assert.equal(board(), "XX-O-OO-X");
  assert.equal(u.size, 7);
});
test("T06 pause og genindlæsning", () => {
  start();
  field(1);
  now += 15000;
  g.players[0].online = false;
  g = tick(g, now);
  assert.equal(g.remaining, 45000);
  assert.throws(() => act("RESUME"));
  g = JSON.parse(JSON.stringify(g));
  g.players.push({ team: "X", id: "ny", online: true });
  act("SET_LEADER", { team: "X", id: "ny" });
  now += 200000;
  assert.throws(() => act("RESUME", {}, "ny"));
  act("RESUME");
  assert.equal(g.deadline - now, 45000);
  assert.throws(() => act("ANSWER_READY"));
  act("ANSWER_READY", {}, "ny");
  act("PAUSE");
  act("RESUME");
  assert.equal(g.phase, "ANSWER_READY");
});
test("T07 bank og udtømning", () => {
  assert.throws(() => validate({ fil: "{" }), /fil.*JSON/);
  const files = b.categories.map((c) =>
    JSON.stringify({
      kategori: c.kategori,
      let: [{ sporgsmaal: c.let[0].text, svar: "rettet" }],
      middel: [],
      svaer: [],
    }),
  );
  const obj = JSON.parse(files[0]);
  obj.middel = obj.let;
  obj.let = [];
  files[0] = JSON.stringify(obj);
  assert.equal(
    validate(files).categories[0].middel[0].id,
    b.categories[0].let[0].id,
  );
  obj.middel.push({
    ...obj.middel[0],
    sporgsmaal: " " + obj.middel[0].sporgsmaal.toUpperCase(),
  });
  files[0] = JSON.stringify(obj);
  assert.throws(() => validate(files), /0 .*middel .*2.*dublet/);
  start();
  field(1);
  answer();
  field(0);
  answer(false);
  const rest = structuredClone(g.fields.slice(1));
  u.add(b.categories[0].middel[1].id);
  act("CHANGE_FIELD", { field: 0, level: "middel", category: "Geografi" });
  field(0);
  act("UNDO");
  act("CHANGE_FIELD", { field: 0, level: "let", category: "Musik" });
  assert.deepEqual(g.fields.slice(1), rest);
});
test("T08 ny runde og udløb", () => {
  for (const keep of [true, false]) {
    start();
    u.add(b.categories[0].let[1].id);
    field(0);
    answer();
    act("CHANGE_FIELD", { field: 0, level: "let", category: "Musik" });
    act("END");
    act("NEW_GAME", { keep });
    assert.equal(g.fields[0].category, keep ? "Musik" : "Geografi");
    assert.equal(board(), "---------");
    assert.equal(g.active, "X");
    assert.equal(g.roundId, "r2");
    assert.equal(tick(g, g.activity + ttl), null);
  }
});

test("T07 omformulering med id-kort og tomme niveauer", () => {
  const files = b.categories.map((c) =>
    JSON.stringify({
      kategori: c.kategori,
      let: [{ sporgsmaal: c.let[0].text + " Ny formulering", svar: "svar" }],
      middel: [],
      svaer: [],
    }),
  );
  const newId = validate(files).categories[0].let[0].id,
    oldId = b.categories[0].let[0].id;
  assert.notEqual(newId, oldId);
  const category = validate(files, { [newId]: oldId }).categories[0];
  assert.equal(category.let[0].id, oldId);
  assert.deepEqual(category.svaer, []);
});

test("T09 ingen logning af roller og ingen nøgler i webkoden", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  for (const dir of ["worker", "web", "shared"]) {
    for (const file of readdirSync(dir)) {
      const source = readFileSync(dir + "/" + file, "utf8");
      assert.doesNotMatch(
        source,
        /console\.|CLOUDFLARE_API_TOKEN|BEGIN PRIVATE KEY|[a-f0-9]{64}/,
      );
    }
  }
});

for (const team of ["X", "O"])
  for (const line of lines)
    for (const moving of [false, true]) {
      test(
        "T14 " +
          team +
          " " +
          line.join("-") +
          (moving ? " flytning" : " placering"),
        () => {
          start();
          g.active = team;
          const [a, b, target] = line;
          const source = g.fields.find((f) => !line.includes(f.index)).index;
          for (const i of [a, b, ...(moving ? [source] : [])])
            g.fields[i].piece = team;
          g.before = g.fields.map((f) => f.piece);
          field(target);
          const deadline = g.deadline;
          act("ANSWER_READY");
          act("REVEAL");
          if (moving) {
            act("JUDGE", { correct: true });
            assert.equal(g.phase, "SELECT_PIECE");
          }
          const type = moving ? "MOVE_PIECE" : "JUDGE",
            payload = moving ? { field: source } : { correct: true };
          const before = g.version;
          act(type, payload);
          assert.equal(g.phase, "FINISHED");
          assert.equal(g.active, team);
          assert.equal(g.winner, team);
          assert.deepEqual(g.line, line);
          assert.deepEqual(
            g.fields.map((f) => f.piece),
            g.fields.map((f) => (line.includes(f.index) ? team : null)),
          );
          assert.equal(g.version, before + 1);
          assert.equal(g.deadline, undefined);
          assert.equal(g.remaining, undefined);
          const final = structuredClone(g);
          assert.throws(() => act(type, payload));
          assert.throws(() =>
            transition(
              g,
              {
                type,
                payload,
                gameId: "g",
                roundId: "r",
                expectedVersion: before,
              },
              team,
              b,
              u,
              now,
              0,
              "r2",
            ),
          );
          assert.throws(() => act("SELECT_FIELD", { field: source }));
          assert.throws(() => act("UNDO"));
          assert.throws(() => act("NEW_GAME", { keep: true }, team));
          g = tick(JSON.parse(JSON.stringify(g)), deadline + 1);
          assert.deepEqual(g, final);
          act("NEW_GAME", { keep: true });
          assert.equal(g.phase, "SETUP");
          assert.equal(g.winner, undefined);
          assert.equal(g.line, undefined);
        },
      );
    }

for (const undo of [true, false]) {
  test(
    undo
      ? "T17 fortrydelse fjerner frist og beholder tur"
      : "T18 forkert svar frigiver feltet én gang",
    () => {
      start();
      field(1);
      answer();
      field(2);
      answer();
      const original = board();
      const release = () => {
        if (!undo) {
          act("ANSWER_READY");
          act("REVEAL");
        }
        const version = g.version,
          active = g.active,
          roundId = g.roundId;
        const type = undo ? "UNDO" : "JUDGE",
          payload = undo ? {} : { correct: false };
        act(type, payload);
        assert.equal(g.version, version + 1);
        assert.equal(g.phase, "SELECT_FIELD");
        assert.equal(g.active, undo ? active : active === "X" ? "O" : "X");
        for (const key of ["deadline", "remaining", "target", "q", "previous"])
          assert.ok(!(key in g));
        assert.equal(board(), original);
        assert.throws(
          () =>
            transition(
              g,
              { type, payload, gameId: "g", roundId, expectedVersion: version },
              active,
              b,
              u,
              now,
              0,
              "r2",
            ),
          (e) => e.code === "STALE",
        );
        assert.throws(
          () => act("SELECT_FIELD", { field: 0 }, g.active === "X" ? "O" : "X"),
          (e) => e.code === "DENIED",
        );
        assert.throws(() => field(1));
      };
      field(0);
      const oldDeadline = g.deadline,
        first = g.q.id;
      now += 14000;
      release();
      field(0);
      assert.notEqual(g.q.id, first);
      assert.ok(u.has(first) && u.has(g.q.id));
      assert.equal(g.deadline - now, 60000);
      now += 4000;
      release();
      assert.throws(() => field(0), /udtømt/);
      field(3);
      assert.equal(g.deadline - now, 60000);
      assert.equal(g.active, "X");
      assert.deepEqual(tick(g, oldDeadline), g);
      assert.deepEqual(tick(g, oldDeadline + 14001), g);
      assert.equal(board(), original);
    },
  );
}

import { build } from "../scripts/build.js";
import { readFileSync } from "node:fs";
test("Testudgivelsen bruger hele spørgsmålsbanken og separat Worker", () => {
  const url = "https://kryds-quiz-test.example.workers.dev";
  assert.throws(() => build("production", url), /Worker-adresse/);
  assert.throws(
    () => build("test", url.replace("-test.", "-prod.")),
    /Worker-adresse/,
  );
  assert.throws(() => build("demo", url), /miljø/);
  assert.throws(() => build("test", url, { examples: true }), /lokalt/);
  const owner = bank(true);
  assert.notEqual(owner.version, b.version);
  assert.equal(build("test", url), owner.version);
  const read = (path) => JSON.parse(readFileSync(path));
  assert.deepEqual(read("dist/config.json"), { mode: "test", url });
  assert.deepEqual(read(".generated/bank.json"), owner);
  assert.equal(
    read("dist/manifest.json").categories.reduce(
      (n, c) => n + c.let + c.middel + c.svaer,
      0,
    ),
    owner.categories.reduce(
      (n, c) => n + c.let.length + c.middel.length + c.svaer.length,
      0,
    ),
  );
  const { env } = read("wrangler.jsonc");
  assert.equal(env.test.assets.directory, "./dist");
  assert.equal(env.production.assets, undefined);
  build();
});

test("T20 Ved ikke afslutter én gang og bevarer to brikker", () => {
  start();
  for (const n of [0, 3, 1, 5]) {
    field(n);
    answer();
  }
  field(2);
  const q = g.q.id;
  act("PASS");
  assert.equal(g.active, "O");
  assert.equal(board(), "XX-O-O---");
  assert.equal(g.deadline, undefined);
  assert.throws(() => act("PASS", {}, "X"));
  field(2);
  assert.notEqual(g.q.id, q);
  now = g.deadline;
  assert.throws(() => act("PASS"));
  g = tick(g, now);
  assert.equal(g.active, "X");
  field(4);
  answer(false);
  assert.equal(board(), "XX-O-O---");
});
test("T21 alle ni felter bevares ved gentagne valg og udtømning", () => {
  start();
  field(0);
  answer();
  const rest = structuredClone(g.fields.slice(1));
  const catalog = structuredClone(b);
  catalog.categories[9].kategori = "Historie";
  function change(category, level) {
    g = transition(
      g,
      {
        type: "CHANGE_FIELD",
        gameId: g.gameId,
        roundId: g.roundId,
        expectedVersion: g.version,
        payload: { field: 0, category, level },
      },
      "host",
      catalog,
      u,
      now,
    );
    assert.deepEqual(g.fields.slice(1), rest);
    assert.equal(g.fields[0].piece, "X");
    assert.equal(g.fields[0].category, category);
    assert.equal(g.fields[0].level, level);
    assert.equal(g.active, "O");
  }
  change("Historie", "middel");
  change("Historie", "svaer");
  change("Geografi", "let");
  for (const q of b.categories[0].let) u.add(q.id);
  change("Historie", "middel");
  change("Historie", "svaer");
  const saved = structuredClone(g);
  assert.throws(() => change("Geografi", "let"));
  assert.throws(() => change("Dyr", "let"));
  assert.deepEqual(g, saved);
});
for (const team of ["X", "O"])
  for (const reason of ["PASS", "WRONG", "TIMEOUT"]) {
    test("T23 " + team + " fjerner én brik efter " + reason, () => {
      start();
      const other = team === "X" ? "O" : "X";
      g.active = team;
      for (const n of [0, 1, 8]) g.fields[n].piece = team;
      for (const n of [3, 5]) g.fields[n].piece = other;
      field(2);
      if (reason === "TIMEOUT") {
        now = g.deadline;
        assert.throws(() => act("PASS"));
        g = tick(g, now);
      } else if (reason === "WRONG") answer(false);
      else act("PASS");
      assert.equal(g.phase, "REMOVE_PIECE");
      assert.equal(g.active, team);
      for (const k of ["target", "q", "deadline"])
        assert.equal(g[k], undefined);
      assert.throws(() => act("UNDO"));
      assert.throws(() => field(4));
      for (const n of [2, 3])
        assert.throws(() => act("REMOVE_PIECE", { field: n }));
      assert.throws(() => act("REMOVE_PIECE", { field: 8 }, other));
      const leader = g.players.find((p) => p.team === team);
      leader.online = false;
      g = tick(g, now);
      assert.equal(g.phase, "PAUSED");
      g.players.find((p) => p.team === team).online = true;
      act("RESUME");
      assert.equal(g.phase, "REMOVE_PIECE");
      act("REMOVE_PIECE", { field: 8 });
      assert.throws(() => act("REMOVE_PIECE", { field: 1 }, team));
      assert.equal(g.active, other);
      assert.equal(board(), team + team + "-" + other + "-" + other + "---");
      field(8);
      act("PASS");
      field(2);
      answer();
      assert.equal(g.winner, team);
    });
  }
