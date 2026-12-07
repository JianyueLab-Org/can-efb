import { describe, expect, test } from "bun:test";
import { requestGen } from "@/lib/requestGen";

/**
 * 大洋航迹：请求 A 在路上，关了又开，B 先回来。A 晚到的回答（成功或失败）都不许动
 * B 的数据、开关和刷新表。
 */
describe("requestGen", () => {
  function layer() {
    const gen = requestGen();
    const state = { on: true, data: null as string | null, timer: true };
    async function load(result: Promise<string>) {
      const token = gen.next();
      try {
        const value = await result;
        if (!gen.isCurrent(token)) return;
        state.data = value;
      } catch {
        if (!gen.isCurrent(token)) return;
        state.on = false;
        state.data = null;
        state.timer = false;
      }
    }
    return { gen, state, load };
  }

  test("旧的成功被忽略", async () => {
    const { gen, state, load } = layer();
    let resolveA!: (v: string) => void;
    const a = load(new Promise((r) => (resolveA = r)));
    gen.invalidate(); // 关
    gen.invalidate(); // 开
    await load(Promise.resolve("B"));
    resolveA("A");
    await a;
    expect(state.data).toBe("B");
  });

  test("旧的失败被忽略：图层仍开，表仍在", async () => {
    const { gen, state, load } = layer();
    let rejectA!: (e: Error) => void;
    const a = load(new Promise((_, r) => (rejectA = r)));
    gen.invalidate();
    await load(Promise.resolve("B"));
    rejectA(new Error("A"));
    await a;
    expect(state).toEqual({ on: true, data: "B", timer: true });
  });

  test("当前的结果照常生效", async () => {
    const { state, load } = layer();
    await load(Promise.reject(new Error("x")));
    expect(state).toEqual({ on: false, data: null, timer: false });
    const ok = layer();
    await ok.load(Promise.resolve("C"));
    expect(ok.state.data).toBe("C");
  });
});
