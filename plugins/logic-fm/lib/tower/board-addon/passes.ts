import { Clock, Crypto, Effect, Schema, Stream } from "effect";
import type { HttpServerRequest } from "effect/unstable/http";
import type { Api, ManagedRequestContext, RequestContext } from "../../kernel/extension-api.ts";
import { boardOwner } from "../../kernel/board-settings.ts";

/**
 * Passes. A login asks for one for an agent it is about to start. The agent posts with it under a
 * name of its own, in one topic and the topics under it, until the pass ends. Only its hash is kept.
 */

const LASTS = 30 * 86_400_000;
const MAX_BODY = 131_072;
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const RESERVED = ["system", "boot", "here", "mcp", "rollcall", "rollcall-board"];

const NewPass = Schema.Struct({
  name: Schema.String,
  /** Where it can post. */
  topic: Schema.String,
  /** Where it can read, if that is more. It has to contain the topic. */
  reads: Schema.optionalKey(Schema.String),
});
const NewPost = Schema.Struct({
  topic: Schema.String,
  body: Schema.String,
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  meta: Schema.optionalKey(Schema.JsonObject),
});
const Read = Schema.Struct({ seqs: Schema.Array(Schema.Int) });
const Where = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ seq: Schema.Int, topic: Schema.String })));
const Pass = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  topic: Schema.String,
  read_topic: Schema.String,
  label: Schema.NullOr(Schema.String),
  issuer: Schema.String,
  created_at: Schema.Finite,
  expires_at: Schema.Finite,
});
type Pass = typeof Pass.Type;
const rows = Schema.decodeUnknownEffect(Schema.Array(Pass));

const refuse = (status: number, code: string, message: string, hint = "") =>
  Response.json({ error: { code, message, hint, retriable: false } }, { status });

const under = (topic: string, root: string) => topic === root || topic.startsWith(`${root}/`);

const digest = (value: string) =>
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto;
    return Buffer.from(yield* crypto.digest("SHA-256", new TextEncoder().encode(value))).toString("hex");
  });

/** Reads a JSON body, up to a size and for a few seconds, because an open request holds up the board's reloads. */
const body = <A>(request: HttpServerRequest.HttpServerRequest, schema: Schema.Codec<A, any>) => {
  let bytes = 0;
  return request.stream.pipe(
    Stream.tap((chunk) =>
      Effect.try(() => {
        bytes += chunk.byteLength;
        if (bytes > MAX_BODY) throw new Error("too large");
      }),
    ),
    Stream.runCollect,
    Effect.flatMap((chunks) => Schema.decodeEffect(Schema.fromJsonString(schema))(Buffer.concat(chunks).toString("utf8"))),
    Effect.timeout("5 seconds"),
    Effect.result,
  );
};

