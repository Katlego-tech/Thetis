// `text.validUntil` arrives from the API as an ISO instant on a whole second and is kept as unix
// seconds in decimal (the signed text is checked against it). Expected values are literals, read
// off `date -u -d '2026-11-29T01:56:36Z' +%s`, never computed by the parser.
import { describe, expect, it } from "vitest";
import { parseCommandView } from "../src/api/commands";
import { ShapeError } from "../src/lib/shape";
import { commandView } from "./fixtures";

function parsedValidUntil(validUntil: string): string | null {
  const view = commandView("awaiting_signatures");
  if (!view.text) throw new Error("fixture");
  const parsed = parseCommandView({ ...view, text: { ...view.text, validUntil } });
  return parsed.text?.validUntil ?? null;
}

function refusal(validUntil: string): unknown {
  try {
    parsedValidUntil(validUntil);
  } catch (error) {
    return error;
  }
  return null;
}

describe("text.validUntil", () => {
  it("passes a decimal string through unchanged", () => {
    expect(parsedValidUntil("1795917396")).toBe("1795917396");
    expect(parsedValidUntil("0")).toBe("0");
  });

  it("turns an ISO instant on a whole second into unix seconds", () => {
    expect(parsedValidUntil("2026-11-29T01:56:36.000Z")).toBe("1795917396");
    expect(parsedValidUntil("2026-11-29T01:56:36Z")).toBe("1795917396");
  });

  it.each([
    ["non-zero milliseconds", "2026-11-29T01:56:36.500Z"],
    ["one millisecond", "2026-11-29T01:56:36.001Z"],
    ["a timezone offset", "2026-11-29T03:56:36+02:00"],
    ["a zero timezone offset", "2026-11-29T01:56:36+00:00"],
    ["a date only", "2026-11-29"],
    ["a day that does not exist (30 February)", "2026-02-30T01:56:36Z"],
    ["a month that does not exist", "2026-13-01T01:56:36Z"],
    ["an hour that does not exist", "2026-11-29T25:56:36Z"],
  ])("refuses %s with the parser's shape error", (_, bad) => {
    const error = refusal(bad);
    expect(error, bad).toBeInstanceOf(ShapeError);
    expect((error as ShapeError).message, bad).toBe("text.validUntil: wrong shape");
  });
});
