// The Bash guard for commands Claude Code's own removal check would hold for
// a person even in bypass mode, where an unattended agent then waits.
import { expect, test } from "bun:test";

import {
  EMPTYING,
  looksUnclosed,
  removalDenial,
  removalStall,
  unclosedDenial,
} from "../plugins/logic-fm/hooks/stall-guard";

const S = "/tmp/scratch";

test("rm on a relative bare * is flagged after a directory change, and in place", () => {
  const held = [
    // The two commands that stalled planners (audit of the dynamic-tv run), shortened.
    [`mkdir -p ${S}/parse && cd ${S}/parse && rm -f out/* 2>/dev/null; mkdir -p out`, "out/*"],
    [`mkdir -p ${S}/pc && cd ${S}/pc && rm -f * && L=x && bash pp.sh`, "*"],
    [`cd ${S}; rmdir out/*`, "out/*"],
    [`(cd ${S} && rm -f out/*)`, "out/*"],
    [`pushd ${S} && rm -rf build/*/`, "build/*/"],
    ['cd "$D" && rm -f out/*', "out/*"],
    [`rm -rf out/* && cd ${S}`, "out/*"],
    [`cd ${S} && for d in a b; do rm -f $d.log out/*; done`, "out/*"],
    [`if [ -d ${S} ]; then cd ${S}; rm -f out/*; fi`, "out/*"],
    ["rm -f *", "*"],
    ["rm -f -- *", "*"],
    ["rm -rf ./*", "./*"],
    [`D=$(mktemp -d) && cd $D && rm -f *`, "*"],
    ["sudo rm -rf *", "*"],
    ["bash -c 'cd /w && rm -f out/*'", "out/*"],
  ] as const;
  for (const [c, target] of held) {
    expect({ c, found: removalStall(c) }).toEqual({
      c,
      found: { kind: "star", command: c.includes("rmdir") ? "rmdir" : "rm", target },
    });
  }
});

test("rm on a variable that goes straight to a glob is flagged, with the guarded form", () => {
  const held = [
    // The verifier's clean-up that stalled for 42 minutes: $S/*.jar, not $S/baseline.
    [
      `S=${S}; kill 1 2 2>/dev/null; rm -f $S/94-creds.env $S/*.jar $S/*.heapsnapshot; rm -rf $S/baseline`,
      "$S/*.jar",
      '"${S:?}"/*.jar',
    ],
    ["rm -f $S/*.jar", "$S/*.jar", '"${S:?}"/*.jar'],
    ["rm -f ${S}/*.jar", "${S}/*.jar", '"${S:?}"/*.jar'],
    ['rm -rf "$DIR"/*', '"$DIR"/*', '"${DIR:?}"/*'],
    ['rm -rf "$DIR/"*', '"$DIR/"*', '"${DIR:?}"/*'],
    ["rm -f $S/[ab].txt", "$S/[ab].txt", '"${S:?}"/[ab].txt'],
    ["rm -rf $TMP/", "$TMP/", '"${TMP:?}"/'],
    ["for d in a b; do rm -f $S/*.jar; done", "$S/*.jar", '"${S:?}"/*.jar'],
    // A group's own braces and a subshell's closing parenthesis cut no word.
    ["{ rm -f $S/*.jar; }", "$S/*.jar", '"${S:?}"/*.jar'],
    ["(rm -f $S/*.jar)", "$S/*.jar", '"${S:?}"/*.jar'],
    // The first target is whole, whatever comes after it.
    ["rm -f $S/*.jar $S/{a,b}", "$S/*.jar", '"${S:?}"/*.jar'],
  ] as const;
  for (const [c, target, guarded] of held) {
    expect({ c, found: removalStall(c) }).toEqual({
      c,
      found: { kind: "variable", command: "rm", target, guarded },
    });
  }
});

