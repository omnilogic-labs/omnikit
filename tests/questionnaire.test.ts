// Renders the questionnaire skill's sample spec in happy-dom, answers every
// question through the page's own inputs, and checks the paste-back block.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";

import { build, render, validate } from "../src/skills/questionnaire/lib/build.mjs";

const SKILL = join(import.meta.dir, "../src/skills/questionnaire");
const SAMPLE = join(SKILL, "examples/sample.json");
const sample = () => JSON.parse(readFileSync(SAMPLE, "utf8"));

const windows: Window[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const w of windows.splice(0)) await w.happyDOM.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Page = {
  doc: Window["document"];
  win: Window;
  output: () => string;
  check: (id: string) => void;
  note: (id: string, text: string) => void;
};

async function open(html: string, opts: { clipboard?: "ok" | "refuse" } = {}): Promise<Page> {
  const win = new Window({
    url: "https://artifact.test/",
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      disableCSSFileLoading: true,
    },
  });
  windows.push(win);
  if (opts.clipboard === "refuse") {
    Object.defineProperty(win.navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("NotAllowedError")) },
    });
  }
  win.document.write(html);
  await win.happyDOM.waitUntilComplete();
  const doc = win.document;
  const fire = (el: Element, type: string) =>
    el.dispatchEvent(new win.Event(type, { bubbles: true }));
  return {
    doc,
    win,
    output: () => (doc.getElementById("q-output") as unknown as HTMLTextAreaElement).value,
    check: (id) => {
      const el = doc.getElementById(id) as unknown as HTMLInputElement;
      el.checked = !el.checked || el.type === "radio";
      fire(el as unknown as Element, "change");
    },
    note: (id, text) => {
      const el = doc.getElementById(id) as unknown as HTMLTextAreaElement;
      el.value = text;
      fire(el as unknown as Element, "input");
    },
  };
}

test("the sample spec is valid", () => {
  expect(validate(sample())).toEqual([]);
});

test("validate names each missing field", () => {
  const errs = validate({
    title: "",
    questions: [
      { id: "a", title: "A", options: [] },
      { id: "a", title: "B", background: "Why.", options: [{ label: "x" }], idk: "d" },
    ],
  });
  expect(errs).toContain("title: required string");
  expect(errs).toContain("questions[0].options: required, at least one");
  expect(errs.some((e) => e.startsWith("questions[0].idk"))).toBe(true);
  expect(errs.some((e) => e.startsWith("questions[0].background: required"))).toBe(true);
  expect(errs.some((e) => e.startsWith("questions[1].background"))).toBe(false);
  expect(errs).toContain('questions[1].id: duplicate id "a"');
});

test("every question must carry background, and a long one is flagged", () => {
  const spec = sample();
  spec.questions[3].background = "   ";
  expect(validate(spec).join()).toContain("questions[3].background: required");
  expect(() => render(spec, join(SKILL, "examples"))).toThrow("background: required");

  const long = sample();
  long.questions[3].background = "One. Two. Three. Four.";
  const { warnings } = render(long, join(SKILL, "examples"));
  expect(warnings.join()).toContain("questions[3].background is 4 sentences");
  expect(render(sample(), join(SKILL, "examples")).warnings).toEqual([]);
});

test("a blocking question must say what happens with no reply", () => {
  const spec = sample();
  spec.questions[0].blocking = true;
  delete spec.questions[0].no_reply;
  spec.questions[1].no_reply = "";
  const errs = validate(spec);
  expect(errs.some((e) => e.startsWith("questions[0].no_reply: required"))).toBe(true);
  expect(errs.some((e) => e.startsWith("questions[1].no_reply: must be"))).toBe(true);
  spec.questions[0].blocking = false;
  delete spec.questions[1].no_reply;
  expect(validate(spec)).toEqual([]);
});

