import { describe, expect, test } from "bun:test";
import {
  blankPlan,
  fillPlan,
  formatUtc,
  planDiff,
  replacesFiled,
  type Plan,
} from "@/lib/flightPlan";

/**
 * 时刻按 UTC 显示：管制员、ATIS、计划里的 EOBT 都是 Z 时。按本地时区显示不会报错，
 * 只是在东八区差八小时。
 */
describe("formatUtc", () => {
  test("RFC 3339 排成 YYYY-MM-DD HH:MMZ", () => {
    expect(formatUtc("2026-09-25T13:05:09Z")).toBe("2026-09-25 13:05Z");
  });

  test("带时区偏移的也折回 UTC", () => {
    expect(formatUtc("2026-09-25T08:05:00+08:00")).toBe("2026-09-25 00:05Z");
  });

  test("解析不了就原样返回", () => {
    expect(formatUtc("yesterday")).toBe("yesterday");
  });
});

describe("fillPlan", () => {
  test("只抄已知字段里的字符串，别的不碰", () => {
    const plan = blankPlan();
    fillPlan(plan, {
      callsign: "CCA1501",
      route: "ELKUR A461 SASAN",
      // @ts-expect-error —— can-api 回来的对象里有表单不认识的字段
      updatedAt: "2026-09-25T13:05:09Z",
    });
    expect(plan.callsign).toBe("CCA1501");
    expect(plan.route).toBe("ELKUR A461 SASAN");
    expect("updatedAt" in plan).toBe(false);
    expect(plan.flightRules).toBe("I");
  });

  test("非字符串的值跳过，不把字段写成 undefined", () => {
    const plan = blankPlan();
    fillPlan(plan, { callsign: undefined });
    expect(plan.callsign).toBe("");
  });
});

/**
 * 草稿和已提交的计划比一比。比错了不会被屏幕出卖：报「相同」时横幅不出现、按钮写着
 * 「更新计划」，成员就会拿 SimBrief 里另一班的计划覆盖掉网上那份而不自知。
 */
describe("planDiff", () => {
  function filed(): Plan {
    const plan = blankPlan();
    fillPlan(plan, {
      callsign: "CES5104",
      aircraft: "A333",
      cruiseTas: "480",
      departure: "ZBAA",
      departureTime: "0130",
      cruisingAltitude: "FL311",
      arrival: "ZSPD",
      alternate: "ZSHC",
      hoursEnroute: "02",
      minutesEnroute: "05",
      fuelHours: "04",
      fuelMinutes: "00",
      route: "ELKU9Z ELKUR W40 YQG",
    });
    return plan;
  }

  test("一样的计划没有差别", () => {
    expect(planDiff(filed(), filed())).toEqual([]);
  });

  test("大小写和多余空白不算差别（表单显示成大写，can-api 也按大写存）", () => {
    const draft = filed();
    draft.callsign = " ces5104 ";
    draft.route = "elku9z  ELKUR\tW40 YQG ";
    draft.departure = "zbaa";
    expect(planDiff(filed(), draft)).toEqual([]);
  });

  test("备注的大小写算差别：表单不把它显示成大写", () => {
    const a = filed();
    a.remarks = "TCAS";
    const b = filed();
    b.remarks = "tcas";
    expect(planDiff(a, b).map((c) => c.field)).toEqual(["remarks"]);
  });

  test("换了一班：列出每一格，旧值 → 新值，呼号和机场排在前面", () => {
    const draft = filed();
    fillPlan(draft, {
      callsign: "CES5303",
      departure: "ZSPD",
      arrival: "ZGGG",
      alternate: "ZGSZ",
      route: "PIK1A PIKAS",
      aircraft: "A333",
      cruisingAltitude: "FL331",
      departureTime: "0815",
    });
    expect(planDiff(filed(), draft)).toEqual([
      { field: "callsign", filed: "CES5104", draft: "CES5303" },
      { field: "departure", filed: "ZBAA", draft: "ZSPD" },
      { field: "arrival", filed: "ZSPD", draft: "ZGGG" },
      { field: "alternate", filed: "ZSHC", draft: "ZGSZ" },
      { field: "route", filed: "ELKU9Z ELKUR W40 YQG", draft: "PIK1A PIKAS" },
      { field: "cruisingAltitude", filed: "FL311", draft: "FL331" },
      { field: "departureTime", filed: "0130", draft: "0815" },
    ]);
  });

  test("时分两格合成一格 HH:MM；清空的一边是空串", () => {
    const draft = filed();
    draft.minutesEnroute = "35";
    draft.fuelHours = "";
    draft.fuelMinutes = "";
    expect(planDiff(filed(), draft)).toEqual([
      { field: "enroute", filed: "02:05", draft: "02:35" },
      { field: "fuel", filed: "04:00", draft: "" },
    ]);
  });
});

describe("replacesFiled", () => {
  test("换呼号或机场才算替换；改航路、高度只是更新", () => {
    expect(replacesFiled([{ field: "route", filed: "A", draft: "B" }])).toBe(
      false,
    );
    expect(replacesFiled([{ field: "arrival", filed: "A", draft: "B" }])).toBe(
      true,
    );
    expect(replacesFiled([])).toBe(false);
  });
});
