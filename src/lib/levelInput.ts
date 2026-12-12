/**
 * 航路生成那个高度框：成员写的高度 → can-db 规划器要的英尺。
 *
 * 框里的写法和飞行计划的巡航高度一致（`parseCruiseLevel`：`FL350` / `F350`、
 * `A045`、`S1190` / `M0840`、四五位英尺），计划里的值可以原样填进来。多认一种：
 * 框的标签写的是「巡航高度层」，所以只写三位数（`350`）按高度层读。飞行计划那边
 * 三位纯数字不猜，这里猜，因为这里有标签说明。
 *
 * 换算只在交给 can-db 的那一刻做。读不出的写法返回 `"invalid"`，不当作留空：悄悄
 * 丢掉高度，生成的航路就不按人以为的那个高度选。
 */
import { parseCruiseLevel } from "@/lib/extrude";

export function levelInputFt(raw: string): number | null | "invalid" {
  const s = raw.trim().toUpperCase().replace(/\s+/g, "");
  if (!s) return null;
  if (/^\d{3}$/.test(s)) return Number(s) > 0 ? Number(s) * 100 : "invalid";
  const ft = parseCruiseLevel(s);
  return ft != null && ft > 0 ? ft : "invalid";
}
