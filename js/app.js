(function () {
  const MISSING = "Not recorded yet. Record it once in Voice Memos and it plays here.";
  const PERIOD = 14;
  // Mayamalavagowla, the first scale children learn on the veena.
  const SWARAS = [
    { name: "Sa", ratio: 1 },
    { name: "Ri", ratio: 16 / 15 },
    { name: "Ga", ratio: 5 / 4 },
    { name: "Ma", ratio: 4 / 3 },
    { name: "Pa", ratio: 3 / 2 },
  ];
  const SA_HZ = 220;

  const state = {
    pack: null,
    browseId: null,
    view: "home",
    line: 0,
    heard: Object.create(null),
    playing: false,
    playFrom: null,
    clapping: false,
    wood: false,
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
  let woodTimer = 0;
  let toneCtx = null;
  let lastPluckButton = null;
  let lastPluckAt = 0;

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

  function pulseEl(beat) {
    return beat || null;
  }

  function detachWood() {
    const beat = document.querySelector("[data-beat]");
    const mover = pulseEl(beat);
    if (mover && mover._woodIter) {
      mover.removeEventListener("animationiteration", mover._woodIter);
      mover._woodIter = null;
    }
    if (woodTimer) {
      clearInterval(woodTimer);
      woodTimer = 0;
    }
  }

  function stopClap() {
    state.clapping = false;
    state.wood = false;
    detachWood();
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
    const beat = document.querySelector("[data-beat]");
    if (!beat) return;
    beat.style.setProperty("--beat-ms", `${tempoOf(current())}ms`);
    beat.setAttribute("data-wood", state.wood ? "on" : "off");
    if (state.clapping) beat.classList.add("is-beating");
    else clearBeatMotion();
  }

  function syncVeena() {
    const root = document.querySelector("[data-veena]");
    if (!root) return;
    root.querySelectorAll("[data-swara]").forEach((btn) => {
      const on = state.swara === btn.getAttribute("data-swara") && !swara.paused && !swara.ended;
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function rippleAt(event) {
    const stage = event.target.closest("[data-ripple-stage]");
    if (!stage) return;
    const button = event.target.closest("button");
    if (button && !button.hasAttribute("data-beat")) return;
    const box = stage.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    for (let i = 0; i < 3; i += 1) {
      const mark = document.createElement("span");
      mark.className = i === 0 ? "ripple" : `ripple d${i}`;
      mark.setAttribute("aria-hidden", "true");
      mark.style.left = `${x}px`;
      mark.style.top = `${y}px`;
      stage.appendChild(mark);
      const remove = () => {
        if (mark.parentNode) mark.remove();
      };
      mark.addEventListener("animationend", remove);
      setTimeout(remove, 1700 + i * 180);
    }
  }

  function ensureAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!toneCtx) {
      try {
        toneCtx = new AC();
      } catch (err) {
        return null;
      }
    }
    if (toneCtx.state === "suspended") toneCtx.resume().catch(() => {});
    return toneCtx;
  }

  function woodBurst(ctx, when, freq) {
    const dur = 0.04;
    const rate = ctx.sampleRate;
    const length = Math.max(1, Math.floor(rate * dur));
    const buffer = ctx.createBuffer(1, length, rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (rate * 0.006));
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = freq;
    filter.Q.value = 3;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.2, when);
    gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(when);
    src.stop(when + 0.06);
  }

  function clack() {
    const ctx = ensureAudio();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      woodBurst(ctx, now, 720);
      woodBurst(ctx, now + 0.018, 1400);
    } catch (err) {
      /* keep the child's screen quiet */
    }
  }

  function startWood() {
    if (state.view !== "clap") return;
    detachWood();
    state.wood = true;
    state.clapping = true;
    syncClap();
    const beat = document.querySelector("[data-beat]");
    const ms = tempoOf(current());
    const tick = () => {
      if (state.wood) clack();
    };
    tick();
    const mover = pulseEl(beat);
    if (!mover) return;
    const name = getComputedStyle(mover).animationName;
    if (name && name !== "none") {
      const onIter = () => tick();
      mover.addEventListener("animationiteration", onIter);
      mover._woodIter = onIter;
    } else {
      woodTimer = setInterval(tick, ms);
    }
  }

  function pluck(ratio) {
    const ctx = ensureAudio();
    if (!ctx) return;
    const freq = SA_HZ * ratio;
    if (!Number.isFinite(freq) || freq < 40) return;
    try {
      const now = ctx.currentTime;
      const dur = 1.25;
      const rate = ctx.sampleRate;
      const length = Math.max(2, Math.floor(rate * dur));
      const period = Math.max(2, Math.round(rate / freq));
      const buffer = ctx.createBuffer(1, length, rate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < period && i < length; i += 1) data[i] = Math.random() * 2 - 1;
      for (let i = period; i < length; i += 1) {
        data[i] = (data[i - period] + data[i - period + 1]) * 0.5 * 0.994;
      }
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.setValueAtTime(2400, now);
      filter.frequency.exponentialRampToValueAtTime(700, now + 0.4);
      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(0.2, now);
      noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      src.connect(filter);
      filter.connect(noiseGain);
      noiseGain.connect(ctx.destination);
      src.start(now);

      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.value = freq;
      const body = ctx.createGain();
      body.gain.setValueAtTime(0.0001, now);
      body.gain.exponentialRampToValueAtTime(0.07, now + 0.02);
      body.gain.exponentialRampToValueAtTime(0.0001, now + 1.15);
      osc.connect(body);
      body.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 1.2);
    } catch (err) {
      /* keep the child's screen quiet */
    }
  }

  function pluckStep(button) {
    const now = Date.now();
    if (button === lastPluckButton && now - lastPluckAt < 350) return;
    lastPluckButton = button;
    lastPluckAt = now;
    const ratio = Number(button.getAttribute("data-ratio"));
    if (!Number.isFinite(ratio)) return;
    pluck(ratio);
    button.classList.add("is-plucked");
    const stamp = String(now);
    button.dataset.pluck = stamp;
    setTimeout(() => {
      if (button.dataset.pluck === stamp) button.classList.remove("is-plucked");
    }, 680);
  }

  async function beginClap() {
    const item = current();
    const mine = turn;
    const url = await findNamed(`${item.id}-slow`);
    if (mine !== turn || state.view !== "clap") return;
    if (!url) {
      startWood();
      return;
    }
    if (slow.src !== url) slow.src = url;
    else {
      try { slow.currentTime = 0; } catch (err) { /* not seekable yet */ }
    }
    slow.dataset.turn = String(mine);
    try {
      await slow.play();
    } catch (err) {
      if (mine !== turn || state.view !== "clap") return;
      startWood();
      return;
    }
    if (slow.dataset.turn !== String(mine) || mine !== turn || slow.paused || state.view !== "clap") return;
    state.wood = false;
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

  function backSvg() {
    return `<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M11 4L6 9l5 5" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  function mandalaSvg() {
    const petals = (count, path, fill, spin) => Array.from({ length: count }, (_, i) => {
      const rot = spin + (360 / count) * i;
      return `<path d="${path}" fill="${fill}" stroke="#C9842A" stroke-width="0.7" transform="rotate(${rot} 100 100)"/>`;
    }).join("");
    const outer = petals(8, "M100 100 C80 72 70 40 100 16 C130 40 120 72 100 100Z", "url(#petalOuter)", 0);
    const inner = petals(8, "M100 100 C88 80 82 58 100 42 C118 58 112 80 100 100Z", "url(#petalInner)", 22.5);
    return `<svg class="mandala-svg" viewBox="0 0 200 200" aria-hidden="true">
      <defs>
        <radialGradient id="halo" cx="50%" cy="48%" r="52%">
          <stop offset="0%" stop-color="#FFE7A8"/>
          <stop offset="48%" stop-color="#F0B84A" stop-opacity="0.55"/>
          <stop offset="100%" stop-color="#F0B84A" stop-opacity="0"/>
        </radialGradient>
        <linearGradient id="petalOuter" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0%" stop-color="#D4536A"/>
          <stop offset="38%" stop-color="#F0A04A"/>
          <stop offset="100%" stop-color="#FFE7A0"/>
        </linearGradient>
        <linearGradient id="petalInner" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0%" stop-color="#E08A28"/>
          <stop offset="100%" stop-color="#FFF4C8"/>
        </linearGradient>
        <linearGradient id="flameGrad" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0%" stop-color="#E25822"/>
          <stop offset="46%" stop-color="#FFB347"/>
          <stop offset="100%" stop-color="#FFF8D8"/>
        </linearGradient>
        <radialGradient id="bowl" cx="50%" cy="35%" r="70%">
          <stop offset="0%" stop-color="#FFE39A"/>
          <stop offset="62%" stop-color="#E0A03A"/>
          <stop offset="100%" stop-color="#8A5A2B"/>
        </radialGradient>
      </defs>
      <circle cx="100" cy="100" r="96" fill="url(#halo)"/>
      <circle cx="100" cy="100" r="90" fill="none" stroke="#F0C15A" stroke-width="1.25" opacity="0.8"/>
      <circle cx="100" cy="100" r="78" fill="none" stroke="#E7A15A" stroke-width="0.8" opacity="0.45"/>
      <g>${outer}</g>
      <g>${inner}</g>
      <circle cx="100" cy="100" r="34" fill="#FFF8EA"/>
      <circle cx="100" cy="100" r="34" fill="none" stroke="#E6C37A" stroke-width="1.6"/>
      <ellipse cx="100" cy="112" rx="22" ry="9" fill="url(#bowl)"/>
      <ellipse cx="100" cy="108" rx="13" ry="4.5" fill="#3A2416" opacity="0.55"/>
      <path d="M100 106 C100 106 86 86 100 64 C114 86 100 106 100 106Z" fill="url(#flameGrad)"/>
      <path d="M100 102 C100 102 94 88 100 74 C106 88 100 102 100 102Z" fill="#FFF8D8"/>
    </svg>`;
  }

  function pills(item) {
    const veena = item.id === "saraswati"
      ? `<button class="pill" type="button" data-goto="veena">Veena</button>`
      : "";
    return `<div class="pills">
      <button class="pill" type="button" data-goto="clap">Clap</button>
      ${veena}
      <button class="pill" type="button" data-sheet="whole">Lines</button>
      <button class="pill" type="button" data-goto="practice">Practice</button>
    </div>`;
  }

  function renderClap(item) {
    return `<section class="view sanctuary" data-view="clap" data-ripple-stage>
      <button class="back" type="button" data-goto="home">${backSvg()}Back</button>
      <div class="stage">
        <button class="beat" type="button" data-beat data-wood="off" style="--beat-ms:${tempoOf(item)}ms" aria-label="Beat">${mandalaSvg()}</button>
      </div>
    </section>`;
  }

  function renderVeena() {
    const strings = SWARAS.map((note, index) => {
      return `<button class="string" type="button" data-step="${index + 1}" data-ratio="${note.ratio}">
        <span class="string-line" aria-hidden="true"></span>
        <span class="string-stone">${note.name}</span>
      </button>`;
    }).join("");
    return `<section class="view sanctuary" data-view="veena" data-veena>
      <button class="back" type="button" data-goto="home">${backSvg()}Back</button>
      <div class="veena-stage">
        <div class="veena-silhouette" aria-hidden="true">
          <div class="veena-peg"></div>
          <div class="veena-neck"></div>
          <div class="veena-bowl"></div>
        </div>
        <div class="strings" data-stair data-lit="">${strings}</div>
      </div>
      <div class="swara-row">
        <button class="pill" type="button" data-swara="up" aria-pressed="false">Up</button>
        <button class="pill" type="button" data-swara="down" aria-pressed="false">Down</button>
      </div>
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
          <div class="fort-head"><span>Day ${today.day} of ${PERIOD}</span></div>
          <div class="days" aria-hidden="true">${daysHtml(today.day)}</div>
        </section>`
      : `<button class="btn btn-sec back-week" type="button" data-today>Back to this week</button>`;
    return `<section class="view home" data-view="home">
      <div class="kicker">
        <p class="eyebrow">${here ? "Shloka of the week" : "Another shloka"}</p>
        <button class="chip" type="button" data-sheet="all">All ${state.pack.shlokas.length} shlokas</button>
      </div>
      <h1 class="title">${escapeHtml(item.title)}</h1>
      <p class="sub">${escapeHtml(sub)}</p>
      ${art(item)}
      <button class="btn btn-play is-dim" type="button" data-audio="voice" id="voiceBtn" disabled>
        <span class="disc" aria-hidden="true">${iconPlay()}${iconPause()}</span>
        <span data-voice-label>Play Amma's voice</span>
      </button>
      <p class="note" data-missing hidden>${clockIcon()}${MISSING}</p>
      ${fort}
      <div class="more">
        <p class="more-label">Coming up</p>
        <div class="more-row">${row}</div>
      </div>
      ${pills(item)}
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
          ${backSvg()}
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

  function renderView(item) {
    if (state.view === "veena" && item.id !== "saraswati") state.view = "home";
    if (state.view === "practice") return renderPractice(item);
    if (state.view === "clap") return renderClap(item);
    if (state.view === "veena") return renderVeena();
    return renderHome(item);
  }

  function render() {
    const item = current();
    const open = sheetOpen();
    views.innerHTML = renderView(item);
    views.scrollTop = 0;
    renderWhole(item);
    renderAll(item);
    if (open) views.inert = true;
    syncAudio();
    syncHash();
  }

  function syncHash() {
    const viewName = state.view === "practice" || state.view === "clap" || state.view === "veena" ? state.view : "home";
    const hash = !whole.hidden ? "whole" : viewName;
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
    state.wood = false;
    detachWood();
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

  document.addEventListener("pointerdown", (event) => {
    const step = event.target.closest("[data-step]");
    if (!step || step.disabled) return;
    pluckStep(step);
  });

  document.addEventListener("click", (event) => {
    rippleAt(event);
    const target = event.target.closest("button");
    if (!target || target.disabled) return;
    if (target.dataset.sheet) openSheet(target.dataset.sheet);
    else if (target.hasAttribute("data-close") || target.classList.contains("picker-backdrop")) closeSheets();
    else if (target.dataset.goto) {
      const next = target.dataset.goto;
      if (next === "clap" || next === "veena") ensureAudio();
      stopAudio();
      if (next === "practice" || next === "clap") state.view = next;
      else if (next === "veena" && current().id === "saraswati") state.view = "veena";
      else state.view = "home";
      closeSheets();
      render();
      if (state.view === "clap") beginClap();
    } else if (target.hasAttribute("data-step") && event.detail === 0) pluckStep(target);
    else if (target.dataset.shloka) choose(target.dataset.shloka);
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
    } else if (target.dataset.swara) startSwara(target.dataset.swara);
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
      if (!pack || !Array.isArray(pack.shlokas) || pack.shlokas.length < 1 || !dayUtc(pack.epoch)) throw new Error("shape");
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
    if (opening === "practice" || opening === "clap" || opening === "veena") state.view = opening;
    render();
    if (state.view === "clap") beginClap();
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
