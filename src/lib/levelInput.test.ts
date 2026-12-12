import { describe, expect, test } from "bun:test";
import { levelInputFt } from "./levelInput";

describe("levelInputFt", () => {
  test("reads the plan's flight level and a bare three-digit level", () => {
    expect(levelInputFt("FL311")).toBe(31100);
    expect(levelInputFt(" fl 350 ")).toBe(35000);
    expect(levelInputFt("350")).toBe(35000);
  });

  test("feet and metric levels go through unchanged in meaning", () => {
    expect(levelInputFt("35000")).toBe(35000);
    expect(levelInputFt("S1190")).toBe(39042);
  });

  test("blank is no level; anything unreadable is invalid, not blank", () => {
    expect(levelInputFt("")).toBeNull();
    expect(levelInputFt("FL")).toBe("invalid");
    expect(levelInputFt("35")).toBe("invalid");
    expect(levelInputFt("000")).toBe("invalid");
  });
});