test("each question shows its background and no-reply outcome, and unanswered ones carry it into the block", async () => {
  const spec = sample();
  spec.questions[0].blocking = true;
  const { html } = render(spec, join(SKILL, "examples"));
  const p = await open(html);
  const bg = [...p.doc.querySelectorAll(".q-sec")].filter((el) =>
    (el.textContent ?? "").startsWith("Background")
  );
  expect(bg.length).toBe(4);
  const shown = [...p.doc.querySelectorAll(".q-noreply")].map((el) => el.textContent ?? "");
  // A question shows its own no_reply; without one it falls back to idk.
  expect(shown.length).toBe(4);
  expect(shown[0]).toContain(spec.questions[0].no_reply);
  expect(shown[1]).toContain(spec.questions[1].idk);
  expect(shown[3]).toContain(spec.questions[3].idk);
  expect(p.doc.getElementById("q-card-0")?.classList.contains("is-blocking")).toBe(true);

  p.check("q-2-opt-0"); // targets: Chrome; the rest stay open
  const out = p.output();
  expect(out).toContain("(1 of 4 answered; unanswered: logo, chart, names)");
  expect(out).toContain(
    "[blocking]\n  Answer: (none). With no reply: " + spec.questions[0].no_reply
  );
  expect(out).toContain("names?\n  Answer: (none). With no reply: " + spec.questions[3].idk);
  expect(out).not.toContain("With no reply: " + spec.questions[2].idk);
});

test("remote images are refused", () => {
  const spec = sample();
  spec.questions[1].options[0].images = [{ path: "https://example.com/a.png" }];
  spec.questions[0].compare[0].candidates[0].path = "http://example.com/b.png";
  const errs = validate(spec).join("\n");
  expect(errs).toContain("options[0].images[0]: download remote images first");
  expect(errs).toContain("compare[0].candidates[0]: download remote images first");
});

test("every answer, note and I don't know reaches the answer block", async () => {
  const { html } = render(sample(), join(SKILL, "examples"));
  const p = await open(html);

  // Before answering, every question is listed as open.
  expect(p.output()).toContain("(0 of 4 answered; unanswered: logo, chart, targets, names)");

  p.check("q-0-opt-1"); // logo: Variant B
  p.note("q-0-note", "Thicker outline, please.\nKeep the serif.");
  p.check("q-2-opt-2"); // targets: Firefox
  p.check("q-2-opt-0"); // targets: Chrome
  p.note("q-2-note", "Firefox is for the partner demo.");
  p.check("q-3-idk"); // names: I don't know
  p.note("q-3-note", "Ask the writer.");
  p.check("q-1-opt-1"); // chart: Line

  const out = p.output();
  expect(out).toContain("Answers: Website refresh decisions");
  expect(out).toContain("(4 of 4 answered)");
  expect(out).toContain("logo. Which logo variant goes on the new site?\n  Answer: Variant B [b]");
  expect(out).toContain("  Note: Thicker outline, please. / Keep the serif.");
  // Multi-select keeps the spec's order, not the click order.
  expect(out).toContain("  Answer: Chrome [chrome]; Firefox [firefox]");
  expect(out).toContain("  Note: Firefox is for the partner demo.");
  expect(out).toContain("  Answer: I don't know. Default applies: " + sample().questions[3].idk);
  expect(out).toContain("  Note: Ask the writer.");
  expect(out).not.toContain("Ratings:");
  // The plain-text view shows the same block.
  expect(p.doc.getElementById("q-plain")?.textContent).toBe(out);
  expect(p.doc.getElementById("q-progress")?.textContent).toBe("4 of 4 answered");
});

