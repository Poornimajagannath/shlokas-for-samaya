import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const NOT_YET = "Amma hasn't recorded this one yet";
const WIDTHS = [
  { width: 320, height: 568, name: "320" },
  { width: 390, height: 844, name: "390" },
];

function silence(seconds, file) {
  execFileSync("ffmpeg", [
    "-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
    "-t", String(seconds), "-q:a", "9", file,
  ], { stdio: "ignore" });
}

function pack() {
  return JSON.parse(fs.readFileSync(new URL("../data/shlokas.json", import.meta.url), "utf8"));
}

async function arm(page) {
  const keys = {
    devices: "media" + "Devices",
    gum: "get" + "UserMedia",
    synth: "speech" + "Synthesis",
    mic: "__micCalls",
    robot: "__robotCalls",
  };
  await page.addInitScript((keys) => {
    window.__clips = [];
    window.__overlaps = 0;
    window.__beatFaults = 0;
    window.__beatBad = 0;
    window.__buffers = 0;
    window.__pitches = [];
    window[keys.mic] = 0;
    window[keys.robot] = 0;
    const OrigAC = window.AudioContext || window.webkitAudioContext;
    if (OrigAC) {
      const Wrapped = function () {
        const ctx = new OrigAC();
        const origOsc = ctx.createOscillator.bind(ctx);
        const origBuf = ctx.createBufferSource.bind(ctx);
        ctx.createOscillator = function () {
          const osc = origOsc();
          const origConnect = osc.connect.bind(osc);
          osc.connect = function () {
            window.__pitches.push(osc.frequency.value);
            return origConnect.apply(osc, arguments);
          };
          return osc;
        };
        ctx.createBufferSource = function () {
          const src = origBuf();
          const origStart = src.start.bind(src);
          src.start = function () {
            window.__buffers += 1;
            return origStart.apply(src, arguments);
          };
          return src;
        };
        return ctx;
      };
      window.AudioContext = Wrapped;
      if (window.webkitAudioContext) window.webkitAudioContext = Wrapped;
    }
    const devices = navigator[keys.devices];
    if (devices && devices[keys.gum]) {
      const orig = devices[keys.gum].bind(devices);
      devices[keys.gum] = function () {
        window[keys.mic] += 1;
        return orig.apply(this, arguments);
      };
    }
    const synth = window[keys.synth];
    if (synth && synth.speak) {
      const speak = synth.speak.bind(synth);
      synth.speak = function () {
        window[keys.robot] += 1;
        return speak.apply(this, arguments);
      };
    }
    const origPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      const src = String(this.src || this.currentSrc || "");
      for (const other of window.__clips) {
        const el = other.el;
        if (el !== this && !el.paused && !el.ended && !el.muted && el.volume > 0) window.__overlaps += 1;
      }
      window.__clips.push({ src, el: this });
      return origPlay.apply(this, arguments);
    };
    setInterval(() => {
      const beat = document.querySelector("[data-beat]");
      const beating = !!(beat && !beat.hidden && beat.classList.contains("is-beating"));
      const animating = !!(beat && beat.getAnimations().some((anim) => anim.playState === "running"));
      const playing = window.__clips.some((item) => (
        item.src.indexOf("-slow") !== -1 && item.el && !item.el.paused && !item.el.ended
      ));
      const wood = beat && beat.getAttribute("data-wood") === "on";
      if ((beating || animating) && !playing && !wood) window.__beatBad += 1;
      else window.__beatBad = 0;
      if (window.__beatBad >= 3) window.__beatFaults += 1;
    }, 40);
  }, keys);
}

function routeAudio(page, mode, files) {
  return page.route("**/audio/**", async (route) => {
    const url = route.request().url();
    if (mode.ready && url.includes(".m4a")) {
      const body = fs.readFileSync(url.includes("swara-") ? files.swara : files.slow);
      await route.fulfill({ status: 200, contentType: "audio/mpeg", body });
      return;
    }
    await route.fulfill({ status: 404, body: "missing" });
  });
}

async function shot(page, name) {
  fs.mkdirSync("/opt/cursor/artifacts", { recursive: true });
  await page.screenshot({ path: `/opt/cursor/artifacts/${name}.png` });
}

