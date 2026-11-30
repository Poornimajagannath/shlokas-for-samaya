import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const MISSING = "Not recorded yet. Record it once in Voice Memos and it plays here.";
const DENY = /\bmeaning\b|\btranslation\b|\btranslates\b|\bmeans\b|I bow|obeisance|goddess of|wish-fulfilling|wish fulfilling|destroyer of|remover of obstacles|salutations to/i;
const SCRIPT = /[\u0900-\u097F\u0C80-\u0CFF]/;

const VERIFIED = {
  gajananam: {
    title: "Gajaananam",
    lines: [
      "Gajaananam bhoota-ganaadi sevitam",
      "Kapittha jamboo phala saara bhakshitam",
      "Umaa-sutam shoka vinaasha kaaranam",
      "Namaami vighneshwara paada pankajam",
    ],
  },
  saraswati: {
    title: "Saraswati Namastubhyam",
    lines: [
      "Saraswati namastubhyam",
      "Varade kaamaroopini",
      "Vidyaarambham karishyaami",
      "Siddhir bhavatu me sadaa",
    ],
  },
  raghavendra: {
    title: "Poojyaaya Raaghavendraaya",
    lines: [
      "Poojyaaya raaghavendraaya",
      "Satya-dharma rataaya cha",
      "Bhajataam kalpa-vrukshaaya",
      "Namataam kaamadhenave",
    ],
  },
};

const RECORDINGS = [
  ["gajananam", "audio/gajananam.m4a", "2026-11-20", "Gajaananam"],
  ["saraswati", "audio/saraswati.m4a", "2026-12-04", "Saraswati Namastubhyam"],
  ["raghavendra", "audio/raghavendra.m4a", "2026-12-18", "Poojyaaya Raaghavendraaya"],
];

function trackErrors(page) {
  const errors = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (/Failed to load resource|404|net::ERR/i.test(text)) return;
    errors.push(text);
  });
  return errors;
}

async function watchAudio(page) {
  await page.addInitScript(() => {
    const origPlay = HTMLMediaElement.prototype.play;
    const active = new Set();
    window.__audioProbe = {
      overlaps: 0,
      plays: 0,
      maxActive: 0,
      snapshot() {
        return [...active].map((el) => ({
          paused: el.paused,
          ended: el.ended,
          muted: el.muted,
          volume: el.volume,
        }));
      },
    };
    const recount = () => {
      let playing = 0;
      for (const el of active) {
        if (!el.paused && !el.ended && !el.muted && el.volume > 0) playing += 1;
      }
      window.__audioProbe.maxActive = Math.max(window.__audioProbe.maxActive, playing);
    };
    HTMLMediaElement.prototype.play = function () {
      window.__audioProbe.plays += 1;
      for (const other of active) {
        if (other !== this && !other.paused && !other.ended && !other.muted && other.volume > 0) {
          window.__audioProbe.overlaps += 1;
        }
      }
      active.add(this);
      this.addEventListener("play", recount);
      this.addEventListener("playing", recount);
      this.addEventListener("pause", recount);
      this.addEventListener("ended", recount);
      return origPlay.apply(this, arguments);
    };
  });
}

async function audioProbe(page) {
  return page.evaluate(() => ({
    overlaps: window.__audioProbe.overlaps,
    plays: window.__audioProbe.plays,
    maxActive: window.__audioProbe.maxActive,
    clips: window.__audioProbe.snapshot(),
  }));
}

async function settle(page) {
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(async () => {
    const pending = document.getAnimations().filter((anim) => {
      const timing = anim.effect && anim.effect.getTiming();
      return timing && timing.iterations !== Infinity;
    });
    await Promise.all(pending.map((anim) => anim.finished.catch(() => {})));
  });
  await page.waitForFunction(() => {
    const visible = [...document.images].filter((img) => img.getBoundingClientRect().width > 0);
    return visible.length > 0 && visible.every((img) => img.complete && img.naturalWidth > 0);
  });
}