test("I don't know and options exclude each other", async () => {
  const { html } = render(sample(), join(SKILL, "examples"));
  const p = await open(html);
  p.check("q-2-opt-0");
  p.check("q-2-idk");
  expect(p.output()).toContain("Default applies: We test Chrome and Safari");
  expect(p.output()).not.toContain("Chrome [chrome]");
  p.check("q-2-opt-1");
  expect(p.output()).toContain("  Answer: Safari [safari]");
  expect(p.output()).not.toContain("Default applies: We test");
  expect((p.doc.getElementById("q-2-idk") as unknown as HTMLInputElement).checked).toBe(false);

  p.check("q-0-opt-0");
  p.check("q-0-idk");
  expect(p.output()).toContain("Default applies: We use Variant A");
});

test("a refused clipboard leaves the text selected and says how to copy", async () => {
  const { html } = render(sample(), join(SKILL, "examples"));
  const p = await open(html, { clipboard: "refuse" });
  p.check("q-0-opt-0");
  (p.doc.getElementById("q-copy") as unknown as HTMLButtonElement).click();
  await p.win.happyDOM.waitUntilComplete();
  const status = p.doc.getElementById("q-status")?.textContent ?? "";
  expect(status).toContain("The text is selected");
  const out = p.doc.getElementById("q-output") as unknown as HTMLTextAreaElement;
  expect(out.hidden).toBe(false);
  expect(out.selectionStart).toBe(0);
  expect(out.selectionEnd).toBe(out.value.length);
});

test("spec text is escaped, not run as HTML", async () => {
  const spec = sample();
  spec.title = "Pick </script><b>bold</b>";
  spec.questions[0].background = "<img src=x onerror=alert(1)> and **real bold**";
  spec.questions[0].compare[0].candidates[0].label = '<b x="1">A</b>';
  const { html } = render(spec, join(SKILL, "examples"));
  const p = await open(html);
  expect(p.doc.querySelector("h1")?.textContent).toBe("Pick </script><b>bold</b>");
  const sec = p.doc.querySelector(".q-sec")?.innerHTML ?? "";
  expect(sec).toContain("&lt;img");
  expect(sec).toContain("<strong>real bold</strong>");
  expect(p.doc.querySelector("#q-cmp-0 .cell-label")?.textContent).toBe('<b x="1">A</b>');
  expect(p.output()).toContain("Answers: Pick </script><b>bold</b>");
});

test("build copies images once and returns a files map with relative paths", async () => {
  const out = mkdtempSync(join(tmpdir(), "questionnaire-"));
  dirs.push(out);
  const { page, files } = build(SAMPLE, out);
  expect(page).toBe(join(out, "index.html"));
  // Chart images appear in the options and the comparison but are copied once.
  expect(Object.keys(files)).toEqual([
    "images/01-logo-a.svg",
    "images/02-logo-b.svg",
    "images/03-logo-c.svg",
    "images/04-logo-a-dark.svg",
    "images/05-logo-b-dark.svg",
    "images/06-logo-c-dark.svg",
    "images/07-chart-bars.svg",
    "images/08-chart-lines.svg",
  ]);
  expect(readFileSync(files["images/01-logo-a.svg"], "utf8")).toContain("<svg");
  const html = readFileSync(page, "utf8");
  expect(html.startsWith("<title>Website refresh decisions</title>")).toBe(true);
  expect(html).not.toMatch(/<!doctype|<html|<body/i);
  const p = await open(html);
  expect(p.doc.querySelector("#q-cmp-0 .cell img")?.getAttribute("src")).toBe(
    "images/01-logo-a.svg"
  );
});

test("a page without images has no comparison and still answers", async () => {
  const spec = sample();
  spec.questions = spec.questions.slice(2);
  const { html } = render(spec, join(SKILL, "examples"));
  const p = await open(html);
  expect(p.doc.querySelectorAll(".cmp, .zoom").length).toBe(0);
  expect(p.doc.body.classList.contains("has-images")).toBe(false);
  p.check("q-0-opt-1");
  expect(p.output()).toContain("  Answer: Safari [safari]");
});

