import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  build,
  compile,
  diffCommittedTrees,
  emitAgent,
  kitsFor,
  resolveDefaultOs,
  ROLE_PROMPTS,
  ROLE_SKILL,
} from "./build";
import { HOSTS, HOST_NAMES, varsFor } from "./hosts";
import { KITS, type Kit } from "./kits";
import { detectOs, OS_NAMES, OS_TARGETS, type OsTarget } from "./os";
import { filterFrontmatter, render, tomlString, type RenderError } from "./render";
import { BASH } from "../../tests/bash";

const FIX = join(import.meta.dir, "fixtures");
const BUILD = join(import.meta.dir, "build.ts");
const tmps: string[] = [];
const tmp = async () => {
  const d = await mkdtemp(join(tmpdir(), "omnikit-build-test-"));
  tmps.push(d);
  return d;
};
afterAll(async () => {
  for (const d of tmps) await rm(d, { recursive: true, force: true });
});

const r = (text: string, host = "claude", os?: OsTarget) =>
  render(text, { host, os, vars: varsFor(host as never), file: "t.md", hosts: HOST_NAMES });
const ok = (text: string, host = "claude", os?: OsTarget) => {
  const res = r(text, host, os);
  if (!res.ok) throw new Error(JSON.stringify(res.errors));
  return res.text;
};
const errs = (text: string, host = "claude", os?: OsTarget) => {
  const res = r(text, host, os);
  if (res.ok) throw new Error("expected an error");
  return res.errors;
};

describe("vars", () => {
  test("tier, effort, tool, host and agents.dir resolve per host", () => {
    expect(ok("{{tier.deep}} {{tier.fast}}", "claude")).toBe("opus sonnet");
    expect(ok("{{tier.deep}} {{effort.deep}} {{effort.fast}}", "codex")).toBe(
      "gpt-6.3-astra xhigh high"
    );
    expect(ok("{{tier.deep}} {{effort.deep}} {{effort.fast}}", "claude")).toBe("opus high high");
    expect(ok("{{tier.deep}} {{cli.deep}} {{cli.fast}}", "agy")).toBe(
      "inherit gemini-4-neon-xhigh gemini-4-neon-medium"
    );
    expect(ok("{{tool.agent}} {{tool.agentType}}", "claude")).toBe("Agent subagent_type");
    expect(ok("{{tool.agent}}", "codex")).toBe("spawn_agent");
    expect(ok("{{tool.agent}} {{tool.message}} {{tool.selfType}} {{runner.model}}", "agy")).toBe(
      "invoke_subagent send_message self flash_lite"
    );
    expect(
      ok(
        "{{tier.deep}} {{tier.fast}} {{effort.deep}} {{effort.fast}} {{tool.agent}} {{alt.lighter}}",
        "copilot"
      )
    ).toBe("gpt-5.3-codex claude-sonnet-5.5 xhigh high task claude-haiku-5.5");
    expect(ok("{{review.model}} {{review.effort}}", "codex")).toBe("gpt-6.3-astra xhigh");
    expect(ok("{{review.model}}", "agy")).toBe("gemini-4-neon-xhigh");
    expect(ok("{{review.model}} {{review.effort}}", "copilot")).toBe("gpt-5.3-codex xhigh");
    expect(ok("{{host.name}} {{agents.dir}}", "agy")).toBe("agy ../../agents");
    expect(ok("{{ tier.deep }}", "claude")).toBe("opus");
  });

  test("cross-host vars resolve the same on every host", () => {
    for (const h of HOST_NAMES) {
      expect(
        ok(
          "{{claude.tier.deep}}|{{codex.tier.fast}}|{{codex.effort.deep}}|{{agy.cli.deep}}|{{copilot.cli.fast}}|{{copilot.alt.lighter}}",
          h
        )
      ).toBe("opus|gpt-6.2-sol|xhigh|gemini-4-neon-xhigh|claude-sonnet-5.5|claude-haiku-5.5");
    }
  });
});

describe("@if blocks", () => {
  const src = [
    "top",
    "<!-- @if claude -->",
    "claude only",
    "<!-- @endif -->",
    "<!-- @if codex, agy -->",
    "codex or agy",
    "<!-- @endif -->",
    "bottom",
    "",
  ].join("\n");

  test("single host block", () => {
    expect(ok(src, "claude")).toBe("top\nclaude only\nbottom\n");
  });

  test("multi host block", () => {
    expect(ok(src, "codex")).toBe("top\ncodex or agy\nbottom\n");
    expect(ok(src, "agy")).toBe("top\ncodex or agy\nbottom\n");
  });

  test("vars inside a dropped block are not checked", () => {
    expect(ok("<!-- @if codex -->\n{{effort.deep}}\n<!-- @endif -->\nx\n", "claude")).toBe("x\n");
  });

  test("a file without directives renders byte-identical", async () => {
    const plain = "---\nname: x\n---\r\n\n# Title\r\n\ttabbed  \n\nno trailing newline";
    for (const h of HOST_NAMES) expect(ok(plain, h)).toBe(plain);
    const real = await readFile(join(FIX, "src/skills/demo/references/plain.md"), "utf8");
    for (const h of HOST_NAMES) expect(ok(real, h)).toBe(real);
  });
});

