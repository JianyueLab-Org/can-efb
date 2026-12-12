import { describe, expect, test } from "bun:test";
import { objectKey, parseTilePath, parseTileRequest } from "./request";

describe("parseTileRequest", () => {
  test("认 ground / dem 加八位版本号", () => {
    expect(parseTileRequest("ground@20261212", "11", "2047", "0")).toEqual({
      name: "ground",
      version: "20261212",
      z: 11,
      x: 2047,
      y: 0,
    });
    expect(parseTileRequest("dem@20261212", "0", "0", "0")?.name).toBe("dem");
  });

  test("集合、版本、缩放、坐标不合法都回 null", () => {
    expect(parseTileRequest("water@20261212", "1", "0", "0")).toBeNull();
    expect(parseTileRequest("ground@2026", "1", "0", "0")).toBeNull();
    expect(parseTileRequest("ground@", "1", "0", "0")).toBeNull();
    expect(parseTileRequest("ground@20261212", "12", "0", "0")).toBeNull();
    expect(parseTileRequest("ground@20261212", "1", "2", "0")).toBeNull();
    expect(parseTileRequest("ground@20261212", "1", "0", "-1")).toBeNull();
    expect(parseTileRequest("ground@20261212", "1", "0x1", "0")).toBeNull();
    expect(parseTileRequest(undefined, "1", "0", "0")).toBeNull();
  });

  test("坐标不收前导零，单个 0 照收", () => {
    expect(parseTileRequest("ground@20261212", "01", "0", "0")).toBeNull();
    expect(parseTileRequest("ground@20261212", "0", "0", "0")).not.toBeNull();
  });
});

describe("parseTilePath", () => {
  test("只认 /tiles/<set>/<z>/<x>/<y>", () => {
    expect(parseTilePath("/tiles/dem@20261212/1/1/0")).toEqual({
      name: "dem",
      version: "20261212",
      z: 1,
      x: 1,
      y: 0,
    });
    expect(parseTilePath("/tiles/dem@20261212/1/1")).toBeNull();
    expect(parseTilePath("/tiles/dem@20261212/1/1/0/")).toBeNull();
    expect(parseTilePath("/tiles/dem@20261212/1/1/0.png")).toBeNull();
    expect(parseTilePath("/other/dem@20261212/1/1/0")).toBeNull();
  });

  test("对象键是 <版本>/vfr-<name>.pmtiles", () => {
    expect(objectKey(parseTilePath("/tiles/ground@20261212/0/0/0")!)).toBe(
      "20261212/vfr-ground.pmtiles",
    );
  });
});
