/**
 * VFR 地面瓦片 Worker：路由 `efb.ceruleanavi.net/tiles/*`，读 R2 桶 `can-efb-tiles`。
 * 规则在 `tiles.ts`。
 */
import { handleTile, type TileBucket } from "./tiles";

interface Env {
  TILES: TileBucket;
}

export default {
  fetch(request, env, ctx) {
    return handleTile(request, env.TILES, caches.default, (p) =>
      ctx.waitUntil(p),
    );
  },
} satisfies ExportedHandler<Env>;