describe("errors name file and line", () => {
  const one = (e: RenderError[]) => {
    expect(e.length).toBeGreaterThan(0);
    return e[0];
  };

  test("unknown var", () => {
    const e = one(errs("a\nb {{nope}}\n"));
    expect(e).toMatchObject({ file: "t.md", line: 2 });
    expect(e.message).toContain("unknown var {{nope}}");
  });

  test("unknown var only defined for another host", () => {
    expect(one(errs("{{review.effort}}", "claude")).message).toContain("unknown var");
  });

  test("unknown host in @if", () => {
    const e = one(errs("x\n<!-- @if claude,gemini -->\ny\n<!-- @endif -->\n"));
    expect(e).toMatchObject({ line: 2 });
    expect(e.message).toContain('unknown host "gemini"');
  });

  test("@endif without @if", () => {
    const e = one(errs("x\n\n<!-- @endif -->\n"));
    expect(e).toMatchObject({ line: 3 });
    expect(e.message).toContain("@endif without @if");
  });

  test("unclosed @if", () => {
    const e = one(errs("x\n<!-- @if codex -->\ny\n"));
    expect(e).toMatchObject({ line: 2 });
    expect(e.message).toContain("unclosed @if");
  });

  test("nested @if", () => {
    const e = one(
      errs("<!-- @if claude -->\n<!-- @if codex -->\n<!-- @endif -->\n<!-- @endif -->\n")
    );
    expect(e).toMatchObject({ line: 2 });
    expect(e.message).toContain("nested @if");
  });

  test("unknown directive", () => {
    expect(one(errs("<!-- @else -->\n")).message).toContain("unknown directive @else");
  });

  test("the CLI exits non-zero naming the fixture file and line", async () => {
    const out = await tmp();
    const p = Bun.spawnSync(["bun", BUILD, "--src", join(FIX, "bad-var"), "--out", out]);
    expect(p.exitCode).not.toBe(0);
    const stderr = p.stderr.toString();
    expect(stderr).toContain(join(FIX, "bad-var/skills/bad/SKILL.md") + ":9:");
    expect(stderr).toContain("unknown var {{nope}}");
    expect(await stat(join(out, "plugins")).catch(() => null)).toBeNull();
  });
});

describe("OS axis", () => {
  const block = (cond: string, body = "body") =>
    `top\n<!-- @if ${cond} -->\n${body}\n<!-- @endif -->\nbottom\n`;

  test("each single OS keeps its own block only", () => {
    for (const os of OS_NAMES) {
      const src = OS_NAMES.map((o) => `<!-- @if ${o} -->\n${o}\n<!-- @endif -->\n`).join("");
      expect(ok(src, "claude", os)).toBe(`${os}\n`);
    }
  });

  test("@if linux,wsl", () => {
    const src = block("linux,wsl");
    expect(ok(src, "claude", "linux")).toBe("top\nbody\nbottom\n");
    expect(ok(src, "claude", "wsl")).toBe("top\nbody\nbottom\n");
    expect(ok(src, "claude", "macos")).toBe("top\nbottom\n");
    expect(ok(src, "claude", "windows")).toBe("top\nbottom\n");
    expect(ok(block("linux , wsl"), "claude", "wsl")).toBe("top\nbody\nbottom\n");
  });

  test("combined host and OS block, in either order", () => {
    for (const cond of ["codex windows", "windows codex"]) {
      const src = block(cond);
      expect(ok(src, "codex", "windows")).toBe("top\nbody\nbottom\n");
      expect(ok(src, "codex", "linux")).toBe("top\nbottom\n");
      expect(ok(src, "agy", "windows")).toBe("top\nbottom\n");
    }
    expect(ok(block("codex,agy windows"), "agy", "windows")).toBe("top\nbody\nbottom\n");
  });

  test("any-OS keeps OS blocks under a label line", () => {
    expect(ok(block("windows"), "claude", "any")).toBe(
      "top\nOn Windows (Git Bash):\nbody\nbottom\n"
    );
    expect(ok(block("linux,wsl"), "claude", "any")).toBe("top\nOn Linux and WSL:\nbody\nbottom\n");
    expect(ok(block("linux,wsl,macos"))).toBe("top\nOn Linux, WSL and macOS:\nbody\nbottom\n");
    expect(ok(block("  claude"), "claude", "any")).toBe("top\nbody\nbottom\n");
    expect(ok(block("codex windows"), "claude", "any")).toBe("top\nbottom\n");
    expect(ok("  <!-- @if macos -->\r\n  x\r\n  <!-- @endif -->\r\n", "claude", "any")).toBe(
      "  On macOS:\r\n  x\r\n"
    );
  });

  test("{{os.shell}} resolves per OS", () => {
    expect(ok("{{os.shell}}", "claude", "linux")).toBe("bash");
    expect(ok("{{os.shell}}", "claude", "macos")).toBe("zsh");
    expect(ok("{{os.shell}} {{os.name}}", "codex", "windows")).toBe("Git Bash Windows");
    expect(ok(block("windows", "{{os.shell}}"), "claude", "any")).toBe(
      "top\nOn Windows (Git Bash):\nGit Bash\nbottom\n"
    );
    expect(ok(block("macos", "{{os.shell}}"), "claude", "linux")).toBe("top\nbottom\n");
  });

  test("{{os.shell}} outside an OS block fails under any", () => {
    const e = errs("x\n{{os.shell}}\n", "claude", "any");
    expect(e[0]).toMatchObject({ file: "t.md", line: 2 });
    expect(e[0].message).toContain("outside an OS block");
    expect(errs(block("claude", "{{os.shell}}"), "claude", "any")[0].message).toContain(
      "outside an OS block"
    );
  });

  test("{{os.shell}} in a two-OS block fails under any", () => {
    const e = errs(block("linux,wsl", "{{os.shell}}"), "claude", "any");
    expect(e[0]).toMatchObject({ line: 3 });
    expect(e[0].message).toContain("more than one OS");
  });

  test("unknown {{os.*}} key fails", () => {
    expect(errs("{{os.nope}}", "claude", "linux")[0].message).toContain("unknown var {{os.nope}}");
  });

  test("sources without OS blocks render the same for every OS", async () => {
    const real = await readFile(join(FIX, "src/skills/demo/references/plain.md"), "utf8");
    for (const os of OS_TARGETS) expect(ok(real, "codex", os)).toBe(real);
  });
});