test("options show their own images, and enlarging one does not pick the option", async () => {
  const { html } = render(sample(), join(SKILL, "examples"));
  const p = await open(html);
  expect(p.doc.querySelector("#q-card-1 .opts")?.classList.contains("opts-visual")).toBe(true);
  const opt1 = [...p.doc.querySelectorAll(".opt:has(#q-1-opt-1) .opt-figs img")];
  expect(opt1.map((i) => i.getAttribute("src"))).toEqual(["images/08-chart-lines.svg"]);
  expect(p.doc.body.classList.contains("has-images")).toBe(true);

  (p.doc.querySelector(".opt:has(#q-1-opt-1) .zoom") as unknown as HTMLButtonElement).click();
  expect((p.doc.getElementById("q-1-opt-1") as unknown as HTMLInputElement).checked).toBe(false);
  expect(p.output()).toContain(
    "chart. Which chart style should the weekly report use?\n  Answer: (none). With no reply: " +
      sample().questions[1].idk
  );

  const box = p.doc.getElementById("q-box") as unknown as HTMLDialogElement;
  expect(box.open).toBe(true);
  const btn = (id: string) => p.doc.getElementById(id) as unknown as HTMLButtonElement;
  expect(p.doc.getElementById("q-box-img")?.getAttribute("src")).toBe("images/08-chart-lines.svg");
  expect(p.doc.getElementById("q-box-cap")?.textContent).toBe("Line, last week's data");
  // Fit and Actual size are explicit toggles; clicking the picture flips them too.
  btn("q-box-actual").click();
  expect(box.classList.contains("is-actual")).toBe(true);
  expect(btn("q-box-actual").getAttribute("aria-pressed")).toBe("true");
  expect(btn("q-box-fit").getAttribute("aria-pressed")).toBe("false");
  (p.doc.getElementById("q-box-img") as unknown as HTMLImageElement).click();
  expect(box.classList.contains("is-actual")).toBe(false);
  btn("q-box-close").click();
  expect(box.open).toBe(false);
});

test("question images step with the arrow keys", async () => {
  const spec = sample();
  spec.questions[3].images = ["chart-bars.svg", { path: "chart-lines.svg", caption: "Second" }];
  const { html } = render(spec, join(SKILL, "examples"));
  const p = await open(html);
  (p.doc.querySelector("#q-card-3 .figs .zoom") as unknown as HTMLButtonElement).click();
  const box = p.doc.getElementById("q-box") as unknown as HTMLDialogElement;
  const img = () => p.doc.getElementById("q-box-img")?.getAttribute("src");
  expect(img()).toBe("images/07-chart-bars.svg");
  expect(p.doc.getElementById("q-box-count")?.textContent).toBe("1 of 2");
  box.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  expect(img()).toBe("images/08-chart-lines.svg");
  box.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  expect(img()).toBe("images/07-chart-bars.svg");
});

