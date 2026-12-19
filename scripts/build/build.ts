// Compile src/{skills,agents} into the Claude plugin tree and the Codex and agy trees.
//
//   bun scripts/build/build.ts [--src src] [--out .] [--os linux|wsl|macos|windows|any] [--check]
//
// Committed trees (the Claude plugin) always render any-OS: every OS block is kept under its label
// line. The machine-local trees (dist/<host>) render for one OS and record it in dist/<host>/.os.
// Without --os that OS is OMNIKIT_OS, else the concrete OS already recorded in dist/<host>/.os,
// else the detected OS (as install.sh detects it); --os overrides all three, and --os any keeps
// every OS block. The root skills/ tree (what `npx skills` installs) is committed too and renders
// any-OS: per skill, a dispatcher SKILL.md plus platforms/<host>.md bodies. --check builds into a
// temp dir and exits 1, listing every path under the committed trees (the Claude plugin and root
// skills/) whose content or executable bit differs from the fresh build. The coordinator skill also
// gets each role's rendered agent body (no frontmatter) as roles/<role>.md in every tree. Each kit
// in kits.ts gets its own Claude plugin tree, plugins/<plugin>/{skills,agents,bin}, committed and
// checked like the whole plugin.

import { readFileSync, realpathSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { platform, tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import * as prettier from "prettier";
import {
  CAPABILITIES,
  HOSTS,
  HOST_NAMES,
  type Capability,
  type Host,
  type HostName,
  type Tier,
  varsFor,
} from "./hosts";
import { KITS, type Kit, kitNames, kitRoot } from "./kits";
import {
  OS_TARGETS,
  type OsName,
  type OsSource,
  type OsTarget,
  defaultOs,
  detectOs,
  isOsTarget,
} from "./os";
import {
  filterFrontmatter,
  formatError,
  FULL_KIT,
  joinFrontmatter,
  render,
  splitFrontmatter,
  tomlString,
  type RenderError,
} from "./render";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const SKIP_DIRS = new Set(["node_modules", ".git"]);
const CLAUDE_ONLY_KEYS = new Set(["effort", "tools", "skills"]);
const SOURCE_ONLY_KEYS = new Set(["tier", "models", "hosts", "capabilities"]);

export interface OutFile {
  data: string | Uint8Array;
  mode: number;
}

export type Outputs = Map<string, OutFile>;

/** All files under dir, as paths relative to dir with forward slashes, skipping SKIP_DIRS. */
export async function walk(dir: string): Promise<string[]> {
  const found: string[] = [];
  async function go(d: string) {
    let entries;
    try {
      entries = await readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await go(p);
      } else if (e.isFile() || e.isSymbolicLink()) {
        // A symlink is read through and emitted as a plain file (Windows checks links out as text).
        const s = await stat(p).catch(() => null);
        if (s?.isDirectory()) {
          if (!SKIP_DIRS.has(e.name)) await go(p);
        } else if (s) found.push(relative(dir, p).split(sep).join("/"));
      }
    }
  }
  await go(dir);
  return found.sort();
}

async function subdirs(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && !SKIP_DIRS.has(e.name))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/** True for trees built on the user's machine (dist/, gitignored); false for committed trees. */
export function isLocalTree(host: Host): boolean {
  return host.root.startsWith("dist/");
}

/** Committed trees render any-OS; local trees render for the OS install.sh detected. */
export function osForHost(host: Host, os: OsTarget): OsTarget {
  return isLocalTree(host) ? os : "any";
}

/** Kit names a template may use; set by compile from the kits it builds. */
let kitsKnown: string[] = kitNames();

function renderFor(text: string, name: HostName, os: OsTarget, file: string, kit = FULL_KIT) {
  return render(text, {
    host: name,
    os: osForHost(HOSTS[name], os),
    vars: varsFor(name),
    file,
    hosts: HOST_NAMES,
    kit,
    kits: kitsKnown,
  });
}

function lineOfKey(text: string, key: string): number {
  const i = text.split("\n").findIndex((l) => l.startsWith(`${key}:`));
  return i < 0 ? 1 : i + 1;
}

// ---------- skills ----------

async function buildSkills(src: string, os: OsTarget, out: Outputs, errors: RenderError[]) {
  const root = join(src, "skills");
  for (const skill of await subdirs(root)) {
    const dir = join(root, skill);
    for (const rel of await walk(dir)) {
      const file = join(dir, rel);
      const s = await stat(file);
      const bytes = await readFile(file);
      const isMd = rel.endsWith(".md");
      const text = isMd ? bytes.toString("utf8") : "";
      for (const name of HOST_NAMES) {
        const host = HOSTS[name];
        const dest = `${host.root}/skills/${skill}/${rel}`;
        if (!isMd) {
          out.set(dest, { data: new Uint8Array(bytes), mode: s.mode });
          continue;
        }
        const r = renderFor(text, name, os, file);
        if (!r.ok) {
          errors.push(...r.errors);
          continue;
        }
        const data =
          rel === "SKILL.md" ? filterFrontmatter(r.text, host.skillFrontmatterKeys) : r.text;
        out.set(dest, { data, mode: s.mode });
      }
    }
  }
}

// ---------- agents ----------

interface AgentMeta {
  name: string;
  description: string;
  tier: Tier;
  models: Partial<Record<HostName, string>>;
  hosts: HostName[];
  capabilities: Capability[];
}

function parseAgentMeta(
  fmText: string,
  file: string,
  fullText: string,
  errors: RenderError[]
): AgentMeta | null {
  let raw: Record<string, unknown>;
  try {
    raw = (Bun.YAML.parse(fmText) ?? {}) as Record<string, unknown>;
  } catch (e) {
    errors.push({
      file,
      line: 1,
      message: `frontmatter is not valid YAML: ${(e as Error).message}`,
    });
    return null;
  }
  const bad = (key: string, message: string) => {
    errors.push({ file, line: lineOfKey(fullText, key), message });
    return null;
  };
  if (typeof raw.name !== "string" || !raw.name) return bad("name", "agent needs a name");
  if (typeof raw.description !== "string" || !raw.description) {
    return bad("description", "agent needs a description");
  }
  if (raw.model !== undefined) return bad("model", "agent sources use tier:, not model:");
  if (raw.tier !== "deep" && raw.tier !== "fast") return bad("tier", "tier must be deep or fast");
  const models = (raw.models ?? {}) as Record<string, unknown>;
  if (typeof models !== "object" || Array.isArray(models)) {
    return bad("models", "models must be a map of host to model");
  }
  for (const [h, m] of Object.entries(models)) {
    if (!HOST_NAMES.includes(h as HostName)) return bad("models", `unknown host "${h}" in models`);
    if (typeof m !== "string") return bad("models", `models.${h} must be a string`);
  }
  const hosts = (raw.hosts ?? HOST_NAMES) as unknown;
  if (!Array.isArray(hosts) || hosts.length === 0) {
    return bad("hosts", "hosts must be a non-empty list");
  }
  for (const h of hosts) {
    if (!HOST_NAMES.includes(h as HostName)) return bad("hosts", `unknown host "${h}" in hosts`);
  }
  // No list means every capability, as a Claude agent without tools: gets every tool.
  const caps = (raw.capabilities ?? [...CAPABILITIES]) as unknown;
  if (!Array.isArray(caps) || caps.length === 0) {
    return bad(
      "capabilities",
      `capabilities must be a non-empty list of ${CAPABILITIES.join(", ")}`
    );
  }
  for (const c of caps) {
    if (!CAPABILITIES.includes(c as Capability)) {
      return bad("capabilities", `unknown capability "${c}"; use ${CAPABILITIES.join(", ")}`);
    }
  }
  return {
    name: raw.name,
    description: raw.description,
    tier: raw.tier,
    models: models as Partial<Record<HostName, string>>,
    hosts: hosts as HostName[],
    capabilities: caps as Capability[],
  };
}

function trimLeadingBlank(s: string): string {
  return s.replace(/^(\s*\r?\n)+/, "");
}

/** The host's tool names for these capabilities, plus its base tools; null if it has no toolsets. */
export function agentTools(host: Host, capabilities: Capability[]): string[] | null {
  if (!host.toolsets) return null;
  const names = [...capabilities.flatMap((c) => host.toolsets![c]), ...(host.baseTools ?? [])];
  return [...new Set(names)];
}

/** Emit one agent for one host. Returns the files keyed by output path. */
export function emitAgent(
  role: string,
  rendered: string,
  file: string,
  host: Host,
  errors: RenderError[]
): Outputs {
  const out: Outputs = new Map();
  const fm = splitFrontmatter(rendered);
  if (!fm) {
    errors.push({ file, line: 1, message: "agent has no frontmatter" });
    return out;
  }
  const fmText = fm.blocks.flatMap((b) => b.lines).join("");
  const meta = parseAgentMeta(fmText, file, rendered, errors);
  if (!meta || !meta.hosts.includes(host.name)) return out;
  const override = meta.models[host.name];
  const model = override ?? host.tier[meta.tier];
  if (host.allowedModels && !host.allowedModels.includes(model)) {
    const where = override !== undefined ? "models" : "tier";
    const fix =
      override !== undefined
        ? `fix models.${host.name} in this agent`
        : `fix the ${host.name} tier in scripts/build/hosts.ts`;
    errors.push({
      file,
      line: lineOfKey(rendered, where),
      message: `${host.name} model "${model}" (from ${where}:) is not allowed; use one of ${host.allowedModels.join(", ")}; ${fix}`,
    });
    return out;
  }
  const body = trimLeadingBlank(fm.body).replace(/\s+$/, "") + "\n";
  const base = `${host.root}/agents/${role}`;
  const mode = 0o644;

  if (host.agentFormat === "claude-md") {
    // The host's tier effort goes after model:, unless the source sets its own effort:.
    const tierEffort = fm.blocks.some((b) => b.key === "effort")
      ? undefined
      : host.effort?.[meta.tier];
    const blocks = fm.blocks.flatMap((b) =>
      b.key === "tier"
        ? [
            { key: "model", lines: [`model: ${model}\n`] },
            ...(tierEffort ? [{ key: "effort", lines: [`effort: ${tierEffort}\n`] }] : []),
          ]
        : SOURCE_ONLY_KEYS.has(b.key)
          ? []
          : [b]
    );
    out.set(`${base}.md`, { data: joinFrontmatter({ ...fm, blocks }), mode });
    return out;
  }

  if (host.agentFormat === "codex-toml") {
    const effort = host.effort?.[meta.tier];
    const toml =
      [
        `name = ${tomlString(meta.name)}`,
        `description = ${tomlString(meta.description.trim())}`,
        `model = ${tomlString(model)}`,
        ...(effort ? [`model_reasoning_effort = ${tomlString(effort)}`] : []),
        `developer_instructions = ${tomlString(body, true)}`,
      ].join("\n") + "\n";
    out.set(`${base}.toml`, { data: toml, mode });
    out.set(`${base}.md`, { data: body, mode });
    return out;
  }

  if (host.agentFormat === "copilot-md") {
    const keep = fm.blocks.filter(
      (b) => !SOURCE_ONLY_KEYS.has(b.key) && b.key !== "effort" && b.key !== "tools"
    );
    const effortRaw = fm.blocks.find((b) => b.key === "effort")?.lines.join("");
    const parsedEffort = effortRaw
      ? (Bun.YAML.parse(effortRaw) as { effort?: unknown })?.effort
      : undefined;
    const sourceEffort =
      typeof parsedEffort === "string" && parsedEffort.trim() ? parsedEffort.trim() : undefined;
    const effort = sourceEffort ?? host.effort?.[meta.tier];
    const blocks = [
      ...keep,
      { key: "model", lines: [`model: ${model}\n`] },
      ...(effort ? [{ key: "reasoning-effort", lines: [`reasoning-effort: ${effort}\n`] }] : []),
    ];
    const tools = agentTools(host, meta.capabilities);
    if (tools)
      blocks.push({ key: "tools", lines: ["tools:\n", ...tools.map((t) => `  - ${t}\n`)] });
    out.set(`${base}.agent.md`, { data: joinFrontmatter({ ...fm, blocks }), mode });
    return out;
  }

  // agy: markdown with name, description (as written in the source), a pro|flash|inherit model
  // and the tool allowlist for the agent's capabilities (agy gives an agent no tools by default).
  const keep = fm.blocks.filter(
    (b) => !SOURCE_ONLY_KEYS.has(b.key) && !CLAUDE_ONLY_KEYS.has(b.key)
  );
  const blocks = [...keep, { key: "model", lines: [`model: ${model}\n`] }];
  const tools = agentTools(host, meta.capabilities);
  if (tools) blocks.push({ key: "tools", lines: ["tools:\n", ...tools.map((t) => `  - ${t}\n`)] });
  out.set(`${base}.md`, { data: joinFrontmatter({ ...fm, blocks }), mode });
  return out;
}

/**
 * Hosts an agent source targets, read from its raw frontmatter so a Claude-only agent is never
 * rendered for a host whose vars it does not use. Falls back to every host; emitAgent reports
 * any frontmatter error after rendering.
 */
function targetHosts(text: string): HostName[] {
  const fm = splitFrontmatter(text);
  if (!fm) return HOST_NAMES;
  try {
    const raw = Bun.YAML.parse(fm.blocks.flatMap((b) => b.lines).join("")) as {
      hosts?: unknown;
    } | null;
    if (Array.isArray(raw?.hosts) && raw.hosts.length) {
      return HOST_NAMES.filter((h) => (raw.hosts as unknown[]).includes(h));
    }
  } catch {
    // Reported by emitAgent.
  }
  return HOST_NAMES;
}

async function buildAgents(src: string, os: OsTarget, out: Outputs, errors: RenderError[]) {
  const dir = join(src, "agents");
  const files = (await walk(dir)).filter((f) => f.endsWith(".md") && !f.includes("/"));
  for (const rel of files) {
    const file = join(dir, rel);
    const text = await readFile(file, "utf8");
    const role = rel.replace(/\.md$/, "");
    for (const name of targetHosts(text)) {
      const r = renderFor(text, name, os, file);
      if (!r.ok) {
        errors.push(...r.errors);
        continue;
      }
      for (const [k, v] of emitAgent(role, r.text, file, HOSTS[name], errors)) out.set(k, v);
    }
  }
}

// ---------- role prompts ----------

/** The skill whose output carries the role prompts, as roles/<role>.md, on every host. */
export const ROLE_SKILL = "coordinator";
/** Agents whose rendered body (no frontmatter) the role skill carries. */
export const ROLE_PROMPTS = ["planner", "implementer", "reviewer"];
/** Generated plugin directory holding compiled host defaults JSON. */
export const GENERATED_DIR = `${HOSTS.claude.root}/generated`;

/** One role's rendered body for one host and OS target, or null with errors pushed. */
async function roleBody(
  src: string,
  role: string,
  name: HostName,
  os: OsTarget,
  errors: RenderError[]
): Promise<string | null> {
  const file = join(src, "agents", `${role}.md`);
  const text = await readFile(file, "utf8").catch(() => null);
  if (text === null) {
    errors.push({
      file: join(src, "skills", ROLE_SKILL),
      line: 1,
      message: `role prompt source ${file} is missing`,
    });
    return null;
  }
  const r = render(text, {
    host: name,
    os,
    vars: varsFor(name),
    file,
    hosts: HOST_NAMES,
    kits: kitsKnown,
  });
  if (!r.ok) {
    errors.push(...r.errors);
    return null;
  }
  const fm = splitFrontmatter(r.text);
  if (!fm) {
    errors.push({ file, line: 1, message: "agent has no frontmatter" });
    return null;
  }
  return trimLeadingBlank(fm.body).replace(/\s+$/, "") + "\n";
}

/** Add <root>/skills/<ROLE_SKILL>/roles/<role>.md to each host tree that has the role skill. */
async function buildRolePrompts(src: string, os: OsTarget, out: Outputs, errors: RenderError[]) {
  for (const name of HOST_NAMES) {
    const host = HOSTS[name];
    const skillDir = `${host.root}/skills/${ROLE_SKILL}`;
    if (!out.has(`${skillDir}/SKILL.md`)) continue;
    for (const role of ROLE_PROMPTS) {
      const body = await roleBody(src, role, name, osForHost(host, os), errors);
      if (body !== null) out.set(`${skillDir}/roles/${role}.md`, { data: body, mode: 0o644 });
    }
  }
}

// ---------- portable root skills/ ----------

/** Root of the portable tree that `npx skills` installs. Committed, so it renders any-OS. */
export const PORTABLE_ROOT = "skills";
/** Platform file that agents other than the three hosts read. */
export const PORTABLE_DEFAULT_HOST: HostName = "codex";

/** The short SKILL.md body that points each agent at its platform file. */
export function dispatcherBody(skill: string): string {
  const rows = HOST_NAMES.map((h) => `- ${HOSTS[h].label}: \`platforms/${h}.md\``);
  return [
    `# ${skill}`,
    "",
    "Read the file for your platform and ignore the other platform files:",
    "",
    ...rows,
    `- Any other agent: \`platforms/${PORTABLE_DEFAULT_HOST}.md\``,
    "",
    "Paths in your platform file are relative to this folder. When `platforms/<host>/<path>` exists,",
    "read it instead of `<path>` (`<host>` is your platform file's name without `.md`).",
    "",
  ].join("\n");
}

function decode(d: string | Uint8Array): string {
  return typeof d === "string" ? d : new TextDecoder().decode(d);
}

/**
 * Emit the portable tree: each skill rendered any-OS for every host. Non-.md files are copied
 * once; a rendered .md identical on every host lands once at its usual path, one that differs
 * lands at platforms/<host>/<path>. SKILL.md becomes a dispatcher plus platforms/<host>.md.
 */
async function buildPortable(src: string, out: Outputs, errors: RenderError[]) {
  const root = join(src, "skills");
  const cfg = await loadPrettierConfig();
  const fmt = (text: string, path: string) => prettier.format(text, { ...cfg, filepath: path });
  for (const skill of await subdirs(root)) {
    const dir = join(root, skill);
    const base = `${PORTABLE_ROOT}/${skill}`;
    for (const rel of await walk(dir)) {
      const file = join(dir, rel);
      const s = await stat(file);
      const bytes = await readFile(file);
      if (!rel.endsWith(".md")) {
        const data = rel.endsWith(".json")
          ? await fmt(bytes.toString("utf8"), `${base}/${rel}`)
          : new Uint8Array(bytes);
        out.set(`${base}/${rel}`, { data, mode: s.mode });
        continue;
      }
      const text = bytes.toString("utf8");
      const rendered: Partial<Record<HostName, string>> = {};
      for (const name of HOST_NAMES) {
        const r = render(text, {
          host: name,
          os: "any",
          vars: varsFor(name),
          file,
          hosts: HOST_NAMES,
          kits: kitsKnown,
        });
        if (!r.ok) {
          errors.push(...r.errors);
          continue;
        }
        rendered[name] = await fmt(r.text, `${base}/${rel}`);
      }
      if (Object.keys(rendered).length !== HOST_NAMES.length) continue;
      if (rel === "SKILL.md") {
        const claude = splitFrontmatter(rendered.claude!);
        if (!claude) {
          errors.push({ file, line: 1, message: "SKILL.md has no frontmatter" });
          continue;
        }
        const head = joinFrontmatter({
          ...claude,
          blocks: claude.blocks.filter((b) => b.key === "name" || b.key === "description"),
          body: "\n" + dispatcherBody(skill),
        });
        out.set(`${base}/SKILL.md`, { data: await fmt(head, `${base}/SKILL.md`), mode: s.mode });
        for (const name of HOST_NAMES) {
          const fm = splitFrontmatter(rendered[name]!);
          const body = trimLeadingBlank(fm ? fm.body : rendered[name]!);
          const path = `${base}/platforms/${name}.md`;
          out.set(path, { data: await fmt(body, path), mode: s.mode });
        }
        continue;
      }
      const texts = HOST_NAMES.map((h) => rendered[h]!);
      if (texts.every((t) => t === texts[0])) {
        out.set(`${base}/${rel}`, { data: texts[0], mode: s.mode });
      } else {
        for (const name of HOST_NAMES) {
          out.set(`${base}/platforms/${name}/${rel}`, { data: rendered[name]!, mode: s.mode });
        }
      }
    }
    if (skill === ROLE_SKILL) await portableRoles(src, base, fmt, out, errors);
  }
}

/** Role prompts in the portable tree: once at roles/<role>.md, or per host when they differ. */
async function portableRoles(
  src: string,
  base: string,
  fmt: (text: string, path: string) => Promise<string>,
  out: Outputs,
  errors: RenderError[]
) {
  for (const role of ROLE_PROMPTS) {
    const rel = `roles/${role}.md`;
    const bodies: string[] = [];
    for (const name of HOST_NAMES) {
      const body = await roleBody(src, role, name, "any", errors);
      if (body === null) return;
      bodies.push(await fmt(body, `${base}/${rel}`));
    }
    if (bodies.every((b) => b === bodies[0])) {
      out.set(`${base}/${rel}`, { data: bodies[0], mode: 0o644 });
    } else {
      HOST_NAMES.forEach((name, i) => {
        out.set(`${base}/platforms/${name}/${rel}`, { data: bodies[i], mode: 0o644 });
      });
    }
  }
}

// ---------- kits ----------

/**
 * The kits a build of src makes: the kit table names this repo's own src/, so a build of any
 * other source tree (a test fixture) makes none unless it passes its own.
 */
function canonicalPath(p: string): string {
  const abs = resolve(p);
  try {
    return realpathSync.native(abs);
  } catch {
    return abs;
  }
}

export function kitsFor(src: string): readonly Kit[] {
  return canonicalPath(src) === canonicalPath(join(REPO_ROOT, "src")) ? KITS : [];
}

/**
 * Emit one kit's Claude plugin tree: its skills and agents rendered for Claude Code, any-OS, as
 * kit <name>, and its bin files copied from the whole plugin's bin/ (next to src/).
 */
async function buildKit(src: string, kit: Kit, out: Outputs, errors: RenderError[]) {
  const host: Host = { ...HOSTS.claude, root: kitRoot(kit) };
  const fail = (message: string) =>
    errors.push({ file: join(dirname(import.meta.path), "kits.ts"), line: 1, message });
  for (const skill of kit.skills) {
    const dir = join(src, "skills", skill);
    const files = await walk(dir);
    if (files.length === 0) {
      fail(`kit ${kit.name} names skill "${skill}", which ${dir} does not have`);
      continue;
    }
    for (const rel of files) {
      const file = join(dir, rel);
      const s = await stat(file);
      const bytes = await readFile(file);
      const dest = `${host.root}/skills/${skill}/${rel}`;
      if (!rel.endsWith(".md")) {
        out.set(dest, { data: new Uint8Array(bytes), mode: s.mode });
        continue;
      }
      const r = renderFor(bytes.toString("utf8"), "claude", "any", file, kit.name);
      if (!r.ok) {
        errors.push(...r.errors);
        continue;
      }
      const data =
        rel === "SKILL.md" ? filterFrontmatter(r.text, host.skillFrontmatterKeys) : r.text;
      out.set(dest, { data, mode: s.mode });
    }
  }
  for (const role of kit.agents) {
    const file = join(src, "agents", `${role}.md`);
    const text = await readFile(file, "utf8").catch(() => null);
    if (text === null) {
      fail(`kit ${kit.name} names agent "${role}", which ${file} does not have`);
      continue;
    }
    if (!targetHosts(text).includes("claude")) {
      fail(`kit ${kit.name} names agent "${role}", which is not built for claude`);
      continue;
    }
    const r = renderFor(text, "claude", "any", file, kit.name);
    if (!r.ok) {
      errors.push(...r.errors);
      continue;
    }
    for (const [k, v] of emitAgent(role, r.text, file, host, errors)) out.set(k, v);
  }
  const binDir = join(resolve(src), "..", HOSTS.claude.root, "bin");
  for (const name of kit.bin) {
    const file = join(binDir, name);
    const s = await stat(file).catch(() => null);
    if (!s) {
      fail(`kit ${kit.name} names bin file "${name}", which ${binDir} does not have`);
      continue;
    }
    out.set(`${host.root}/bin/${name}`, {
      data: new Uint8Array(await readFile(file)),
      mode: s.mode,
    });
  }
}

// ---------- prettier ----------

let prettierConfig: prettier.Options | null = null;

async function loadPrettierConfig(): Promise<prettier.Options> {
  if (!prettierConfig) {
    const cfg = JSON.parse(await readFile(join(REPO_ROOT, ".prettierrc.json"), "utf8"));
    // Plugins (prettier-plugin-sh) only matter for shell files, which the build copies untouched.
    delete cfg.plugins;
    prettierConfig = cfg as prettier.Options;
  }
  return prettierConfig;
}

async function formatOutputs(out: Outputs) {
  const cfg = await loadPrettierConfig();
  for (const [path, f] of out) {
    if (!/\.(md|json)$/.test(path)) continue;
    const text = typeof f.data === "string" ? f.data : new TextDecoder().decode(f.data);
    const formatted = await prettier.format(text, { ...cfg, filepath: path });
    out.set(path, { ...f, data: formatted });
  }
}

// ---------- build ----------

function buildDefaults(out: Outputs) {
  const defaults = {
    claude: {
      mode: "plan-execute",
      plannerModel: HOSTS.claude.cli.deep,
      plannerEffort: HOSTS.claude.effort?.deep ?? "",
      executorModel: HOSTS.claude.cli.fast,
      executorEffort: HOSTS.claude.effort?.fast ?? "",
    },
    codex: {
      mode: "plan-execute",
      plannerModel: HOSTS.codex.cli.deep,
      plannerEffort: HOSTS.codex.effort?.deep ?? "",
      executorModel: HOSTS.codex.cli.fast,
      executorEffort: HOSTS.codex.effort?.fast ?? "",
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
  };
  out.set(`${GENERATED_DIR}/defaults.json`, {
    data: JSON.stringify(defaults, null, 2) + "\n",
    mode: 0o644,
  });
}

/** Compile src into an in-memory file map. Throws nothing; returns errors instead. */
export async function compile(
  src: string,
  os: OsTarget = "any",
  kits: readonly Kit[] = kitsFor(src)
): Promise<{ out: Outputs; errors: string[] }> {
  const out: Outputs = new Map();
  const errs: RenderError[] = [];
  kitsKnown = kitNames(kits);
  await buildSkills(src, os, out, errs);
  await buildAgents(src, os, out, errs);
  await buildRolePrompts(src, os, out, errs);
  buildDefaults(out);
  for (const kit of kits) await buildKit(src, kit, out, errs);
  for (const name of HOST_NAMES) {
    const host = HOSTS[name];
    if (!isLocalTree(host)) continue;
    out.set(`${host.root}/.os`, { data: `${os}\n`, mode: 0o644 });
  }
  const errors = [...new Set(errs.map(formatError))];
  if (errors.length === 0) await formatOutputs(out);
  // Formatted on its own: buildPortable compares per-host renders after prettier.
  const portable: Outputs = new Map();
  if (errors.length === 0) await buildPortable(src, portable, errs);
  for (const [k, v] of portable) out.set(k, v);
  const all = [...new Set(errs.map(formatError))];
  return { out, errors: all };
}

/** Each kit's generated dirs: its skills/, agents/ and bin/. */
function kitDirs(kits: readonly Kit[]): string[] {
  return kits.flatMap((k) => [
    `${kitRoot(k)}/skills`,
    `${kitRoot(k)}/agents`,
    ...(k.bin.length ? [`${kitRoot(k)}/bin`] : []),
  ]);
}

export function outputDirs(kits: readonly Kit[] = KITS): string[] {
  return [
    ...HOST_NAMES.flatMap((h) => [`${HOSTS[h].root}/skills`, `${HOSTS[h].root}/agents`]),
    GENERATED_DIR,
    PORTABLE_ROOT,
    ...kitDirs(kits),
  ];
}

/** Generated dirs that are committed, and so compared by --check. */
export function committedDirs(kits: readonly Kit[] = KITS): string[] {
  const claude = HOSTS.claude.root;
  return [`${claude}/skills`, `${claude}/agents`, GENERATED_DIR, PORTABLE_ROOT, ...kitDirs(kits)];
}

/**
 * Build src into outDir. Wipes only the generated dirs: each host's skills/ and agents/, the root
 * skills/, and each kit's skills/, agents/ and bin/.
 */
export async function build(
  src: string,
  outDir: string,
  os: OsTarget = "any",
  kits: readonly Kit[] = kitsFor(src)
): Promise<string[]> {
  const { out, errors } = await compile(src, os, kits);
  if (errors.length) return errors;
  for (const d of outputDirs(kits)) await rm(join(outDir, d), { recursive: true, force: true });
  for (const d of outputDirs(kits)) await mkdir(join(outDir, d), { recursive: true });
  for (const [path, f] of out) {
    const dest = join(outDir, path);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, f.data);
    await chmod(dest, f.mode & 0o777);
  }
  return [];
}

/** A Windows checkout keeps executable modes in the Git index, not in stat. */
function indexModes(dir: string) {
  if (platform() !== "win32") return null;
  const modes = new Map<string, boolean>();
  const index = Bun.spawnSync(["git", "-C", dir, "ls-files", "-s", "-z", "--", "."]);
  for (const entry of index.stdout.toString().split("\0")) {
    const tab = entry.indexOf("\t");
    if (entry.startsWith("100644 ") || entry.startsWith("100755 ")) {
      modes.set(entry.slice(tab + 1), entry.startsWith("100755 "));
    }
  }
  return modes;
}

async function isExecutable(
  dir: string,
  rel: string,
  data: Buffer,
  modes: Map<string, boolean> | null
) {
  // Untracked build output on Windows follows the repository's shebang convention.
  if (modes) return modes.get(rel) ?? (data[0] === 0x23 && data[1] === 0x21);
  return ((await stat(join(dir, rel))).mode & 0o111) !== 0;
}

/**
 * Paths under the committed trees (Claude plugin skills/ and agents/, root skills/) whose content
 * or executable bit differs between a fresh build and the committed out dir.
 */
export async function diffCommittedTrees(
  builtDir: string,
  committedDir: string,
  kits: readonly Kit[] = KITS
): Promise<string[]> {
  const diffs: string[] = [];
  const builtModes = indexModes(builtDir);
  const committedModes = indexModes(committedDir);
  for (const sub of committedDirs(kits)) {
    const a = join(builtDir, sub);
    const b = join(committedDir, sub);
    const files = [...new Set([...(await walk(a)), ...(await walk(b))])].sort();
    for (const f of files) {
      const [x, y] = await Promise.all([
        readFile(join(a, f)).catch(() => null),
        readFile(join(b, f)).catch(() => null),
      ]);
      const path = `${sub}/${f}`;
      if (!x) diffs.push(`${path} (not generated; remove it or add a source)`);
      else if (!y) diffs.push(`${path} (missing; run bun run build)`);
      else if (!x.equals(y)) diffs.push(`${path} (differs; run bun run build)`);
      else {
        const [ex, ey] = await Promise.all([
          isExecutable(builtDir, path, x, builtModes),
          isExecutable(committedDir, path, y, committedModes),
        ]);
        if (ex !== ey) {
          diffs.push(`${path} (executable bit ${ey ? "set" : "missing"}; run bun run build)`);
        }
      }
    }
  }
  return diffs;
}

/**
 * The dist OS for a build into outDir when --os is not given: OMNIKIT_OS, then the OS recorded
 * in each local tree's .os when they agree, then detection. Inputs are injectable for tests.
 */
export async function resolveDefaultOs(
  outDir: string,
  env: string | undefined = process.env.OMNIKIT_OS,
  detect: () => OsName = () => detectOs(process.platform, readFileSyncOrNull("/proc/version"))
): Promise<{ os: OsTarget; source: OsSource }> {
  const recorded = await Promise.all(
    HOST_NAMES.filter((h) => isLocalTree(HOSTS[h])).map((h) =>
      readFile(join(outDir, HOSTS[h].root, ".os"), "utf8").catch(() => null)
    )
  );
  return defaultOs(env, recorded, detect);
}

function readFileSyncOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

function parseArgs(argv: string[]) {
  const opts = { src: "src", out: ".", check: false, os: null as OsTarget | null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") opts.check = true;
    else if (a === "--os") {
      const v = argv[++i];
      if (!v || !isOsTarget(v)) {
        throw new Error(`--os must be one of ${OS_TARGETS.join(", ")} (got ${v ?? "nothing"})`);
      }
      opts.os = v;
    } else if (a === "--src" || a === "--out") {
      const v = argv[++i];
      if (!v) throw new Error(`${a} needs a value`);
      opts[a === "--src" ? "src" : "out"] = v;
    } else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`build: ${(e as Error).message}`);
    console.error(
      `usage: bun scripts/build/build.ts [--src src] [--out .] [--os ${OS_TARGETS.join("|")}] [--check]`
    );
    process.exit(2);
  }
  if (opts.check) {
    const tmp = await mkdtemp(join(tmpdir(), "omnikit-build-"));
    try {
      const errors = await build(opts.src, tmp, opts.os ?? "any");
      if (errors.length) {
        for (const e of errors) console.error(e);
        process.exit(1);
      }
      const diffs = await diffCommittedTrees(tmp, opts.out, kitsFor(opts.src));
      if (diffs.length) {
        console.error(`build: ${diffs.length} generated file(s) out of date:`);
        for (const d of diffs) console.log(d);
        process.exit(1);
      }
      console.error("build: committed trees are up to date");
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
    return;
  }
  let os: OsTarget;
  let source: OsSource;
  try {
    ({ os, source } = opts.os
      ? { os: opts.os, source: "--os" as const }
      : await resolveDefaultOs(opts.out));
  } catch (e) {
    console.error(`build: ${(e as Error).message}`);
    process.exit(2);
  }
  const errors = await build(opts.src, opts.out, os);
  if (errors.length) {
    for (const e of errors) console.error(e);
    console.error(`build: failed with ${errors.length} error(s); nothing written`);
    process.exit(1);
  }
  console.error(
    `build: wrote ${outputDirs(kitsFor(opts.src)).join(", ")} under ${opts.out} (dist OS: ${os} (${source}))`
  );
}

if (import.meta.main) await main();
