/**
 * METAR 的风组，以及它在一条跑道上的顶风 / 侧风分量。
 *
 * 只解风组（`dddffGggKT` / `VRB` / `MPS`），不是 METAR 解码器。其余部分仍按原文显示。
 *
 * 风向是**真北**。跑道方向用两端坐标算出的真方位，不用 can-db 的磁航向 `hdg`，
 * 两者差一个磁差。
 */

export interface MetarWind {
  /** 真北方向，度。`VRB` 时为 null。 */
  direction: number | null;
  /** 节。 */
  speedKt: number;
  gustKt: number | null;
}

const MPS_TO_KT = 1.943844;

/** 一份 METAR 原文里的风组。没有风组、或写成 `/////` 时为 null。 */
export function parseMetarWind(
  raw: string | null | undefined,
): MetarWind | null {
  if (!raw) return null;
  for (const token of raw.trim().toUpperCase().split(/\s+/)) {
    const m = /^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)$/.exec(token);
    if (!m) continue;
    const factor = m[4] === "MPS" ? MPS_TO_KT : 1;
    const direction = m[1] === "VRB" ? null : Number(m[1]);
    if (direction !== null && direction > 360) return null;
    return {
      direction: direction === 360 ? 0 : direction,
      speedKt: Math.round(Number(m[2]) * factor),
      gustKt: m[3] ? Math.round(Number(m[3]) * factor) : null,
    };
  }
  return null;
}

export interface WindComponents {
  /** 正为顶风，负为顺风。节，四舍五入。 */
  headKt: number;
  /** 侧风大小，节。 */
  crossKt: number;
  /** 侧风从哪一侧来。无侧风时为 null。 */
  crossFrom: "left" | "right" | null;
}

/**
 * 风在一个跑道方向上的分量。
 *
 * `VRB` 没有方向，分量无从算起，返回 null —— 不当作零风。
 * 静风（0 kt）返回全零。
 */
export function windComponents(
  wind: MetarWind | null,
  runwayTrueBearing: number,
): WindComponents | null {
  if (!wind || !Number.isFinite(runwayTrueBearing)) return null;
  if (wind.speedKt === 0) return { headKt: 0, crossKt: 0, crossFrom: null };
  if (wind.direction === null) return null;
  const angle = ((wind.direction - runwayTrueBearing) * Math.PI) / 180;
  const head = Math.round(wind.speedKt * Math.cos(angle));
  const cross = wind.speedKt * Math.sin(angle);
  const crossKt = Math.round(Math.abs(cross));
  return {
    // `-0` 显示成 "-0"，收成 0。
    headKt: head === 0 ? 0 : head,
    crossKt,
    crossFrom: crossKt === 0 ? null : cross > 0 ? "right" : "left",
  };
}

/**
 * 顺风超过这么多节才按超限画、才在选的程序上提示。1–5 kt 的顺风很常见，管制按噪声
 * 或流量照样会用那条跑道，一律画成红色只会让人对红色麻木。分量按平均风，不算阵风。
 */
export const TAILWIND_LIMIT_KT = 5;

/** 一条跑道上风分量的分档：顶风、静风或正侧风、轻顺风（不超限）、顺风超限。 */
export type HeadwindTone = "head" | "calm" | "lightTail" | "tail";

export function headwindTone(headKt: number): HeadwindTone {
  if (headKt > 0) return "head";
  if (headKt === 0) return "calm";
  return -headKt > TAILWIND_LIMIT_KT ? "tail" : "lightTail";
}

/**
 * 此刻最顶风的那几条跑道。平行跑道真方位只差零点几度，顶风分量差不过 1 kt，
 * 算并列一起标。
 *
 * 没有一条是顶风（静风、`VRB`、没取到风）时返回空：那时没有「顶风跑道」，标一条出来
 * 就是替管制员拍板。
 */
export function intoWindRunways(
  rows: readonly { id: string; headKt: number | null }[],
): string[] {
  let best = 0;
  for (const r of rows)
    if (r.headKt != null && r.headKt > best) best = r.headKt;
  if (best <= 0) return [];
  return rows
    .filter((r) => r.headKt != null && r.headKt > 0 && best - r.headKt <= 1)
    .map((r) => r.id);
}

/**
 * 这几条跑道此刻是不是**全部**顺风超限。
 *
 * 有一条的分量不知道（null）就不下结论：不知道不是「顺风」，喊错了人会去换一条
 * 本来没问题的程序。空列表同理。
 */
export function allOverTailwind(heads: readonly (number | null)[]): boolean {
  return (
    heads.length > 0 && heads.every((h) => h != null && -h > TAILWIND_LIMIT_KT)
  );
}