describe("OS directive errors name file and line", () => {
  const cases: [string, string][] = [
    ["beos", 'unknown host or OS "beos"'],
    ["linux,beos", 'unknown OS "beos"'],
    ["codex,windows", "mixes hosts and OSes"],
    ["codex agy", "two host lists"],
    ["linux windows", "two OS lists"],
    ["codex windows linux", "at most two lists"],
  ];
  for (const [cond, msg] of cases) {
    test(`@if ${cond}`, () => {
      for (const os of OS_TARGETS) {
        const e = errs(`x\n<!-- @if ${cond} -->\ny\n<!-- @endif -->\n`, "codex", os);
        expect(e[0]).toMatchObject({ file: "t.md", line: 2 });
        expect(e[0].message).toContain(msg);
      }
    });
  }
});

describe("--os", () => {
  const fixtureOs = "skills/demo/references/os.md";
  const body = "Run the helper from";

  test("dist trees follow --os, the Claude tree stays any-OS, and .os records it", async () => {
    for (const os of ["linux", "windows", "any"] as OsTarget[]) {
      const out = await tmp();
      expect(await build(join(FIX, "src"), out, os)).toEqual([]);
      const claude = await readFile(join(out, "plugins/logic-fm", fixtureOs), "utf8");
      expect(claude).toContain("On Windows (Git Bash):\n\nRun the helper from Git Bash");
      for (const h of ["codex", "agy", "copilot"]) {
        const dist = await readFile(join(out, "dist", h, fixtureOs), "utf8");
        expect(await readFile(join(out, "dist", h, ".os"), "utf8")).toBe(`${os}\n`);
        if (os === "linux") expect(dist).not.toContain(body);
        if (os === "windows") {
          expect(dist).toContain(`${body} Git Bash`);
          expect(dist).not.toContain("On Windows");
        }
        if (os === "any") expect(dist).toBe(claude);
      }
      expect(await stat(join(out, "plugins/logic-fm/.os")).catch(() => null)).toBeNull();
    }
  });

  test("an unknown --os exits non-zero naming the allowed values", async () => {
    const p = Bun.spawnSync([
      "bun",
      BUILD,
      "--src",
      join(FIX, "src"),
      "--out",
      await tmp(),
      "--os",
      "beos",
    ]);
    expect(p.exitCode).not.toBe(0);
    expect(p.stderr.toString()).toContain("linux, wsl, macos, windows, any");
  });

  test("detection mirrors install.sh detect_os", () => {
    const wslProc = "Linux version 6.6.0-microsoft-standard-WSL2 (gcc)";
    const table: [string, string | null, string][] = [
      ["darwin", null, "macos"],
      ["Darwin", null, "macos"],
      ["win32", null, "windows"],
      ["MINGW64_NT-10.0", null, "windows"],
      ["MSYS_NT-10.0", null, "windows"],
      ["CYGWIN_NT-10.0", null, "windows"],
      ["linux", wslProc, "wsl"],
      ["linux", "Linux version 6.6.0-MICROSOFT-standard", "wsl"],
      ["linux", "Linux version 6.8.0-45-generic (buildd@ubuntu)", "linux"],
      ["linux", null, "linux"],
      ["freebsd", null, "linux"],
    ];
    for (const [platform, proc, want] of table) expect(detectOs(platform, proc)).toBe(want);
  });

  const recordOs = async (out: string, os: string | null) => {
    for (const h of ["codex", "agy", "copilot"]) {
      await mkdir(join(out, "dist", h), { recursive: true });
      if (os !== null) await writeFile(join(out, "dist", h, ".os"), `${os}\n`);
    }
  };
  const detectWsl = () => "wsl" as const;

  test("the default reuses a concrete OS recorded in dist/*/.os", async () => {
    const out = await tmp();
    await recordOs(out, "windows");
    expect(await resolveDefaultOs(out, undefined, detectWsl)).toEqual({
      os: "windows",
      source: "recorded in dist/*/.os",
    });
  });

  test("a recorded any, a missing .os, or a disagreement falls through to detection", async () => {
    for (const os of ["any", null]) {
      const out = await tmp();
      await recordOs(out, os);
      expect(await resolveDefaultOs(out, undefined, detectWsl)).toEqual({
        os: "wsl",
        source: "detected",
      });
    }
    const out = await tmp();
    await recordOs(out, "macos");
    await writeFile(join(out, "dist/agy/.os"), "linux\n");
    expect((await resolveDefaultOs(out, undefined, detectWsl)).source).toBe("detected");
    expect((await resolveDefaultOs(await tmp(), undefined, detectWsl)).os).toBe("wsl");
  });

  test("OMNIKIT_OS wins over .os, and a bad value is refused", async () => {
    const out = await tmp();
    await recordOs(out, "windows");
    expect(await resolveDefaultOs(out, "macos", detectWsl)).toEqual({
      os: "macos",
      source: "OMNIKIT_OS",
    });
    for (const bad of ["any", "beos"]) {
      await expect(resolveDefaultOs(out, bad, detectWsl)).rejects.toThrow(
        "linux, wsl, macos, windows"
      );
    }
  });

  const cli = (out: string, args: string[], env: Record<string, string | undefined> = {}) => {
    const e = { ...process.env, ...env };
    for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
    return Bun.spawnSync(["bun", BUILD, "--src", join(FIX, "src"), "--out", out, ...args], {
      env: e as Record<string, string>,
    });
  };
  const distOs = (out: string, h: string) => readFile(join(out, "dist", h, ".os"), "utf8");
  const claudeAnyOs = async (out: string) => {
    const claude = await readFile(join(out, "plugins/logic-fm", fixtureOs), "utf8");
    expect(claude).toContain("On Windows (Git Bash):");
    const portable = await readFile(join(out, fixtureOs), "utf8");
    expect(portable).toContain("On Windows (Git Bash):");
    expect(await stat(join(out, "plugins/logic-fm/.os")).catch(() => null)).toBeNull();
    expect(await stat(join(out, "skills/.os")).catch(() => null)).toBeNull();
  };

  test("CLI: recorded .os, OMNIKIT_OS and explicit --os in order; committed trees any-OS", async () => {
    const out = await tmp();
    await recordOs(out, "windows");
    let p = cli(out, [], { OMNIKIT_OS: undefined });
    expect(p.exitCode).toBe(0);
    expect(p.stderr.toString()).toContain("dist OS: windows (recorded in dist/*/.os)");
    for (const h of ["codex", "agy", "copilot"]) expect(await distOs(out, h)).toBe("windows\n");
    await claudeAnyOs(out);

    p = cli(out, [], { OMNIKIT_OS: "macos" });
    expect(p.exitCode).toBe(0);
    expect(p.stderr.toString()).toContain("dist OS: macos (OMNIKIT_OS)");
    expect(await distOs(out, "agy")).toBe("macos\n");
    expect(await distOs(out, "copilot")).toBe("macos\n");
    await claudeAnyOs(out);

    p = cli(out, ["--os", "linux"], { OMNIKIT_OS: "macos" });
    expect(p.exitCode).toBe(0);
    expect(p.stderr.toString()).toContain("dist OS: linux (--os)");
    expect(await distOs(out, "codex")).toBe("linux\n");
    await claudeAnyOs(out);

    p = cli(out, ["--os", "any"], { OMNIKIT_OS: undefined });
    expect(p.exitCode).toBe(0);
    expect(await distOs(out, "agy")).toBe("any\n");
    await claudeAnyOs(out);
  });

  test("CLI: with no .os and no OMNIKIT_OS, the detected OS is written", async () => {
    const out = await tmp();
    const p = cli(out, [], { OMNIKIT_OS: undefined });
    expect(p.exitCode).toBe(0);
    const proc = await readFile("/proc/version", "utf8").catch(() => null);
    const want = detectOs(process.platform, proc);
    expect(p.stderr.toString()).toContain(`dist OS: ${want} (detected)`);
    expect(await distOs(out, "codex")).toBe(`${want}\n`);
    await claudeAnyOs(out);
  });

  test("CLI: a bad OMNIKIT_OS exits 2 naming the allowed values", async () => {
    const p = cli(await tmp(), [], { OMNIKIT_OS: "beos" });
    expect(p.exitCode).toBe(2);
    expect(p.stderr.toString()).toContain("OMNIKIT_OS must be linux, wsl, macos, windows");
  });

  test("--check compares only the committed tree, whatever --os is", async () => {
    const out = await tmp();
    expect(await build(join(FIX, "src"), out, "linux")).toEqual([]);
    const p = Bun.spawnSync([
      "bun",
      BUILD,
      "--src",
      join(FIX, "src"),
      "--out",
      out,
      "--os",
      "windows",
      "--check",
    ]);
    expect(p.exitCode).toBe(0);
  });
});

