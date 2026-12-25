import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { landText, taskText } from "../plugins/logic-fm/lib/tower/dispatch";
import { freshMain } from "../plugins/logic-fm/lib/tower/fresh";
import { command, kept } from "../plugins/logic-fm/lib/tower/launch";
import { commands, models, told } from "../plugins/logic-fm/lib/tower/roles";
import { parseAnswer } from "../plugins/logic-fm/lib/tower/route";
import type { Run } from "../plugins/logic-fm/lib/tower/runs";
import { load } from "../plugins/logic-fm/lib/tower/settings";

const BIN = join(import.meta.dir, "../plugins/logic-fm/bin");
const FAKES = join(import.meta.dir, "fakes");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "tower-test-")));
let made = 0;

setDefaultTimeout(30_000);

afterAll(() => {
  // Only a failed test leaves one running.
  for (const f of new Bun.Glob("*/state/demo/runs/*.json").scanSync(tmp)) {
    const run: Run = JSON.parse(readFileSync(join(tmp, f), "utf8"));
    if (run.status === "running" && run.pid) process.kill(run.pid, "SIGKILL");
  }
  rmSync(tmp, { recursive: true, force: true });
});

const sh = (cwd: string, ...cmd: string[]) => {
  const r = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (r.exitCode) throw new Error(`${cmd.join(" ")}: ${r.stderr}`);
  return r.stdout.toString().trim();
};

const ABOUT = '{"title": "Ticket {ticket}", "url": "https://example.com/{ticket}"}';

/** What a repo adds to a role. */
const adds = (repo: string, role: string, text: string) => {
  mkdirSync(join(repo, ".agents/tower"), { recursive: true });
  writeFileSync(join(repo, ".agents/tower", `${role}.md`), text);
};

