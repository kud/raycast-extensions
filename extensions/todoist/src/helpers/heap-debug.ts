// TEMPORARY: heap probe for the menu-bar OOM investigation. Logs sizes and counts only, never content.
export function heap(label: string, extra: Record<string, number | string | undefined> = {}) {
  const m = process.memoryUsage();
  const mb = (n: number) => Math.round(n / 1048576);
  console.log(
    `[heap] ${label} used=${mb(m.heapUsed)}MB total=${mb(m.heapTotal)}MB rss=${mb(m.rss)}MB`,
    JSON.stringify(extra),
  );
}