describe("frontmatter filtering", () => {
  const md =
    "---\nname: x\ndescription: >-\n  two\n  lines\nlicense: MIT\nmetadata:\n  a: 1\n---\n\nbody\n";

  test("null keeps every key byte-identical", () => {
    expect(filterFrontmatter(md, null)).toBe(md);
  });

  test("a key list drops other keys with their continuation lines", () => {
    expect(filterFrontmatter(md, ["name", "description"])).toBe(
      "---\nname: x\ndescription: >-\n  two\n  lines\n---\n\nbody\n"
    );
  });

  test("the build applies a host's key list to SKILL.md only", async () => {
    const saved = HOSTS.agy.skillFrontmatterKeys;
    HOSTS.agy.skillFrontmatterKeys = ["name", "description"];
    try {
      const { out, errors } = await compile(join(FIX, "src"));
      expect(errors).toEqual([]);
      const agy = out.get("dist/agy/skills/demo/SKILL.md")!.data as string;
      const claude = out.get("plugins/logic-fm/skills/demo/SKILL.md")!.data as string;
      expect(agy).not.toContain("license:");
      expect(agy).not.toContain("author:");
      expect(claude).toContain("license: MIT");
      expect(claude).toContain("author: fixture");
    } finally {
      HOSTS.agy.skillFrontmatterKeys = saved;
    }
  });
});

