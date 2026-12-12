import { describe, expect, test } from "bun:test";
import { useLayerNotice } from "@/components/map/useLayerNotice";

/**
 * 被拒是 can-db 的事。实时那层走 can-fsd、情报区是随站发的文件，都不看 aipAccess ——
 * 拿 can-db 的拒绝去压它们的失败提示，就是把「没取到」画成「没有」：飞机停在 30 秒前
 * 的位置，而角上一个字都不说。
 */
describe("useLayerNotice", () => {
  test("被拒过之后，实时那层没取到照样说", () => {
    const n = useLayerNotice("denied");
    n.noteDenied();
    n.noteFailure("live");
    expect(n.failures.value).toEqual(["live"]);
  });

  test("实时那层的失败提示挂着时被拒，提示留着", () => {
    const n = useLayerNotice("denied");
    n.noteFailure("live");
    n.noteDenied();
    expect(n.failures.value).toEqual(["live"]);
  });

  test("被拒过之后，can-db 那几层的失败不再挂重试", () => {
    const n = useLayerNotice("denied");
    n.noteDenied();
    n.noteFailure("navaids");
    expect(n.failures.value).toEqual([]);
  });

  test("can-db 那一层的失败提示挂着时被拒，提示撤掉，别的留着", () => {
    const n = useLayerNotice("denied");
    n.noteFailure("airways");
    n.noteFailure("weather");
    n.noteDenied();
    expect(n.failures.value).toEqual(["weather"]);
  });

  test("大洋航迹走 can-db：被拒过之后它的失败也不挂重试", () => {
    const n = useLayerNotice("denied");
    n.noteDenied();
    n.noteFailure("oceanic");
    expect(n.failures.value).toEqual([]);
  });

  /** 以前只记最近一次：datafeed 失败把降水的失败盖掉，降水就安静地关着。 */
  test("同时失败的几层都记着；重试一层只撤那一层", () => {
    const n = useLayerNotice("denied");
    n.noteFailure("weather");
    n.noteFailure("live");
    n.noteFailure("weather");
    expect(n.failures.value).toEqual(["weather", "live"]);
    n.clearFailure("live");
    expect(n.failures.value).toEqual(["weather"]);
  });

  test("权限那条压过按层的提示，之后的按层提示也不再出现", () => {
    const n = useLayerNotice("denied");
    n.setNotice("navaids", "empty navaids");
    n.setNotice("oceanic", "empty oceanic");
    expect(n.notices.value.map((x) => x.layer)).toEqual(["navaids", "oceanic"]);
    n.noteDenied();
    n.setNotice("airspace", "empty airspace");
    expect(n.notices.value).toEqual([{ layer: "denied", text: "denied" }]);
  });

  test("一层的提示撤掉不碰别的层", () => {
    const n = useLayerNotice("denied");
    n.setNotice("navaids", "a");
    n.setNotice("oceanic", "b");
    n.clearNotice("navaids");
    expect(n.notices.value).toEqual([{ layer: "oceanic", text: "b" }]);
  });
});
