import { expect, test } from "bun:test";
import { onlyBinWarning } from "../scripts/validate-plugin";

const bin =
  "  ❯ bin: claude.ai refuses a plugin with files in its bin/ folder, though Claude Code loads it. To publish there, move the files to another folder and run them by path.";
const other = "  ❯ skills: something else is wrong";
const report = (...bullets: string[]) =>
  `Validating plugin: x\n\n⚠ Found ${bullets.length} warning${bullets.length > 1 ? "s" : ""}:\n\n${bullets.join("\n")}\n\nProvides:\n\n  ❯ bin: a\n\n✘ Validation failed (--strict treats warnings as errors)\n`;

test("the bin/ warning alone passes", () => {
  expect(onlyBinWarning(report(bin))).toBe(true);
});

test("another warning beside the bin/ warning still fails", () => {
  expect(onlyBinWarning(report(bin, other))).toBe(false);
});

test("an error still fails", () => {
  expect(onlyBinWarning(report(bin) + "✘ Found 1 error:\n\n  ❯ bad\n")).toBe(false);
});

test("a failure with no warning section still fails", () => {
  expect(onlyBinWarning("✘ Validation failed\n")).toBe(false);
});