describe("TOML", () => {
  test("a body with quotes, backslashes and control chars round-trips", () => {
    const body = 'Say "hi" \\ and C:\\tmp\\x\n"""triple"""\ttab\r\nbell\u0007 end\n';
    const doc = `a = ${tomlString(body, true)}\nb = ${tomlString(body)}\n`;
    const parsed = Bun.TOML.parse(doc) as { a: string; b: string };
    expect(parsed.a).toBe(body);
    expect(parsed.b).toBe(body);
  });

  test("emitted Codex agent parses with every field", () => {
    const errors: RenderError[] = [];
    const src = '---\nname: q\ndescription: Says "hi" \\ there\ntier: deep\n---\n\nBody "x" \\ y\n';
    const out = emitAgent("q", src, "q.md", HOSTS.codex, errors);
    expect(errors).toEqual([]);
    const toml = Bun.TOML.parse(out.get("dist/codex/agents/q.toml")!.data as string);
    expect(toml).toEqual({
      name: "q",
      description: 'Says "hi" \\ there',
      model: "gpt-6.3-astra",
      model_reasoning_effort: "xhigh",
      developer_instructions: 'Body "x" \\ y\n',
    });
    expect(out.get("dist/codex/agents/q.md")!.data).toBe('Body "x" \\ y\n');
  });
});

describe("agents", () => {
  test("per host output, overrides and host filter", async () => {
    const { out, errors } = await compile(join(FIX, "src"));
    expect(errors).toEqual([]);
    const get = (p: string) => out.get(p)?.data as string | undefined;

    const claudePlanner = get("plugins/logic-fm/agents/planner.md")!;
    expect(claudePlanner).toContain("model: opus\n");
    expect(claudePlanner).not.toContain("tier:");
    const helper = get("plugins/logic-fm/agents/helper.md")!;
    expect(helper).toContain("model: haiku\n");
    expect(helper).toContain("effort: low\n");
    expect(helper).toContain("tools: Read\n");
    expect(helper).not.toMatch(/models:|hosts:/);

    expect(get("dist/codex/agents/helper.toml")).toBeUndefined();
    expect(get("dist/agy/agents/helper.md")).toBeUndefined();
    expect(get("dist/copilot/agents/helper.agent.md")).toBeUndefined();

    const agyBuilder = get("dist/agy/agents/builder.md")!;
    expect(agyBuilder).toContain("model: inherit\n");
    expect(agyBuilder).not.toContain("effort:");
    expect(agyBuilder).not.toContain("capabilities:");
    expect(agyBuilder).toContain("tools:\n  - view_file\n");
    expect(agyBuilder).toContain("  - run_command\n");
    expect(agyBuilder).toContain("  - send_message\n");
    expect(agyBuilder).not.toContain("write_to_file");
    expect(agyBuilder).not.toContain("search_web");
    const agyPlanner = get("dist/agy/agents/planner.md")!;
    expect(agyPlanner).toContain("model: inherit\n");
    expect(agyPlanner).toContain("  - write_to_file\n");
    expect(agyPlanner).toContain("  - search_web\n");
    expect(agyPlanner).not.toContain("`Agent`");
    expect(get("dist/codex/agents/builder.toml")).toContain('model = "gpt-6.2-sol"');

    const copilotBuilder = get("dist/copilot/agents/builder.agent.md")!;
    expect(copilotBuilder).toContain("model: claude-sonnet-5.5\n");
    expect(copilotBuilder).toContain("reasoning-effort: medium\n");
    expect(copilotBuilder).not.toContain("\neffort:");
    expect(copilotBuilder).not.toContain("capabilities:");
    expect(copilotBuilder).toContain("tools:\n  - read\n  - search\n  - shell\n  - agent\n");
    const copilotPlanner = get("dist/copilot/agents/planner.agent.md")!;
    expect(copilotPlanner).toContain("model: gpt-5.3-codex\n");
    expect(copilotPlanner).toContain("reasoning-effort: xhigh\n");
    expect(copilotPlanner).toContain("  - edit\n");
    expect(copilotPlanner).toContain("  - web\n");
    expect(copilotPlanner).toContain("  - agent\n");
  });

  test("Copilot agent files preserve skills, use reasoning-effort, and include base tool agent", () => {
    const errors: RenderError[] = [];
    const src =
      "---\nname: x\ndescription: d\ntier: fast\ncapabilities: [read, shell]\nmodels: { copilot: claude-haiku-5.5 }\neffort: medium\ntools: Bash, Read\nskills:\n  - logic-browser\n---\n\nb\n";
    const md = emitAgent("x", src, "x.md", HOSTS.copilot, errors).get(
      "dist/copilot/agents/x.agent.md"
    )!.data as string;
    expect(errors).toEqual([]);
    expect(md).toContain("model: claude-haiku-5.5\n");
    expect(md).toContain("reasoning-effort: medium\n");
    expect(md).not.toContain("\neffort:");
    expect(md).not.toContain("tools: Bash, Read");
    expect(md).toContain("skills:\n  - logic-browser\n");
    expect(md).toContain("tools:\n  - read\n  - search\n  - shell\n  - agent\n");
  });

  test("Claude agent files carry the tier effort after model:", async () => {
    const { out, errors } = await compile(join(FIX, "src"));
    expect(errors).toEqual([]);
    const get = (p: string) => out.get(p)!.data as string;
    expect(get("plugins/logic-fm/agents/planner.md")).toContain("model: opus\neffort: high\n");
    const builder = get("plugins/logic-fm/agents/builder.md");
    expect(builder).toContain("model: sonnet\n");
    expect(builder.match(/^effort: /gm)).toHaveLength(1);
    expect(builder).toContain("effort: medium\n");
  });

  test("a source effort: overrides the Claude tier effort", () => {
    const errors: RenderError[] = [];
    const src = "---\nname: x\ndescription: d\ntier: deep\neffort: high\n---\n\nb\n";
    const md = emitAgent("x", src, "x.md", HOSTS.claude, errors).get(
      "plugins/logic-fm/agents/x.md"
    )!.data as string;
    expect(errors).toEqual([]);
    expect(md.match(/^effort: .*$/gm)).toEqual(["effort: high"]);
  });

  test("Codex agent files carry the reasoning effort per tier", () => {
    for (const [tier, model, effort] of [
      ["deep", HOSTS.codex.tier.deep, HOSTS.codex.effort!.deep],
      ["fast", HOSTS.codex.tier.fast, HOSTS.codex.effort!.fast],
    ]) {
      const errors: RenderError[] = [];
      const src = `---\nname: x\ndescription: d\ntier: ${tier}\n---\n\nb\n`;
      const toml = Bun.TOML.parse(
        emitAgent("x", src, "x.md", HOSTS.codex, errors).get("dist/codex/agents/x.toml")!
          .data as string
      ) as { model: string; model_reasoning_effort: string };
      expect(errors).toEqual([]);
      expect(toml).toMatchObject({ model, model_reasoning_effort: effort });
    }
  });

  test("bad capabilities: in a source is rejected", () => {
    for (const bad of ["capabilities: []", "capabilities: [read, fly]"]) {
      const errors: RenderError[] = [];
      emitAgent(
        "x",
        `---\nname: x\ndescription: d\ntier: fast\n${bad}\n---\n\nb\n`,
        "x.md",
        HOSTS.agy,
        errors
      );
      expect(errors[0]).toMatchObject({ file: "x.md", line: 5 });
    }
  });

  test("model: in a source is rejected", () => {
    const errors: RenderError[] = [];
    emitAgent(
      "x",
      "---\nname: x\ndescription: d\nmodel: opus\n---\n\nb\n",
      "x.md",
      HOSTS.claude,
      errors
    );
    expect(errors[0]).toMatchObject({ file: "x.md", line: 4 });
  });
});