test("a comparison pages its subjects, rates candidates and keeps notes in the block", async () => {
  const { html } = render(sample(), join(SKILL, "examples"));
  const p = await open(html);
  const sec = p.doc.getElementById("q-cmp-0")!;
  const subject = () => sec.querySelector(".cmp-subject")?.textContent;
  expect(subject()).toBe("On the light header");
  expect(sec.querySelector(".cmp-count")?.textContent).toBe("Subject 1 of 2");
  expect(sec.querySelectorAll(".cell").length).toBe(3);

  // Rate A 4 and note B on the light header.
  (sec.querySelector('.cell:nth-child(1) [data-rate="4"]') as unknown as HTMLButtonElement).click();
  const noteB = sec.querySelector(".cell:nth-child(2) .cnote") as unknown as HTMLTextAreaElement;
  noteB.value = "Elegant\nbut thin";
  noteB.dispatchEvent(new p.win.Event("input", { bubbles: true }));

  // The next subject by button, then back by arrow key.
  (sec.querySelector('[data-cmp-page="1"]') as unknown as HTMLButtonElement).click();
  expect(subject()).toBe("On the dark header");
  (sec.querySelector('.cell:nth-child(3) [data-rate="2"]') as unknown as HTMLButtonElement).click();
  sec.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  expect(subject()).toBe("On the light header");
  expect(
    sec.querySelector('.cell:nth-child(1) [data-rate="4"]')?.getAttribute("aria-pressed")
  ).toBe("true");
  expect(
    (sec.querySelector(".cell:nth-child(2) .cnote") as unknown as HTMLTextAreaElement).value
  ).toBe("Elegant\nbut thin");

  const out = p.output();
  expect(out).toContain(
    "  Answer: (none). With no reply: " +
      sample().questions[0].no_reply +
      "\n  Ratings:\n" +
      "    On the light header / A: 4 of 5\n" +
      "    On the light header / B: not rated. Like / don't like: Elegant / but thin\n" +
      "    On the dark header / C: 2 of 5"
  );
  // Ratings alone do not answer the question.
  expect(out).toContain("unanswered: logo,");

  // Ratings and notes are saved in localStorage.
  const stored = JSON.parse(
    p.win.localStorage.getItem(p.win.localStorage.key(0) as string) as string
  );
  expect(stored.logo.ratings).toEqual({ "0:A": 4, "1:C": 2 });
  expect(stored.logo.notes).toEqual({ "0:B": "Elegant\nbut thin" });
});

test("ratings and notes are restored from storage", async () => {
  const { html } = render(sample(), join(SKILL, "examples"));
  const first = await open(html);
  (
    first.doc.querySelector(
      '#q-cmp-1 .cell:nth-child(2) [data-rate="5"]'
    ) as unknown as HTMLButtonElement
  ).click();
  const key = first.win.localStorage.key(0) as string;
  const saved = first.win.localStorage.getItem(key) as string;
  // A single-subject comparison names only the candidate.
  expect(first.output()).toContain("  Ratings:\n    Line: 5 of 5");
  expect(saved).toContain('"0:Line":5');

  // happy-dom windows do not share storage, so write it before the script runs.
  const win = new Window({
    url: "https://artifact.test/",
    settings: {
      enableJavaScriptEvaluation: true,
      suppressInsecureJavaScriptEnvironmentWarning: true,
      disableCSSFileLoading: true,
    },
  });
  windows.push(win);
  // An out-of-range rating is dropped on restore.
  win.localStorage.setItem(key, saved.replace('"0:Line":5', '"0:Line":5,"0:Bars":9'));
  win.document.write(html);
  await win.happyDOM.waitUntilComplete();
  const out = (win.document.getElementById("q-output") as unknown as HTMLTextAreaElement).value;
  expect(out).toContain("    Line: 5 of 5");
  expect(out).not.toContain("Bars:");
});