/** A repo with an origin, its settings and an empty board, apart from every other test's. */
function workspace(extra: object = {}) {
  const dir = join(tmp, `w${made++}`);
  const repo = join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  sh(dir, "git", "init", "-q", "--bare", "-b", "main", "origin.git");
  sh(repo, "git", "init", "-q", "-b", "main");
  for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"]]) sh(repo, "git", "config", k, v);
  sh(repo, "git", "commit", "-q", "--allow-empty", "-m", "start");
  sh(repo, "git", "remote", "add", "origin", join(dir, "origin.git"));
  sh(repo, "git", "push", "-q", "-u", "origin", "main");
  // Landing moves main, which git refuses while it is checked out.
  sh(repo, "git", "checkout", "-q", "--detach");
  mkdirSync(join(dir, ".config/chirp"), { recursive: true });
  writeFileSync(join(dir, ".config/chirp/config.json"), JSON.stringify({ command: ["board-helper", "--as", "{login}"] }));
  const settings = join(dir, "demo.json");
  writeFileSync(settings, JSON.stringify({ repo, topic: "demo", owner: "Sam", ticket: ["echo", "ticket {ticket}"], about: ["echo", ABOUT], ...extra }));
  const env = {
    ...process.env,
    HOME: dir,
    PATH: `${BIN}:${FAKES}:${process.env.PATH}`,
    TOWER_SETTINGS: settings,
    TOWER_STATE_DIR: join(dir, "state"),
    FAKE_BOARD: join(dir, "board"),
    TOWER_POLL: "0.2",
    TOWER_QUIET: "0.5",
    TOWER_LEAVING: "5",
    TOWER_FIRST: "1",
  };
  const run = async (...cmd: string[]) => {
    const p = Bun.spawn(cmd, { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, text: (out + err).trim() };
  };
  const tree = (name: string) => {
    const path = join(dir, name);
    sh(repo, "git", "worktree", "add", "-q", "-b", `wt/${name}`, path, "main");
    return path;
  };
  const send = (ticket: string, ...options: string[]) =>
    run("logic-dispatch", "claude", ticket, tree(ticket), `demo/${ticket}`, ...(options.length ? options : ["--model", "sonnet"]));
  const state = (id: string): Run => JSON.parse(readFileSync(join(dir, "state/demo/runs", `${id}.json`), "utf8"));
  const until = async (id: string, status: string) => {
    for (let i = 0; i < 150 && state(id).status !== status; i++) await Bun.sleep(100);
    expect(state(id).status).toBe(status as Run["status"]);
  };
  const board = async () => (await run("chirp", "read", "demo", "--limit", "100")).text;
  return { dir, repo, settings, env, run, tree, send, state, until, board };
}

describe.skipIf(process.platform === "win32")("tower", () => {
  describe("agents", () => {
    test.concurrent("finished work is ready to land, and options reach the CLI", async () => {
      const w = workspace();
      const sent = await w.send("good-1", "--model", "opus");
      expect(sent.text).toContain("claude is on good-1");
      await w.until("good-1", "ready");
      const unsaid = await w.run("logic-dispatch", "claude", "good-2", w.tree("good-2"), "demo/good-2", "--effort", "high");
      expect(unsaid.text).toBe("say which model, with --model. `route good-2` picks one");
      expect(sh(w.repo, "git", "show", "origin/wt/good-1:good-1.txt")).toContain("--model opus");
      expect(await w.board()).toContain("claude (demo-good-1) in demo/good-1");
      expect((await w.run("logic-dispatch", "agents")).text).toContain("Ready to land: good-1 (3 to 7");
      const page = JSON.parse(readFileSync(join(w.dir, "board.d/api/topics/demo/good-1"), "utf8"));
      expect(page).toMatchObject({ meta: { description: "Ticket good-1", link: "https://example.com/good-1" } });
    });

    test.concurrent("done is sent back while there are uncommitted changes", async () => {
      const w = workspace();
      await w.send("messy");
      await w.until("messy", "ready");
      expect((await w.board()).match(/done: made it/g)).toHaveLength(2);
    });

    test.concurrent("a question waits for an answer posted in the thread", async () => {
      const w = workspace();
      await w.send("asks");
      for (let i = 0; i < 100 && !(await w.board()).includes("red or blue"); i++) await Bun.sleep(100);
      await Bun.sleep(1500);
      expect(w.state("asks").status).toBe("running");
      await w.run("chirp", "post", "demo/asks", "make it blue");
      await w.until("asks", "answered");
      expect(await w.board()).toContain("done: blue");
    });

    test.concurrent("one that dies or goes quiet is reported in its thread", async () => {
      const w = workspace();
      await w.send("dies");
      await w.send("silent");
      await w.until("dies", "stuck");
      await w.until("silent", "stuck");
      const board = await w.board();
      expect(board).toContain("stuck: the agent on dies ended without saying how it went");
      expect(board).toContain("stuck: the agent on silent stopped and isn't answering");
    });

    test.concurrent("lanes are limited, and stopping an agent frees one", async () => {
      const w = workspace({ lanes: { task: 1 } });
      await w.send("waits");
      expect((await w.send("good-1")).text).toContain("all 1 task lane is in use: waits");
      // What is written down can be wrong, and a second agent still isn't sent.
      const file = join(w.dir, "state/demo/runs/waits.json");
      const down = readFileSync(file, "utf8");
      writeFileSync(file, down.replace('"running"', '"landed"'));
      const second = await w.run("logic-dispatch", "claude", "waits", join(w.dir, "good-1"), "demo/waits", "--model", "sonnet");
      expect(second.text).toBe("an agent is still on waits, though it is down as landed");
      writeFileSync(file, down);
      await w.run("logic-dispatch", "agents", "stop", "waits");
      await w.until("waits", "stopped");
      expect((await w.run("logic-dispatch", "claude", "good-1", join(w.dir, "good-1"), "demo/good-1", "--model", "sonnet")).code).toBe(0);
      await w.until("good-1", "ready");
    });

    test.concurrent("lanes hold when several are started at the same moment", async () => {
      const w = workspace({ lanes: { task: 2 } });
      // These never finish, so no lane comes free while the others are asking.
      const trees = ["waits-1", "waits-2", "waits-3", "waits-4"].map((t) => [t, w.tree(t)]);
      const all = await Promise.all(trees.map(([t, path]) => w.run("logic-dispatch", "claude", t, path, `demo/${t}`, "--model", "sonnet")));
      expect(all.filter((r) => r.code === 0).length, JSON.stringify(all, null, 1)).toBe(2);
      const started = trees.map(([t]) => t).filter((_, i) => all[i].code === 0);
      for (const t of started) await w.run("logic-dispatch", "agents", "stop", t);
      for (const t of started) await w.until(t, "stopped");
    });

    test.concurrent("the wrong folder or thread is refused", async () => {
      const w = workspace();
      const send = async (path: string, thread: string) => (await w.run("logic-dispatch", "claude", "good-1", path, thread, "--model", "sonnet")).text;
      expect(await send(w.repo, "demo/x")).toContain("main checkout");
      expect(await send(tmp, "demo/x")).toContain("isn't a worktree");
      expect(await send(w.tree("t"), "elsewhere/x")).toContain("has to be under demo");
    });
  });

  test.concurrent("landing takes three or more unless it is early, and what doesn't land stays ready", async () => {
    const w = workspace();
    const tickets = ["good-1", "good-2", "broken"];
    for (const t of tickets) await w.send(t);
    for (const t of tickets) await w.until(t, "ready");
    const land = (...t: string[]) => w.run("logic-dispatch", "land", join(w.dir, "land"), "demo/land", ...t, "--", "--model", "opus");
    w.tree("land");
    expect((await land("good-1", "good-2")).text).toContain("3 or more tickets land together, and that is 2. If it can't wait, add --early");
    expect((await land("good-1", "good-2", "good-2")).text).toContain("that is 2");
    expect((await land("good-1", "good-2", "other")).text).toContain("other isn't ready to land");
    expect((await land(...tickets)).text).toContain("landing good-1, good-2, broken");
    await w.until("good-1", "landed");
    await w.until("good-2", "landed");
    await w.until("broken", "ready");
    expect(sh(w.repo, "git", "ls-tree", "--name-only", "origin/main").split("\n")).toEqual(["good-1.txt", "good-2.txt"]);
    await w.send("good-3");
    await w.until("good-3", "ready");
    // The main branch here can't be moved, and that doesn't matter once it is on origin.
    sh(w.repo, "git", "checkout", "-q", "main");
    const before = sh(w.repo, "git", "rev-parse", "main");
    expect((await land("--early", "good-3")).text).toContain("landing good-3 in");
    await w.until("good-3", "landed");
    expect(sh(w.repo, "git", "rev-parse", "main")).toBe(before);
  });

  test.concurrent("finished work can be landed from any machine, and only by one of them", async () => {
    const w = workspace({ name: "one", names: ["one"] });
    // The other machine: a clone of its own, on the same origin and the same board.
    const repo = join(w.dir, "repo-two");
    sh(w.dir, "git", "clone", "-q", join(w.dir, "origin.git"), repo);
    for (const [k, v] of [["user.name", "t"], ["user.email", "t@example.com"]]) sh(repo, "git", "config", k, v);
    sh(repo, "git", "checkout", "-q", "--detach");
    const second = join(w.dir, "two.json");
    writeFileSync(second, JSON.stringify({ ...JSON.parse(readFileSync(w.settings, "utf8")), repo, name: "two", names: ["two"] }));
    const at = { one: { cwd: w.repo, env: w.env }, two: { cwd: repo, env: { ...w.env, TOWER_SETTINGS: second } } };
    type Who = keyof typeof at;
    const as = async (who: Who, ...args: string[]) => {
      const p = Bun.spawn(["logic-dispatch", ...args], { ...at[who], stdout: "pipe", stderr: "pipe" });
      const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return (out + err).trim();
    };
    const tree = (who: Who, name: string) => {
      const path = join(w.dir, `${who}-${name}`);
      sh(at[who].cwd, "git", "worktree", "add", "-q", "-b", `wt/${name}`, path, "main");
      return path;
    };
    const status = (who: Who, id: string) => JSON.parse(readFileSync(join(w.dir, "state", who, "runs", `${id}.json`), "utf8")).status;
    const until = async (what: () => unknown) => {
      for (let i = 0; i < 200 && !what(); i++) await Bun.sleep(100);
      expect(what()).toBeTruthy();
    };
    const refs = () => sh(w.repo, "git", "ls-remote", "origin", "refs/tower/*").split("\n").filter(Boolean).map((l) => l.split("\t")[1]).sort();
    const start = (who: Who, id: string) => as(who, "claude", id, tree(who, id), `demo/${id}`, "--model", "sonnet");

    await Promise.all([start("one", "good-1"), start("two", "good-2"), start("two", "broken-3")]);
    await until(() => refs().length === 3);
    expect(refs()).toEqual(["refs/tower/ready/broken-3/wt/broken-3", "refs/tower/ready/good-1/wt/good-1", "refs/tower/ready/good-2/wt/good-2"]);
    for (const who of ["one", "two"] as const) expect(await as(who, "agents")).toContain("Ready to land: broken-3, good-1, good-2 (3 to 7");

    // Both go for all of it at once.
    const [a, b] = [tree("one", "land"), tree("two", "land-2")];
    const land = (who: Who, path: string) => as(who, "land", path, `demo/land-${who}`, "good-1", "good-2", "broken-3", "--", "--model", "sonnet");
    const said = await Promise.all([land("one", a), land("two", b)]);
    expect(said.filter((t) => t.includes("landing good-1, good-2, broken-3 in"))).toHaveLength(1);
    expect(said.filter((t) => /couldn't take|is landing|isn't ready to land/.test(t))).toHaveLength(1);
    const [has, not]: [Who, Who] = said[0].includes("broken-3 in") ? ["one", "two"] : ["two", "one"];

    // What came along is on main, and what didn't waits again. Both sides know.
    await until(() => refs().length === 1);
    expect(refs()).toEqual(["refs/tower/ready/broken-3/wt/broken-3"]);
    expect(sh(w.dir, "git", "-C", "origin.git", "ls-tree", "--name-only", "main").split("\n")).toEqual(["good-1.txt", "good-2.txt"]);
    for (const who of [not, has]) expect(await as(who, "agents")).toContain("Ready to land: broken-3 (3 to 7");
    expect([status("one", "good-1"), status("two", "good-2"), status("two", "broken-3")]).toEqual(["landed", "landed", "ready"]);
    const told = async () => (await w.board()).split("\n");
    for (let i = 0; i < 100 && !(await told()).some((l) => l.startsWith(`${has} landed this`) || l.startsWith(`${has} was landing this`)); i++) await Bun.sleep(100);
    const board = (await told()).join("\n");
    expect(board).toContain(`${has} landed this on main.`);
    if (has === "one") expect(board).toContain("one was landing this, and it isn't on main.");

    // An agent that goes on with something takes it back.
    await as("two", "claude", "broken-3", join(w.dir, "two-broken-3"), "demo/broken-3", "--model", "sonnet");
    expect(refs()).toEqual([]);

    // Somebody merges it by hand.
    await until(() => refs().length === 1);
    sh(a, "git", "fetch", "-q");
    sh(a, "git", "checkout", "-q", "--detach", "origin/main");
    sh(a, "git", "merge", "-q", "--no-edit", "origin/wt/broken-3");
    sh(a, "git", "push", "-q", "origin", "HEAD:main");
    expect(await as("one", "agents")).toContain("Ready to land: none");
    expect(refs()).toEqual([]);
    await as("two", "agents");
    expect(status("two", "broken-3")).toBe("landed");
  });

  test.concurrent("route goes by how the ticket is marked, and then by the list", async () => {
    const map = { Neon: ["agy", "--model", "neon"], Owner: [] };
    const route = async (value: string, job = "#12") => {
      const w = workspace({ route: { field: ["echo", value], map } });
      adds(w.repo, "router", "- `claude --model opus` for a\n- `claude --model sonnet` for b\n- `agy --model gemini` for c\n\nNot now: `neon` in `agy`");
      return (await w.run("logic-route", job)).text;
    };
    expect(await route("Neon")).toStartWith("agy --model neon");
    expect(await route("Owner")).toStartWith("nobody");
    expect(await route("Mixed")).toBe("agy --model gemini\nit is about looks");
    // Only Claude lands, and how a ticket is marked has nothing to do with it.
    expect(await route("Neon", "land")).toBe("claude --model sonnet\nit is about looks");
    expect(() => parseAnswer(["claude --model opus"], '{"command": "claude --model haiku"}')).toThrow("isn't on the list");
    const silent = workspace({ ticket: ["true"] });
    expect((await silent.run("logic-route", "12")).text).toContain("`true` printed nothing");
  });

  test("a repo's settings count on every machine that doesn't say otherwise, and a broken file changes nothing", () => {
    const { repo, dir } = workspace();
    const path = join(dir, "machine.json");
    const file = join(repo, ".agents/tower/settings.json");
    const machine = (extra: object = {}) => writeFileSync(path, JSON.stringify({ repo, name: "machine", ...extra }));
    const shared = (text: string) => {
      mkdirSync(join(repo, ".agents/tower"), { recursive: true });
      writeFileSync(file, text);
    };
    const before = process.env.TOWER_STATE_DIR;
    process.env.TOWER_STATE_DIR = join(dir, "state");
    const complained: string[] = [];
    const error = console.error;
    console.error = (text: string) => complained.push(text);
    try {
      machine();
      expect(() => load(path)).toThrow('"topic" is missing');
      shared('{ "topic": "demo", "lanes": { "task": 0 } }');
      expect(() => load(path)).toThrow('"lanes.task" has to be a whole number above 0');
      shared(JSON.stringify({ topic: "demo", owner: "Sam", lanes: { task: 5 }, land: { max: 4 }, claim: ["make"], tools: { wt: { run: ["./x", "wt"] }, agy: null }, route: { map: { Owner: [] } } }));
      const all = load(path);
      expect(all).toMatchObject({ topic: "demo", owner: "Sam", lanes: { task: 5, landing: 1 }, land: { min: 3, max: 4 }, claim: ["make"], route: { map: { Owner: [] } } });
      expect(all.route.ask[0]).toBe("claude");
      expect(all.tools.wt).toEqual({ run: ["./x", "wt"], about: "Worktrees of this repo." });
      expect(all.tools.agy).toBeNull();
      machine({ lanes: { task: 2 }, tools: { wt: { about: "Mine." } } });
      expect(load(path)).toMatchObject({ topic: "demo", lanes: { task: 2, landing: 1 }, tools: { wt: { run: ["./x", "wt"], about: "Mine." } } });
      expect(complained).toEqual([]);
      // Tower has to run to have it put right.
      for (const [text, why] of [["{ oops", "JSON"], ['{ "logins": {} }', `"logins" belongs in each machine's own settings`]]) {
        shared(text);
        expect(load(path)).toMatchObject({ topic: "demo", lanes: { task: 2 }, land: { max: 4 } });
        expect(complained.pop()).toContain(why);
      }
    } finally {
      console.error = error;
      if (before === undefined) delete process.env.TOWER_STATE_DIR;
      else process.env.TOWER_STATE_DIR = before;
    }
  });

  test("what a repo has in .agents/tower/ is added to the role it is named after", () => {
    const { repo, settings } = workspace();
    const s = load(settings);
    const run = { id: "12", path: "/w", branch: "wt/x", thread: "demo/12" } as Run;
    const texts = () => ({ worker: taskText(s, run), lander: landText(s, run), tower: told(s, "tower"), tickets: told(s, "tickets") });
    const plain = texts();
    for (const role of Object.keys(plain)) adds(repo, role, `More for the ${role}, {main} included.\n`);
    for (const [role, text] of Object.entries(texts())) expect(text).toBe(`${plain[role as keyof typeof plain]}\n\nMore for the ${role}, {main} included.`);
    // A list of models takes the place of the usual one, and anything else goes with it.
    const usual = ["claude --model opus --effort xhigh", "claude --model sonnet --effort medium"];
    expect(commands(s, models(s))).toEqual(usual);
    adds(repo, "router", "Shaders are complex work.");
    expect(commands(s, models(s))).toEqual(usual);
    expect(models(s)).toEndWith("Shaders are complex work.");
    adds(repo, "router", "- `claude --model haiku` for all of it\n");
    expect(models(s)).toBe("- `claude --model haiku` for all of it");
  });

  test.concurrent("an agent starts from the latest main even when main here is stuck, and work that is there already stays", async () => {
    const w = workspace();
    sh(w.repo, "git", "checkout", "-q", "main");
    writeFileSync(join(w.repo, ".git/index.lock"), "");
    const other = join(w.dir, "other");
    sh(w.dir, "git", "clone", "-q", "origin.git", "other");
    writeFileSync(join(other, "theirs"), "x");
    sh(other, "git", "add", ".");
    sh(other, "git", "-c", "user.name=o", "-c", "user.email=o@example.com", "commit", "-qm", "theirs");
    sh(other, "git", "push", "-q", "origin", "main");
    const files = (branch: string) => sh(w.repo, "git", "ls-tree", "--name-only", `origin/${branch}`).split("\n");

    await w.send("good-1");
    const begun = w.tree("good-2");
    writeFileSync(join(begun, "mine"), "x");
    sh(begun, "git", "add", ".");
    sh(begun, "git", "commit", "-qm", "mine");
    await w.run("logic-dispatch", "claude", "good-2", begun, "demo/good-2", "--model", "sonnet");
    for (const id of ["good-1", "good-2"]) await w.until(id, "ready");
    expect(files("wt/good-1")).toEqual(["good-1.txt", "theirs"]);
    expect(files("wt/good-2")).toEqual(["good-2.txt", "mine"]);

    // Without origin it can't know.
    sh(w.dir, "mv", "origin.git", "away.git");
    expect((await w.send("good-3")).text).toContain("good-3 couldn't be brought up to main on origin");
  });

  test.concurrent("Tower updates the clone it runs from when it starts, and then runs the new version", async () => {
    const w = workspace();
    const code = join(w.dir, "code");
    const lib = join(import.meta.dir, "../plugins/logic-fm");
    mkdirSync(join(code, "plugins/logic-fm"), { recursive: true });
    for (const part of ["bin", "lib"]) sh(w.dir, "cp", "-r", join(lib, part), join(code, "plugins/logic-fm", part));
    const commit = (what: string) => {
      sh(code, "git", "add", "-A");
      sh(code, "git", "-c", "user.name=o", "-c", "user.email=o@example.com", "commit", "-qm", what);
    };
    sh(code, "git", "init", "-q", "-b", "main");
    commit("old");
    const mine = join(w.dir, "clone");
    sh(w.dir, "git", "clone", "-q", "code", "clone");
    // It stops at the board, which is after it has updated.
    rmSync(join(w.dir, ".config/chirp/config.json"));
    const start = () => w.run(join(mine, "plugins/logic-fm/bin/logic-tower"));
    const launch = join(code, "plugins/logic-fm/lib/tower/launch.ts");
    const says = (text: string) => writeFileSync(launch, readFileSync(launch, "utf8").replace(/console\.error\(`[^$]*\$\{\(e as Error\)/, `console.error(\`${text}: \${(e as Error)`));
    expect((await start()).text).toStartWith("logic-tower: ");
    says("newer");
    commit("newer");
    writeFileSync(join(mine, "notes"), "mine");
    expect((await start()).text).toStartWith("newer: ");
    expect(readFileSync(join(mine, "notes"), "utf8")).toBe("mine");

    // Turned off, and with something of its own in the way.
    says("latest");
    commit("latest");
    writeFileSync(w.settings, JSON.stringify({ ...JSON.parse(readFileSync(w.settings, "utf8")), update: false }));
    expect((await start()).text).toStartWith("newer: ");
    writeFileSync(w.settings, JSON.stringify({ ...JSON.parse(readFileSync(w.settings, "utf8")), update: true }));
    writeFileSync(join(mine, "plugins/logic-fm/lib/tower/launch.ts"), readFileSync(launch, "utf8").replace("latest: ", "changed here: "));
    const { text } = await start();
    expect(text).toContain("couldn't update itself");
    expect(text).toContain("changed here: ");
  });

  test.concurrent("a request about tickets goes to someone with gh, who can read chirp but not post", async () => {
    const w = workspace({ tools: { gh: { run: ["echo", "gh"] } } });
    adds(w.repo, "tickets", "Titles are short.");
    await w.run("chirp", "post", "demo", "the lamp flickers");
    expect((await w.run("logic-tickets", "file #1")).text).toBe("tools: chirp, gh\nTitles are short.\ngh issue create\nthe lamp flickers\nonly Tower posts. Put it in your answer");
    expect(readFileSync(join(w.dir, "state/demo/tickets.log"), "utf8")).toContain("file #1\n\ntools: chirp, gh");
    expect((await w.run("logic-tickets")).text).toStartWith("Usage: tickets");
  });

  test.concurrent("main here catches up with origin before a worktree is made, and nothing here is lost", async () => {
    const w = workspace();
    const s = load(w.settings);
    const other = join(w.dir, "other");
    sh(w.dir, "git", "clone", "-q", "origin.git", "other");
    const lands = (file: string) => {
      writeFileSync(join(other, file), "theirs");
      sh(other, "git", "add", ".");
      sh(other, "git", "-c", "user.name=o", "-c", "user.email=o@example.com", "commit", "-qm", file);
      sh(other, "git", "push", "-q", "origin", "main");
    };
    const at = (ref: string) => sh(w.repo, "git", "rev-parse", ref);

    // Checked out nowhere.
    lands("one");
    expect(await freshMain(s, w.settings)).toBeUndefined();
    expect(at("main")).toBe(at("origin/main"));

    // Checked out, with work in it that isn't committed.
    sh(w.repo, "git", "checkout", "-q", "main");
    writeFileSync(join(w.repo, "one"), "mine");
    writeFileSync(join(w.repo, "notes"), "mine");
    lands("two");
    expect(await Promise.all([freshMain(s, w.settings), freshMain(s, w.settings)])).toEqual([undefined, undefined]);
    expect(at("main")).toBe(at("origin/main"));
    expect(readFileSync(join(w.repo, "two"), "utf8")).toBe("theirs");
    expect(readFileSync(join(w.repo, "one"), "utf8")).toBe("mine");

    // What would be overwritten stays, and Tower is told.
    lands("notes");
    const before = at("main");
    expect(await freshMain(s, w.settings)).toContain("notes");
    expect(at("main")).toBe(before);
    expect(readFileSync(join(w.repo, "notes"), "utf8")).toBe("mine");

    // Commits that are only here stay too.
    rmSync(join(w.repo, "notes"));
    sh(w.repo, "git", "commit", "-q", "--allow-empty", "-m", "only here");
    const mine = at("main");
    expect(await freshMain(s, w.settings)).toContain("[main here may be older than on origin");
    expect(at("main")).toBe(mine);
  });

  test.concurrent("the tool server runs one program per tool, without a shell, and passes posts on", async () => {
    const w = workspace({ tools: { wt: { run: ["printf", "%s|"], about: "Worktrees." }, agy: null, big: { run: ["seq", "9999"], about: "Big." } } });
    const p = Bun.spawn(["bun", join(BIN, "../lib/tower/server.ts")], { cwd: w.repo, env: w.env, stdin: "pipe", stdout: "pipe" });
    const seen: any[] = [];
    (async () => {
      let rest = "";
      for await (const chunk of p.stdout) {
        const lines = (rest + new TextDecoder().decode(chunk)).split("\n");
        rest = lines.pop() ?? "";
        seen.push(...lines.map((l) => JSON.parse(l)));
      }
    })();
    const wait = async (fits: (m: any) => boolean) => {
      for (let i = 0; i < 100 && !seen.some(fits); i++) await Bun.sleep(100);
      return seen.find(fits);
    };
    let id = 0;
    const ask = (method: string, params: object = {}) => {
      p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params })}\n`);
      p.stdin.flush();
      const mine = id;
      return wait((m) => m.id === mine);
    };
    const tool = async (name: string, ...args: string[]) => (await ask("tools/call", { name, arguments: { args } })).result.content[0].text;
    await ask("initialize", { protocolVersion: "2025-06-18" });
    p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

    const names = (await ask("tools/list")).result.tools.map((t: any) => t.name);
    expect(names.sort()).toEqual(["agents", "big", "chirp", "claude", "land", "route", "tickets", "wt"]);
    expect(await tool("wt", "a; ls", "$(id)")).toBe("a; ls|$(id)|");
    expect(await tool("gh", "issue", "list")).toBe("there is no gh");
    expect(await tool("big")).toContain("more characters. Ask for less.]");

    // It has found its place on the board once it has written it down.
    for (let i = 0; i < 100 && !existsSync(join(w.dir, "state/demo/cursor")); i++) await Bun.sleep(100);
    await tool("chirp", "post", "demo/12", "said by tower");
    await w.run("chirp", "post", "demo/12", "done: the lights work\nand more");
    const pushed = await wait((m) => m.method === "notifications/claude/channel");
    expect(pushed.params.content).toBe("#2 claude in demo/12: done: the lights work");
    await w.run("chirp", "post", "elsewhere", "@tower look at this");
    const mentioned = await wait((m) => m.params?.content?.startsWith("#3"));
    expect(mentioned.params.content).toBe("#3 claude in elsewhere: @tower look at this");
    await w.run("chirp", "post", "@tower", "what next?");
    const paged = await wait((m) => m.params?.content?.startsWith("#4"));
    expect(paged.params.content).toBe("#4 claude in @tower: what next?");
    expect(await tool("chirp", "post", "tower", "the lamp", "--reply", "4")).toContain("#4 is in @tower, not tower");
    expect(await tool("chirp", "post", "the lamp", "--reply", "#4")).toBe("posted #5 in @tower");
    for (let i = 0; i < 100 && readFileSync(join(w.dir, "state/demo/cursor"), "utf8") !== "5"; i++) await Bun.sleep(100);
    p.kill();
    await p.exited;

    // Started again, it says where things stood and what came in meanwhile.
    await w.run("chirp", "post", "demo", "while you were out");
    const again = Bun.spawn(["bun", join(BIN, "../lib/tower/server.ts")], { cwd: w.repo, env: w.env, stdin: "pipe", stdout: "pipe" });
    again.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    again.stdin.flush();
    const told = JSON.parse(new TextDecoder().decode((await again.stdout.getReader().read()).value)).params.content;
    again.kill();
    expect(told).toStartWith("You have just started.");
    expect(told).toContain("Task lanes: 0 of 3 in use");
    expect(told).toContain("#2 claude in demo/12: done: the lights work\n#4 claude in @tower: what next?\n#5 claude (tower) in @tower: the lamp\n\nPick up");
    expect(told).toEndWith("New since then:\n#6 claude in demo: while you were out");
  });

  test.concurrent("Tower doesn't hear what is said to a running agent, unless it is mentioned", async () => {
    const w = workspace();
    await w.send("waits");
    await w.run("chirp", "post", "demo/waits", "working: it moves");
    // What Tower said there itself is part of where things stood.
    Bun.spawnSync(["chirp", "post", "demo/waits", "make it blue"], { env: { ...w.env, CHIRP_NAME: "tower" } });
    writeFileSync(join(w.dir, "state/demo/cursor"), `${readFileSync(join(w.dir, "board"), "utf8").trim().split("\n").length}`);
    const say = (topic: string, text: string) => w.run("chirp", "post", topic, text);
    await say("demo/waits", "how is it going?");
    await say("demo/waits", "@tower what do you think?");
    await say("demo", "something new");
    await say("demo/13", "nobody is on this one");
    const p = Bun.spawn(["bun", join(BIN, "../lib/tower/server.ts")], { cwd: w.repo, env: w.env, stdin: "pipe", stdout: "pipe" });
    p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    p.stdin.flush();
    const told = JSON.parse(new TextDecoder().decode((await p.stdout.getReader().read()).value)).params.content;
    p.kill();
    for (const heard of ["it moves", "make it blue", "what do you think?", "something new", "nobody is on this one"]) expect(told).toContain(heard);
    expect(told).not.toContain("how is it going?");
    await w.run("logic-dispatch", "agents", "stop", "waits");
    await w.until("waits", "stopped");
  });

  test.concurrent("a finished agent comes back when the owner writes in its thread, and Tower stays out of it", async () => {
    const w = workspace({ lanes: { task: 1 }, claim: ["bash", "-c", "git worktree add -q -b wt/$1 ../$1 && realpath ../$1", "-", "{name}"] });
    await w.send("good-1");
    await w.until("good-1", "ready");
    // Its lane and its worktree have both gone to another.
    sh(w.repo, "git", "worktree", "remove", join(w.dir, "good-1"));
    await w.send("waits");
    const p = Bun.spawn(["bun", join(BIN, "../lib/tower/server.ts")], { cwd: w.repo, env: w.env, stdin: "pipe", stdout: "pipe" });
    p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    p.stdin.flush();
    for (let i = 0; i < 100 && !existsSync(join(w.dir, "state/demo/cursor")); i++) await Bun.sleep(100);
    const sam = (text: string) => Bun.spawnSync(["chirp", "post", "demo/good-1", text], { env: { ...w.env, CHIRP_AS: "sam" } });
    sam("why green?");
    for (let i = 0; i < 100 && !(await w.board()).includes("is back"); i++) await Bun.sleep(100);
    expect(await w.board()).toMatch(/claude \(demo-good-1\) in demo\/good-1.*\ndone: session-good is back in good-1-again-\w+ and read: why green\?/);
    await w.until("good-1", "ready");
    expect(w.state("good-1").branch).toStartWith("wt/good-1-again-");
    // Its earlier work came along.
    expect(sh(w.state("good-1").path, "git", "ls-files")).toBe("good-1.txt");
    sam("@tower which is next?");
    await Bun.sleep(1000);
    p.kill();
    const told = await new Response(p.stdout).text();
    expect(told).not.toContain("sam in demo/good-1: why green?");
    expect(told).toContain("which is next?");
    expect((await w.board()).match(/is back/g)).toHaveLength(1);
    await w.run("logic-dispatch", "agents", "stop", "waits");
    await w.until("waits", "stopped");

    // Sent to the ticket again, it also comes back. When its conversation is gone, a new one starts.
    const log = join(w.dir, "state/demo/runs/good-1.log");
    const again = (model: string) => w.run("logic-dispatch", "claude", "good-1", w.state("good-1").path, "demo/good-1", "--model", model);
    await again("sonnet");
    await w.until("good-1", "ready");
    expect((await w.board()).match(/is back/g)).toHaveLength(2);
    writeFileSync(log, readFileSync(log, "utf8").replaceAll("session-good", "session-lost"));
    await again("opus");
    await w.until("good-1", "ready");
    expect(readFileSync(log, "utf8")).toContain("it starts afresh");
  });

  test.concurrent("an agent that was cut off is told so, and gets what it hadn't read", async () => {
    const w = workspace();
    await w.send("waits");
    for (let i = 0; i < 100 && !(await w.board()).includes("takes a while"); i++) await Bun.sleep(100);
    const sam = (text: string) => Bun.spawnSync(["chirp", "post", "demo/waits", text], { env: { ...w.env, CHIRP_AS: "sam" } });
    const log = () => readFileSync(join(w.dir, "state/demo/runs/waits.log"), "utf8");
    // It is busy, so this only waits for it.
    sam("make it red");
    for (let i = 0; i < 100 && !log().includes("told it: sam posted"); i++) await Bun.sleep(100);
    const pid = w.state("waits").pid as number;
    // Besides the agent there can be something else that is about to end.
    const under = sh(w.dir, "pgrep", "-P", `${pid}`).split("\n");
    Bun.spawnSync(["kill", "-9", `${pid}`, ...under]);
    sam("or rather blue");
    await Bun.sleep(300);

    const again = async () => {
      const before = log().length;
      const sent = await w.run("logic-dispatch", "claude", "waits", w.state("waits").path, "demo/waits", "--model", "sonnet");
      expect(sent.text).toContain("claude is on waits");
      await w.until("waits", "answered");
      return log().slice(before);
    };
    const first = await again();
    expect(first).toContain("back on ticket waits, which you hadn't finished when you were cut off.");
    expect(first).toMatch(/Posted there since:\n\nsam posted #\d+ in demo\/waits:\n\nmake it red\n\n---\n\nsam posted #\d+ in demo\/waits:\n\nor rather blue/);
    const second = await again();
    expect(second).toContain("back on ticket waits, which you finished earlier.");
    expect(second).not.toContain("Posted there since");
  });

  test.concurrent("a Tower can take a ticket over from one whose machine is off, which then no longer has it", async () => {
    const w = workspace({ name: "one", names: ["one"] });
    const as = async (who: string, ...cmd: string[]) => {
      const settings = join(w.dir, `${who}.json`);
      writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(w.settings, "utf8")), name: who, names: [who] }));
      const p = Bun.spawn(["logic-dispatch", ...cmd], { cwd: w.repo, env: { ...w.env, TOWER_SETTINGS: settings }, stdout: "pipe", stderr: "pipe" });
      const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return (out + err).trim();
    };
    const start = (who: string) => as(who, "claude", "good-1", w.tree(`${who}-${made++}`), "demo/good-1", "--model", "sonnet");
    const until = async (who: string) => {
      const file = join(w.dir, "state", who, "runs/good-1.json");
      for (let i = 0; i < 150 && JSON.parse(readFileSync(file, "utf8")).status !== "ready"; i++) await Bun.sleep(100);
    };
    expect(await as("two", "agents", "take", "good-1")).toBe("nobody has good-1, so it is free to start");
    expect(await start("one")).toContain("claude is on good-1");
    await until("one");
    expect(await start("two")).toContain("one has demo/good-1. Leave it, or ask on chirp for it to be handed over. Only if its machine is off and Sam wants it done here: agents take good-1");
    expect(await as("two", "agents", "take", "good-1")).toBe("good-1 is yours now, and one no longer has it");
    expect(await as("two", "agents", "take", "#good-1")).toBe("good-1 is yours already");
    expect(await start("one")).toContain("two has demo/good-1");
    expect(await start("two")).toContain("claude is on good-1");
    await until("two");
    // Given up, it is free again and doesn't go back to the first.
    await as("two", "agents", "leave", "good-1");
    expect(await as("one", "agents", "take", "good-1")).toBe("nobody has good-1, so it is free to start");
  });

  test.concurrent("two Towers share a topic: one takes a ticket, and each hears only its own agents and what is said to it", async () => {
    const w = workspace({ name: "one", names: ["one"] });
    const second = join(w.dir, "two.json");
    writeFileSync(second, JSON.stringify({ ...JSON.parse(readFileSync(w.settings, "utf8")), name: "two", names: ["two"] }));
    const envs = { one: w.env, two: { ...w.env, TOWER_SETTINGS: second } };
    const as = async (who: "one" | "two", ...cmd: string[]) => {
      const p = Bun.spawn(cmd, { cwd: w.repo, env: envs[who], stdout: "pipe", stderr: "pipe" });
      const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      return (out + err).trim();
    };
    const run = (who: string, id: string): Run => JSON.parse(readFileSync(join(w.dir, "state", who, "runs", `${id}.json`), "utf8"));
    const until = async (who: string, id: string, status: string) => {
      for (let i = 0; i < 150 && run(who, id).status !== status; i++) await Bun.sleep(100);
      expect(run(who, id).status).toBe(status as Run["status"]);
    };
    const start = (who: "one" | "two", id: string, tree: string, thread = `demo/${id}`) => as(who, "logic-dispatch", "claude", id, tree, thread, "--model", "sonnet");

    // Both go for a ticket at once.
    const [a, b] = [w.tree("race-a"), w.tree("race-b")];
    const said = await Promise.all([start("one", "waits-1", a), start("two", "waits-1", b)]);
    expect(said.filter((t) => t.includes("claude is on waits-1"))).toHaveLength(1);
    expect(said.filter((t) => t.includes("has demo/waits-1. Leave it"))).toHaveLength(1);
    const [has, not] = said[0].includes("is on") ? (["one", "two"] as const) : (["two", "one"] as const);
    expect(await start(not, "waits-1", not === "one" ? a : b, "demo/other-name")).toContain(`${has} has demo/waits-1. Leave it`);
    await start(not, "good-9", w.tree("good-9"));
    await until(not, "good-9", "ready");

    const towers = (["one", "two"] as const).map((who) => {
      const p = Bun.spawn(["bun", join(BIN, "../lib/tower/server.ts")], { cwd: w.repo, env: envs[who], stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      p.stdin.flush();
      return { who, p };
    });
    for (let i = 0; i < 100 && !["one", "two"].every((who) => existsSync(join(w.dir, "state", who, "cursor"))); i++) await Bun.sleep(100);
    const sam = (topic: string, text: string) => Bun.spawnSync(["chirp", "post", topic, text], { env: { ...w.env, CHIRP_AS: "sam" } });
    sam("demo/waits-1", "only for the agent");
    sam("demo/waits-1/notes", "under its thread");
    sam("demo/waits-1", `@tower/${not} have a look`);
    sam("demo/waits-1", "stuck: how it stands");
    sam("demo/good-9", "why green?");
    for (let i = 0; i < 100 && !(await w.board()).includes("is back"); i++) await Bun.sleep(100);
    await Bun.sleep(1500);
    const told: Record<string, string> = {};
    for (const { who, p } of towers) {
      p.kill();
      told[who] = await new Response(p.stdout).text();
    }
    for (const who of [has, not]) {
      expect(told[who]).not.toContain("only for the agent");
      expect(told[who]).not.toContain("sam in demo/good-9");
      expect(told[who]).not.toContain("takes this");
    }
    expect(told[has]).toContain("stuck: how it stands");
    expect(told[not]).not.toContain("stuck: how it stands");
    expect(told[not]).not.toContain("under its thread");
    expect(told[not]).toContain("have a look");
    expect(told[has]).not.toContain("have a look");
    // The agent that had finished came back once, where it ran.
    expect((await w.board()).match(/is back/g)).toHaveLength(1);
    await until(not, "good-9", "ready");
    expect(existsSync(join(w.dir, "state", has, "runs/good-9.json"))).toBe(false);

    // A ticket is handed over once nobody is on it.
    expect(await as(has, "logic-dispatch", "agents", "leave", "waits-1")).toContain("Stop it first");
    await as(has, "logic-dispatch", "agents", "stop", "waits-1");
    await until(has, "waits-1", "stopped");
    const tree = not === "one" ? a : b;
    for (let i = 0; i < 50 && (await as(has, "logic-dispatch", "agents", "leave", "waits-1")).includes("Stop it first"); i++) await Bun.sleep(100);
    expect(await start(not, "waits-1", tree)).toContain("claude is on waits-1");
    await as(not, "logic-dispatch", "agents", "stop", "waits-1");
    await until(not, "waits-1", "stopped");
  });

  /** Two Towers on one repo, `one` and `two`. */
  function pair(extra: object = {}) {
    const w = workspace({ name: "one", names: ["one"], ...extra });
    const second = join(w.dir, "two.json");
    writeFileSync(second, JSON.stringify({ ...JSON.parse(readFileSync(w.settings, "utf8")), name: "two", names: ["two", "tower-2"] }));
    const envs = { one: w.env, two: { ...w.env, TOWER_SETTINGS: second } };
    type Who = keyof typeof envs;
    const cursor = (who: Who) => (existsSync(join(w.dir, "state", who, "cursor")) ? Number(readFileSync(join(w.dir, "state", who, "cursor"), "utf8")) : -1);
    const posts = () => (existsSync(join(w.dir, "board")) ? readFileSync(join(w.dir, "board"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : []);
    const open = async (who: Who) => {
      const p = Bun.spawn(["bun", join(BIN, "../lib/tower/server.ts")], { cwd: w.repo, env: envs[who], stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      p.stdin.flush();
      let told = "";
      const reading = (async () => {
        for await (const chunk of p.stdout) told += new TextDecoder().decode(chunk);
      })();
      for (let i = 0; i < 100 && cursor(who) < 0; i++) await Bun.sleep(100);
      /** Closes it, once it has been told all of these, and gives everything it was told. */
      return async (...texts: string[]) => {
        for (let i = 0; i < 100 && !texts.every((text) => told.includes(text)); i++) await Bun.sleep(100);
        p.kill();
        await reading;
        return told;
      };
    };
    const say = (env: object, topic: string, text: string, ...more: string[]) => Bun.spawnSync(["chirp", "post", topic, text, ...more], { env: { ...w.env, ...env } });
    const sam = (topic: string, text: string, ...more: string[]) => say({ CHIRP_AS: "sam" }, topic, text, ...more);
    const tower = (who: Who, topic: string, text: string) => say({ CHIRP_NAME: "tower", CHIRP_TOWER: who }, topic, text);
    /** Who has taken a post that was for both. */
    const taken = async (text: string) => {
      const seq = posts().findIndex((p) => p.body === text) + 1;
      const claims = () => posts().filter((p) => p.meta?.of === seq);
      for (let i = 0; i < 50 && !claims().length; i++) await Bun.sleep(100);
      return claims()[0]?.meta.tower;
    };
    return { ...w, envs, cursor, posts, open, say, sam, tower, taken };
  }

  test.concurrent("in an agent's thread @tower is the Tower that sent it", async () => {
    const w = pair();
    const run = (...cmd: string[]) => Bun.spawnSync(cmd, { cwd: w.repo, env: w.envs.two });
    run("logic-dispatch", "claude", "waits-1", w.tree("waits-1"), "demo/waits-1", "--model", "sonnet");
    const [one, two] = await Promise.all([w.open("one"), w.open("two")]);
    const agent = { CHIRP_NAME: "two-waits-1", CHIRP_TOWER: "two" };
    w.say(agent, "demo/waits-1", "question: @tower who saw it first?");
    w.say(agent, "demo/waits-1", "@tower here is a picture");
    w.sam("demo/waits-1", "@tower is that enough?");
    w.tower("two", "demo/waits-1", "@tower/one what did yours see?");
    const texts = ["who saw it first?", "here is a picture", "is that enough?"];
    const told = { one: await one("what did yours see?"), two: await two(...texts) };
    for (const text of texts) {
      expect(told.two).toContain(text);
      expect(told.one).not.toContain(text);
    }
    expect(told.one).toContain("tower/two in demo/waits-1: @tower/one what did yours see?");
    expect(w.posts().filter((p) => p.meta?.of)).toEqual([]);
    run("logic-dispatch", "agents", "stop", "waits-1");
  });

  test.concurrent("what is said to both Towers reaches the one that was being talked to, or else the first that is open", async () => {
    const w = pair();
    const [one, two] = await Promise.all([w.open("one"), w.open("two")]);
    // Nobody was talking yet, so either will do, but only one.
    w.sam("@tower", "add a lamp");
    const first = await w.taken("add a lamp");
    expect(["one", "two"]).toContain(first);

    for (const who of ["two", "one"] as const) {
      w.tower(who, "@tower", `red or blue, asks ${who}`);
      w.sam("@tower", `blue, ${who}`);
      expect(await w.taken(`blue, ${who}`)).toBe(who);
    }
    const asked = w.posts().findIndex((p) => p.body === "red or blue, asks two") + 1;
    w.sam("@tower", "red after all", "--reply", `${asked}`);
    expect(await w.taken("red after all")).toBe("two");
    w.sam("notes", "@tower and this?");
    expect(await w.taken("@tower and this?")).toBeDefined();

    // By its own name each can be reached alone, on a page of its own too, and by a name it had before.
    w.sam("@tower/two", "just you");
    w.sam("@tower", "@tower/two and you alone");
    w.sam("elsewhere", "@tower-2 the old name");
    const alone = ["just you", "and you alone", "the old name"];
    w.tower("two", "@tower", "which size?");
    for (let i = 0; i < 100 && w.cursor("two") < w.posts().length; i++) await Bun.sleep(100);
    const toldTwo = await two(...alone);
    for (const text of alone) expect(toldTwo).toContain(text);

    // One that has closed is waited for, but not for long.
    w.sam("@tower", "a big one");
    expect(await w.taken("a big one")).toBe("one");
    const told: Record<string, string> = { one: await one("a big one"), two: toldTwo };
    for (const text of alone) expect(told.one).not.toContain(text);
    for (const [text, who] of [["add a lamp", first], ["blue, one", "one"], ["blue, two", "two"], ["red after all", "two"], ["a big one", "one"]]) {
      expect(told[who]).toContain(`: ${text}`);
      expect(told[who === "one" ? "two" : "one"]).not.toContain(`: ${text}`);
    }
    // Opened again, it isn't shown what the other has taken.
    const start = await (await w.open("two"))("You have just started");
    expect(start).toContain("tower/two in @tower: which size?");
    expect(start).not.toContain("a big one");
  });

  test.concurrent("Towers hear each other in a topic of their own, and not what they say to their owner", async () => {
    const w = pair({ topic: "demo/tickets" });
    const until = async (seq: number) => {
      for (let i = 0; i < 100 && w.cursor("one") < seq; i++) await Bun.sleep(100);
      expect(w.cursor("one")).toBeGreaterThanOrEqual(seq);
    };
    const one = await w.open("one");
    w.tower("two", "demo/towers", "12 is ready to land");
    w.tower("one", "demo/towers", "said by itself");
    w.tower("two", "@tower", "Sam, the lamp is lit");
    w.say({ CHIRP_NAME: "two-12", CHIRP_TOWER: "two" }, "demo/notes", "an agent's note");
    w.sam("demo/notes", "a note of Sam's");
    w.sam("demo/tickets", "for Tower");
    // It says that it has that one, which is #7.
    expect(await w.taken("for Tower")).toBe("one");
    w.tower("one", "demo/notes", "is 13 yours?");
    w.say({ CHIRP_NAME: "tower", CHIRP_TOWER: "two" }, "demo/notes", "it is", "--reply", "8");
    w.say({ CHIRP_NAME: "tower", CHIRP_TOWER: "two" }, "demo/notes", "thanks, Sam", "--reply", "5");
    await until(10);
    const told = await one("for Tower", "it is");
    expect(told).toContain("#1 tower/two in demo/towers: 12 is ready to land");
    expect(told).toContain("#6 sam in demo/tickets: for Tower");
    expect(told).toContain("#9 tower/two in demo/notes: it is");
    for (const n of [2, 3, 4, 5, 7, 8, 10]) expect(told).not.toContain(`#${n} `);

    // The next time it opens, it knows what was said between them.
    expect(JSON.parse((await (await w.open("one"))("You have just started")).split("\n")[0]).params.content).toContain(
      "#1 tower/two in demo/towers: 12 is ready to land\n#2 tower/one in demo/towers: said by itself\n#6 sam in demo/tickets: for Tower\n#8 tower/one in demo/notes: is 13 yours?\n#9 tower/two in demo/notes: it is\n\nPick up",
    );
  });

  test.concurrent("an agent's thread shows its owner which agent is on it, what it was told, and how it stands", async () => {
    const w = pair();
    const one = await w.open("one");
    const page = (ticket: string) => {
      const at = join(w.dir, "board.d/api/topics/demo", ticket);
      return existsSync(at) ? JSON.parse(readFileSync(at, "utf8")).meta : undefined;
    };
    const stands = async (ticket: string, status: string) => {
      for (let i = 0; i < 100 && page(ticket)?.agent?.status !== status; i++) await Bun.sleep(100);
      return page(ticket);
    };
    await w.run("logic-dispatch", "claude", "waits-1,extra", w.tree("waits-1"), "demo/waits-1", "--model", "opus", "--effort=xhigh");
    const shown = await stands("waits-1", "running");
    expect(shown).toMatchObject({
      description: "Ticket waits-1",
      agent: { cli: "claude", model: "opus", effort: "xhigh", tower: "one", worktree: "waits-1", branch: "wt/waits-1", status: "running" },
    });
    expect((await stands("extra", "running")).agent).toEqual(shown.agent);
    const told = w.posts()[shown.agent.prompt - 1];
    expect(told).toMatchObject({ topic: "demo/waits-1", meta: { from: "dispatch", prompt: true } });
    expect(told.body).toStartWith("claude --model opus --effort=xhigh\n\nDo ticket waits-1.");
    // Only its owner has a use for it.
    expect((await w.run("chirp", "read", "demo/waits-1")).text).not.toContain("Do ticket");
    await w.run("logic-dispatch", "agents", "stop", "waits-1");
    expect((await stands("waits-1", "stopped")).agent.ended).toBeNumber();
    expect(await one()).not.toContain("Do ticket");
  });

  test.concurrent("a Tower that gets a name keeps what it claimed by its login", async () => {
    const w = workspace({ logins: { tower: "tower-2" } });
    await w.send("good-1");
    await w.until("good-1", "ready");
    const was = JSON.parse(readFileSync(w.settings, "utf8"));
    const claims = () => readFileSync(join(w.dir, "board"), "utf8").split("\n").filter((l) => l.includes('"claim"')).map((l) => JSON.parse(l).meta);
    // As it was written before claims had a name in them.
    const board = join(w.dir, "board");
    writeFileSync(board, readFileSync(board, "utf8").replace(',"tower":"tower-2"', ""));
    expect(claims()).toEqual([{ from: "dispatch", claim: "take" }]);
    writeFileSync(w.settings, JSON.stringify({ ...was, logins: { tower: "tower" }, names: ["desk", "tower-2"] }));
    const other = join(w.dir, "other.json");
    writeFileSync(other, JSON.stringify({ ...was, name: "other", logins: { tower: "tower" }, names: ["lap"] }));
    const start = (settings: string) => Bun.spawnSync(["logic-dispatch", "claude", "good-1", w.state("good-1").path, "demo/good-1", "--model", "sonnet"], { cwd: w.repo, env: { ...w.env, TOWER_SETTINGS: settings } });
    expect(start(other).stderr.toString()).toContain("tower-2 has demo/good-1. Leave it");
    expect(start(w.settings).stdout.toString()).toContain("claude is on good-1");
    await w.until("good-1", "ready");
    expect((await w.run("logic-dispatch", "agents", "leave", "good-1")).code).toBe(0);
    expect(start(other).stderr.toString()).not.toContain("Leave it");
  });

  test.concurrent("one agent takes tickets that belong together, hears all their threads, and is its own Tower's wherever it posts", async () => {
    const w = workspace({ names: ["one"], lanes: { task: 1 } });
    const second = join(w.dir, "two.json");
    writeFileSync(second, JSON.stringify({ ...JSON.parse(readFileSync(w.settings, "utf8")), name: "two", names: ["two"] }));
    const two = { ...w.env, TOWER_SETTINGS: second };
    const sent = await w.run("logic-dispatch", "claude", "asks,extra", w.tree("asks"), "demo/asks", "--model", "sonnet");
    expect(sent.text).toContain("claude is on asks and extra");
    const refused = Bun.spawnSync(["logic-dispatch", "claude", "extra", w.tree("extra"), "demo/extra", "--model", "sonnet"], { cwd: w.repo, env: two });
    expect(refused.stderr.toString()).toContain("one has demo/extra. Leave it");
    expect((await w.run("logic-dispatch", "claude", "extra", join(w.dir, "extra"), "demo/extra", "--model", "sonnet")).text).toBe("an agent is already on extra");
    // Without a lane it says nothing on the board.
    expect((await w.run("logic-dispatch", "claude", "later", join(w.dir, "extra"), "demo/later", "--model", "sonnet")).text).toContain("all 1 task lane is in use: asks and extra");
    expect(await w.board()).not.toContain("demo/later");
    for (let i = 0; i < 100 && !(await w.board()).includes("red or blue"); i++) await Bun.sleep(100);

    const towers = [w.env, two].map((env) => {
      const p = Bun.spawn(["bun", join(BIN, "../lib/tower/server.ts")], { cwd: w.repo, env, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
      p.stdin.flush();
      return p;
    });
    for (let i = 0; i < 100 && !["demo", "two"].every((name) => existsSync(join(w.dir, "state", name, "cursor"))); i++) await Bun.sleep(100);
    // As the agent, in a thread that nobody has.
    Bun.spawnSync(["chirp", "post", "demo/elsewhere", "question: which one?"], { env: { ...w.env, CHIRP_NAME: "demo-asks", CHIRP_TOWER: "one" } });
    await Bun.sleep(1500);
    const [one, other] = await Promise.all(towers.map((p) => (p.kill(), new Response(p.stdout).text())));
    expect(one).toContain("which one?");
    expect(other).not.toContain("which one?");

    // The answer is in the other ticket's thread.
    Bun.spawnSync(["chirp", "post", "demo/extra", "make it blue"], { env: { ...w.env, CHIRP_AS: "sam" } });
    await w.until("asks", "answered");
    expect(await w.board()).toContain("done: blue");
    await w.run("logic-dispatch", "agents", "leave", "asks");
    expect((await w.board()).match(/demo leaves this/g)).toHaveLength(2);
  });

  test.concurrent("Tower is told when it posts to an agent that has finished, and how to bring it back", async () => {
    const w = workspace();
    await w.send("good-1", "--model", "sonnet", "--effort", "medium");
    await w.until("good-1", "ready");
    await w.send("waits");
    const post = (name: string, topic: string) => Bun.spawnSync(["chirp", "post", topic, "one more thing"], { env: { ...w.env, CHIRP_NAME: name } }).stdout.toString().trim();
    const { path } = w.state("good-1");
    const back = (tree: string) => `The agent on good-1 has finished and won't see this. To bring it back with what it remembers and what was posted since: claude good-1 ${tree} demo/good-1 --model sonnet --effort medium`;
    expect(post("tower", "demo/good-1").split("\n")[1]).toBe(back(path));
    for (const [name, topic] of [["tower", "demo/waits"], ["tower", "demo"], ["tower", "demo/nobody"], ["demo-good-1", "demo/good-1"]]) {
      expect(post(name, topic)).toMatch(/^posted #\d+ in \S+$/);
    }
    sh(w.repo, "git", "worktree", "remove", path);
    expect(post("tower", "demo/good-1").split("\n")[1]).toBe(back("<a free worktree>"));
    await w.run("logic-dispatch", "agents", "stop", "waits");
    await w.until("waits", "stopped");
  });

  test.concurrent("a landing gives up its own thread, but not a ticket's", async () => {
    const w = workspace();
    await Promise.all(["good-1", "good-2"].map((id) => w.send(id)));
    for (const id of ["good-1", "good-2"]) await w.until(id, "ready");
    for (const [thread, id] of [["demo/good-1", "good-1"], ["demo/landing", "good-2"]]) {
      const sent = await w.run("logic-dispatch", "land", w.tree(`landing-${id}`), thread, id, "--early", "--", "--model", "sonnet");
      expect(sent.text).toContain(`landing ${id}`);
      await w.until(id, "landed");
      for (let i = 0; i < 100 && (await w.run("logic-dispatch", "agents")).text.includes("Landing lanes: 1"); i++) await Bun.sleep(100);
    }
    // It leaves a thread just after it is down as landed.
    const left = () => readFileSync(join(w.dir, "board"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((p) => p.meta?.claim === "leave");
    for (let i = 0; i < 100 && !left().length; i++) await Bun.sleep(100);
    expect(left().map((p) => p.topic)).toEqual(["demo/landing"]);
  });

  test.concurrent("a thread's page is left alone when the board doesn't answer", async () => {
    const w = workspace({ names: ["one"] });
    await w.send("good-1");
    await w.until("good-1", "ready");
    const { claimed, ...run } = w.state("good-1");
    writeFileSync(join(w.dir, "state/demo/runs/good-1.json"), JSON.stringify(run));
    const page = readFileSync(join(w.dir, "board.d/api/topics/demo/good-1"), "utf8");
    const p = Bun.spawn(["bun", join(BIN, "../lib/tower/server.ts")], { cwd: w.repo, env: { ...w.env, FAKE_BOARD_FAILS: "1" }, stdin: "pipe", stdout: "ignore", stderr: "pipe" });
    p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    p.stdin.flush();
    await Bun.sleep(1500);
    p.kill();
    expect(await new Response(p.stderr).text()).toContain("couldn't mark an old thread");
    expect(readFileSync(join(w.dir, "board.d/api/topics/demo/good-1"), "utf8")).toBe(page);
    expect(w.state("good-1").claimed).toBeUndefined();
  });

  test.concurrent("threads from before there were claims are marked on their pages, without a post", async () => {
    const w = workspace({ names: ["one"] });
    await w.send("good-1");
    await w.until("good-1", "ready");
    const board = join(w.dir, "board");
    writeFileSync(board, readFileSync(board, "utf8").split("\n").filter((l) => !l.includes('"claim"')).join("\n"));
    const { claimed, ...run } = w.state("good-1");
    expect(claimed).toBe(true);
    writeFileSync(join(w.dir, "state/demo/runs/good-1.json"), JSON.stringify(run));
    const before = readFileSync(board, "utf8");
    const p = Bun.spawn(["bun", join(BIN, "../lib/tower/server.ts")], { cwd: w.repo, env: w.env, stdin: "pipe", stdout: "ignore" });
    p.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    p.stdin.flush();
    for (let i = 0; i < 100 && !w.state("good-1").claimed; i++) await Bun.sleep(100);
    p.kill();
    const page = JSON.parse(readFileSync(join(w.dir, "board.d/api/topics/demo/good-1"), "utf8"));
    expect(page).toMatchObject({ meta: { description: "Ticket good-1", link: "https://example.com/good-1", tower: "one" } });
    expect(readFileSync(board, "utf8")).toBe(before);
    expect(w.state("good-1").status).toBe("ready");
    const second = join(w.dir, "two.json");
    writeFileSync(second, JSON.stringify({ ...JSON.parse(readFileSync(w.settings, "utf8")), name: "two", names: ["two"] }));
    const other = Bun.spawnSync(["logic-dispatch", "claude", "good-1", w.tree("other"), "demo/good-1", "--model", "sonnet"], { cwd: w.repo, env: { ...w.env, TOWER_SETTINGS: second } });
    expect(other.stderr.toString()).toContain("one has demo/good-1. Leave it");
  });

  test.concurrent("Tower and its agents don't start without a chirp login, and say how to get one", async () => {
    const w = workspace();
    rmSync(join(w.dir, ".config/chirp/config.json"));
    const help = "chirp join <your board's address> --as claude";
    expect((await w.send("good-1")).text).toContain(help);
    expect((await w.run("logic-tower")).text).toContain(help);
  });

  test.concurrent("on a board with Tower's add-on, an agent posts under its own name until it finishes", async () => {
    const posts: any[] = [];
    // What the agents were told, apart from the rest.
    const prompts: any[] = [];
    const passes = new Map<string, string>();
    const asked: any[] = [];
    const read: number[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const { pathname, searchParams: q } = new URL(req.url);
        const token = req.headers.get("authorization")?.slice(7) ?? "";
        const agent = token === "login" ? "tower" : passes.get(token);
        if (!agent || req.headers.get("x-gate") !== "open: sesame") return Response.json({ error: { message: "no" } }, { status: 401 });
        const body: any = req.method === "POST" ? await req.json() : undefined;
        if (pathname === "/api/tower/passes") {
          asked.push(body);
          passes.set("pass-1", body.name);
          return Response.json({ pass: "pass-1" });
        }
        if (pathname === "/api/tower/seen" && agent !== "tower") return Response.json({ seen: read.push(...body.seqs) });
        if (req.method === "DELETE") return Response.json({ ended: passes.delete("pass-1") });
        if (pathname !== (agent === "tower" ? "/api/messages" : "/api/tower/messages")) return Response.json({ error: { message: "The topic does not exist." } }, { status: 404 });
        if (req.method === "POST") {
          const post = { ...body, seq: posts.length + 1, agent, created_at: Date.now() };
          if (body.meta?.prompt) return Response.json({ ...post, seq: 1000 + prompts.push(post) });
          posts.push(post);
          return Response.json(post);
        }
        const topic = q.get("topic");
        return Response.json({ items: posts.filter((p) => p.seq > Number(q.get("since") ?? 0) && (!topic || p.topic === topic)), cursor: posts.length });
      },
    });
    const w = workspace({ logins: { tower: "tower", claude: "tower" } });
    const chirp = join(w.dir, ".config/chirp");
    writeFileSync(join(chirp, "gate"), "X-Gate: open: sesame\n");
    writeFileSync(join(chirp, "config.json"), JSON.stringify({ headers: "~/.config/chirp/gate" }));
    mkdirSync(join(chirp, "tower"));
    writeFileSync(join(chirp, "tower/login.json"), JSON.stringify({ board: `http://localhost:${server.port}`, access: "login", refresh: "r" }));

    expect((await w.send("good-1")).text).toContain("claude is on good-1");
    await w.until("good-1", "ready");
    expect(asked).toEqual([{ name: "demo-good-1", topic: "demo", reads: "demo" }]);
    expect(posts[0]).toMatchObject({ agent: "tower", topic: "demo/good-1", meta: { claim: "take" } });
    expect(posts.slice(1).map((p) => [p.agent, p.topic, p.body])).toEqual([["demo-good-1", "demo/good-1", "done: made it"]]);
    expect(prompts).toMatchObject([{ agent: "tower", topic: "demo/good-1", body: expect.stringContaining("claude --model sonnet\n\nDo ticket good-1.") }]);
    for (let i = 0; i < 100 && passes.size; i++) await Bun.sleep(100);
    expect(passes.size).toBe(0);
    expect(readFileSync(join(w.dir, "state/demo/runs/good-1.log"), "utf8")).not.toContain("pass-1");

    // It shows what it has read: a topic it opened, and an answer that was passed on to it once it took it in.
    const sam = (topic: string, body: string) => posts.push({ topic, body, seq: posts.length + 1, agent: "sam", created_at: Date.now() });
    sam("demo/notes", "look here first");
    sam("demo/other", "not for it");
    await w.send("asks");
    for (let i = 0; i < 100 && posts.length < 6; i++) await Bun.sleep(100);
    expect(read).toEqual([3]);
    sam("demo/asks", "make it red");
    await w.until("asks", "answered");
    expect(read).toEqual([3, 7]);
    server.stop(true);
  });

  test("the texts carry what was decided, and Tower's has no gh in it", () => {
    const { settings } = workspace();
    const s = load(settings);
    const run = { id: "12", path: "/w", branch: "wt/x", thread: "demo/12" } as Run;
    expect(taskText(s, run)).toContain("don't rebase it onto main");
    expect(taskText(s, run)).toContain("`echo ticket 12`");
    expect(landText(s, run)).toContain("Test the result once");
    expect(told(s, "tower")).toContain("until 3 are ready");
    for (const role of ["tower", "tickets"] as const) expect(told(s, role)).not.toMatch(/\{|gh (issue|project)|--/);
    expect(told(s, "tower")).not.toContain("`gh`");
    const cmd = command(s, ["--continue"]);
    expect(JSON.parse(cmd[cmd.indexOf("--agents") + 1]).tower.tools).toEqual(["mcp__tower__*"]);
    expect(cmd.at(-1)).toBe("--continue");
    expect(cmd[cmd.indexOf("--name") + 1]).toBe("Tower");
    expect(kept(s, settings, ["--continue"]).join(" ")).toContain(`--here ${settings} --continue ;`);
  });

  test.concurrent("a picture in a post goes to the board, and comes back as it was", async () => {
    const w = workspace();
    const picture = Buffer.from([0x89, 0x50, 0xff, 0x00, 0x0a, 0x0a]);
    writeFileSync(join(w.repo, "a lamp.png"), picture);
    const text = "done: lit\n\n![the lamp](a lamp.png) ![there](/p/x.png) ![web](https://example.com/y.png)";
    expect((await w.run("chirp", "post", "demo/12", text)).text).toBe("posted #1 in demo/12");
    writeFileSync(join(w.dir, "board.d/p/x.png"), "x");
    const shown = (await w.run("chirp", "show", "1", "--pictures")).text;
    expect(shown).toMatch(/!\[the lamp\]\(\/p\/demo\/12\/_pictures\/[0-9a-f]{8}-a-lamp\.png\) !\[there\]\(\/p\/x\.png\) !\[web\]\(https:/);
    const saved = shown.split("\n").slice(-2);
    expect(readFileSync(saved[0])).toEqual(picture);
    expect(readFileSync(saved[1], "utf8")).toBe("x");
    expect((await w.run("chirp", "post", "demo/12", "![gone](gone.png)")).text).toBe("chirp: there is no picture gone.png");
  });

  test("a session logic-tower didn't start gets no tools and takes no posts", () => {
    const { TOWER_SETTINGS, ...env } = workspace().env;
    const r = Bun.spawnSync(["bun", join(BIN, "../lib/tower/server.ts"), TOWER_SETTINGS], { env, stdin: "ignore", stderr: "pipe" });
    expect([r.exitCode, r.stderr.toString().trim()]).toEqual([1, "Start Tower with logic-tower."]);
  });
});