describe("build and check", () => {
  test("fixture build writes all three trees, keeps exec bits and is check-clean", async () => {
    const out = await tmp();
    expect(await build(join(FIX, "src"), out)).toEqual([]);
    for (const p of [
      "plugins/logic-fm/agents/planner.md",
      "dist/codex/agents/planner.toml",
      "dist/agy/agents/planner.md",
      "dist/copilot/agents/planner.agent.md",
    ]) {
      expect((await stat(join(out, p))).isFile()).toBe(true);
    }
    const script = "dist/codex/skills/demo/scripts/run.sh";
    if (process.platform === "win32") {
      // NTFS has no POSIX execute bits. Invoke the generated script as Git Bash users do.
      const run = Bun.spawnSync([BASH, "-c", `./${script}`], { cwd: out });
      expect(run.exitCode).toBe(0);
      expect(run.stdout.toString()).toBe("demo\n");
    } else {
      expect((await stat(join(out, script))).mode & 0o111).not.toBe(0);
    }
    const srcSh = await readFile(join(FIX, "src/skills/demo/scripts/run.sh"));
    expect((await readFile(join(out, "dist/agy/skills/demo/scripts/run.sh"))).equals(srcSh)).toBe(
      true
    );

    const check = (o: string) =>
      Bun.spawnSync(["bun", BUILD, "--src", join(FIX, "src"), "--out", o, "--check"]);
    expect(check(out).exitCode).toBe(0);

    await writeFile(join(out, "plugins/logic-fm/agents/planner.md"), "stale\n");
    await writeFile(join(out, "plugins/logic-fm/skills/demo/extra.md"), "extra\n");
    await rm(join(out, "plugins/logic-fm/skills/demo/references/plain.md"));
    const p = check(out);
    expect(p.exitCode).toBe(1);
    const listed = p.stdout.toString();
    expect(listed).toContain("plugins/logic-fm/agents/planner.md");
    expect(listed).toContain("plugins/logic-fm/skills/demo/extra.md");
    expect(listed).toContain("plugins/logic-fm/skills/demo/references/plain.md");
    expect(await diffCommittedTrees(out, out)).toEqual([]);
  });

  test("a rebuild wipes only the generated dirs", async () => {
    const out = await tmp();
    await Bun.write(join(out, "plugins/logic-fm/README.md"), "keep\n");
    await Bun.write(join(out, "plugins/logic-fm/skills/gone/SKILL.md"), "old\n");
    await Bun.write(join(out, "dist/other/keep.txt"), "keep\n");
    expect(await build(join(FIX, "src"), out)).toEqual([]);
    expect(await readFile(join(out, "plugins/logic-fm/README.md"), "utf8")).toBe("keep\n");
    expect(await readFile(join(out, "dist/other/keep.txt"), "utf8")).toBe("keep\n");
    expect(await stat(join(out, "plugins/logic-fm/skills/gone")).catch(() => null)).toBeNull();
  });
});

