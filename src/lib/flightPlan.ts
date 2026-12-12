/**
 * 飞行计划的形状和两三个纯函数。从 FlightPlan.vue 搬出来：表单拆成了几个组件，它们
 * 共用这一份类型；而 `formatUtc` 错了不会被屏幕出卖（东八区差八小时，看起来仍然是
 * 一个像样的时刻）。
 */

/** 和 can-api 的 `flightplan.Plan` 逐字段对应。全是字符串，那边也是。 */
export interface Plan {
  callsign: string;
  flightRules: string;
  aircraft: string;
  cruiseTas: string;
  departure: string;
  departureTime: string;
  cruisingAltitude: string;
  arrival: string;
  alternate: string;
  hoursEnroute: string;
  minutesEnroute: string;
  fuelHours: string;
  fuelMinutes: string;
  remarks: string;
  route: string;
}

export interface StoredPlan extends Plan {
  filedFromClient: boolean;
  updatedAt: string;
}

/** 飞行规则的四个值，顺序就是下拉框里的顺序。文案在 `flightplan.rules.*`。 */
export const FLIGHT_RULES = ["I", "V", "S", "D"] as const;

/**
 * `updatedAt` 是 can-api 给的 RFC 3339（`plan.UpdatedAt.UTC().Format(...)`）。
 * 原样显示是一串带 `T` 和秒的机器格式；按本地时区显示又和航空上一切时刻都用
 * UTC 的约定冲突 —— 管制员、ATIS、飞行计划里的 EOBT 都是 Z 时。所以固定按 UTC
 * 排成 `YYYY-MM-DD HH:MMZ`。解析不了就原样返回，至少不比以前差。
 */
export function formatUtc(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}Z`
  );
}

export function blankPlan(): Plan {
  return {
    callsign: "",
    flightRules: "I",
    aircraft: "",
    cruiseTas: "",
    departure: "",
    departureTime: "",
    cruisingAltitude: "",
    arrival: "",
    alternate: "",
    hoursEnroute: "",
    minutesEnroute: "",
    fuelHours: "",
    fuelMinutes: "",
    remarks: "",
    route: "",
  };
}

/**
 * 把一份（可能来自 can-api、SimBrief 或草稿的）计划抄进表单：只抄表单认识的字段，
 * 只抄字符串。FlightPlan.vue 132–137 原来的 `fill`。
 */
export function fillPlan(target: Plan, source: Partial<Plan>): void {
  for (const key of Object.keys(target) as (keyof Plan)[]) {
    const value = source[key];
    if (typeof value === "string") target[key] = value;
  }
}

/**
 * 草稿和已提交计划之间不同的一格。`field` 是 `flightplan.fields.*` 的键；时分两格合
 * 成一格（`enroute`、`fuel`），值写成 `HH:MM`。`filed` / `draft` 是规范化之后的值，
 * 空串＝没填。
 */
export interface PlanChange {
  field: PlanDiffField;
  filed: string;
  draft: string;
}

export type PlanDiffField =
  | "callsign"
  | "departure"
  | "arrival"
  | "alternate"
  | "route"
  | "aircraft"
  | "cruisingAltitude"
  | "departureTime"
  | "flightRules"
  | "cruiseTas"
  | "enroute"
  | "fuel"
  | "remarks";

/**
 * 表单里这几格显示成大写（`uppercase`），can-api 收下时也按大写存 —— `ces5104` 和
 * `CES5104` 是同一份计划，不能报成「不同」。
 */
const UPPER: Partial<Record<keyof Plan, true>> = {
  callsign: true,
  aircraft: true,
  departure: true,
  arrival: true,
  alternate: true,
  cruisingAltitude: true,
  route: true,
};

/** 去掉首尾空白、把连续空白并成一个；大写字段再转大写。 */
function normalise(plan: Plan, key: keyof Plan): string {
  const value = plan[key].trim().replace(/\s+/g, " ");
  return UPPER[key] ? value.toUpperCase() : value;
}

function clock(plan: Plan, hours: keyof Plan, minutes: keyof Plan): string {
  const h = normalise(plan, hours);
  const m = normalise(plan, minutes);
  return h || m ? `${h}:${m}` : "";
}

/** 横幅里的顺序：先是认人认航班的几格（呼号、机场），最后才是备注。 */
const SINGLE: readonly (keyof Plan & PlanDiffField)[] = [
  "callsign",
  "departure",
  "arrival",
  "alternate",
  "route",
  "aircraft",
  "cruisingAltitude",
  "departureTime",
  "flightRules",
  "cruiseTas",
];

/**
 * 草稿（表单）和已提交的计划哪几格不同。
 *
 * SimBrief 导入、航路生成、手改都只改表单；不比一下，表单里是 CES5303 ZSPD→ZGGG
 * 而网上挂着的是 CES5104 ZBAA→ZSPD，界面上看不出来。空数组＝两份一样。
 */
export function planDiff(filed: Plan, draft: Plan): PlanChange[] {
  const changes: PlanChange[] = [];
  for (const field of SINGLE) {
    const a = normalise(filed, field);
    const b = normalise(draft, field);
    if (a !== b) changes.push({ field, filed: a, draft: b });
  }
  for (const [field, hours, minutes] of [
    ["enroute", "hoursEnroute", "minutesEnroute"],
    ["fuel", "fuelHours", "fuelMinutes"],
  ] as const) {
    const a = clock(filed, hours, minutes);
    const b = clock(draft, hours, minutes);
    if (a !== b) changes.push({ field, filed: a, draft: b });
  }
  const a = normalise(filed, "remarks");
  const b = normalise(draft, "remarks");
  if (a !== b) changes.push({ field: "remarks", filed: a, draft: b });
  return changes;
}

/** 换了呼号或机场：交上去就不是「改一改」，而是**换掉**网上那份计划。 */
export function replacesFiled(changes: readonly PlanChange[]): boolean {
  return changes.some(
    (c) =>
      c.field === "callsign" ||
      c.field === "departure" ||
      c.field === "arrival",
  );
}