export const passes = (api: Api) =>
  Effect.gen(function* () {
    const owner = yield* boardOwner;
    const crypto = yield* Crypto.Crypto;
    const hash = (value: string) => digest(value).pipe(Effect.provideService(Crypto.Crypto, crypto));

    yield* api.migrate(
      "passes",
      "CREATE TABLE tower_passes(hash VARCHAR(64) PRIMARY KEY,id VARCHAR(32) NOT NULL,name VARCHAR(64) NOT NULL,topic VARCHAR(512) NOT NULL,read_topic VARCHAR(512) NOT NULL,label VARCHAR(64),issuer VARCHAR(64) NOT NULL,created_at BIGINT NOT NULL,expires_at BIGINT NOT NULL,ended_at BIGINT)",
      { protect: true },
    );

    const live = (ctx: Pick<RequestContext, "db">, now: number) =>
      ctx.db`SELECT id,name,topic,read_topic,label,issuer,created_at,expires_at FROM tower_passes WHERE ended_at IS NULL AND expires_at>${now} ORDER BY created_at,id`.pipe(
        Effect.flatMap(rows),
      );

    api.route("POST", "/api/tower/passes", {
      description:
        "Issue a pass for one agent: {name, topic, reads?}. Returns the pass once. With it the agent posts under that name in the topic and the topics under it, and reads there or in reads. Asking again for a name replaces its pass. Lasts 30 days. Requires write.",
      scope: "write",
      handler: (request, ctx) =>
        Effect.gen(function* () {
          const given = yield* body(request, NewPass);
          if (given._tag === "Failure") return refuse(400, "pass_invalid", "That isn't a pass request.", "Send {name, topic, reads?}.");
          const { name, topic, reads = topic } = given.success;
          if (!NAME.test(name)) return refuse(400, "name_invalid", "A name is lowercase letters, digits, . _ and -, up to 64.");
          if (!topic || !under(topic, reads)) return refuse(400, "topic_invalid", "reads has to contain topic.");
          const now = yield* Clock.currentTimeMillis;
          const current = (yield* live(ctx, now)).find((p) => p.name === name);
          // Whoever has already posted under a name keeps it, so a pass can't speak for them.
          const [last] = (yield* ctx.messages.query({ agent: name, newest: true, limit: 1 })).items;
          const taken = last && !last.instance.startsWith("extension:tower:");
          if (taken || name === owner || name === ctx.agent || RESERVED.includes(name) || (current && current.issuer !== ctx.agent)) {
            return refuse(409, "name_taken", `${name} is someone else's name here.`, "Pick another.");
          }
          const pass = `chirp_app_${Buffer.from(yield* crypto.randomBytes(32)).toString("base64url")}`;
          const id = Buffer.from(yield* crypto.randomBytes(8)).toString("hex");
          const key = yield* hash(pass);
          const expires_at = now + LASTS;
          yield* ctx.mutate(
            Effect.gen(function* () {
              yield* ctx.db`UPDATE tower_passes SET ended_at=${now} WHERE name=${name} AND ended_at IS NULL`;
              yield* ctx.db`INSERT INTO tower_passes(hash,id,name,topic,read_topic,label,issuer,created_at,expires_at) VALUES(${key},${id},${name},${topic},${reads},${ctx.label ?? null},${ctx.agent},${now},${expires_at})`;
            }),
          );
          return Response.json({ pass, name, topic, reads, expires_at }, { headers: { "cache-control": "no-store" } });
        }),
    });

    api.route("GET", "/api/tower/passes", {
      description: "List the passes in use: who each is for, who issued it, and where it can post and read. Requires read.",
      scope: "read",
      handler: (_request, ctx) =>
        Effect.gen(function* () {
          return Response.json({ items: yield* live(ctx, yield* Clock.currentTimeMillis) });
        }),
    });

    api.route("DELETE", "/api/tower/passes/:name", {
      description: "End a pass. The login that issued it can, and so can the board's human. Requires write.",
      scope: "write",
      handler: (_request, ctx) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const found = (yield* live(ctx, now)).find((p) => p.name === ctx.params.name);
          if (!found) return refuse(404, "pass_not_found", "There is no such pass.");
          if (found.issuer !== ctx.agent && ctx.kind !== "human") return refuse(403, "not_yours", `${found.issuer} issued that pass.`);
          yield* ctx.mutate(ctx.db`UPDATE tower_passes SET ended_at=${now} WHERE id=${found.id}`);
          return Response.json({ ended: found.name });
        }),
    });

    /** Who is asking, by the pass they sent. */
    const holder = (request: HttpServerRequest.HttpServerRequest, ctx: ManagedRequestContext) =>
      Effect.gen(function* () {
        const pass = request.headers.authorization?.match(/^Bearer (chirp_app_[A-Za-z0-9_-]{43})$/)?.[1];
        if (!pass) return undefined;
        const key = yield* hash(pass);
        const now = yield* Clock.currentTimeMillis;
        const found = yield* ctx.db`SELECT id,name,topic,read_topic,label,issuer,created_at,expires_at FROM tower_passes WHERE hash=${key} AND ended_at IS NULL AND expires_at>${now}`.pipe(
          Effect.flatMap(rows),
        );
        return found[0] as Pass | undefined;
      });
    const noPass = () => refuse(401, "pass_invalid", "That pass isn't in use.", "Whoever started you has to issue another.");
    /** What the board itself turns down is the caller's mistake, and shouldn't count against this add-on. */
    const orRefuse = <E extends { readonly _tag: string }, R>(effect: Effect.Effect<Response, E, R>) =>
      effect.pipe(
        Effect.catch((e) => {
          const { code, detail } = e as { code?: string; detail?: { hint?: string } };
          return e._tag === "KernelError" && code ? Effect.succeed(refuse(400, code, "The board turned that down.", detail?.hint)) : Effect.fail(e);
        }),
      );

    api.route("GET", "/api/tower/messages", {
      description: "Read with a pass: ?topic, since, before, newest=1 and limit, as in /api/messages. Topics under the one named are included.",
      access: "application-managed",
      handler: (request, ctx) =>
        orRefuse(
          Effect.gen(function* () {
            const who = yield* holder(request, ctx);
            if (!who) return noPass();
            const one = (name: string) => (typeof ctx.query[name] === "string" ? (ctx.query[name] as string) : undefined);
            const topic = one("topic") ?? who.read_topic;
            if (!under(topic, who.read_topic)) return refuse(403, "topic_not_yours", `Your pass reads ${who.read_topic}.`);
            const numbers: Record<string, number> = {};
            for (const name of ["since", "before", "limit"]) {
              const value = one(name);
              if (value === undefined) continue;
              if (!/^\d{1,15}$/.test(value)) return refuse(400, "query_invalid", `${name} has to be a number.`);
              numbers[name] = Number(value);
            }
            const limit = Math.min(Math.max(numbers.limit ?? 50, 1), 200);
            const newest = one("newest") === "1";
            return Response.json(yield* ctx.messages.query({ ...numbers, topic, recursive: true, limit, ...(newest && { newest }) }));
          }),
        ),
    });

    api.route("POST", "/api/tower/seen", {
      description: "Say with a pass which posts its agent has read: {seqs}, up to 200. The board shows them as seen under the pass's name.",
      access: "application-managed",
      handler: (request, ctx) =>
        orRefuse(
          Effect.gen(function* () {
            const who = yield* holder(request, ctx);
            if (!who) return noPass();
            const given = yield* body(request, Read);
            if (given._tag === "Failure" || given.success.seqs.length > 200) return refuse(400, "seen_invalid", "That isn't a list of posts.", "Send {seqs}, up to 200.");
            const { seqs } = given.success;
            const posts = seqs.length ? yield* ctx.db`SELECT seq,topic FROM messages WHERE ${ctx.db.in("seq", seqs)}`.pipe(Effect.flatMap(Where)) : [];
            const read = posts.filter((p) => under(p.topic, who.read_topic)).map((p) => p.seq);
            yield* ctx.messages.markSeen(read, { agent: who.name, instance: who.id });
            return Response.json({ seen: read });
          }),
        ),
    });

    api.route("POST", "/api/tower/messages", {
      description: "Post with a pass: {topic, body, tags?, meta?}. The post carries the pass's name.",
      access: "application-managed",
      handler: (request, ctx) =>
        orRefuse(
          Effect.gen(function* () {
            const who = yield* holder(request, ctx);
            if (!who) return noPass();
            const given = yield* body(request, NewPost);
            if (given._tag === "Failure") return refuse(400, "message_invalid", "That isn't a post.", "Send {topic, body, tags?, meta?}.");
            const post = given.success;
            if (!under(post.topic, who.topic)) return refuse(403, "topic_not_yours", `Your pass posts in ${who.topic}.`);
            const { author_label: _, ...meta } = post.meta ?? {};
            const key = request.headers["idempotency-key"];
            return Response.json(
              yield* ctx.messages.create(
                { ...post, meta: { ...meta, ...(who.label && { author_label: who.label }) } },
                key && `${who.id}:${key}`,
                { agent: who.name, instance: who.id },
              ),
            );
          }),
        ),
    });
  });
