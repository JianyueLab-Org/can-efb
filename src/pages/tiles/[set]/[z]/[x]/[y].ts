import type { APIRoute } from "astro";
import { vfrTilesDir } from "@/lib/config";
import { parseTileRequest, tileResponse } from "@/server/tiles";

/**
 * VFR 地面瓦片。公开数据，不问会话（`middleware.ts` 的 `isUnguarded`），由
 * Cloudflare 边缘缓存。规则在 `src/server/tiles.ts`。
 */
export const prerender = false;

export const GET: APIRoute = async ({ params }) => {
  const req = parseTileRequest(params.set, params.z, params.x, params.y);
  if (!req) {
    return Response.json(
      { error: "bad_tile", message: "瓦片地址不合法。" },
      { status: 400 },
    );
  }
  return tileResponse(req, vfrTilesDir());
};