async function expectLayout(page) {
  await settle(page);
  const problems = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const problems = [];
    const deny = /\bmeaning\b|\btranslation\b|\btranslates\b|\bmeans\b|I bow|obeisance|goddess of|wish-fulfilling|wish fulfilling|destroyer of|remover of obstacles|salutations to/i;
    const script = /[\u0900-\u097F\u0C80-\u0CFF]/;
    if (document.documentElement.scrollWidth > width + 1) {
      problems.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${width})`);
    }
    for (const el of document.body.querySelectorAll("*")) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const box = el.getBoundingClientRect();
      if (box.width < 1 && box.height < 1) continue;
      if (box.right > width + 1.5 || box.left < -1.5) {
        const name = `${el.tagName}.${String(el.className).slice(0, 40)}`;
        problems.push(`${name} sticks out (${box.left.toFixed(1)}–${box.right.toFixed(1)})`);
      }
    }
    for (const img of document.querySelectorAll("img")) {
      const box = img.getBoundingClientRect();
      if (box.width < 1) continue;
      const fit = getComputedStyle(img).objectFit;
      if (fit !== "contain") problems.push(`object-fit is ${fit}`);
      if (!img.complete || !img.naturalWidth) problems.push(`image not loaded: ${img.currentSrc}`);
      const ratio = img.naturalWidth / img.naturalHeight;
      if (Math.abs(ratio - 4 / 3) > 0.01) problems.push(`image is not 4:3 (${ratio})`);
      const scale = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight);
      const drawnW = img.naturalWidth * scale;
      const drawnH = img.naturalHeight * scale;
      if (drawnW > box.width + 1 || drawnH > box.height + 1) problems.push("image draws outside its box");
    }
    const text = document.body.innerText;
    if (script.test(text)) problems.push("Indian script is on the page");
    if (deny.test(text)) problems.push("translation text is on the page");
    for (const badge of document.querySelectorAll(".mi .badge")) {
      const thumb = badge.closest(".mi").querySelector(".tm");
      if (!thumb) {
        problems.push("recording mark is not on a thumbnail");
        continue;
      }
      const frame = thumb.getBoundingClientRect();
      const mark = badge.getBoundingClientRect();
      const cx = mark.left + mark.width / 2;
      const cy = mark.top + mark.height / 2;
      if (cx < frame.left - 4 || cx > frame.right + 4 || cy < frame.top - 4 || cy > frame.bottom + 4) {
        problems.push("recording mark sits off its thumbnail");
      }
    }
    return problems.slice(0, 12);
  });
  expect(problems, problems.join("\n")).toEqual([]);
}

test("home, practice, and the sheets stay on the phone", async ({ page }) => {
  test.setTimeout(60_000);
  const errors = trackErrors(page);
  await page.goto("/?on=2026-11-23");
  await expect(page.getByRole("heading", { name: "Gajaananam" })).toBeVisible();
  await expect(page.getByText("Shloka of the week")).toBeVisible();
  await expect(page.getByText("For Ganesha · Week 1 of 2")).toBeVisible();
  await expect(page.getByText("Day 4 of 14")).toBeVisible();
  await expect(page.getByText(MISSING).first()).toBeVisible();
  const play = page.getByRole("button", { name: "Play Amma's voice" });
  await expect(play).toBeDisabled();
  const playBg = await play.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(playBg).not.toBe("rgb(138, 90, 43)");
  await expect(page.locator("iframe, a[href*='youtube'], video")).toHaveCount(0);
  await expect(page.getByText(/kasturi|krishna/i)).toHaveCount(0);

  const days = page.locator(".days .day");
  await expect(days).toHaveCount(14);
  await expect(days.nth(0)).toHaveClass(/\bd\b/);
  await expect(days.nth(2)).toHaveClass(/\bd\b/);
  await expect(days.nth(3)).toHaveClass(/\bt\b/);
  await expect(days.nth(4)).toHaveClass(/^day $/);

  await expect(page.locator(".more-row .mi")).toHaveCount(3);
  await expectLayout(page);

  await page.getByRole("button", { name: "All 3 shlokas" }).click();
  const list = page.getByRole("dialog", { name: "All 3 shlokas" });
  await expect(list).toBeVisible();
  await expect(list.locator("[data-shloka]")).toHaveCount(3);
  await expect(list.getByText("This week")).toBeVisible();
  await list.getByRole("button", { name: /Saraswati Namastubhyam/ }).click();
  await expect(list).toBeHidden();
  await expect(page.getByRole("heading", { name: "Saraswati Namastubhyam" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Back to this week" })).toBeVisible();
  await expect(page.locator(".fort")).toHaveCount(0);
  await page.getByRole("button", { name: "Back to this week" }).click();
  await expect(page.getByRole("heading", { name: "Gajaananam" })).toBeVisible();
  await expect(page.getByText("Day 4 of 14")).toBeVisible();

  await page.getByRole("button", { name: "Practice" }).click();
  await expect(page.locator("[data-view='practice']")).toBeVisible();
  await expect(page.getByText("Line 1 of 4")).toBeVisible();
  await expect(page.locator("[data-practice-line]")).toHaveText(VERIFIED.gajananam.lines[0]);
  await expect(page.locator(".p-card p")).toHaveCount(1);
  const hear = page.getByRole("button", { name: "Hear it" });
  await expect(hear).toBeDisabled();
  await expect(page.getByRole("button", { name: "Back a line" })).toBeDisabled();
  await expect(page.locator("[data-view='practice'] [data-missing]")).toBeVisible();
  await page.getByRole("button", { name: "Next line" }).click();
  await expect(page.getByText("Line 2 of 4")).toBeVisible();
  await expect(page.locator("[data-practice-line]")).toHaveText(VERIFIED.gajananam.lines[1]);
  await page.getByRole("button", { name: "Back a line" }).click();
  await expect(page.locator("[data-practice-line]")).toHaveText(VERIFIED.gajananam.lines[0]);
  await page.getByRole("button", { name: "Next line" }).click();
  await page.getByRole("button", { name: "Next line" }).click();
  await page.getByRole("button", { name: "Next line" }).click();
  await expect(page.getByText("Line 4 of 4")).toBeVisible();
  await expect(page.getByRole("button", { name: "Next line" })).toBeDisabled();
  await expect(page.locator("[data-practice-line]")).toHaveText(VERIFIED.gajananam.lines[3]);
  const practiceText = await page.locator("[data-view='practice']").innerText();
  expect(practiceText).not.toMatch(DENY);
  expect(practiceText).not.toMatch(SCRIPT);
  await expectLayout(page);
  await page.getByRole("button", { name: "Gajaananam" }).click();
  await expect(page.locator("[data-view='home']")).toBeVisible();

  expect(errors, errors.join("\n")).toEqual([]);
});

test("whole-shloka line counts match the json and no translation text exists", async ({ page }) => {
  test.setTimeout(60_000);
  const pack = JSON.parse(fs.readFileSync(new URL("../data/shlokas.json", import.meta.url), "utf8"));
  expect(pack.epoch).toBe("2026-11-20");
  expect(pack.timeZone).toBe("America/Los_Angeles");
  expect(pack.shlokas.map((item) => item.id)).toEqual(["gajananam", "saraswati", "raghavendra"]);
  for (const item of pack.shlokas) {
    expect(item.lines).toEqual(VERIFIED[item.id].lines);
    expect(item.title).toBe(VERIFIED[item.id].title);
    expect(JSON.stringify(item)).not.toMatch(/mean|gloss|translation|notes|sources/i);
    expect(JSON.stringify(item)).not.toMatch(SCRIPT);
  }
  expect(JSON.stringify(pack)).not.toMatch(/kasturi|krishna/i);

  for (const file of ["index.html", "js/app.js", "css/styles.css", "data/shlokas.json"]) {
    const text = fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    expect(text, file).not.toMatch(SCRIPT);
    expect(text, file).not.toMatch(/\bmeaning\b|\btranslation\b/i);
    expect(text, file).not.toMatch(/kasturi|krishna/i);
  }

  const errors = trackErrors(page);
  await page.goto("/?on=2026-11-23");
  for (const item of pack.shlokas) {
    if (item.id !== "gajananam") {
      await page.getByRole("button", { name: item.short, exact: true }).click();
    }
    await page.getByRole("button", { name: "See whole shloka" }).click();
    const dialog = page.getByRole("dialog", { name: "Whole shloka" });
    await expect(dialog).toBeVisible();
    const rows = dialog.locator("[data-shloka-line]");
    await expect(rows, item.id).toHaveCount(item.lines.length);
    const texts = (await rows.locator(".t").allTextContents()).map((text) => text.trim());
    expect(texts, item.id).toEqual(item.lines);
    const sizes = await dialog.locator(".t").evaluateAll((nodes) => (
      nodes.map((node) => Number.parseFloat(getComputedStyle(node).fontSize))
    ));
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(18);
    const sheet = await dialog.innerText();
    expect(sheet, item.id).not.toMatch(SCRIPT);
    expect(sheet, item.id).not.toMatch(DENY);
    const sheetPlay = dialog.getByRole("button", { name: "Play Amma's voice" });
    await expect(sheetPlay).toBeDisabled();
    const sheetBg = await sheetPlay.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(sheetBg).not.toBe("rgb(138, 90, 43)");
    await expect(dialog.getByText(MISSING)).toBeVisible();
    await expectLayout(page);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }

  await page.getByRole("button", { name: "Practice" }).click();
  for (const line of VERIFIED.raghavendra.lines) {
    await expect(page.locator("[data-practice-line]")).toHaveText(line);
    const practiceText = await page.locator("[data-view='practice']").innerText();
    expect(practiceText).not.toMatch(DENY);
    const next = page.getByRole("button", { name: "Next line" });
    if (await next.isEnabled()) await next.click();
  }
  expect(errors, errors.join("\n")).toEqual([]);
});

test("the date moves the shloka every fourteen days", async ({ page }) => {
  const cases = [
    ["2026-11-20", "Gajaananam", "Day 1 of 14", "Week 1 of 2"],
    ["2026-11-23", "Gajaananam", "Day 4 of 14", "Week 1 of 2"],
    ["2026-11-27", "Gajaananam", "Day 8 of 14", "Week 2 of 2"],
    ["2026-12-03", "Gajaananam", "Day 14 of 14", "Week 2 of 2"],
    ["2026-12-04", "Saraswati Namastubhyam", "Day 1 of 14", "Week 1 of 2"],
    ["2026-12-18", "Poojyaaya Raaghavendraaya", "Day 1 of 14", "Week 1 of 2"],
    ["2026-12-31", "Poojyaaya Raaghavendraaya", "Day 14 of 14", "Week 2 of 2"],
    ["2027-01-01", "Gajaananam", "Day 1 of 14", "Week 1 of 2"],
  ];
  for (const [on, title, day, week] of cases) {
    await page.goto(`/?on=${on}`);
    await expect(page.getByRole("heading", { name: title, exact: true }), on).toBeVisible();
    await expect(page.getByText(day), on).toBeVisible();
    await expect(page.getByText(week), on).toBeVisible();
  }
});

test("Los Angeles midnight keeps Friday 20 Nov on Gajaananam", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-11-21T07:30:00Z") });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Gajaananam", exact: true })).toBeVisible();
  await expect(page.getByText("Day 1 of 14")).toBeVisible();
  await expect(page.getByText("Week 1 of 2")).toBeVisible();

  await page.clock.setFixedTime(new Date("2026-11-21T08:30:00Z"));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Gajaananam", exact: true })).toBeVisible();
  await expect(page.getByText("Day 2 of 14")).toBeVisible();
});

test("motion stays still when reduced motion is on", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?on=2026-11-23");
  await page.getByRole("button", { name: "See whole shloka" }).click();
  const sheetAnim = await page.locator("#whole .picker-sheet").evaluate((el) => getComputedStyle(el).animationName);
  expect(sheetAnim).toBe("fadeOnly");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Practice" }).click();
  const ring = await page.locator(".st.say .ring").evaluate((el) => getComputedStyle(el).animationName);
  expect(ring).toBe("none");
});

test("a dropped recording can play", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "iphone-14", "one phone is enough for audio");
  const silence = "/tmp/samaya-shloka-silence.mp3";
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "3", "-q:a", "9", silence], { stdio: "ignore" });
  const requested = [];
  page.on("request", (req) => {
    if (req.url().includes("/audio/")) requested.push(new URL(req.url()).pathname);
  });
  await watchAudio(page);
  // This Chromium build cannot decode AAC. The README file is still audio/gajananam.m4a;
  // the response body is MPEG so the first tap can play it here.
  await page.route("**/audio/**", async (route) => {
    const url = route.request().url();
    if (url.includes(".m4a")) {
      await route.fulfill({ status: 200, contentType: "audio/mpeg", body: fs.readFileSync(silence) });
      return;
    }
    await route.fulfill({ status: 404, body: "missing" });
  });
  await page.goto("/?on=2026-11-23");
  const play = page.locator("#voiceBtn");
  await expect(play).toBeEnabled();
  await expect(page.locator("[data-missing]:visible")).toHaveCount(0);
  await play.click();
  await expect(play).toContainText("Pause Amma's voice");
  await play.click();
  await expect(play).toContainText("Play Amma's voice");
  expect(requested.some((path) => path.endsWith("/audio/gajananam.m4a"))).toBe(true);

  await page.getByRole("button", { name: "Practice" }).click();
  const hear = page.getByRole("button", { name: "Hear it" });
  await expect(hear).toBeEnabled();
  await hear.click();
  await expect(page.getByText("Heard")).toBeVisible({ timeout: 8000 });

  for (const [id, , on, title] of RECORDINGS) {
    await page.goto(`/?on=${on}`);
    const voice = page.locator("#voiceBtn");
    await expect(voice, id).toBeEnabled();
    const before = await audioProbe(page);
    await voice.click();
    await expect(voice, id).toContainText("Pause Amma's voice");
    const during = await audioProbe(page);
    expect(during.plays, id).toBe(before.plays + 1);
    expect(during.overlaps, id).toBe(0);
    expect(during.maxActive, id).toBeLessThanOrEqual(1);
    await voice.click();
    await expect(voice, id).toContainText("Play Amma's voice");
    await expect(page.getByRole("heading", { name: title, exact: true }), id).toBeVisible();
  }
  const probe = await audioProbe(page);
  expect(probe.overlaps).toBe(0);
  expect(probe.maxActive).toBeLessThanOrEqual(1);
});

test("every shloka says it is not recorded yet while audio is empty", async ({ page }) => {
  const names = fs.readdirSync(new URL("../audio", import.meta.url)).filter((name) => name !== ".gitkeep");
  expect(names).toEqual([]);
  const readme = fs.readFileSync(new URL("../README.md", import.meta.url), "utf8");
  for (const [, file] of RECORDINGS) expect(readme).toContain(file);

  const errors = trackErrors(page);
  await watchAudio(page);
  const requested = [];
  page.on("request", (req) => {
    if (req.url().includes("/audio/")) requested.push(new URL(req.url()).pathname);
  });

  for (const [id, file, on, title] of RECORDINGS) {
    await page.goto(`/?on=${on}`);
    await expect(page.getByRole("heading", { name: title, exact: true }), id).toBeVisible();
    const play = page.locator("#voiceBtn");
    await expect(play, id).toBeDisabled();
    await expect(play, id).toHaveClass(/is-dim/);
    await expect(page.locator("[data-view='home'] [data-missing]"), id).toBeVisible();
    await expect(page.locator("[data-view='home'] [data-missing]"), id).toContainText(MISSING);
    await play.click({ force: true });
    await page.getByRole("button", { name: "See whole shloka" }).click();
    const dialog = page.getByRole("dialog", { name: "Whole shloka" });
    await expect(dialog.getByRole("button", { name: "Play Amma's voice" }), id).toBeDisabled();
    await expect(dialog.getByText(MISSING), id).toBeVisible();
    const lines = (await dialog.locator(".t").allTextContents()).map((text) => text.trim());
    expect(lines, id).toEqual(VERIFIED[id].lines);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Practice" }).click();
    await expect(page.locator("[data-practice-line]"), id).toHaveText(VERIFIED[id].lines[0]);
    await expect(page.getByRole("button", { name: "Hear it" }), id).toBeDisabled();
    await expect(page.locator("[data-view='practice'] [data-missing]"), id).toBeVisible();
    expect(requested.some((path) => path.endsWith(`/${file}`)), id).toBe(true);
    expect(requested.some((path) => path.endsWith(`/audio/${id}.mp3`)), id).toBe(true);
  }

  expect((await audioProbe(page)).plays).toBe(0);
  expect(errors, errors.join("\n")).toEqual([]);
});

test("choosing a shloka does not start audio, and back to this week stops it", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "iphone-14", "one phone is enough for audio");
  const silence = "/tmp/samaya-shloka-hold.mp3";
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "12", "-q:a", "9", silence], { stdio: "ignore" });
  await watchAudio(page);
  await page.route("**/audio/**", async (route) => {
    const url = route.request().url();
    if (url.includes(".m4a")) {
      await route.fulfill({ status: 200, contentType: "audio/mpeg", body: fs.readFileSync(silence) });
      return;
    }
    await route.fulfill({ status: 404, body: "missing" });
  });
  const errors = trackErrors(page);
  await page.goto("/?on=2026-11-23");
  const play = page.locator("#voiceBtn");
  await expect(play).toBeEnabled();
  await play.click();
  await expect(play).toContainText("Pause Amma's voice");

  await page.getByRole("button", { name: "All 3 shlokas" }).click();
  const list = page.getByRole("dialog", { name: "All 3 shlokas" });
  const playsBeforeChoose = (await audioProbe(page)).plays;
  await list.getByRole("button", { name: /Saraswati Namastubhyam/ }).click();
  await expect(page.getByRole("heading", { name: "Saraswati Namastubhyam", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Back to this week" })).toBeVisible();
  await expect(play).toContainText("Play Amma's voice");
  const afterChoose = await audioProbe(page);
  expect(afterChoose.plays).toBe(playsBeforeChoose);
  expect(afterChoose.clips.every((clip) => clip.paused || clip.ended)).toBe(true);

  await play.click();
  await expect(play).toContainText("Pause Amma's voice");
  await page.getByRole("button", { name: "Back to this week" }).click();
  await expect(page.getByRole("heading", { name: "Gajaananam", exact: true })).toBeVisible();
  await expect(page.getByText("Day 4 of 14")).toBeVisible();
  await expect(page.getByText("Week 1 of 2")).toBeVisible();
  await expect(play).toContainText("Play Amma's voice");
  const end = await audioProbe(page);
  expect(end.overlaps).toBe(0);
  expect(end.maxActive).toBeLessThanOrEqual(1);
  expect(end.clips.every((clip) => clip.paused || clip.ended)).toBe(true);
  expect(errors, errors.join("\n")).toEqual([]);
});

test("a slow missing recording does not hide the lines", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "iphone-14", "one phone is enough for audio");
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/audio/**", async (route) => {
    await gate;
    await route.fulfill({ status: 404, body: "missing" });
  });
  const errors = trackErrors(page);
  await page.goto("/?on=2026-11-23");
  await expect(page.getByRole("heading", { name: "Gajaananam", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "See whole shloka" }).click();
  const dialog = page.getByRole("dialog", { name: "Whole shloka" });
  const texts = (await dialog.locator(".t").allTextContents()).map((text) => text.trim());
  expect(texts).toEqual(VERIFIED.gajananam.lines);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Practice" }).click();
  await expect(page.locator("[data-practice-line]")).toHaveText(VERIFIED.gajananam.lines[0]);
  release();
  await expect(page.locator("[data-view='practice'] [data-missing]")).toBeVisible();
  await expect(page.locator("[data-practice-line]")).toHaveText(VERIFIED.gajananam.lines[0]);
  await expect(page.getByText("The shlokas did not load")).toHaveCount(0);
  expect(errors, errors.join("\n")).toEqual([]);
});

test("text is at least 16px, with at most three sizes and one font", async ({ page }) => {
  const css = fs.readFileSync(new URL("../css/styles.css", import.meta.url), "utf8");
  const uses = [...css.matchAll(/font-size:\s*([^;]+);/g)].map((match) => match[1].trim());
  expect(uses.length).toBeGreaterThan(0);
  expect(uses.every((value) => ["var(--text-sm)", "var(--text-md)", "var(--text-lg)"].includes(value))).toBe(true);
  const declared = [...css.matchAll(/--text-(?:sm|md|lg):\s*([0-9.]+)px/g)].map((match) => Number(match[1]));
  expect(declared).toEqual([16, 20, 28]);
  expect(Math.min(...declared)).toBeGreaterThanOrEqual(16);
  expect(new Set(declared).size).toBeLessThanOrEqual(3);
  expect(css.match(/@font-face/g)).toHaveLength(1);
  expect(css).toContain("NotoSans.woff2");
  expect(css).not.toMatch(/\.ttf/);

  const fontDir = fs.readdirSync(new URL("../fonts", import.meta.url));
  expect(fontDir.filter((name) => name.endsWith(".ttf"))).toEqual([]);
  expect(fs.statSync(new URL("../fonts/NotoSans.woff2", import.meta.url)).size).toBeLessThan(40_000);

  for (const name of ["ganesha", "saraswati", "raghavendra"]) {
    expect(fs.statSync(new URL(`../images/${name}.webp`, import.meta.url)).size, name).toBeLessThan(100_000);
    expect(fs.existsSync(new URL(`../images/${name}.jpg`, import.meta.url)), name).toBe(false);
  }

  await page.goto("/?on=2026-11-23");
  await expect(page.getByRole("heading", { name: "Gajaananam" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.fonts.check("700 28px NotoSans"))).toBe(true);

  const seen = new Set();
  const collect = async (where) => {
    const report = await page.evaluate(() => {
      const sizes = [];
      const small = [];
      const families = [];
      for (const el of document.querySelectorAll("body *")) {
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const hasText = [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim());
        if (!hasText) continue;
        const size = Math.round(Number.parseFloat(style.fontSize) * 10) / 10;
        sizes.push(size);
        if (size < 16) small.push(`${el.tagName}.${String(el.className).slice(0, 40)} ${size}`);
        if (!style.fontFamily.toLowerCase().includes("notosans")) {
          families.push(`${el.tagName}.${String(el.className).slice(0, 40)} ${style.fontFamily}`);
        }
      }
      return { sizes, small, families };
    });
    expect(report.small, where).toEqual([]);
    expect(report.families, where).toEqual([]);
    for (const size of report.sizes) seen.add(size);
  };

  await collect("home");
  await page.getByRole("button", { name: "All 3 shlokas" }).click();
  await expect(page.getByRole("dialog", { name: "All 3 shlokas" })).toBeVisible();
  await collect("all");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "See whole shloka" }).click();
  await expect(page.getByRole("dialog", { name: "Whole shloka" })).toBeVisible();
  await collect("whole");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Practice" }).click();
  await expect(page.locator("[data-practice-line]")).toBeVisible();
  await collect("practice");
  expect([...seen].sort((a, b) => a - b)).toEqual([16, 20, 28]);
});

test("cold load of the home shloka stays under 400KB without audio", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "iphone-14", "one phone is enough for the byte count");
  const rows = [];
  const pending = [];
  page.on("response", (res) => {
    pending.push((async () => {
      let len = 0;
      try {
        len = (await res.body()).length;
      } catch (err) {
        len = 0;
      }
      rows.push({ url: res.url(), status: res.status(), len });
    })());
  });
  await page.goto("/?on=2026-11-23", { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await Promise.all(pending);
  const perf = await page.evaluate(() => (
    performance.getEntriesByType("resource").concat(performance.getEntriesByType("navigation")).map((entry) => ({
      name: entry.name,
      transferSize: entry.transferSize,
    }))
  ));
  const transferred = perf
    .filter((entry) => !entry.name.includes("/audio/"))
    .reduce((sum, entry) => sum + entry.transferSize, 0);
  const bodies = rows
    .filter((row) => row.status === 200 && !row.url.includes("/audio/"))
    .reduce((sum, row) => sum + row.len, 0);
  console.log(`cold load transferSize excluding audio: ${transferred}`);
  console.log(`cold load body bytes excluding audio: ${bodies}`);
  expect(transferred).toBeGreaterThan(0);
  expect(transferred).toBeLessThan(400 * 1024);
  expect(perf.some((entry) => entry.name.endsWith(".ttf"))).toBe(false);
  expect(rows.some((row) => row.url.includes("NotoSans.woff2") && row.status === 200)).toBe(true);
});

test("iphone 14 screenshots", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "iphone-14");
  const dir = "/opt/cursor/artifacts";
  await page.goto("/?on=2026-11-23");
  await settle(page);
  await expect(page.locator("[data-view='home'] [data-missing]")).toBeVisible();
  await page.screenshot({ path: `${dir}/iphone14-home.png`, fullPage: false });
  await page.screenshot({ path: `${dir}/iphone14-unrecorded-gajananam.png`, fullPage: false });

  await page.getByRole("button", { name: "See whole shloka" }).click();
  const sheet = page.getByRole("dialog", { name: "Whole shloka" });
  await expect(sheet).toBeVisible();
  await sheet.evaluate(async (el) => {
    await Promise.all(el.getAnimations({ subtree: true }).map((anim) => anim.finished));
  });
  await page.screenshot({ path: `${dir}/iphone14-whole.png`, fullPage: false });
  await sheet.getByRole("button", { name: "Close", exact: true }).click();

  await page.getByRole("button", { name: "Practice" }).click();
  await page.getByRole("button", { name: "Next line" }).click();
  await expect(page.getByText("Line 2 of 4")).toBeVisible();
  await settle(page);
  await page.screenshot({ path: `${dir}/iphone14-practice.png`, fullPage: false });

  await page.goto("/?on=2026-12-04");
  await settle(page);
  await expect(page.getByRole("heading", { name: "Saraswati Namastubhyam", exact: true })).toBeVisible();
  await expect(page.locator("[data-view='home'] [data-missing]")).toBeVisible();
  await page.screenshot({ path: `${dir}/iphone14-unrecorded-saraswati.png`, fullPage: false });

  await page.goto("/?on=2026-12-18");
  await settle(page);
  await expect(page.getByRole("heading", { name: "Poojyaaya Raaghavendraaya", exact: true })).toBeVisible();
  await expect(page.locator("[data-view='home'] [data-missing]")).toBeVisible();
  await page.screenshot({ path: `${dir}/iphone14-unrecorded-raghavendra.png`, fullPage: false });
});
