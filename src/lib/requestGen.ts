/**
 * 请求代号：发请求时 `next()` 领一个号，回答到了先 `isCurrent(号)` 再落地。
 * 开关、卸载这类让在路上的请求作废的事调 `invalidate()`。
 *
 * 和 `aip.gen` 不同，这个号只归一个图层：`aip.gen` 只在受限汇编开关变化时加一，
 * 图层自己关了又开它不动，旧请求晚到的失败会把新数据清掉、关图层、停新表。
 */
export interface RequestGen {
  next(): number;
  invalidate(): void;
  isCurrent(token: number): boolean;
}

export function requestGen(): RequestGen {
  let current = 0;
  return {
    next: () => ++current,
    invalidate() {
      current++;
    },
    isCurrent: (token) => token === current,
  };
}
