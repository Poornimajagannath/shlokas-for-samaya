(function () {
  const MISSING = "Not recorded yet. Record it once in Voice Memos and it plays here.";
  const NOT_YET = "Amma hasn't recorded this one yet";
  const PERIOD = 14;

  const state = {
    pack: null,
    browseId: null,
    view: "home",
    line: 0,
    heard: Object.create(null),
    playing: false,
    playFrom: null,
    clapping: false,
    swara: null,
  };

  const audioCache = Object.create(null);
  const clipCache = Object.create(null);
  const audio = new Audio();
  audio.preload = "none";
  audio.playsInline = true;

  function makePlayer() {
    const el = new Audio();
    el.preload = "none";
    el.playsInline = true;
    return el;
  }

  const slow = makePlayer();
  const swara = makePlayer();
  let turn = 0;
  let stairFrame = 0;

  const views = document.getElementById("views");
  const whole = document.getElementById("whole");
  const all = document.getElementById("all");

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function mod(n, m) {
    return ((n % m) + m) % m;
  }

  function dayUtc(raw) {
    const match = raw && /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (!match) return null;
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    const utc = Date.UTC(y, m - 1, d);
    const check = new Date(utc);
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
    return utc;
  }

  function calendarUtc() {
    const override = dayUtc(new URLSearchParams(location.search).get("on"));
    if (override != null) return override;
    const zone = state.pack.timeZone || "America/Los_Angeles";
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const value = (type) => parts.find((part) => part.type === type).value;
    return dayUtc(`${value("year")}-${value("month")}-${value("day")}`);
  }

  function schedule() {
    const shlokas = state.pack.shlokas;
    const dayIndex = Math.round((calendarUtc() - dayUtc(state.pack.epoch)) / 86400000);
    const shlokaIndex = mod(Math.floor(dayIndex / PERIOD), shlokas.length);
    const day = mod(dayIndex, PERIOD) + 1;
    return {
      index: shlokaIndex,
      day: day,
      week: day <= 7 ? 1 : 2,
      shloka: shlokas[shlokaIndex],
    };
  }

  function current() {
    const today = schedule();
    if (!state.browseId || state.browseId === today.shloka.id) return today.shloka;
    return state.pack.shlokas.find((item) => item.id === state.browseId) || today.shloka;
  }

  function isThisWeek(item) {
    return item.id === schedule().shloka.id;
  }

  function audioStatus(id) {
    if (!Object.prototype.hasOwnProperty.call(audioCache, id)) return "pending";
    return audioCache[id] ? "ready" : "missing";
  }

  async function findAudio(id) {
    if (Object.prototype.hasOwnProperty.call(audioCache, id)) return audioCache[id];
    for (const ext of ["m4a", "mp3"]) {
      const url = new URL(`audio/${id}.${ext}`, document.baseURI).href;
      try {
        const res = await fetch(url, { method: "HEAD" });
        if (res.ok) {
          audioCache[id] = url;
          return url;
        }
      } catch (err) {
        audioCache[id] = null;
        return null;
      }
    }
    audioCache[id] = null;
    return null;
  }

  function tempoOf(item) {
    const n = Number(item && item.beatMs);
    if (!Number.isFinite(n) || n < 200) return 900;
    return Math.round(n);
  }

  function swaraTimes(item) {
    const list = item && item.swaraMs;
    if (Array.isArray(list) && list.length === 5 && list.every((n) => Number.isFinite(Number(n)) && Number(n) >= 0)) {
      return list.map((n) => Number(n));
    }
    return [0, 700, 1400, 2100, 2800];
  }

  function clipStatus(name) {
    if (!Object.prototype.hasOwnProperty.call(clipCache, name)) return "pending";
    return clipCache[name] ? "ready" : "missing";
  }

  async function findNamed(name) {
    if (Object.prototype.hasOwnProperty.call(clipCache, name)) return clipCache[name];
    const url = new URL(`audio/${name}.m4a`, document.baseURI).href;
    try {
      const res = await fetch(url, { method: "HEAD" });
      clipCache[name] = res.ok ? url : null;
    } catch (err) {
      clipCache[name] = null;
    }
    return clipCache[name];
  }

  function stopVoice() {
    audio.pause();
    state.playing = false;
    state.playFrom = null;
  }

  function clearBeatMotion() {
    const beat = document.querySelector("[data-beat]");
    if (!beat) return;
    beat.classList.remove("is-beating");
    beat.getAnimations().forEach((anim) => anim.cancel());
  }

  function stopClap() {
    state.clapping = false;
    clearBeatMotion();
    if (!slow.paused) slow.pause();
  }

  function clearStairs() {
    cancelAnimationFrame(stairFrame);
    stairFrame = 0;
    const stair = document.querySelector("[data-stair]");
    if (!stair) return;
    stair.setAttribute("data-lit", "");
    stair.querySelectorAll("[data-step]").forEach((el) => el.classList.remove("is-lit"));
  }

  function stopVeena() {
    state.swara = null;
    clearStairs();
    if (!swara.paused) swara.pause();
  }

  function stopAudio() {
    turn += 1;
    stopVoice();
    stopClap();
    stopVeena();
  }

  function lightStep(n) {
    const stair = document.querySelector("[data-stair]");
    if (!stair) return;
    const value = String(n);
    stair.setAttribute("data-lit", value);
    const prev = stair.getAttribute("data-order") || "";
    if (prev.split(" ").pop() !== value) stair.setAttribute("data-order", prev ? `${prev} ${value}` : value);
    stair.querySelectorAll("[data-step]").forEach((el) => {
      el.classList.toggle("is-lit", el.getAttribute("data-step") === value);
    });
  }

  function followStairs(direction) {
    const times = swaraTimes(current());
    const order = direction === "down" ? [5, 4, 3, 2, 1] : [1, 2, 3, 4, 5];
    let next = 0;
    clearStairs();
    const stair = document.querySelector("[data-stair]");
    if (stair) stair.setAttribute("data-order", "");
    const tick = () => {
      if (state.swara !== direction || swara.paused || swara.ended) return;
      const t = swara.currentTime * 1000;
      if (next < order.length && t >= times[next]) {
        lightStep(order[next]);
        next += 1;
      }
      stairFrame = requestAnimationFrame(tick);
    };
    stairFrame = requestAnimationFrame(tick);
  }

  function syncClap() {
    const root = document.querySelector("[data-clap]");
    if (!root) return;
    const item = current();
    const status = clipStatus(`${item.id}-slow`);
    const missing = root.querySelector("[data-clap-missing]");
    const hint = root.querySelector("[data-clap-hint]");
    const beat = root.querySelector("[data-beat]");
    if (missing) missing.hidden = status !== "missing";
    if (hint) hint.hidden = status !== "ready";
    if (!beat) return;
    beat.style.setProperty("--beat-ms", `${tempoOf(item)}ms`);
    const playing = state.clapping && !slow.paused && !slow.ended;
    if (status !== "ready") {
      beat.hidden = true;
      clearBeatMotion();
      return;
    }
    beat.hidden = false;
    if (playing) beat.classList.add("is-beating");
    else clearBeatMotion();
  }

  function syncVeena() {
    const root = document.querySelector("[data-veena]");
    if (!root) return;
    const missing = root.querySelector("[data-veena-missing]");
    const up = clipStatus("swara-up");
    const down = clipStatus("swara-down");
    if (missing) missing.hidden = !(up === "missing" || down === "missing");
    root.querySelectorAll("[data-swara]").forEach((btn) => {
      const on = state.swara === btn.getAttribute("data-swara") && !swara.paused && !swara.ended;
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function ripple(btn) {
    const mark = document.createElement("span");
    mark.className = "ripple";
    mark.setAttribute("aria-hidden", "true");
    btn.appendChild(mark);
    const remove = () => {
      if (mark.parentNode) mark.remove();
    };
    mark.addEventListener("animationend", remove);
    setTimeout(remove, 700);
  }

  async function startClap() {
    const item = current();
    stopAudio();
    const mine = turn;
    const url = await findNamed(`${item.id}-slow`);
    if (mine !== turn) return;
    syncClap();
    if (!url) return;
    if (slow.src !== url) slow.src = url;
    else {
      try { slow.currentTime = 0; } catch (err) { /* not seekable yet */ }
    }
    slow.dataset.turn = String(mine);
    try {
      await slow.play();
    } catch (err) {
      if (mine !== turn) return;
      stopClap();
      syncClap();
      return;
    }
    if (slow.dataset.turn !== String(mine) || mine !== turn || slow.paused) return;
    state.clapping = true;
    syncClap();
  }

  async function startSwara(direction) {
    if (direction !== "up" && direction !== "down") return;
    if (current().id !== "saraswati") return;
    stopAudio();
    const mine = turn;
    const name = direction === "down" ? "swara-down" : "swara-up";
    const url = await findNamed(name);
    if (mine !== turn) return;
    syncVeena();
    if (!url) return;
    if (swara.src !== url) swara.src = url;
    else {
      try { swara.currentTime = 0; } catch (err) { /* not seekable yet */ }
    }
    swara.dataset.turn = String(mine);
    try {
      await swara.play();
    } catch (err) {
      if (mine !== turn) return;
      stopVeena();
      syncVeena();
      return;
    }
    if (swara.dataset.turn !== String(mine) || mine !== turn || swara.paused) return;
    state.swara = direction;
    syncVeena();
    followStairs(direction);
  }

  function iconPlay() {
    return `<svg class="icon-play" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9.5-5.5z" fill="currentColor"/></svg>`;
  }

  function iconPause() {
    return `<svg class="icon-pause" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.2" y="2.6" width="3.1" height="10.8" rx="0.8" fill="currentColor"/><rect x="9.7" y="2.6" width="3.1" height="10.8" rx="0.8" fill="currentColor"/></svg>`;
  }

  function badge(id) {
    const ready = audioStatus(id) === "ready";
    if (ready) {
      return `<span class="badge play" data-badge="${id}" aria-hidden="true"><svg width="8" height="8" viewBox="0 0 8 8"><path d="M1.6 1.1v5.8L6.6 4 1.6 1.1z" fill="#FBF8F1"/></svg></span>`;
    }
    return `<span class="badge" data-badge="${id}" aria-hidden="true"><svg width="9" height="9" viewBox="0 0 10 10"><circle cx="5" cy="5" r="3.2" fill="none" stroke="#6A625B" stroke-width="1.4"/></svg></span>`;
  }

  function clockIcon() {
    return `<svg class="ic" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="#6A625B" stroke-width="1.5"/><path d="M8 4.8v3.6l2.2 1.3" stroke="#6A625B" stroke-width="1.5" fill="none" stroke-linecap="round"/></svg>`;
  }

  function art(item, extra) {
    return `<div class="art-mat ${extra || ""}"><div class="frame"><img src="${item.image}" width="1152" height="864" alt="${escapeHtml(item.alt)}"></div></div>`;
  }

  function clapHtml(item) {
    return `<section class="clap" data-clap>
      <button class="btn btn-sec" type="button" data-clap-start>Clap with me</button>
      <p class="hint" data-clap-hint hidden>Tap the circle with the beat.</p>
      <button class="beat" type="button" data-beat hidden style="--beat-ms:${tempoOf(item)}ms" aria-label="Beat"></button>
      <p class="note" data-clap-missing hidden>${clockIcon()}${NOT_YET}</p>
    </section>`;
  }

  function stairSvg() {
    const steps = [
      [1, 8, 98, 32, 22],
      [2, 46, 76, 32, 44],
      [3, 84, 54, 32, 66],
      [4, 122, 32, 32, 88],
      [5, 160, 10, 32, 110],
    ];
    const rects = steps.map(([n, x, y, w, h]) => (
      `<rect data-step="${n}" x="${x}" y="${y}" width="${w}" height="${h}" rx="5"></rect>`
    )).join("");
    return `<svg class="stair" data-stair data-lit="" viewBox="0 0 200 128" aria-hidden="true">${rects}<rect x="6" y="120" width="188" height="4" rx="2" fill="#221E1A" opacity="0.28"></rect></svg>`;
  }

  function veenaHtml(item) {
    if (item.id !== "saraswati") return "";
    return `<section class="veena" data-veena>
      <h2 class="veena-title">Saraswati's veena</h2>
      <p class="hint">Five notes go up, then five notes go down.</p>
      ${stairSvg()}
      <button class="btn btn-sec" type="button" data-swara="up">Play the notes going up</button>
      <button class="btn btn-sec" type="button" data-swara="down">Play the notes going down</button>
      <p class="note" data-veena-missing hidden>${clockIcon()}${NOT_YET}</p>
    </section>`;
  }

  function daysHtml(day) {
    return Array.from({ length: PERIOD }, (_, index) => {
      const n = index + 1;
      const cls = n < day ? "d" : n === day ? "t" : "";
      return `<span class="day ${cls}"></span>`;
    }).join("");
  }

  function renderHome(item) {
    const today = schedule();
    const here = isThisWeek(item);
    const row = state.pack.shlokas.map((entry) => {
      const on = entry.id === item.id;
      return `<button class="mi${on ? " cur" : ""}" type="button" data-shloka="${entry.id}"${on ? ' aria-current="true"' : ""}>
        <span class="tm"><img src="${entry.image}" width="1152" height="864" alt=""></span>
        <span class="nm">${escapeHtml(entry.short)}</span>
        ${badge(entry.id)}
      </button>`;
    }).join("");
    const sub = here
      ? `For ${item.deity} · Week ${today.week} of 2`
      : `For ${item.deity}`;
    const fort = here
      ? `<section class="fort">
          <div class="fort-head"><b>Two weeks with this shloka</b><span>Day ${today.day} of ${PERIOD}</span></div>
          <div class="days" aria-hidden="true">${daysHtml(today.day)}</div>
        </section>`
      : `<button class="btn btn-sec back-week" type="button" data-today>Back to this week</button>`;
    const veena = veenaHtml(item);
    return `<section class="view" data-view="home">
      <div class="kicker">
        <p class="eyebrow">${here ? "Shloka of the week" : "Another shloka"}</p>
        <button class="chip" type="button" data-sheet="all">All 3 shlokas</button>
      </div>
      <h1 class="title">${escapeHtml(item.title)}</h1>
      <p class="sub">${escapeHtml(sub)}</p>
      ${art(item)}
      <button class="btn btn-play is-dim" type="button" data-audio="voice" id="voiceBtn" disabled>
        <span class="disc" aria-hidden="true">${iconPlay()}${iconPause()}</span>
        <span data-voice-label>Play Amma's voice</span>
      </button>
      <p class="note" data-missing hidden>${clockIcon()}${MISSING}</p>
      ${clapHtml(item)}
      <div class="row2">
        <button class="btn btn-sec" type="button" data-sheet="whole">See whole shloka</button>
        <button class="btn btn-sec" type="button" data-goto="practice">Practice</button>
      </div>
      ${fort}
      ${veena}
      <div class="more">
        <p class="more-label">Coming up</p>
        <div class="more-row">${row}</div>
      </div>
    </section>`;
  }

  function renderPractice(item) {
    const total = item.lines.length;
    const index = Math.min(state.line, total - 1);
    state.line = index;
    const dots = item.lines.map((_, dot) => {
      const cls = dot < index ? "d" : dot === index ? "c" : "";
      return `<span class="${cls}"></span>`;
    }).join("");
    const heard = state.heard[`${item.id}:${index}`];
    return `<section class="view" data-view="practice">
      <div class="kicker">
        <button class="back" type="button" data-goto="home">
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M11 4L6 9l5 5" stroke="#6B4420" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
          ${escapeHtml(item.short)}
        </button>
        <span class="eyebrow">Line ${index + 1} of ${total}</span>
      </div>
      <div class="pdots" aria-hidden="true">${dots}</div>
      ${art(item, "p-art")}
      <div class="p-card">
        <p class="lbl">Say this line together</p>
        <h1 class="line" data-practice-line>${escapeHtml(item.lines[index])}</h1>
      </div>
      <div class="steps2">
        <button class="st hear is-dim" type="button" data-audio="hear" id="hearBtn" disabled>
          <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"><path d="M4 8.5h3l4.5-4v13L7 13.5H4z" fill="currentColor"/><path d="M14.5 7.5a5 5 0 010 7M17 5a8.5 8.5 0 010 12" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round"/></svg>
          <span data-hear-label>Hear it</span>
          <span class="chk"${heard ? "" : " hidden"}>Heard</span>
        </button>
        <button class="st say" type="button" data-say>
          <span class="ring" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 20 20"><path d="M3.5 5.5a2 2 0 012-2h9a2 2 0 012 2v6a2 2 0 01-2 2H9l-3.5 3v-3a2 2 0 01-2-2z" fill="#fff"/></svg></span>
          You say it
        </button>
      </div>
      <p class="note" data-missing hidden>${clockIcon()}${MISSING}</p>
      <p class="hint">Amma says it, then Samaya copies. Slowly is fine.</p>
      <div class="navrow">
        <button class="btn btn-sec" type="button" data-line="-1"${index === 0 ? " disabled" : ""}>Back a line</button>
        <button class="btn btn-next" type="button" data-line="1"${index >= total - 1 ? " disabled" : ""}>Next line</button>
      </div>
    </section>`;
  }

  function renderWhole(item) {
    document.getElementById("wholeBody").innerHTML = `<div class="lines">${item.lines.map((line, index) => {
      return `<p class="ln" data-shloka-line><span class="n">${index + 1}</span><span class="t">${escapeHtml(line)}</span></p>`;
    }).join("")}</div>`;
  }

  function renderAll(item) {
    const today = schedule();
    document.getElementById("allBody").innerHTML = state.pack.shlokas.map((entry) => {
      const on = entry.id === item.id;
      const week = entry.id === today.shloka.id ? `<span class="pick-now">This week</span>` : "";
      return `<button class="pick${on ? " is-current" : ""}" type="button" data-shloka="${entry.id}"${on ? ' aria-current="true"' : ""}>
        <span class="pick-art"><img src="${entry.image}" width="1152" height="864" alt=""></span>
        <span class="pick-copy">
          <span class="pick-title">${escapeHtml(entry.title)}</span>
          ${week}
        </span>
      </button>`;
    }).join("");
  }

  function sheetOpen() {
    if (!whole.hidden) return whole;
    if (!all.hidden) return all;
    return null;
  }

  function closeSheets() {
    const which = !whole.hidden ? "whole" : !all.hidden ? "all" : null;
    whole.hidden = true;
    all.hidden = true;
    views.inert = false;
    if (which) {
      const back = views.querySelector(`[data-sheet="${which}"]`);
      if (back) back.focus();
    }
    syncHash();
  }

  function openSheet(name) {
    const item = current();
    if (name === "whole") renderWhole(item);
    if (name === "all") renderAll(item);
    whole.hidden = name !== "whole";
    all.hidden = name !== "all";
    views.inert = true;
    const root = name === "whole" ? whole : all;
    const sheet = root.querySelector(".picker-sheet");
    if (sheet) sheet.scrollTop = 0;
    const close = root.querySelector(".close");
    if (close) close.focus();
    syncAudio();
    syncHash();
  }

  function render() {
    const item = current();
    const open = sheetOpen();
    views.innerHTML = state.view === "practice" ? renderPractice(item) : renderHome(item);
    views.scrollTop = 0;
    renderWhole(item);
    renderAll(item);
    if (open) views.inert = true;
    syncAudio();
    syncHash();
  }

  function syncHash() {
    const hash = !whole.hidden ? "whole" : state.view === "practice" ? "practice" : "home";
    const next = `${location.pathname}${location.search}#${hash}`;
    const now = `${location.pathname}${location.search}${location.hash}`;
    if (now !== next) history.replaceState(null, "", next);
  }

  function syncAudio() {
    const item = current();
    const status = audioStatus(item.id);
    const dim = status !== "ready";
    const playing = state.playing;
    document.querySelectorAll("[data-audio='voice']").forEach((btn) => {
      btn.disabled = dim;
      btn.classList.toggle("is-dim", dim);
      btn.classList.toggle("is-playing", playing);
      btn.setAttribute("aria-pressed", playing ? "true" : "false");
      const label = btn.querySelector("[data-voice-label]");
      if (label) label.textContent = playing ? "Pause Amma's voice" : "Play Amma's voice";
    });
    const hear = document.getElementById("hearBtn");
    if (hear) {
      const fromHear = playing && state.playFrom === "hear";
      hear.disabled = dim;
      hear.classList.toggle("is-dim", dim);
      hear.classList.toggle("is-playing", fromHear);
      hear.setAttribute("aria-pressed", fromHear ? "true" : "false");
      const label = hear.querySelector("[data-hear-label]");
      if (label) label.textContent = fromHear ? "Pause" : "Hear it";
      const chk = hear.querySelector(".chk");
      if (chk) chk.hidden = !state.heard[`${item.id}:${state.line}`];
    }
    document.querySelectorAll("[data-missing]").forEach((note) => {
      note.hidden = status !== "missing";
    });
    document.querySelectorAll("[data-badge]").forEach((el) => {
      const ready = audioStatus(el.getAttribute("data-badge")) === "ready";
      el.classList.toggle("play", ready);
      el.innerHTML = ready
        ? `<svg width="8" height="8" viewBox="0 0 8 8"><path d="M1.6 1.1v5.8L6.6 4 1.6 1.1z" fill="#FBF8F1"/></svg>`
        : `<svg width="9" height="9" viewBox="0 0 10 10"><circle cx="5" cy="5" r="3.2" fill="none" stroke="#6A625B" stroke-width="1.4"/></svg>`;
    });
    syncClap();
    syncVeena();
  }

  async function toggleAudio(from) {
    const item = current();
    const url = await findAudio(item.id);
    syncAudio();
    if (!url) return;
    if (state.playing && state.playFrom === from) {
      stopAudio();
      syncAudio();
      return;
    }
    stopAudio();
    const mine = turn;
    if (audio.src !== url) audio.src = url;
    else {
      try { audio.currentTime = 0; } catch (err) { /* not seekable yet */ }
    }
    audio.dataset.turn = String(mine);
    state.playFrom = from;
    try {
      await audio.play();
    } catch (err) {
      if (mine !== turn) return;
      stopVoice();
      syncAudio();
      return;
    }
    if (audio.dataset.turn !== String(mine) || mine !== turn) return;
    state.playing = true;
    syncAudio();
  }

  audio.addEventListener("ended", () => {
    const from = state.playFrom;
    const item = current();
    if (from === "hear") state.heard[`${item.id}:${state.line}`] = true;
    stopVoice();
    syncAudio();
  });

  slow.addEventListener("ended", () => {
    state.clapping = false;
    syncClap();
  });

  swara.addEventListener("ended", () => {
    state.swara = null;
    clearStairs();
    syncVeena();
  });

  function choose(id) {
    if (!state.pack.shlokas.some((item) => item.id === id)) return;
    stopAudio();
    const today = schedule();
    state.browseId = id === today.shloka.id ? null : id;
    state.line = 0;
    state.view = "home";
    closeSheets();
    render();
  }

  document.addEventListener("click", (event) => {
    const target = event.target.closest("button");
    if (!target || target.disabled) return;
    if (target.dataset.sheet) openSheet(target.dataset.sheet);
    else if (target.hasAttribute("data-close") || target.classList.contains("picker-backdrop")) closeSheets();
    else if (target.dataset.goto) {
      stopAudio();
      state.view = target.dataset.goto === "practice" ? "practice" : "home";
      closeSheets();
      render();
    } else if (target.dataset.shloka) choose(target.dataset.shloka);
    else if (target.hasAttribute("data-today")) {
      stopAudio();
      state.browseId = null;
      state.line = 0;
      state.view = "home";
      render();
    } else if (target.dataset.line) {
      const next = state.line + Number(target.dataset.line);
      const count = current().lines.length;
      if (next < 0 || next >= count) return;
      stopAudio();
      state.line = next;
      render();
    } else if (target.hasAttribute("data-say")) {
      const on = target.getAttribute("aria-pressed") === "true";
      target.setAttribute("aria-pressed", on ? "false" : "true");
    } else if (target.hasAttribute("data-clap-start")) startClap();
    else if (target.hasAttribute("data-beat")) ripple(target);
    else if (target.dataset.swara) startSwara(target.dataset.swara);
    else if (target.dataset.audio) toggleAudio(target.dataset.audio);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && sheetOpen()) closeSheets();
  });

  whole.addEventListener("click", (event) => {
    if (event.target === whole || event.target.classList.contains("picker-backdrop")) closeSheets();
  });
  all.addEventListener("click", (event) => {
    if (event.target === all || event.target.classList.contains("picker-backdrop")) closeSheets();
  });

  async function boot() {
    let pack;
    try {
      const res = await fetch(new URL("data/shlokas.json", document.baseURI));
      if (!res.ok) throw new Error("missing");
      pack = await res.json();
      if (!pack || !Array.isArray(pack.shlokas) || pack.shlokas.length !== 3 || !dayUtc(pack.epoch)) throw new Error("shape");
      pack.shlokas.forEach((item) => {
        if (!item || !Array.isArray(item.lines) || item.lines.some((line) => typeof line !== "string")) {
          throw new Error("lines");
        }
      });
    } catch (err) {
      views.innerHTML = `<p class="note">The shlokas did not load. Refresh the page.</p>`;
      return;
    }
    state.pack = pack;
    const opening = location.hash.replace(/^#/, "");
    if (opening === "practice") state.view = "practice";
    render();
    if (opening === "whole") openSheet("whole");
    const clipNames = pack.shlokas.map((item) => `${item.id}-slow`).concat(["swara-up", "swara-down"]);
    Promise.all(pack.shlokas.map((item) => findAudio(item.id)).concat(clipNames.map((name) => findNamed(name)))).then(() => {
      if (!state.playing) syncAudio();
      else {
        syncClap();
        syncVeena();
      }
    });
  }

  boot();
})();