async function expectFits(page) {
  const problems = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const problems = [];
    if (document.documentElement.scrollWidth > width + 1) problems.push(`sideways scroll ${document.documentElement.scrollWidth}`);
    for (const el of document.body.querySelectorAll("*")) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const box = el.getBoundingClientRect();
      if (box.width < 1 && box.height < 1) continue;
      if (box.right > width + 1.5 || box.left < -1.5) {
        problems.push(`${el.tagName}.${String(el.className).slice(0, 48)} ${box.left.toFixed(1)}-${box.right.toFixed(1)}`);
      }
    }
    for (const el of document.querySelectorAll("body *")) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const hasText = [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim());
      if (!hasText) continue;
      const size = Math.round(Number.parseFloat(style.fontSize));
      if (![16, 20, 28].includes(size)) problems.push(`text ${size}px on ${el.className}`);
    }
    return problems.slice(0, 12);
  });
  expect(problems, problems.join("\n")).toEqual([]);
}

async function expectNoJudgment(page) {
  const blob = await page.evaluate(() => {
    const bits = [document.body.innerText];
    for (const el of document.querySelectorAll("[aria-label], [title]")) {
      bits.push(el.getAttribute("aria-label") || "", el.getAttribute("title") || "");
    }
    return bits.join("\n");
  });
  expect(blob).not.toMatch(/\bscore\b|\bstreak\b|tap count|\bon beat\b|\bpoints\b|\bcombo\b/i);
  expect(await page.locator("[data-score], [data-streak], [data-taps], [data-count]").count()).toBe(0);
}

async function privacyCounts(page) {
  const keys = { mic: "__micCalls", robot: "__robotCalls" };
  return page.evaluate((keys) => ({
    mic: window[keys.mic] || 0,
    robot: window[keys.robot] || 0,
    faults: window.__beatFaults || 0,
    overlaps: window.__overlaps || 0,
  }), keys);
}

function beatMs(id) {
  const item = pack().shlokas.find((entry) => entry.id === id);
  const n = Number(item.beatMs);
  return Number.isFinite(n) && n >= 200 ? Math.round(n) : 900;
}

const SA = 220;
const NOTES = [
  ["Sa", 1],
  ["Ri", 16 / 15],
  ["Ga", 5 / 4],
  ["Ma", 4 / 3],
  ["Pa", 3 / 2],
];

async function settleStill(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const img = document.querySelector("[data-view='home'] .frame img, [data-view='clap'] img, [data-view='veena'] img");
    if (img && !img.complete) {
      await new Promise((resolve) => {
        img.addEventListener("load", resolve, { once: true });
        img.addEventListener("error", resolve, { once: true });
      });
    }
    const pending = document.getAnimations().filter((anim) => {
      const timing = anim.effect && anim.effect.getTiming();
      return timing && timing.iterations !== Infinity;
    });
    await Promise.all(pending.map((anim) => anim.finished.catch(() => {})));
  });
}

