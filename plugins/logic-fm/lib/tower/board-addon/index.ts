import { Effect } from "effect";
import type { Api } from "../../kernel/extension-api.ts";
import { passes } from "./passes.ts";

/** What Tower adds to a chirp board. Each part is a file of its own. */
export default (api: Api) =>
  Effect.gen(function* () {
    yield* passes(api);
  });
