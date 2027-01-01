/** 横向导航在窄屏下容纳不下全部项时，把当前项滚动到可视区域中间。 */
export function scrollActiveItemIntoView(container: HTMLElement, selector: string): void {
  const active = container.querySelector<HTMLElement>(selector);
  if (!active) return;

  const containerRect = container.getBoundingClientRect();
  const activeRect = active.getBoundingClientRect();
  if (activeRect.left >= containerRect.left && activeRect.right <= containerRect.right) return;

  const target = container.scrollLeft
    + activeRect.left - containerRect.left
    - (container.clientWidth - activeRect.width) / 2;
  container.scrollTo({ left: Math.max(0, target), behavior: 'smooth' });
}
