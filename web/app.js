import { levels, teams } from "./game.js";
const $ = (s) => document.querySelector(s),
  root = $("#app"),
  status = $("#status"),
  err = $("#error");
const config = await fetch("./config.json")
  .then((r) => r.json())
  .catch(() => null);
if (!config) {
  err.textContent = "Konfigurationen kunne ikke hentes. Genindlæs siden.";
  throw Error("Konfiguration mangler");
}
if (config.mode === "test") {
  document.title += " · Test";
  $("header a").append(" · Test");
}
const api = config.url || location.origin;
const params = new URLSearchParams(location.hash.slice(1)),
  gameId = params.get("spil"),
  screen = params.get("vis"),
  host = !screen && params.has("vaert");
const prefix = location.pathname + ":quiz:";
const get = (k) => localStorage.getItem(prefix + k),
  put = (k, v) => localStorage.setItem(prefix + k, v);
const link = (extra) => location.href.split("#")[0] + "#spil=" + gameId + extra;
const token = () => screen || (host ? get("host") : get(gameId));
const lvl = (l) => (l === "svaer" ? "svær" : l);
let socket,
  state,
  g,
  user,
  offset = 0,
  last = 0,
  online = false,
  pending = false,
  retry,
  closed = false;
function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
function group(...nodes) {
  const n = el("div", null, "row");
  n.append(...nodes);
  return n;
}
function btn(label, fn, cls = "", disabled = false) {
  const n = el("button", label, cls);
  n.type = "button";
  n.disabled = disabled;
  n.onclick = fn;
  return n;
}
function input(label, type = "text") {
  const n = el("input");
  n.placeholder = label;
  n.setAttribute("aria-label", label);
  n.type = type;
  return n;
}
function select(label, values, value, fn) {
  const n = el("select");
  n.setAttribute("aria-label", label);
  for (const [id, title, disabled] of values) {
    const o = new Option(title, id);
    o.disabled = !!disabled;
    n.add(o);
  }
  n.value = value;
  n.onchange = () => fn(n.value);
  return n;
}
function details(label, ...nodes) {
  const n = el("details");
  n.append(el("summary", label), ...nodes);
  return n;
}
function anchor(title, url) {
  const n = el("a", title);
  n.href = url;
  n.target = "_blank";
  n.rel = "noopener";
  return n;
}
function navigate(hash) {
  location.hash = hash;
  location.reload();
}
function modal(title) {
  const dialog = el("dialog");
  dialog.setAttribute("aria-label", title);
  const cancel = btn("Annuller", () => dialog.close());
  dialog.append(el("h2", title));
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  return { dialog, cancel };
}
function withHost(identity, success) {
  if (!get("session") || identity !== get("host"))
    return authenticate(identity, success);
  post("/auth", { host: identity, session: get("session") }, success, (r) => {
    if (r.code === "PIN") authenticate(identity, success);
    else err.textContent = r.message;
  });
}
function authenticate(identity, success, cancelled) {
  if (document.querySelector("dialog[open]")) return;
  const { dialog, cancel } = modal("Indtast værts-PIN");
  const pin = input("Værts-PIN", "password"),
    error = el("p");
  pin.inputMode = "numeric";
  pin.autocomplete = "off";
  pin.maxLength = 6;
  error.setAttribute("role", "alert");
  const confirmPin = () => {
    if (!/^\d{6}$/.test(pin.value)) {
      error.textContent = "Indtast præcis seks cifre.";
      return;
    }
    const value = pin.value;
    pin.value = "";
    post(
      "/auth",
      { host: identity, pin: value },
      (result) => {
        if (!dialog.open) return;
        put("host", result.host);
        put("session", result.session);
        dialog.close("ok");
        success();
      },
      (r) => {
        error.textContent = r.message;
        pin.focus();
      },
    );
  };
  pin.onkeydown = (e) => {
    if (e.key === "Enter") confirmPin();
  };
  dialog.addEventListener("close", () => {
    if (dialog.returnValue !== "ok") cancelled?.();
  });
  dialog.append(
    pin,
    error,
    group(cancel, btn("Godkend", confirmPin, "primary")),
  );
  dialog.showModal();
  pin.focus();
}
function createGame(replace) {
  const retry = () => createGame();
  if (!get("session")) return authenticate(get("host"), retry);
  post(
    "/games",
    { host: get("host"), session: get("session"), replace },
    (r) => {
      put("last", r.gameId);
      put("screen" + r.gameId, r.screen);
      navigate("spil=" + r.gameId + "&vaert");
    },
    (r) => {
      if (r.code === "PIN") return authenticate(get("host"), retry);
      if (r.code !== "BUSY") {
        err.textContent = r.message;
        return;
      }
      const { dialog, cancel } = modal("Luk eksisterende spil og opret nyt");
      dialog.append(
        el(
          "p",
          "Det igangværende spil afsluttes for alle deltagere. Vil du lukke det og oprette et nyt?",
        ),
        group(
          cancel,
          btn(
            "Luk og opret nyt",
            () => {
              dialog.close();
              createGame(r.gameId);
            },
            "danger",
          ),
        ),
      );
      dialog.showModal();
      cancel.focus();
    },
  );
}
async function post(path, data, fn, fail) {
  if (pending) return;
  if (
    path === "/auth" &&
    !api.startsWith("https://") &&
    !(
      config.mode === "local" &&
      ["127.0.0.1", "localhost"].includes(location.hostname)
    )
  ) {
    const message = "Værtsadgang kræver HTTPS.";
    if (fail) fail({ message });
    else err.textContent = message;
    return;
  }
  pending = true;
  err.textContent = "";
  try {
    const r = await fetch(api + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal: AbortSignal.timeout(12000),
    });
    const result = await r.json();
    if (!r.ok) {
      if (fail) return fail(result);
      err.textContent = result.message || "Prøv igen senere.";
      return;
    }
    pending = false;
    fn(result);
  } catch {
    const message = "Forbindelsen eller lokal lagring svigtede. Prøv igen.";
    if (fail) fail({ message });
    else err.textContent = message;
  } finally {
    pending = false;
  }
}
function home() {
  const hero = el("div", null, "hero"),
    left = el("div"),
    art = el("div", null, "art");
  art.setAttribute("aria-hidden", "true");
  for (const v of ["×", "○", "", "○", "?", "×", "", "×", "○"])
    art.append(el("span", v, v === "×" ? "X" : v === "○" ? "O" : ""));
  const code = input("Privat gendannelseskode", "password");
  left.append(
    el("p", "To hold · Ni felter", "eyebrow"),
    el("h1", "Kryds og tværs Quiz"),
    el(
      "p",
      "Svar rigtigt, flyt jeres brikker og få tre på stribe. Deltagere bruger linket fra værten.",
    ),
    el(
      "p",
      "Gem din private værtskode. Mister du både koden og browserdata, mister du adgang til din historik.",
    ),
    group(btn("Opret spil", () => createGame(), "primary")),
  );
  if (get("host"))
    left.append(
      group(
        btn("Vis gemt værtskode", () =>
          withHost(get("host"), () => prompt("Privat værtskode", get("host"))),
        ),
      ),
    );
  if (get("last"))
    left.append(
      group(
        anchor("Åbn seneste værtsrum", "./#spil=" + get("last") + "&vaert"),
      ),
    );
  left.append(
    details(
      "Gendan værtsadgang",
      group(
        code,
        btn("Importér kode", () => {
          const v = code.value.trim();
          if (!/^[a-f0-9]{64}$/.test(v)) {
            err.textContent = "Kontrollér koden.";
            return;
          }
          if (
            get("host") &&
            get("host") !== v &&
            !confirm("Erstat den gemte værtskode?")
          )
            return;
          const restored = () => {
            code.value = "";
            err.textContent =
              "Koden er gemt. Opret et spil, eller åbn deltagerlinket som vært.";
          };
          withHost(v, restored);
        }),
      ),
    ),
  );
  hero.append(left, art);
  root.append(hero);
}
function enroll() {
  const name = input("Dit navn");
  name.maxLength = 40;
  const form = el("div", null, "card");
  form.append(
    el("h1", "Vælg dit hold"),
    name,
    group(
      ...teams.map((team) =>
        btn(
          "Hold " + team,
          () =>
            post("/join", { gameId, team, name: name.value }, (r) => {
              put(gameId, r.token);
              location.reload();
            }),
          team,
        ),
      ),
    ),
  );
  if (get("host")) form.append(anchor("Åbn som vært", link("&vaert")));
  root.append(form);
}
function send(type, payload = {}) {
  if (!online || pending || socket.readyState !== 1) return;
  pending = true;
  err.textContent = "";
  socket.send(
    JSON.stringify({
      type,
      session: host ? get("session") : undefined,
      payload,
      gameId,
      roundId: g.roundId,
      expectedVersion: g.version,
      actionId: crypto.randomUUID(),
    }),
  );
}
function action(label, type, payload = {}, cls = "primary", disabled = false) {
  return btn(label, () => send(type, payload), cls, disabled);
}
function connection(ok) {
  online = ok;
  root.inert = !ok;
  status.textContent = ok ? "● Tilsluttet" : "Afbrudt · prøver igen…";
}
function connect() {
  clearTimeout(retry);
  const ws = (socket = new WebSocket(api.replace(/^http/, "ws") + "/ws"));
  last = Date.now();
  ws.onopen = () =>
    ws.send(
      JSON.stringify({
        type: "AUTH",
        gameId,
        token: token(),
        session: host ? get("session") : undefined,
      }),
    );
  ws.onmessage = (e) => {
    if (ws !== socket) return;
    last = Date.now();
    const m = JSON.parse(e.data);
    if (m.type === "PONG") return;
    pending = false;
    if (m.type === "ERROR") {
      err.textContent = m.message;
      return;
    }
    if (g && m.game.version < g.version) return;
    if (!online) err.textContent = "";
    state = m;
    g = m.game;
    user = m.user;
    offset = m.now - Date.now();
    connection(true);
    render();
  };
  ws.onclose = (e) => {
    if (ws !== socket) return;
    connection(false);
    if (e.code === 4004 && host) {
      closed = true;
      status.textContent = "Værtsadgang kræves";
      if (err.textContent.includes("konfigureret")) return;
      authenticate(
        get("host"),
        () => {
          closed = false;
          connect();
        },
        () => location.assign("./"),
      );
      return;
    }
    if (e.code === 4001) {
      closed = true;
      status.textContent = "Adgang lukket";
      err.textContent = "Spillet er lukket, eller adgangen er udløbet.";
      root.replaceChildren();
      $("#matchbar").hidden = true;
      return;
    }
    if (!g)
      err.textContent =
        "Kan ikke åbne spillet. Kontrollér linket og forbindelsen.";
    retry = setTimeout(connect, 2500);
  };
}
function timer() {
  const n = $("#timer");
  if (!g || $("#clock").hidden) return;
  const seconds = Math.max(
    0,
    Math.ceil(
      (g.deadline ? g.deadline - Date.now() - offset : (g.remaining ?? 0)) /
        1000,
    ),
  );
  const value = [Math.floor(seconds / 60), seconds % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
  if (n.textContent !== value) n.textContent = value;
}
function teamCards() {
  const box = el("div", null, "teams");
  for (const t of teams) {
    const list = g.players.filter((p) => p.team === t),
      card = el("div", null, "card");
    card.append(el("h3", t + " · " + list.length, t));
    for (const p of list)
      card.append(
        el(
          "div",
          p.name +
            (g.leaders[t] === p.id ? " · leder" : "") +
            (!p.online ? " (offline)" : ""),
        ),
      );
    if (host && g.phase !== "FINISHED")
      card.append(
        select(
          "Leder " + t,
          [["", "Vælg leder", true], ...list.map((p) => [p.id, p.name])],
          g.leaders[t] || "",
          (id) => send("SET_LEADER", { team: t, id }),
        ),
      );
    box.append(card);
  }
  return box;
}
const cat = (f) => state.catalog.find((c) => c.name === f.category);
function settings() {
  const box = el("div", null, "card");
  box.append(el("h2", "Opsætning"));
  function edit(i, values) {
    send("EDIT_SETUP", {
      fields: g.fields.map((f, j) => (i === j ? { ...f, ...values } : f)),
      minutes: g.minutes,
    });
  }
  g.fields.forEach((f, i) => {
    const row = el("div", null, "config");
    row.append(
      el("b", i + 1),
      select(
        "Kategori " + (i + 1),
        state.catalog.map((c) => [c.name, c.name, !levels.some((l) => c[l])]),
        f.category,
        (category) =>
          edit(i, {
            category,
            level: levels.find(
              (l) => state.catalog.find((c) => c.name === category)[l],
            ),
          }),
      ),
      select(
        "Niveau " + (i + 1),
        levels.map((l) => [l, lvl(l) + " · " + cat(f)[l], !cat(f)[l]]),
        f.level,
        (level) => edit(i, { level }),
      ),
    );
    box.append(row);
  });
  box.append(
    group(
      select(
        "Svartid",
        [1, 2, 3, 4, 5].map((i) => [i, i + " min."]),
        g.minutes,
        (v) => send("EDIT_SETUP", { fields: g.fields, minutes: +v }),
      ),
      action("Gem opsætning", "SAVE_SETUP", {}, "", g.saved),
      action("Start", "START", {}, "primary", !!state.missing.length),
    ),
    el("p", state.missing.join(" · ")),
  );
  return box;
}
function change() {
  const box = details("Skift kategori eller niveau");
  for (const f of g.fields) {
    const choices = [
      [
        "",
        "Felt " +
          (f.index + 1) +
          " · " +
          f.category +
          " · " +
          lvl(f.level) +
          (!cat(f)[f.level] ? " · udtømt" : ""),
        true,
      ],
    ];
    for (const c of state.catalog)
      for (const l of levels) {
        if (!c[l] || g.fields.some((o) => o !== f && o.category === c.name))
          continue;
        if (f.category === c.name && f.level === l) continue;
        choices.push([
          JSON.stringify({ field: f.index, category: c.name, level: l }),
          c.name + " · " + lvl(l),
        ]);
      }
    if (choices.length === 1)
      choices.push(["-", "Ingen ledige alternativer", true]);
    box.append(
      group(
        select("Skift felt " + (f.index + 1), choices, "", (v) =>
          send("CHANGE_FIELD", JSON.parse(v)),
        ),
      ),
    );
  }
  return box;
}
function room() {
  const code = input("Privat værtskode", "password");
  code.value = get("host");
  code.readOnly = true;
  const join = link(""),
    view = link("&vis=" + get("screen" + gameId));
  const links = details(
    "Invitation og værtskode",
    group(
      anchor("Deltag selv", join),
      btn("Kopiér deltagerlink", async (e) => {
        try {
          await navigator.clipboard.writeText(join);
          e.target.textContent = "Kopieret";
        } catch {
          prompt("Deltagerlink", join);
        }
      }),
    ),
  );
  if (get("screen" + gameId)) links.append(group(anchor("Fælles skærm", view)));
  links.append(
    el("p", "Gem koden privat. Del kun deltagerlinket."),
    group(
      code,
      btn("Vis kode", () => {
        code.type = "text";
        code.select();
      }),
      btn("Kopiér kode", () => {
        code.select();
        navigator.clipboard
          .writeText(code.value)
          .catch(() => prompt("Privat kode", code.value));
      }),
    ),
  );
  return links;
}
function render() {
  const focus =
    document.activeElement === document.body
      ? null
      : document.activeElement.getAttribute("aria-label") ||
        document.activeElement.textContent;
  const open = [...document.querySelectorAll("details[open] summary")].map(
    (n) => n.textContent,
  );
  const first = !root.children.length;
  root.replaceChildren();
  const phase = g.phase,
    setup = phase === "SETUP",
    done = phase === "FINISHED",
    paused = phase === "PAUSED",
    leader = !done && !setup && user === g.leaders[g.active];
  const layout = el("div", null, "layout"),
    left = el("div"),
    right = el("div"),
    board = el("div", null, "board");
  const player = g.players.find((p) => p.id === user);
  const ownTeam = player ? "Du er på hold " + player.team : "";
  const turn = "Hold " + g.active + " har turen";
  $("#player-status").hidden = !player;
  if ($("#own-team").textContent !== ownTeam)
    $("#own-team").textContent = ownTeam;
  const personalTurn = player && !setup && !done ? turn : "";
  if ($("#turn").textContent !== personalTurn)
    $("#turn").textContent = personalTurn;
  const title = setup
    ? "Gør klar til spil"
    : done
      ? g.winner
        ? "Hold " + g.winner + " har vundet!"
        : "Afsluttet uden vinder"
      : paused
        ? "Pause · Hold " + g.active
        : player
          ? "Spilleplade"
          : turn;
  const headline = el("h1", title, done && g.winner ? "victory" : "");
  const result = $("#result");
  const message = done ? title : "";
  const newResult = done && result.textContent !== message;
  if (result.textContent !== message) result.textContent = message;
  if (!done) headline.setAttribute("aria-live", "polite");
  $("#clock").hidden = done || !(g.q || g.timedOut);
  left.append(
    el(
      "p",
      screen
        ? "Fælles skærm"
        : host
          ? "Værtsrum"
          : player?.name + (leader ? " · aktiv leder" : ""),
      "eyebrow",
    ),
    headline,
  );
  if (setup)
    left.append(
      el(
        "p",
        g.minutes +
          " min. pr. spørgsmål · " +
          (g.saved ? "Gemt" : "Under opsætning"),
      ),
    );
  const promptBox = el("div", null, "prompt");
  promptBox.setAttribute("aria-live", "polite");
  if (g.q) {
    promptBox.append(el("p", g.q.text));
    if (g.q.answer) promptBox.append(el("p", "Facit · " + g.q.answer));
    if (phase === "ANSWER_READY")
      promptBox.append(el("div", "Sig svaret højt"));
    if (phase === "SELECT_PIECE")
      promptBox.append(el("div", "Vælg en af holdets brikker"));
    if (leader && !paused) {
      const controls = group();
      if (phase === "QUESTION")
        controls.append(
          action("Vi har et svar", "ANSWER_READY"),
          action("Ved ikke", "PASS", {}, ""),
        );
      if (phase === "ANSWER_READY")
        controls.append(action("Se svar", "REVEAL"));
      if (phase === "REVEALED")
        controls.append(
          action("Korrekt svar", "JUDGE", { correct: true }),
          action("Forkert svar", "JUDGE", { correct: false }, ""),
        );
      controls.append(action("Fortryd", "UNDO", {}, ""));
      promptBox.append(controls);
    }
    if (screen) right.append(promptBox);
    else left.append(promptBox);
  }
  if (phase === "SELECT_FIELD" && g.released) {
    const field = g.fields[g.released.field];
    const reason = {
      UNDO: "Valget er fortrudt.",
      PASS: "Ved ikke.",
      TIMEOUT: "Tiden er udløbet.",
      WRONG: "Forkert svar.",
    }[g.released.reason];
    const info = cat(field)[field.level]
      ? "Felt " + (field.index + 1) + " kan vælges igen."
      : "Felt " +
        (field.index + 1) +
        " mangler spørgsmål. Værten kan skifte niveau eller kategori.";
    const note = el("p", reason + " " + info, "release");
    note.setAttribute("role", "status");
    left.append(note);
  }
  if (phase === "SELECT_FIELD")
    left.append(
      el(
        "p",
        !g.fields.some((f) => !f.piece && cat(f)[f.level])
          ? "Ingen ledige spørgsmål. Værten kan ændre felter eller afslutte."
          : leader
            ? "Vælg et ledigt felt"
            : "Holdlederen vælger et felt",
      ),
    );
  const removing = (g.previous || phase) === "REMOVE_PIECE";
  if (removing) {
    const note = el(
      "p",
      "Hold " + g.active + " skal fjerne én af sine tre brikker",
      "release",
    );
    note.setAttribute("role", "status");
    left.append(note);
  }
  for (const f of g.fields) {
    const i = f.index,
      free = cat(f)[f.level],
      enabled =
        leader &&
        ((phase === "SELECT_FIELD" && !f.piece && free) ||
          (["SELECT_PIECE", "REMOVE_PIECE"].includes(phase) &&
            f.piece === g.active));
    const tile = screen
      ? el("div")
      : action(
          "",
          removing
            ? "REMOVE_PIECE"
            : phase === "SELECT_PIECE"
              ? "MOVE_PIECE"
              : "SELECT_FIELD",
          { field: i },
          "",
          !enabled,
        );
    tile.className =
      "tile " +
      (g.line?.includes(i)
        ? "win"
        : g.target === i
          ? "target"
          : !free && !f.piece
            ? "empty"
            : "");
    if (removing && f.piece === g.active) tile.classList.add("removable");
    const difficulty = lvl(f.level) + (!free ? " · udtømt" : "");
    const occupancy = f.piece ? "Hold " + f.piece : "Ledigt";
    if (screen) tile.setAttribute("role", "group");
    tile.setAttribute(
      "aria-label",
      [
        "Felt " + (i + 1),
        occupancy,
        ...(removing && f.piece === g.active ? ["Kan fjernes"] : []),
        f.category,
        difficulty,
        ...(g.line?.includes(i) ? ["Vinderlinje"] : []),
      ].join(", "),
    );
    if (f.piece) tile.classList.add("occupied-" + f.piece);
    tile.append(
      el("strong", f.piece || i + 1, f.piece ? "piece " + f.piece : ""),
      el("span", f.category),
      el("small", difficulty),
    );
    board.append(tile);
  }
  left.append(board);
  if (host) right.append(room());
  right.append(teamCards());
  if (host) {
    if (setup) right.append(settings());
    if (phase === "SELECT_FIELD" || g.previous === "SELECT_FIELD")
      right.append(change());
    if (done)
      right.append(
        group(
          action("Nyt spil", "NEW_GAME", { keep: true }),
          action("Nulstil kategorier", "NEW_GAME", { keep: false }, ""),
        ),
      );
    else {
      const controls = group();
      if (!setup)
        controls.append(
          paused ? action("Genoptag", "RESUME") : action("Pause", "PAUSE"),
        );
      controls.append(
        btn(
          "Afslut spil",
          () => {
            if (confirm("Afslut uden vinder?")) send("END");
          },
          "danger",
        ),
      );
      right.append(controls);
    }
  } else if (!screen && setup) {
    const t = g.players.find((p) => p.id === user).team === "X" ? "O" : "X";
    right.append(action("Skift til " + t, "SWITCH_TEAM", { team: t }));
  }
  layout.append(left, right);
  root.append(layout);
  if (newResult) headline.scrollIntoView({ block: "start" });
  timer();
  for (const d of root.querySelectorAll("details"))
    d.open =
      open.includes(d.firstChild.textContent) ||
      (first && setup && d.firstChild.textContent.startsWith("Invitation"));
  if (host && phase === "SELECT_FIELD" && g.released) {
    const field = g.fields[g.released.field];
    if (!cat(field)[field.level]) {
      const picker = root.querySelector(
        '[aria-label="Skift felt ' + (field.index + 1) + '"]',
      );
      if (picker) picker.closest("details").open = true;
    }
  }
  if (!first)
    [...root.querySelectorAll("select,button,summary")]
      .find((n) => (n.getAttribute("aria-label") || n.textContent) === focus)
      ?.focus({ preventScroll: true });
}
if (config.mode === "local") document.title += " · Testbank";
status.textContent = config.mode === "local" ? "Lokal testbank" : "Quiz";
if (gameId && !/^[a-f0-9]{64}$/.test(gameId))
  err.textContent = "Ugyldigt deltagerlink.";
else if (!gameId) home();
else if (!token()) enroll();
else {
  if (screen) document.body.className = "screen";
  connection(false);
  connect();
  setInterval(timer, 200);
  setInterval(() => {
    if (closed) return;
    if (Date.now() - last > 25000) {
      connection(false);
      socket.close();
      connect();
    } else if (socket.readyState === 1) socket.send('{"type":"PING"}');
  }, 10000);
  window.addEventListener("offline", () => {
    connection(false);
    socket.close();
  });
  window.addEventListener("online", () => {
    if (!closed) {
      socket.close();
      connect();
    }
  });
}