test("a target that goes on into a brace or parenthesis expansion is denied with no rewrite", () => {
  // The walker cuts a word at a brace or parenthesis, so only the start of such
  // a target is known. The denial once rewrote that start, `"$S"/` for
  // `"$S"/{a,b}`, which names the whole directory (Codex review, round 2).
  const cut = [
    ['rm -rf "$S"/{a,b}', '"$S"/'],
    ["rm -f $S/{a,b}.txt", "$S/"],
    ["rm -f ${S}/*.{jar,log}", "${S}/*."],
    ["rm -f $S/*{a,b}", "$S/*"],
    ["rm -f $S/*(x)", "$S/*"],
    ["rm -f $S/?(x|y).jar", "$S/?"],
    ["ls | xargs -I{} rm -f $S/{}", "$S/"],
    ["rm -f *{.log,.tmp}", "*"],
    [`cd ${S} && rm -rf out/*{a,b}`, "out/*"],
    [`cd ${S} && rmdir out/*(x)`, "out/*"],
  ] as const;
  for (const [c, target] of cut) {
    const found = removalStall(c);
    expect({ c, found }).toEqual({
      c,
      found: { kind: "expansion", command: c.includes("rmdir") ? "rmdir" : "rm", target },
    });
    // It names no command to run instead: not the guarded variable, not the
    // start as a literal path, not a find that empties the directory.
    const said = found === null ? "" : removalDenial(found);
    const rewrites = ['"${S:?}"', "/full/path/", EMPTYING.rm, EMPTYING.rmdir];
    expect({ c, rewrites: rewrites.filter((r) => said.includes(r)) }).toEqual({ c, rewrites: [] });
  }
  // The start has to be one of the two shapes: these were never flagged.
  for (const c of ["rm -f $S/out/{a,b}", `cd ${S} && rm -f out/{a,b}/x`, "rm -f out/*{a,b}"]) {
    expect({ c, found: removalStall(c) }).toEqual({ c, found: null });
  }
});

test("removals the engine lets through are not flagged", () => {
  const ok = [
    // Each passed the engine's check (asked with $.tool.check) or ran unprompted in the audited run.
    `S=${S}; rm -rf $S/baseline`,
    "rm -rf $S/baseline",
    'rm -rf "$S/baseline"',
    "rm -rf $S",
    `S=${S} && W=/w && rm -rf $S/baseline && mkdir -p $S/baseline && cd $S/baseline`,
    `S=${S}; rm -f $S/live/flag-*; cd /w && ls`,
    `S=${S}; rm -rf $S/clean117 $S/c8-body-*.txt $S/prod.pid; ls $S; cd /w`,
    `S=${S}; rm -f "\${S:?}"/*.jar; cd /tmp && ls`,
    'rm -f "${S:?}/"*.jar',
    "rm -f out/*",
    `rm -f ${S}/out/*`,
    `cd ${S} && rm -f ${S}/out/*`,
    `rm -rf ${S}/out && mkdir -p ${S}/out`,
    `find ${S}/out -mindepth 1 -delete`,
    `cd ${S} && find out -mindepth 1 -delete`,
    `cd ${S} && rm -f *.tgz`,
    `(cd ${S}/rrwd && npm pack x --silent && tar xzf *.tgz && rm *.tgz)`,
    `cd ${S} && rm -rf out`,
    `cd ${S} && rm -rf ./out && mkdir -p out`,
    `cd ${S} && rm -f out/*.log`,
    `cd ${S} && rm -f packages/db/drizzle/0019_* packages/db/drizzle/meta/0019_*`,
    `cd ${S} && rm -f 'out/*' "out/*" out/\\*`,
    `cd ${S} && rm -f "$(cat list)"/* x$(date)*`,
    `cd ${S} && git rm -r --cached out/*`,
    `cd ${S} && echo "rm -f out/*" && grep -rn 'rm -f \\*' docs`,
    `cd ${S} && git commit -m "never rm -f * after cd"`,
    `cd ${S} && cat > notes.md <<'EOF'\nrm -f * and rm -f $S/*.jar stall an agent\nEOF`,
    "ls out/* && cd /w",
    "rm -f '$S'/*.jar",
    "rm -rf $S/tmp",
    "rm -f /tmp/x/*.jar",
    "ls",
  ];
  for (const c of ok) expect({ c, found: removalStall(c) }).toEqual({ c, found: null });
});

test("each denial names the form that passes", () => {
  const star = removalStall("cd /w && rm -f ./out/*");
  const variable = removalStall("rm -f $S/*.jar");
  expect(star && removalDenial(star)).toContain(" /full/path/out/*:");
  expect(star && removalDenial(star)).toContain(EMPTYING.rm);
  expect(variable && removalDenial(variable)).toContain('"${S:?}"/*.jar');
  // rmdir removes empty directories only, and so does everything its denial names.
  const dirs = removalStall("cd /w && rmdir scratch/*");
  const said = dirs === null ? "" : removalDenial(dirs);
  expect(said).toContain(" /full/path/scratch/*:");
  expect(said).toContain(EMPTYING.rmdir);
  expect(said).not.toContain(EMPTYING.rm);
  expect(said).not.toMatch(/\brm -/);
  expect(unclosedDenial("unexpected EOF")).toContain("logic-browser fill-env");
});