describe("portable root skills/", () => {
  const get = async () => {
    const { out, errors } = await compile(join(FIX, "src"), "linux");
    expect(errors).toEqual([]);
    return (p: string) => {
      const f = out.get(p);
      return f === undefined ? undefined : typeof f.data === "string" ? f.data : f.data;
    };
  };

  test("dispatcher shape", async () => {
    const g = await get();
    const text = g("skills/demo/SKILL.md") as string;
    const [, fm, body] = text.split(/^---\n/m);
    expect(fm.match(/^[a-z-]+(?=:)/gm)).toEqual(["name", "description"]);
    expect(body.trimEnd().split("\n").length).toBeLessThanOrEqual(15);
    for (const h of HOST_NAMES) expect(body).toContain(`\`platforms/${h}.md\``);
    expect(body).toContain("Any other agent: `platforms/codex.md`");
    expect(body).toContain("ignore the other platform files");
    expect(body).toContain("When `platforms/<host>/<path>` exists");
    const claude = g("plugins/logic-fm/skills/demo/SKILL.md") as string;
    expect(g("skills/demo/platforms/claude.md")).toBe(
      claude.split(/^---\n/m)[2].replace(/^\n+/, "")
    );
    expect(g("skills/demo/platforms/codex.md")).toContain("Dispatch with `spawn_agent`.");
    expect(g("skills/demo/platforms/agy.md")).toContain("Dispatch with `invoke_subagent`.");
    expect(g("skills/demo/platforms/copilot.md")).toContain("Dispatch with `task`.");
  });

  test("a reference with a host block lands under platforms/<host>/", async () => {
    const g = await get();
    expect(g("skills/demo/references/hosts.md")).toBeUndefined();
    expect(g("skills/demo/platforms/claude/references/hosts.md")).toContain("`Agent`");
    expect(g("skills/demo/platforms/codex/references/hosts.md")).toContain("`spawn_agent`");
    expect(g("skills/demo/platforms/agy/references/hosts.md")).toContain("`invoke_subagent`");
    expect(g("skills/demo/platforms/copilot/references/hosts.md")).toContain("`task`");
  });

  test("a reference without one lands once, rendered any-OS", async () => {
    const g = await get();
    expect(g("skills/demo/references/plain.md")).toBeDefined();
    expect(g("skills/demo/references/models.md")).toContain("gpt-6.2-sol");
    expect(g("skills/demo/references/os.md")).toContain("On Windows (Git Bash):");
    for (const h of HOST_NAMES) {
      expect(g(`skills/demo/platforms/${h}/references/plain.md`)).toBeUndefined();
      expect(g(`skills/demo/platforms/${h}/references/os.md`)).toBeUndefined();
    }
    expect(g("skills/demo/scripts/run.sh")).toBeDefined();
  });

  test("an exec-bit mismatch fails --check", async () => {
    const out = await tmp();
    expect(await build(join(FIX, "src"), out)).toEqual([]);
    const check = () =>
      Bun.spawnSync(["bun", BUILD, "--src", join(FIX, "src"), "--out", out, "--check"]);
    const git = (...args: string[]) =>
      expect(Bun.spawnSync(["git", "-C", out, ...args]).exitCode).toBe(0);
    if (process.platform === "win32") git("init", "-q");
    const setExecutable = async (path: string, executable: boolean) => {
      // On Windows the committed executable mode lives in Git's index.
      if (process.platform === "win32")
        git("add", executable ? "--chmod=+x" : "--chmod=-x", "--", path);
      else await chmod(join(out, path), executable ? 0o755 : 0o644);
    };
    expect(check().exitCode).toBe(0);
    for (const p of ["skills/demo/scripts/run.sh", "plugins/logic-fm/skills/demo/scripts/run.sh"]) {
      await setExecutable(p, false);
      const res = check();
      expect(res.exitCode).toBe(1);
      expect(res.stdout.toString()).toContain(`${p} (executable bit missing`);
      await setExecutable(p, true);
    }
    expect(check().exitCode).toBe(0);
  });
});

const SRC = join(import.meta.dir, "..", "..", "src");

