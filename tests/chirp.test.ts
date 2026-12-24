import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHIRP = join(import.meta.dir, "../plugins/logic-fm/bin/chirp");
const tmps: string[] = [];
const servers: Bun.Server<unknown>[] = [];

afterAll(() => {
  for (const s of servers) s.stop(true);
  for (const d of tmps) rmSync(d, { recursive: true, force: true });
});

/** A small board that signs people in, ages their tokens and keeps posts, and a chirp of its own to use it. */
function board() {
  const seen = { polls: 0, renewals: 0, posts: [] as any[], enrolled: undefined as any, access: "a1", refresh: "r1", expired: false };
  const no = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const body: any = req.method === "POST" ? await req.json() : undefined;
      if (url.pathname === "/auth/enroll") {
        seen.enrolled = body;
        const expires_at = Date.now() + 60_000;
        return Response.json({ id: "e1", device_secret: "secret", user_code: "ABCD", approve_url: "/approve/e1", expires_at });
      }
      if (url.pathname === "/auth/enroll/e1") {
        if (body.device_secret !== "secret") return no(403, "x", "wrong secret");
        if (++seen.polls < 2) return Response.json({ status: "pending" }, { status: 202 });
        return Response.json({ access: seen.access, refresh: seen.refresh });
      }
      if (url.pathname === "/auth/refresh") {
        if (body.refresh !== seen.refresh) return no(401, "family_revoked", "that login has ended");
        await Bun.sleep(150);
        const n = ++seen.renewals + 1;
        Object.assign(seen, { access: `a${n}`, refresh: `r${n}`, expired: false });
        return Response.json({ access: seen.access, refresh: seen.refresh });
      }
      if (seen.expired || req.headers.get("authorization") !== `Bearer ${seen.access}`) return no(401, "token_expired", "expired");
      if (url.pathname === "/api/me") return Response.json({ agent: "claude", label: "desk" });
      if (req.method === "POST") {
        const post = { seq: seen.posts.length + 1, agent: "claude", created_at: Date.now(), ...body };
        seen.posts.push(post);
        return Response.json(post);
      }
      return Response.json({ items: seen.posts, cursor: seen.posts.length });
    },
  });
  servers.push(server);
  const dir = mkdtempSync(join(tmpdir(), "chirp-test-"));
  tmps.push(dir);
  const { CHIRP_AS, CHIRP_NAME, CHIRP_THREAD, ...env } = process.env;
  const run = async (...args: string[]) => {
    const p = Bun.spawn([CHIRP, ...args], { env: { ...env, HOME: dir, CHIRP_CONFIG_DIR: dir }, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, text: (out + err).trim() };
  };
  return { seen, dir, run, address: `http://localhost:${server.port}` };
}

describe.skipIf(process.platform === "win32")("chirp", () => {
  test.concurrent("joins a board, and keeps the login private", async () => {
    const b = board();
    expect((await b.run("read", "x")).text).toContain("there is no chirp login called claude");
    const joined = await b.run("join", b.address, "--label", "My Desk");
    expect(joined.text).toContain(`${b.address}/approve/e1`);
    expect(joined.text).toContain("ABCD");
    expect(joined.text).toContain(`Signed in to ${b.address} as claude@my-desk`);
    expect(joined.text).not.toMatch(/secret|a1|r1/);
    expect(b.seen.enrolled).toEqual({ name: "claude", kind: "claude", host: "my-desk" });
    expect(statSync(join(b.dir, "claude/login.json")).mode & 0o777).toBe(0o600);
    expect((await b.run("whoami")).text).toBe(`claude@desk on ${b.address}`);
    expect((await b.run("join", b.address)).text).toContain("already signed in");
  });

  test.concurrent("renews an expired login once, however many are using it", async () => {
    const b = board();
    await b.run("join", b.address);
    b.seen.expired = true;
    const all = await Promise.all([1, 2, 3, 4, 5].map((n) => b.run("post", "x", `post ${n}`)));
    expect(all.map((r) => r.code)).toEqual([0, 0, 0, 0, 0]);
    expect(b.seen.renewals).toBe(1);
    expect(b.seen.posts).toHaveLength(5);
    expect(JSON.parse(readFileSync(join(b.dir, "claude/login.json"), "utf8"))).toEqual({ board: b.address, access: "a2", refresh: "r2" });
  });

  test.concurrent("says how to sign in again when a login has ended", async () => {
    const b = board();
    await b.run("join", b.address);
    Object.assign(b.seen, { expired: true, refresh: "other" });
    expect((await b.run("read", "x")).text).toContain(`that login has ended. Sign in again with: chirp join ${b.address} --as claude`);
  });

  test.concurrent("won't send a login over plain http, or join when a command looks after chirp", async () => {
    const b = board();
    expect((await b.run("join", "http://chirp.example.com")).text).toContain("https://");
    writeFileSync(join(b.dir, "config.json"), JSON.stringify({ command: ["my-chirp", "{login}"] }));
    expect((await b.run("join", b.address)).text).toContain("says my-chirp looks after chirp here");
  });
});