test("a quote, backtick or $( left open is noticed; balanced commands are not", () => {
  const open = [
    // The three sign-ins and the ref helper that stalled browser-buddies, as they were sent.
    `logic-browser fill @e6 "$(grep -E '^ADMIN_PASSWORD=' /w/.env | cut -d= -f2- | tr -d '\\"' | tr -d \\"'\\")" && logic-browser click @e3`,
    `F=/w/.env; logic-browser fill @e5 "$(grep '^ADMIN_EMAIL=' $F | cut -d= -f2- | tr -d '"'"'"'"'" )" && logic-browser click @e3`,
    `logic-browser fill @e5 "$(grep -E '^ADMIN_PASSWORD=' $F | head -1 | cut -d= -f2- | tr -d '"'"'"')"; logic-browser click @e3`,
    `c "$(ref 'switch "1st Draft"')" && logic-browser fill "$(ref 'textbox "Amount Due" 2)" "x"`,
    `echo "it's" 'oops`,
    'echo "unterminated',
    "echo `echo hi",
    "echo $(echo hi",
  ];
  for (const c of open) expect({ c, open: looksUnclosed(c) }).toEqual({ c, open: true });
  const closed = [
    // Sign-ins of the same kind that ran unprompted in the audited run.
    `logic-browser fill @e5 "$(grep '^ADMIN_EMAIL=' "$F" | cut -d= -f2- | tr -d '"'\\''')" && logic-browser click @e3`,
    `logic-browser fill @e5 "$(grep -E '^ADMIN_EMAIL=' $E | head -1 | cut -d= -f2- | tr -d '"' | tr -d "'")"`,
    `E=$(grep -E '^ADMIN_EMAIL=' .env | cut -d= -f2- | tr -d '"'"'") && echo ok`,
    `echo "$(echo 'a "b')" "it's" 'say "hi"'`,
    "echo $((1 + (2 * 3))) $(echo $(date))",
    "echo hi # don't worry\nls",
    "x=$'it\\'s'; echo \"${#x} $# `date`\"",
    `cat > note.txt <<'EOF'\nit's "open\nEOF\nls`,
    'git commit -m "don\'t stop"',
    "ls",
  ];
  for (const c of closed) expect({ c, open: looksUnclosed(c) }).toEqual({ c, open: false });
});

test("a heredoc body is data: nothing in it is judged, even when it feeds a shell", () => {
  const data = [
    "cat > notes.md <<'END-NOTES'\nrm -f *\nEND-NOTES",
    "cat > notes.md <<END-NOTES\nrm -f *\nEND-NOTES",
    `cd ${S} && cat > notes.md <<'END-NOTES'\ncd /x && rm -f out/* and it's $S/*.jar\nEND-NOTES\nls`,
    'cat <<"E O F" > f\nrm -f *\nE O F',
    "cat <<EOF > a; cat <<'X.Y' > b\nrm -f *\nEOF\nrm -f $S/*.jar\nX.Y\nls",
    "python3 - <<'PY'\nimport os\nos.system('rm -f *')\nPY",
    "cat <<-EOF\n\trm -f *\n\tEOF\necho done",
    "cat <<EOF\nrm -f * (the heredoc never ends)",
    // The engine lets these through too (asked with $.tool.check).
    `bash <<'EOF'\ncd ${S} && rm -f out/*; ls\nEOF`,
    "sh -s <<EOF\nrm -f $S/*.jar\nEOF",
    "ls # rm -f * isn't run\ncat f",
  ];
  for (const c of data) {
    expect({ c, found: removalStall(c), open: looksUnclosed(c) }).toEqual({
      c,
      found: null,
      open: false,
    });
  }
  // What follows a heredoc is the command again, and << is not always a heredoc.
  const held = [
    ["cat <<EOF\nnote\nEOF\nrm -f *", "*"],
    [`cat > n.md <<'END-NOTES'\nnote\nEND-NOTES\ncd ${S} && rm -f out/*`, "out/*"],
    ["echo $((1 << 2))\nrm -f *", "*"],
    ["grep x <<< hi\nrm -f *", "*"],
    ["echo 'a <<EOF'\nrm -f *", "*"],
    // A shift in a subscript is arithmetic, and an escaped space starts no comment.
    ["a[1<<2]=ok\nrm -f *", "*"],
    ["echo ${a[1<<2]}\nrm -f *", "*"],
    ["echo a\\ #x; rm -f *", "*"],
  ] as const;
  for (const [c, target] of held) {
    expect({ c, found: removalStall(c) }).toEqual({
      c,
      found: { kind: "star", command: "rm", target },
    });
  }
});