describe("repository build", () => {
  let result: Awaited<ReturnType<typeof compile>>;
  // These assertions all inspect the same full build, which includes formatting every host's files.
  beforeAll(async () => {
    result = await compile(SRC);
  }, 60_000);
  const text = (d: string | Uint8Array | undefined) =>
    d === undefined ? undefined : typeof d === "string" ? d : new TextDecoder().decode(d);
  const bodyOf = (agentMd: string) => agentMd.replace(/^---\n[\s\S]*?\n---\n+/, "");

  test("the coordinator skill carries roles/<role>.md with each agent's rendered body", () => {
    const { out, errors } = result;
    expect(errors).toEqual([]);
    for (const role of ROLE_PROMPTS) {
      for (const h of HOST_NAMES) {
        const root = HOSTS[h].root;
        const ext = HOSTS[h].agentFormat === "copilot-md" ? ".agent.md" : ".md";
        const got = text(out.get(`${root}/skills/${ROLE_SKILL}/roles/${role}.md`)?.data);
        const agent = text(out.get(`${root}/agents/${role}${ext}`)?.data);
        expect(got).toBeDefined();
        expect(got!.startsWith("---")).toBe(false);
        // Claude, agy and copilot agent files carry frontmatter; Codex's .md is the bare body copy.
        expect(got).toBe(bodyOf(agent!));
      }
      const once = out.get(`skills/${ROLE_SKILL}/roles/${role}.md`);
      const perHost = HOST_NAMES.every((h) =>
        out.has(`skills/${ROLE_SKILL}/platforms/${h}/roles/${role}.md`)
      );
      expect(Boolean(once) !== perHost).toBe(true);
      if (once) {
        expect(text(once.data)).toBe(
          text(out.get(`${HOSTS.claude.root}/skills/${ROLE_SKILL}/roles/${role}.md`)!.data)
        );
      }
    }
    expect(ROLE_PROMPTS).toEqual(["planner", "implementer", "reviewer"]);
  });

  test("generated defaults.json mirrors hosts.ts", () => {
    const { out, errors } = result;
    expect(errors).toEqual([]);
    const raw = text(out.get("plugins/logic-fm/generated/defaults.json")?.data);
    expect(raw).toBeDefined();
    expect(JSON.parse(raw!)).toEqual({
      claude: {
        mode: "plan-execute",
        plannerModel: HOSTS.claude.cli.deep,
        plannerEffort: HOSTS.claude.effort!.deep,
        executorModel: HOSTS.claude.cli.fast,
        executorEffort: HOSTS.claude.effort!.fast,
      },
      codex: {
        mode: "plan-execute",
        plannerModel: HOSTS.codex.cli.deep,
        plannerEffort: HOSTS.codex.effort!.deep,
        executorModel: HOSTS.codex.cli.fast,
        executorEffort: HOSTS.codex.effort!.fast,
      },
      agy: {
        mode: "direct",
        plannerModel: HOSTS.agy.cli.deep,
        plannerEffort: "",
        executorModel: HOSTS.agy.cli.fast,
        executorEffort: "",
      },
      copilot: {
        mode: "plan-execute",
        plannerModel: HOSTS.copilot.cli.deep,
        plannerEffort: HOSTS.copilot.effort!.deep,
        executorModel: HOSTS.copilot.cli.fast,
        executorEffort: HOSTS.copilot.effort!.fast,
      },
    });
  });
  test("the essentials kit: its skills, browser-buddy, the logic-browser wrapper, no setup script", () => {
    const { out, errors } = result;
    expect(errors).toEqual([]);
    const root = "plugins/logic-fm-essentials/";
    const top = new Set(
      [...out.keys()]
        .filter((k) => k.startsWith(root))
        .map((k) => k.slice(root.length).split("/").slice(0, 2).join("/"))
    );
    expect([...top].sort()).toEqual([
      "agents/browser-buddy.md",
      "bin/logic-browser",
      "skills/artistic-vision",
      "skills/logic-browser",
      "skills/plain-writing",
    ]);
    const kitText = [...out.entries()]
      .filter(([k]) => k.startsWith(root) && k.endsWith(".md"))
      .map(([, v]) => (typeof v.data === "string" ? v.data : new TextDecoder().decode(v.data)))
      .join("\n");
    expect(kitText).not.toContain("setup-browser-buddy");
    expect(out.get(`${HOSTS.claude.root}/skills/logic-browser/SKILL.md`)!.data).toContain(
      "setup-browser-buddy"
    );
  });
});

describe("kits", () => {
  const kr = (text: string, kit?: string) =>
    render(text, {
      host: "claude",
      vars: varsFor("claude"),
      file: "t.md",
      hosts: HOST_NAMES,
      kit,
      kits: ["full", "essentials"],
    });
  const fixtureKit: Kit = {
    name: "essentials",
    plugin: "fixture-kit",
    skills: ["demo"],
    agents: ["planner"],
    bin: [],
  };

  test("@if kit: keeps a block only for the named kits, full by default", () => {
    const src =
      "a\n<!-- @if kit:full -->\nfull\n<!-- @endif -->\n<!-- @if claude kit:essentials -->\nkit\n<!-- @endif -->\nb\n";
    expect(kr(src)).toEqual({ ok: true, text: "a\nfull\nb\n" });
    expect(kr(src, "essentials")).toEqual({ ok: true, text: "a\nkit\nb\n" });
  });

  test("an unknown kit or two kit lists is an error", () => {
    const one = (t: string) => {
      const res = kr(t);
      if (res.ok) throw new Error("expected an error");
      return res.errors.map((e) => e.message);
    };
    expect(one("<!-- @if kit:nope -->\nx\n<!-- @endif -->\n")[0]).toContain('unknown kit "nope"');
    expect(one("<!-- @if kit:full kit:essentials -->\nx\n<!-- @endif -->\n")[0]).toContain(
      "two kit lists"
    );
  });

  test("a kit tree holds only its skills and agents, rendered as the kit", async () => {
    const { out, errors } = await compile(join(FIX, "src"), "any", [fixtureKit]);
    expect(errors).toEqual([]);
    const kit = [...out.keys()].filter((k) => k.startsWith("plugins/fixture-kit/")).sort();
    expect(kit).toContain("plugins/fixture-kit/skills/demo/SKILL.md");
    expect(kit).toContain("plugins/fixture-kit/agents/planner.md");
    expect(kit.some((k) => /agents\/(helper|builder)/.test(k))).toBe(false);
    expect(kit.some((k) => k.includes("/hooks/"))).toBe(false);
    expect(out.get("plugins/fixture-kit/agents/planner.md")!.data).toContain("model: opus\n");
  });

  test("a kit naming a missing skill fails the build", async () => {
    const bad = { ...fixtureKit, skills: ["missing"] };
    const { errors } = await compile(join(FIX, "src"), "any", [bad]);
    expect(errors.join("\n")).toContain('names skill "missing"');
  });

  test("only this repo's src builds the kit table", () => {
    expect(kitsFor(SRC)).toBe(KITS);
    expect(kitsFor(join(FIX, "src"))).toEqual([]);
  });

  test("kitsFor resolves symlinks and junctions to this repo's src", async () => {
    const dir = await tmp();
    const linkPath = join(dir, "src-link");
    await symlink(SRC, linkPath, process.platform === "win32" ? "junction" : "dir");
    expect(kitsFor(linkPath)).toBe(KITS);
  });
});
