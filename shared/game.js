export const levels = ["let", "middel", "svaer"],
  teams = ["X", "O"],
  ttl = 14400000;
const setup = "SETUP",
  pick = "SELECT_FIELD",
  question = "QUESTION",
  ready = "ANSWER_READY",
  shown = "REVEALED",
  remove = "REMOVE_PIECE",
  move = "SELECT_PIECE",
  paused = "PAUSED",
  done = "FINISHED";
const live = [pick, question, ready, shown, move, remove],
  playing = [...live, paused];
export const schema = {
  EDIT_SETUP: ["host", [setup], ["fields", "minutes"]],
  SAVE_SETUP: ["host", [setup], []],
  SET_LEADER: ["host", [setup, ...playing], ["team", "id"]],
  START: ["host", [setup], []],
  SWITCH_TEAM: ["player", [setup], ["team"]],
  SELECT_FIELD: ["leader", [pick], ["field"]],
  PASS: ["leader", [question], []],
  REMOVE_PIECE: ["leader", [remove], ["field"]],
  ANSWER_READY: ["leader", [question], []],
  REVEAL: ["leader", [ready], []],
  JUDGE: ["leader", [shown], ["correct"]],
  MOVE_PIECE: ["leader", [move], ["field"]],
  UNDO: ["leader", [question, ready, shown, move], []],
  PAUSE: ["host", live, []],
  RESUME: ["host", [paused], []],
  CHANGE_FIELD: ["host", [pick, paused], ["field", "category", "level"]],
  END: ["host", [setup, ...playing], []],
  NEW_GAME: ["host", [done], ["keep"]],
};
export function check(ok, msg = "Ugyldig handling", code = "INVALID") {
  if (!ok) throw Object.assign(Error(msg), { code });
}
export function initial(gameId, roundId, bank, now) {
  return {
    gameId,
    roundId,
    version: 1,
    bankVersion: bank.version,
    phase: setup,
    players: [],
    leaders: {},
    active: "X",
    minutes: 1,
    saved: false,
    activity: now,
    fields: bank.categories.slice(0, 9).map((c, index) => ({
      index,
      category: c.kategori,
      level: levels.find((l) => c[l].length) || "let",
      piece: null,
    })),
  };
}
export const lines = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];
export const win = (board, t) =>
  lines.find((line) => line.every((i) => board[i] === t));
export const available = (bank, used, f) =>
  levels.includes(f.level)
    ? bank.categories
        .find((c) => c.kategori === f.category)
        ?.[f.level].filter((q) => !used.has(q.id)) || []
    : [];
const board = (g) => g.fields.map((f) => f.piece);
export const connected = (g, t) =>
  g.players.some((p) => p.id === g.leaders[t] && p.online);
