import { useEffect, useState } from 'react';
import type { DeveloperTextTokenStats } from '../../../shared/types/ipc';

const emptyStats: DeveloperTextTokenStats = {
  request_count: 0,
  input_tokens: 0,
  output_tokens: 0,
  total_tokens: 0,
  cached_tokens: 0,
  cache_ratio: 0,
};

function formatInteger(value: number) {
  return Math.max(0, Math.floor(Number(value) || 0)).toLocaleString('zh-CN');
}

function formatPercent(value: number) {
  const percent = (Number(value) || 0) * 100;
  return `${percent.toFixed(percent >= 10 ? 1 : 2)}%`;
}

function DeveloperTokenStatsWindow() {
  const [stats, setStats] = useState<DeveloperTextTokenStats>(emptyStats);

  useEffect(() => {
    // 透明小窗依赖根节点透明背景：用 Tailwind 工具类替代已删除的兼容类，卸载时还原。
    const root = document.getElementById('root');
    const transparentTargets = [document.documentElement, document.body, root].filter(
      (element): element is HTMLElement => element instanceof HTMLElement,
    );
    transparentTargets.forEach((element) => element.classList.add('bg-transparent'));

    let mounted = true;
    void window.yibiao?.developerTokenStats.get()
      .then((nextStats) => {
        if (mounted && nextStats) {
          setStats(nextStats);
        }
      })
      .catch((error) => {
        if (mounted) {
          console.warn(error instanceof Error ? error.message : '读取 Token 统计失败');
        }
      });

    const unsubscribe = window.yibiao?.developerTokenStats.onChanged((nextStats) => {
      setStats(nextStats);
    }) ?? (() => undefined);

    return () => {
      mounted = false;
      unsubscribe();
      transparentTargets.forEach((element) => element.classList.remove('bg-transparent'));
    };
  }, []);

  const resetStats = async () => {
    try {
      const nextStats = await window.yibiao?.developerTokenStats.reset();
      setStats(nextStats || emptyStats);
    } catch (error) {
      console.warn(error instanceof Error ? error.message : '重置 Token 统计失败');
    }
  };

  const statItems = [
    { label: '输入 Token', value: formatInteger(stats.input_tokens), toneClass: 'bg-brand-subtle' },
    { label: '输出 Token', value: formatInteger(stats.output_tokens), toneClass: 'bg-[var(--status-info-bg)]' },
    { label: '总 Token', value: formatInteger(stats.total_tokens), toneClass: 'bg-surface-subtle' },
    { label: '缓存 Token', value: formatInteger(stats.cached_tokens), toneClass: 'bg-[var(--status-success-bg)]' },
    { label: '缓存比例', value: formatPercent(stats.cache_ratio), toneClass: 'bg-[var(--status-warning-bg)]' },
    { label: '请求次数', value: formatInteger(stats.request_count), toneClass: 'bg-surface-subtle' },
  ];

  return (
    <main className="grid h-screen w-screen place-items-stretch bg-transparent p-0 text-ink">
      <section className="flex min-h-0 flex-col gap-3 overflow-hidden rounded-lg border border-line bg-surface p-4 shadow-[inset_0_1px_0_var(--bg-surface-subtle)] backdrop-blur-[22px] backdrop-saturate-[1.25] [-webkit-app-region:drag]">
        <header className="flex items-start justify-between gap-3">
          <div>
            <span className="mb-0.5 block text-[10px] font-extrabold uppercase tracking-[0.16em] text-ink-secondary">Developer Overlay</span>
            <h1 className="m-0 text-[22px] font-semibold leading-[1.1] text-ink">Token 统计</h1>
          </div>
          <div className="flex flex-none gap-2 [-webkit-app-region:no-drag]">
            <button type="button" className="h-[30px] rounded-full border border-line bg-surface-subtle px-2.5 text-xs font-bold text-ink-secondary transition-colors hover:bg-line/60 hover:text-ink" onClick={resetStats}>重置</button>
            <button type="button" aria-label="关闭 Token 统计小窗" className="h-[30px] w-[30px] rounded-full border border-line bg-surface-subtle p-0 text-lg leading-none text-ink-secondary transition-colors hover:bg-line/60 hover:text-ink" onClick={() => window.close()}>×</button>
          </div>
        </header>

        <div className="grid min-h-0 grid-cols-2 gap-[9px]">
          {statItems.map((item) => (
            <div className={`min-w-0 rounded-lg border border-line p-[11px_12px] ${item.toneClass}`} key={item.label}>
              <span className="mb-1.5 block text-[11px] text-ink-secondary">{item.label}</span>
              <strong className="block truncate text-[21px] leading-[1.05] text-ink">{item.value}</strong>
            </div>
          ))}
        </div>

      </section>
    </main>
  );
}

export default DeveloperTokenStatsWindow;
