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
    window[keys.mic] = 0;
    window[keys.robot] = 0;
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
      if ((beating || animating) && !playing) window.__beatBad += 1;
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

test("the beat pulse runs only while the slow recording plays", async ({ page }, testInfo) => {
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
    await expect(page.getByRole("button", { name: "Clap with me" })).toBeVisible();
    const missing = page.locator("[data-clap]").getByText(NOT_YET);
    await expect(missing).toBeVisible();
    await expect(page.locator("[data-beat]")).toBeHidden();
    await page.locator("[data-clap]").scrollIntoViewIfNeeded();
    await expectFits(page);
    await shot(page, `clap-missing-${phone.name}`);
    await page.getByRole("button", { name: "Clap with me" }).click();
    await page.waitForTimeout(250);
    await expect(page.locator("[data-beat]")).toBeHidden();
    expect(await page.evaluate(() => window.__clips.length)).toBe(0);
    await expectNoJudgment(page);

    mode.ready = true;
    await page.goto("/?on=2026-11-23");
    const beat = page.getByRole("button", { name: "Beat" });
    await expect(beat).toBeVisible();
    await expect(page.locator("[data-clap-missing]")).toBeHidden();
    await page.waitForTimeout(200);
    const idle = await beat.evaluate((el) => ({
      beating: el.classList.contains("is-beating"),
      anims: el.getAnimations().filter((anim) => anim.playState === "running").length,
      tempo: getComputedStyle(el).getPropertyValue("--beat-ms").trim(),
    }));
    expect(idle.beating).toBe(false);
    expect(idle.anims).toBe(0);
    expect(idle.tempo).toBe(`${beatMs("gajananam")}ms`);
    await expectFits(page);

    const before = await page.locator("body").innerText();
    await page.getByRole("button", { name: "Clap with me" }).click();
    await page.waitForFunction(() => {
      const el = document.querySelector("[data-beat]");
      return !!(el && !el.hidden && el.classList.contains("is-beating") && el.getAnimations().some((anim) => anim.playState === "running"));
    });
    const during = await beat.evaluate((el) => {
      const anim = el.getAnimations().find((item) => item.playState === "running");
      const timing = anim && anim.effect ? anim.effect.getComputedTiming() : null;
      const clip = [...window.__clips].reverse().find((item) => item.src.indexOf("-slow") !== -1);
      return {
        duration: timing ? timing.duration : null,
        src: clip ? clip.src : "",
        paused: clip ? clip.el.paused : true,
      };
    });
    expect(during.src).toContain("/audio/gajananam-slow.m4a");
    expect(during.paused).toBe(false);
    expect(Number(during.duration)).toBe(beatMs("gajananam"));
    await beat.scrollIntoViewIfNeeded();
    await shot(page, `clap-beat-${phone.name}`);
    for (let i = 0; i < 4; i += 1) await beat.click();
    await expect(page.locator(".ripple").first()).toBeVisible();
    expect(await page.locator("body").innerText()).toBe(before);
    await expectNoJudgment(page);
    await page.waitForFunction(() => {
      const el = document.querySelector("[data-beat]");
      const clip = [...window.__clips].reverse().find((item) => item.src.indexOf("-slow") !== -1);
      const running = el && el.getAnimations().some((anim) => anim.playState === "running");
      return !!(clip && clip.el.ended && el && !el.classList.contains("is-beating") && !running);
    });
    await page.waitForTimeout(280);
    const stopped = await beat.evaluate((el) => ({
      beating: el.classList.contains("is-beating"),
      running: el.getAnimations().some((anim) => anim.playState === "running"),
    }));
    expect(stopped).toEqual({ beating: false, running: false });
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
  await expect(page.locator("[data-beat]")).toBeVisible();
  const fallback = await page.locator("[data-beat]").evaluate((el) => getComputedStyle(el).getPropertyValue("--beat-ms").trim());
  expect(fallback).toBe("900ms");
  await page.getByRole("button", { name: "Clap with me" }).click();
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
      await expect(page.locator("[data-veena]"), `${phone.name} ${id}`).toHaveCount(count);
    }

    await page.goto("/?on=2026-11-23");
    await page.getByRole("button", { name: "Saraswati", exact: true }).click();
    await expect(page.locator("[data-veena]")).toHaveCount(1);
    await expect(page.getByRole("heading", { name: "Saraswati's veena" })).toBeVisible();
    await page.getByRole("button", { name: "Back to this week" }).click();
    await expect(page.locator("[data-veena]")).toHaveCount(0);
    await page.getByRole("button", { name: "Raghavendra", exact: true }).click();
    await expect(page.locator("[data-veena]")).toHaveCount(0);

    await page.goto("/?on=2026-12-04");
    await expect(page.locator("[data-veena]").getByText(NOT_YET)).toBeVisible();
    await expect(page.locator("[data-stair] [data-step]")).toHaveCount(5);
    const playsBefore = await page.evaluate(() => window.__clips.length);
    await page.getByRole("button", { name: "Play the notes going up" }).click();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.__clips.length)).toBe(playsBefore);
    expect(await page.locator("[data-step].is-lit").count()).toBe(0);
    expect(await page.locator("[data-stair]").getAttribute("data-order")).toBeNull();
    await page.locator("[data-veena]").scrollIntoViewIfNeeded();
    await expectFits(page);
    await shot(page, `veena-${phone.name}`);

    mode.ready = true;
    await page.goto("/?on=2026-12-04");
    await expect(page.locator("[data-veena-missing]")).toBeHidden();
    await expect(page.locator("[data-veena]")).toHaveCount(1);
    await page.goto("/?on=2026-11-23");
    await expect(page.locator("[data-veena]")).toHaveCount(0);
    await page.goto("/?on=2026-12-18");
    await expect(page.locator("[data-veena]")).toHaveCount(0);
    await page.goto("/?on=2026-12-04");

    await watchStair(page);
    await page.getByRole("button", { name: "Play the notes going up" }).click();
    await page.waitForFunction(() => document.querySelector("[data-stair]")?.getAttribute("data-lit") === "3");
    await page.locator("[data-veena]").scrollIntoViewIfNeeded();
    await shot(page, `veena-lit-${phone.name}`);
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
    await page.getByRole("button", { name: "Play the notes going down" }).click();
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