test("the full-window comparison has a sized grid and a one-at-a-time view", async () => {
  const { html } = render(sample(), join(SKILL, "examples"));
  const p = await open(html);
  const btn = (id: string) => p.doc.getElementById(id) as unknown as HTMLButtonElement;
  (p.doc.querySelector('#q-cmp-0 [data-cmp-full="1"]') as unknown as HTMLButtonElement).click();
  const box = p.doc.getElementById("q-cmp-box") as unknown as HTMLDialogElement;
  expect(box.open).toBe(true);
  expect(p.doc.querySelectorAll("#q-cmp-stage .cell").length).toBe(3);
  expect(p.doc.getElementById("q-cmp-title")?.textContent).toBe("logo: On the light header");
  // Arrow keys page subjects in the grid, and the card follows.
  box.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  expect(p.doc.getElementById("q-cmp-title")?.textContent).toBe("logo: On the dark header");
  expect(p.doc.querySelector("#q-cmp-0 .cmp-subject")?.textContent).toBe("On the dark header");

  // Clicking a picture shows it alone; arrows step through candidates, 1 to 5 rates.
  (p.doc.querySelector('#q-cmp-stage [data-cmp-c="1"]') as unknown as HTMLButtonElement).click();
  expect(box.classList.contains("is-single")).toBe(true);
  expect(p.doc.getElementById("q-cmp-img")?.getAttribute("src")).toBe("images/05-logo-b-dark.svg");
  box.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  expect(p.doc.getElementById("q-cmp-img")?.getAttribute("src")).toBe("images/06-logo-c-dark.svg");
  box.dispatchEvent(new p.win.KeyboardEvent("keydown", { key: "3", bubbles: true }));
  expect(p.output()).toContain("    On the dark header / C: 3 of 5");
  expect(
    p.doc.querySelector('#q-cmp-0 .cell:nth-child(3) [data-rate="3"]')?.getAttribute("aria-pressed")
  ).toBe("true");
  btn("q-cmp-actual").click();
  expect(box.classList.contains("is-actual")).toBe(true);
  btn("q-cmp-grid").click();
  expect(box.classList.contains("is-single")).toBe(false);
  btn("q-cmp-close").click();
  expect(box.open).toBe(false);
});

test("the grid picks the layout that makes pictures largest", async () => {
  const { html } = render(sample(), join(SKILL, "examples"));
  const p = await open(html);
  const best = (p.win as unknown as { questionnaire: { bestGrid: Function } }).questionnaire
    .bestGrid;
  expect(best(4, 1600, 900, 16 / 9, 0, 0).cols).toBe(2);
  expect(best(6, 1800, 900, 16 / 9, 0, 0).cols).toBe(3);
  expect(best(3, 1800, 400, 16 / 9, 0, 0).cols).toBe(3);
  expect(best(2, 800, 1200, 16 / 9, 0, 0).cols).toBe(1);
});

test("comparison specs are checked", () => {
  const spec = sample();
  spec.questions[0].compare[0].candidates = [{ label: "A", path: "logo-a.svg" }];
  spec.questions[0].compare[1].candidates[1].label = "A";
  spec.questions[1].compare = [];
  const errs = validate(spec).join("\n");
  expect(errs).toContain("questions[0].compare[0].candidates: required, at least two");
  expect(errs).toContain('questions[0].compare[1].candidates[1]: duplicate label "A"');
  expect(errs).toContain("questions[1].compare: false, or a list");
  const off = sample();
  off.questions[1].compare = false;
  expect(validate(off)).toEqual([]);
});

test("--embed puts images in the page as data URIs", async () => {
  const out = mkdtempSync(join(tmpdir(), "questionnaire-"));
  dirs.push(out);
  const { page, files } = build(SAMPLE, out, { embed: true });
  expect(files).toEqual({});
  const p = await open(readFileSync(page, "utf8"));
  const srcs = [...p.doc.querySelectorAll(".zoom img")].map((i) => i.getAttribute("src") ?? "");
  // The first subject's three logos, the two chart cells and the two option images.
  expect(srcs.length).toBe(7);
  expect(srcs.every((s) => s.startsWith("data:image/svg+xml;base64,"))).toBe(true);
});

test("image entries are checked, and oversized files are refused", () => {
  const spec = sample();
  spec.questions[1].options[0].images = [{ caption: "no path" }, 7];
  const errs = validate(spec).join("\n");
  expect(errs).toContain("questions[1].options[0].images[0]: a path string");
  expect(errs).toContain("questions[1].options[0].images[1]: a path string");

  const dir = mkdtempSync(join(tmpdir(), "questionnaire-"));
  dirs.push(dir);
  writeFileSync(join(dir, "big.png"), "");
  truncateSync(join(dir, "big.png"), 16 * 1024 * 1024);
  const big = sample();
  big.questions = [big.questions[3]];
  big.questions[0].images = ["big.png"];
  expect(() => render(big, dir)).toThrow("over 15 MB");
});
