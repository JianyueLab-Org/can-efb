// @ts-check
import { defineConfig } from "astro/config";
import node from "@astrojs/node";
import vue from "@astrojs/vue";
import tailwindcss from "@tailwindcss/vite";
import { minifyJsonAssets } from "./scripts/vite-minify-json.mjs";

/**
 * 电子飞行包（EFB）。和 can-web / can-dev / can-radar 同一套形状：Astro SSR
 * （standalone Node 适配器）+ Vue 岛屿 + Tailwind v4。第四个站不要自己再发明
 * 一套构建。
 *
 * `output: "server"`：除 404 外每个页面都要登录，页面按**这名飞行员**渲染，而会话
 * 只存在于服务端 cookie 里，预渲染的页面拿不到。
 *
 * `security.checkOrigin: false` 的理由和 can-dev 逐字相同：Astro 从 `Host` 头
 * 推导本站 origin 再和浏览器的 `Origin` 比对，而这个站跑在 TLS 终止的反代后面，
 * 推出来的是 `http://…`、浏览器发的是 `https://…`，**永远对不上**，于是每一个
 * POST 都是 403。关掉不等于不检查：写操作的 Origin 要比对显式的
 * `PUBLIC_ORIGIN`（照抄 can-dev/src/lib/guard.ts），那个值反代动不了。
 */
export default defineConfig({
  output: "server",
  adapter: node({ mode: "standalone" }),
  integrations: [vue()],
  security: { checkOrigin: false },
  vite: {
    plugins: [tailwindcss(), minifyJsonAssets()],

    /**
     * can-ui 发的是**源码**（`.vue` / `.ts` / `.css`）而不是构建产物。代价是必须
     * 告诉 Vite 不要把它当外部依赖：不加这行，SSR 会去 `require` 一个 `.vue`
     * 文件，首屏直接 500。
     */
    ssr: { noExternal: ["@jianyuelab-org/can-ui"] },
  },
});
