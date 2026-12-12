import { describe, expect, test } from "bun:test";
import {
  VFR_DEM_SOURCE,
  VFR_GROUND_SOURCE,
  isVfrTileFailure,
  vfrTileUrl,
} from "@/lib/vfrGround";

describe("vfrTileUrl", () => {
  test("绝对地址，版本写在集合名后面", () => {
    expect(vfrTileUrl("ground", "20261212", "https://efb.test")).toBe(
      "https://efb.test/tiles/ground@20261212/{z}/{x}/{y}",
    );
  });
});

describe("isVfrTileFailure", () => {
  test("两个地面 source 的错误算，取消的请求不算", () => {
    const err = new Error("503");
    expect(isVfrTileFailure({ sourceId: VFR_GROUND_SOURCE, error: err })).toBe(
      true,
    );
    expect(isVfrTileFailure({ sourceId: VFR_DEM_SOURCE, error: err })).toBe(
      true,
    );
    const abort = Object.assign(new Error("x"), { name: "AbortError" });
    expect(isVfrTileFailure({ sourceId: VFR_DEM_SOURCE, error: abort })).toBe(
      false,
    );
    expect(isVfrTileFailure({ sourceId: "weather", error: err })).toBe(false);
  });
});