test("the lotus breathes with the slow chant, or a wooden beat when none is recorded", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "iphone-14", "320 and 390 are set inside this test");
  test.setTimeout(90_000);
  const files = {
    slow: "/tmp/samaya-slow.mp3",
    swara: "/tmp/samaya-swara.mp3",
  };
  silence(2.4, files.slow);
  silence(3.6, files.swara);
  const mode = { ready: false };
  await arm(page);
  await routeAudio(page, mode, files);

  for (const phone of WIDTHS) {
    await page.setViewportSize({ width: phone.width, height: phone.height });
    await page.goto("/?on=2026-11-23");
    await expect(page.getByRole("heading", { name: "Gajaananam", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Clap", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Lines", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Practice", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Veena", exact: true })).toHaveCount(0);
    await expect(page.locator("[data-view='home'] [data-beat]")).toHaveCount(0);
    await expect(page.locator("[data-veena]")).toHaveCount(0);
    await expect(page.getByText(NOT_YET)).toHaveCount(0);
    await expectFits(page);
    if (phone.width === 390) {
      await settleStill(page);
      await shot(page, "shloka-clean-390");
    }

    await page.getByRole("button", { name: "Clap", exact: true }).click();
    const clap = page.locator("[data-view='clap']");
    await expect(clap).toBeVisible();
    await expect(clap).toHaveText("Back");
    const beat = page.getByRole("button", { name: "Beat" });
    await expect(beat).toBeVisible();
    await expect(beat.locator("svg")).toHaveCount(1);
    const bg = await beat.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).not.toBe("rgb(138, 90, 43)");
    await page.waitForFunction(() => {
      const el = document.querySelector("[data-beat]");
      return !!(el && el.classList.contains("is-beating") && el.getAttribute("data-wood") === "on" && el.getAnimations().some((anim) => anim.playState === "running") && window.__buffers > 0);
    });
    const wood = await beat.evaluate((el) => {
      const anim = el.getAnimations().find((item) => item.playState === "running");
      const timing = anim && anim.effect ? anim.effect.getComputedTiming() : null;
      return {
        duration: timing ? timing.duration : null,
        clips: window.__clips.length,
      };
    });
    expect(wood.clips).toBe(0);
    expect(Number(wood.duration)).toBe(beatMs("gajananam"));
    await expect(page.getByText(NOT_YET)).toHaveCount(0);
    await expectFits(page);
    if (phone.width === 390) {
      await settleStill(page);
      await shot(page, "clap-fullscreen-390");
    }
    const beforeWood = await page.locator("body").innerText();
    for (let i = 0; i < 4; i += 1) await beat.click({ force: true });
    await expect(page.locator(".ripple").first()).toBeVisible();
    expect(await page.locator("body").innerText()).toBe(beforeWood);
    await expectNoJudgment(page);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.locator("[data-view='home']")).toBeVisible();
    await expect(page.locator("[data-beat]")).toHaveCount(0);
    await page.waitForTimeout(200);
    const quiet = await privacyCounts(page);
    expect(quiet.faults).toBe(0);
    expect(quiet.mic).toBe(0);
    expect(quiet.robot).toBe(0);

    mode.ready = true;
    await page.goto("/?on=2026-11-23");
    await expect(page.locator("[data-beat]")).toHaveCount(0);
    await page.getByRole("button", { name: "Clap", exact: true }).click();
    const playingBeat = page.getByRole("button", { name: "Beat" });
    await page.waitForFunction(() => {
      const el = document.querySelector("[data-beat]");
      const clip = [...window.__clips].reverse().find((item) => item.src.indexOf("-slow") !== -1);
      return !!(el && el.classList.contains("is-beating") && el.getAttribute("data-wood") === "off" && clip && !clip.el.paused && !clip.el.ended && el.getAnimations().some((anim) => anim.playState === "running"));
    });
    const during = await playingBeat.evaluate((el) => {
      const anim = el.getAnimations().find((item) => item.playState === "running");
      const timing = anim && anim.effect ? anim.effect.getComputedTiming() : null;
      const clip = [...window.__clips].reverse().find((item) => item.src.indexOf("-slow") !== -1);
      return {
        duration: timing ? timing.duration : null,
        src: clip ? clip.src : "",
        paused: clip ? clip.el.paused : true,
        wood: el.getAttribute("data-wood"),
      };
    });
    expect(during.src).toContain("/audio/gajananam-slow.m4a");
    expect(during.paused).toBe(false);
    expect(during.wood).toBe("off");
    expect(Number(during.duration)).toBe(beatMs("gajananam"));
    const before = await page.locator("[data-view='clap']").innerText();
    for (let i = 0; i < 4; i += 1) await playingBeat.click({ force: true });
    await expect(page.locator(".ripple").first()).toBeVisible();
    expect(await page.locator("[data-view='clap']").innerText()).toBe(before);
    await expectNoJudgment(page);
    await page.waitForFunction(() => {
      const el = document.querySelector("[data-beat]");
      const clip = [...window.__clips].reverse().find((item) => item.src.indexOf("-slow") !== -1);
      const running = el && el.getAnimations().some((anim) => anim.playState === "running");
      return !!(clip && clip.el.ended && el && !el.classList.contains("is-beating") && el.getAttribute("data-wood") === "off" && !running);
    });
    await page.waitForTimeout(280);
    const clipState = await page.evaluate(() => {
      const clip = [...window.__clips].reverse().find((item) => item.src.indexOf("-slow") !== -1);
      return { ended: clip.el.ended, paused: clip.el.paused, loop: clip.el.loop };
    });
    expect(clipState).toEqual({ ended: true, paused: true, loop: false });
    const counts = await privacyCounts(page);
    expect(counts.faults).toBe(0);
    expect(counts.overlaps).toBe(0);
    expect(counts.mic).toBe(0);
    expect(counts.robot).toBe(0);
    mode.ready = false;
  }

  for (const id of ["saraswati", "raghavendra"]) {
    const on = id === "saraswati" ? "2026-12-04" : "2026-12-18";
    mode.ready = true;
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/?on=${on}`);
    await expect(page.locator("[data-view='home'] [data-beat]")).toHaveCount(0);
    await page.getByRole("button", { name: "Clap", exact: true }).click();
    await expect(page.locator("[data-beat]")).toBeVisible();
    const tempo = await page.locator("[data-beat]").evaluate((el) => getComputedStyle(el).getPropertyValue("--beat-ms").trim());
    expect(tempo, id).toBe(`${beatMs(id)}ms`);
  }

  const stripped = pack();
  for (const item of stripped.shlokas) delete item.beatMs;
  await page.route("**/data/shlokas.json", async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(stripped) });
  });
  await page.goto("/?on=2026-11-23");
  await page.getByRole("button", { name: "Clap", exact: true }).click();
  await expect(page.locator("[data-beat]")).toBeVisible();
  const fallback = await page.locator("[data-beat]").evaluate((el) => getComputedStyle(el).getPropertyValue("--beat-ms").trim());
  expect(fallback).toBe("900ms");
  await page.waitForFunction(() => {
    const el = document.querySelector("[data-beat]");
    return !!(el && el.classList.contains("is-beating") && el.getAnimations().some((anim) => anim.playState === "running"));
  });
  const fallbackDuration = await page.locator("[data-beat]").evaluate((el) => {
    const anim = el.getAnimations().find((item) => item.playState === "running");
    return anim && anim.effect ? anim.effect.getComputedTiming().duration : null;
  });
  expect(Number(fallbackDuration)).toBe(900);
  await page.waitForFunction(() => {
    const el = document.querySelector("[data-beat]");
    return el && !el.classList.contains("is-beating");
  });
  expect((await privacyCounts(page)).faults).toBe(0);
});

async function watchStair(page) {
  await page.evaluate(() => {
    window.__stairGen = (window.__stairGen || 0) + 1;
    const gen = window.__stairGen;
    window.__stair = [];
    const watch = () => {
      if (window.__stairGen !== gen) return;
      const stair = document.querySelector("[data-stair]");
      if (stair) {
        const lit = stair.getAttribute("data-lit") || "";
        if (lit) {
          const marked = [...stair.querySelectorAll("[data-step].is-lit")].map((el) => el.getAttribute("data-step"));
          const last = window.__stair[window.__stair.length - 1];
          if (!last || last.lit !== lit) window.__stair.push({ lit, marked });
        }
      }
      requestAnimationFrame(watch);
    };
    requestAnimationFrame(watch);
  });
}

test("Saraswati's veena lights five steps in order and only on that shloka", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "iphone-14", "320 and 390 are set inside this test");
  test.setTimeout(90_000);
  const files = {
    slow: "/tmp/samaya-slow-veena.mp3",
    swara: "/tmp/samaya-swara-clip.mp3",
  };
  const last = pack().shlokas.find((item) => item.id === "saraswati").swaraMs.at(-1);
  silence(2.2, files.slow);
  silence(last / 1000 + 1, files.swara);
  const mode = { ready: false };
  await arm(page);
  await routeAudio(page, mode, files);
  const dates = [
    ["2026-11-23", "gajananam", 0],
    ["2026-12-04", "saraswati", 1],
    ["2026-12-18", "raghavendra", 0],
  ];

  for (const phone of WIDTHS) {
    await page.setViewportSize({ width: phone.width, height: phone.height });
    for (const [on, id, count] of dates) {
      await page.goto(`/?on=${on}`);
      await expect(page.getByRole("button", { name: "Veena", exact: true }), `${phone.name} ${id}`).toHaveCount(count);
      await expect(page.locator("[data-veena]"), `${phone.name} ${id}`).toHaveCount(0);
      await expect(page.locator("[data-beat]"), `${phone.name} ${id}`).toHaveCount(0);
    }

    await page.goto("/?on=2026-11-23");
    await page.getByRole("button", { name: "Saraswati", exact: true }).click();
    await expect(page.getByRole("button", { name: "Veena", exact: true })).toHaveCount(1);
    await expect(page.locator("[data-veena]")).toHaveCount(0);
    await page.getByRole("button", { name: "Back to this week" }).click();
    await expect(page.getByRole("button", { name: "Veena", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Raghavendra", exact: true }).click();
    await expect(page.getByRole("button", { name: "Veena", exact: true })).toHaveCount(0);

    await page.goto("/?on=2026-12-04");
    await expect(page.getByText(NOT_YET)).toHaveCount(0);
    await page.getByRole("button", { name: "Veena", exact: true }).click();
    const veena = page.locator("[data-view='veena']");
    await expect(veena).toBeVisible();
    await expect(page.locator("[data-stair] [data-step]")).toHaveCount(5);
    const names = (await page.locator("[data-step]").allTextContents()).map((text) => text.trim());
    expect(names).toEqual(NOTES.map(([name]) => name));
    const ratios = await page.locator("[data-step]").evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-ratio"))));
    NOTES.forEach(([, ratio], index) => expect(ratios[index]).toBeCloseTo(ratio, 5));
    const words = await veena.innerText();
    expect(words).not.toMatch(/not recorded|error|score|tap the/i);
    expect(words).toContain("Back");
    await expectFits(page);
    if (phone.width === 390) {
      await settleStill(page);
      await shot(page, "veena-fullscreen-390");
    }
    const playsBefore = await page.evaluate(() => window.__clips.length);
    await page.getByRole("button", { name: "Up", exact: true }).click();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.__clips.length)).toBe(playsBefore);
    expect(await page.locator("[data-step].is-lit").count()).toBe(0);
    expect(await page.locator("[data-stair]").getAttribute("data-order")).toBeNull();

    for (const [name, ratio] of NOTES) {
      const before = await page.evaluate(() => window.__pitches.length);
      await page.getByRole("button", { name, exact: true }).click();
      await page.waitForFunction((n) => window.__pitches.length > n, before);
      const freq = await page.evaluate(() => window.__pitches[window.__pitches.length - 1]);
      expect(freq, name).toBeCloseTo(SA * ratio, 0);
    }
    await expectNoJudgment(page);
    const plucked = await privacyCounts(page);
    expect(plucked.mic).toBe(0);
    expect(plucked.robot).toBe(0);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.locator("[data-veena]")).toHaveCount(0);

    mode.ready = true;
    await page.goto("/?on=2026-11-23");
    await expect(page.locator("[data-veena]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Veena", exact: true })).toHaveCount(0);
    await page.goto("/?on=2026-12-18");
    await expect(page.locator("[data-veena]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Veena", exact: true })).toHaveCount(0);
    await page.goto("/?on=2026-12-04");
    await expect(page.getByText(NOT_YET)).toHaveCount(0);
    await page.getByRole("button", { name: "Veena", exact: true }).click();
    await expect(page.locator("[data-veena]")).toHaveCount(1);

    await watchStair(page);
    await page.getByRole("button", { name: "Up", exact: true }).click();
    await page.waitForFunction(() => document.querySelector("[data-stair]")?.getAttribute("data-lit") === "3");
    await page.waitForFunction(() => {
      const clip = [...window.__clips].reverse().find((item) => item.src.includes("swara-up.m4a"));
      return clip && clip.el.ended;
    });
    const up = await page.evaluate(() => ({
      order: document.querySelector("[data-stair]").getAttribute("data-order"),
      seen: window.__stair,
      src: [...window.__clips].reverse().find((item) => item.src.includes("swara-up.m4a")).src,
    }));
    expect(up.order).toBe("1 2 3 4 5");
    expect(up.seen.map((row) => row.lit)).toEqual(["1", "2", "3", "4", "5"]);
    for (const row of up.seen) expect(row.marked).toEqual([row.lit]);
    expect(up.src).toContain("/audio/swara-up.m4a");

    await watchStair(page);
    await page.getByRole("button", { name: "Down", exact: true }).click();
    await page.waitForFunction(() => {
      const clip = [...window.__clips].reverse().find((item) => item.src.includes("swara-down.m4a"));
      return clip && clip.el.ended;
    });
    const down = await page.evaluate(() => ({
      order: document.querySelector("[data-stair]").getAttribute("data-order"),
      seen: window.__stair,
      src: [...window.__clips].reverse().find((item) => item.src.includes("swara-down.m4a")).src,
    }));
    expect(down.order).toBe("5 4 3 2 1");
    expect(down.seen.map((row) => row.lit)).toEqual(["5", "4", "3", "2", "1"]);
    for (const row of down.seen) expect(row.marked).toEqual([row.lit]);
    expect(down.src).toContain("/audio/swara-down.m4a");
    await expectNoJudgment(page);
    const counts = await privacyCounts(page);
    expect(counts.overlaps).toBe(0);
    expect(counts.mic).toBe(0);
    expect(counts.robot).toBe(0);
    mode.ready = false;
  }
});

test("the page never asks for a microphone or a robot voice", () => {
  const root = path.resolve(new URL("..", import.meta.url).pathname);
  const needles = ["get" + "UserMedia", "speech" + "Synthesis", "media" + "Devices"];
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(html|js|css|json|md|yml)$/.test(entry.name)) files.push(full);
    }
  };
  walk(root);
  expect(files.length).toBeGreaterThan(5);
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    for (const needle of needles) expect(text, file).not.toContain(needle);
  }
  const app = fs.readFileSync(path.join(root, "js/app.js"), "utf8");
  expect(app).not.toMatch(/gtag|posthog|google-analytics|plausible/i);
});
