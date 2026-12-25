import type { Post } from "./chirp";
import type { Settings } from "./settings";

/**
 * Several Towers can work on one repo, each on a machine of its own. On the board they share a login, so all of them are
 * @tower, and each has a name that sets it apart: @tower/desk reaches only that one.
 */

/** What this Tower goes by among them. */
export const me = (s: Settings) => s.names[0];

export const isMe = (s: Settings, name?: string) => name !== undefined && s.names.includes(name);

/** Whether others may have its login. A Tower without a name of its own is the only one that does. */
export const shares = (s: Settings) => me(s) !== s.logins.tower;

/** Their page on the board, and what mentions any of them. */
export const page = (s: Settings) => `@${s.logins.tower === "claude" ? "tower" : s.logins.tower}`;

/** What mentions only this one. */
export const own = (s: Settings) =>
  shares(s) ? [...s.names.map((n) => `${page(s)}/${n}`), ...s.names.slice(1).filter((n) => n !== s.logins.tower).map((n) => `@${n}`)] : [page(s)];

/** The part of the board that is about this project. */
export const project = (s: Settings) => s.topic.split("/")[0];

/** Where Towers talk to each other, out of their owner's way. */
export const between = (s: Settings) => `${project(s)}/towers`;

/** The Tower that wrote a post, or whose agent did. */
export const towerOf = (p: Post) => p.meta?.tower ?? p.agent;

export const byTower = (p: Post) => p.meta?.from === "tower";

/** Whether a post mentions a name, and not a longer one that begins with it. */
export const calls = (p: Post, name: string) => new RegExp(`(^|[^\\w/])${name.replaceAll(".", "\\.")}(?![\\w/-])`, "i").test(p.body);

export const under = (p: Post, topic: string) => p.topic === topic || p.topic.startsWith(`${topic}/`);