export function missing(g, b, u) {
  const errors = [];
  if (!g.saved) errors.push("Gem opsætningen");
  if (new Set(g.fields.map((f) => f.category)).size !== 9)
    errors.push("Vælg ni forskellige kategorier");
  g.fields.forEach((f, i) => {
    if (!available(b, u, f).length)
      errors.push("Felt " + (i + 1) + " mangler spørgsmål");
  });
  for (const t of teams)
    if (!connected(g, t)) errors.push(t + " mangler en tilsluttet leder");
  return errors;
}
function pause(g, now) {
  g.previous = g.phase;
  g.phase = paused;
  if (g.deadline) {
    g.remaining = g.deadline - now;
    delete g.deadline;
  }
}
function select(g) {
  g.phase = pick;
  g.before = board(g);
  for (const k of [
    "deadline",
    "remaining",
    "target",
    "q",
    "previous",
    "timedOut",
    "released",
  ])
    delete g[k];
}
// Historikken ændres kun ved feltvalg. Frigivelsen fjerner aldrig brugte id'er.
function releaseField(g, now, reason) {
  const field = g.target;
  if (reason === "UNDO") {
    g.fields.forEach((f, i) => (f.piece = g.before[i]));
    select(g);
  } else if (board(g).filter((t) => t === g.active).length === 3) {
    select(g);
    g.phase = remove;
    if (!connected(g, g.active)) pause(g, now);
  } else {
    next(g, now);
  }
  g.released = { field, reason };
}
function next(g, now, placed = false) {
  const line = placed && win(board(g), g.active);
  select(g);
  if (line) {
    g.phase = done;
    g.line = [...line];
    g.winner = g.active;
    return;
  }
  g.active = g.active === "X" ? "O" : "X";
  if (!connected(g, g.active)) pause(g, now);
}
export function tick(state, now) {
  if (now >= state.activity + ttl) return null;
  const g = structuredClone(state);
  if (g.phase === done) return g;
  if (g.phase === question && g.deadline <= now) {
    releaseField(g, now, "TIMEOUT");
    g.timedOut = true;
  } else if (live.includes(g.phase) && !connected(g, g.active)) pause(g, now);
  if (g.phase !== state.phase) g.version++;
  return g;
}
export function join(state, name, team, id, now) {
  check(state.phase === setup, "Tilmelding er lukket");
  check(state.players.length < 30, "Alle 30 pladser er taget");
  check(
    teams.includes(team) &&
      typeof name === "string" &&
      name.trim() &&
      name.length <= 40,
    "Vælg hold og navn på højst 40 tegn",
  );
  const clean = (s) => s.trim().normalize().toLocaleLowerCase("da");
  check(
    !state.players.some((p) => clean(p.name) === clean(name)),
    "Navnet er optaget",
  );
  return {
    ...state,
    players: [...state.players, { id, name: name.trim(), team, online: false }],
    activity: now,
    version: state.version + 1,
  };
}
export function transition(state, a, user, b, u, now, random, round) {
  const g = tick(state, now);
  check(
    g &&
      a.gameId === g.gameId &&
      a.roundId === g.roundId &&
      a.expectedVersion === g.version,
    "Spillet er ændret. Prøv igen.",
    "STALE",
  );
  const p = a.payload,
    rule = Object.hasOwn(schema, a.type) && schema[a.type];
  check(rule && rule[1].includes(g.phase), "Handlingen er ikke mulig nu");
  const player = g.players.find((x) => x.id === user);
  check(
    rule[0] === "host"
      ? user === "host"
      : player && (rule[0] === "player" || g.leaders[g.active] === user),
    "Du har ikke adgang",
    "DENIED",
  );
  check(
    p &&
      typeof p === "object" &&
      !Array.isArray(p) &&
      Object.keys(p).length === rule[2].length &&
      rule[2].every((k) => Object.hasOwn(p, k)),
  );
  const f = Number.isInteger(p.field) && g.fields[p.field];
  switch (a.type) {
    case "EDIT_SETUP":
      check(
        [1, 2, 3, 4, 5].includes(p.minutes) &&
          Array.isArray(p.fields) &&
          p.fields.length === 9,
      );
      g.fields = p.fields.map(({ category, level }, index) => {
        check(
          b.categories.some((c) => c.kategori === category) &&
            levels.includes(level),
        );
        return { category, level, index, piece: null };
      });
      g.minutes = p.minutes;
      g.saved = false;
      break;
    case "SAVE_SETUP":
      check(
        new Set(g.fields.map((x) => x.category)).size === 9 &&
          g.fields.every((x) => available(b, u, x).length),
        "Vælg ni forskellige kategorier med ledige spørgsmål",
      );
      g.saved = true;
      break;
    case "SET_LEADER":
      check(
        teams.includes(p.team) &&
          g.players.some((x) => x.team === p.team && x.id === p.id),
      );
      g.leaders[p.team] = p.id;
      break;
    case "SWITCH_TEAM":
      check(teams.includes(p.team));
      if (player.team !== p.team && g.leaders[player.team] === user)
        delete g.leaders[player.team];
      player.team = p.team;
      break;
    case "START":
      check(!missing(g, b, u).length, "Opsætningen er ikke klar");
      select(g);
      break;
    case "SELECT_FIELD": {
      check(f && !f.piece);
      const pool = available(b, u, f);
      check(pool.length, "Feltet er udtømt");
      g.q = pool[Math.floor(random * pool.length)];
      delete g.timedOut;
      delete g.released;
      g.target = p.field;
      g.phase = question;
      g.deadline = now + g.minutes * 60000;
      break;
    }
    case "PASS":
      releaseField(g, now, "PASS");
      break;
    case "REMOVE_PIECE":
      check(f && f.piece === g.active, "Vælg en af holdets egne brikker");
      f.piece = null;
      next(g, now);
      break;
    case "ANSWER_READY":
      g.remaining = g.deadline - now;
      delete g.deadline;
      g.phase = ready;
      break;
    case "REVEAL":
      g.phase = shown;
      break;
    case "JUDGE":
      check(typeof p.correct === "boolean");
      if (!p.correct) {
        releaseField(g, now, "WRONG");
        break;
      }
      if (board(g).filter((t) => t === g.active).length === 3) {
        g.phase = move;
        break;
      }
      g.fields[g.target].piece = g.active;
      next(g, now, true);
      break;
    case "MOVE_PIECE":
      check(f && f.piece === g.active);
      f.piece = null;
      g.fields[g.target].piece = g.active;
      next(g, now, true);
      break;
    case "UNDO":
      releaseField(g, now, "UNDO");
      break;
    case "PAUSE":
      pause(g, now);
      break;
    case "RESUME":
      check(connected(g, g.active), "Lederen er ikke tilsluttet");
      g.phase = g.previous;
      delete g.previous;
      if (g.phase === question) {
        g.deadline = now + g.remaining;
        delete g.remaining;
      }
      break;
    case "CHANGE_FIELD":
      check(
        f &&
          (g.phase === pick || g.previous === pick) &&
          available(b, u, p).length &&
          !g.fields.some((x) => x !== f && x.category === p.category),
        "Vælg en anden kategori eller et niveau med ubrugte spørgsmål. Hver kategori må kun bruges én gang.",
      );
      f.category = p.category;
      f.level = p.level;
      break;
    case "END":
      select(g);
      g.phase = done;
      break;
    case "NEW_GAME": {
      check(typeof p.keep === "boolean");
      const fresh = initial(g.gameId, round, b, now);
      if (p.keep) fresh.fields = g.fields.map((x) => ({ ...x, piece: null }));
      return {
        ...fresh,
        players: g.players,
        leaders: g.leaders,
        version: g.version + 1,
      };
    }
  }
  g.version++;
  g.activity = now;
  return tick(g, now);
}
