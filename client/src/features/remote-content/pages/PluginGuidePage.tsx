import type { SectionId } from '../../../shared/types/navigation';
import { Button, PageHeader } from '../../../shared/ui/primitives';
import { pageShell } from '../../../shared/ui/patterns';

interface PluginGuidePageProps {
  onSectionChange?: (section: SectionId) => void;
}

interface AlternativeRow {
  capability: string;
  desktop: string;
  web: string;
  section: SectionId;
  actionLabel: string;
}

const alternativeRows: AlternativeRow[] = [
  {
    capability: '模型接入',
    desktop: '由系统设置配置，或由插件提供能力',
    web: '系统设置 → 文本模型 / 生图模型',
    section: 'settings',
    actionLabel: '打开设置',
  },
  {
    capability: '文件解析',
    desktop: '由系统设置配置，或由插件提供能力',
    web: '系统设置 → 文件解析',
    section: 'settings',
    actionLabel: '打开设置',
  },
  {
    capability: '智能体与自动化',
    desktop: '插件可接入桌面任务与 Agent 服务',
    web: '系统设置 → 智能体配置；标书生成流程',
    section: 'settings',
    actionLabel: '打开设置',
  },
  {
    capability: '公告与版本信息',
    desktop: '公告、更新日志弹窗',
    web: '服务与资源 → 公告 / 更新日志',
    section: 'notices',
    actionLabel: '查看公告',
  },
  {
    capability: '资料与工具',
    desktop: '插件或精选资源入口',
    web: '服务与资源 → 精选资源',
    section: 'featured-resources',
    actionLabel: '查看资源',
  },
];

const kickerClass = 'text-[11px] font-semibold tracking-[0.08em] text-ink-muted';
const sectionClass = 'rounded-lg border border-line bg-surface p-5 shadow-[0_1px_2px_rgba(15,23,42,0.04)]';
const codeClass = 'rounded bg-surface-subtle px-1 py-0.5 font-mono text-xs text-ink';

export default function PluginGuidePage({ onSectionChange }: PluginGuidePageProps) {
  return (
    <div className={pageShell}>
      <PageHeader
        title="插件说明"
        subtitle="桌面客户端的插件市场不移植到 Web 版；以下说明差异与 Web 版保留的替代入口。"
      />

      <section className={sectionClass}>
        <h2 className="m-0 text-base font-semibold leading-6 text-ink">结论：桌面插件不在 Web 版运行</h2>
        <div className="mt-3 flex flex-col gap-3 text-[13px] leading-6 text-ink-secondary">
          <p className="m-0">
            桌面客户端插件以 Node CommonJS 模块安装在本机用户目录，由 Electron Main 进程直接 <code className={codeClass}>require</code>{' '}
            加载，并可调用 BrowserWindow、ipcMain、本地文件系统和桌面任务服务。Web 版是多人共用的 Fastify 服务，
            没有 Electron 运行时，也不能把任意第三方 Node 模块加载进服务器进程，因此判定为「不移植」。
          </p>
          <p className="m-0">
            Web 版保留实际可用的替代路径：模型与解析走系统设置，产品公告、版本记录与精选资源走本菜单的
            「公告」「更新日志」「精选资源」。使用文档与问题 FAQ 入口已随本次界面重构下线，如遇使用问题请联系部署管理员。
            本页仅提供说明，不提供安装、卸载或执行插件的入口。
          </p>
        </div>
      </section>

      <section className={sectionClass}>
        <span className={kickerClass}>代码依据</span>
        <h2 className="m-0 mt-1 text-[15px] font-semibold leading-6 text-ink">桌面插件依赖的运行时能力</h2>
        <ul className="mb-0 mt-3 flex list-disc flex-col gap-2 pl-5 text-[13px] leading-6 text-ink-secondary">
          <li><code className={codeClass}>client/electron/services/pluginService.cjs</code>：从 ZIP 解压、校验 <code className={codeClass}>manifest.json</code> / <code className={codeClass}>main.cjs</code>，写入 <code className={codeClass}>userData/plugins</code>，并通过 <code className={codeClass}>require(mainPath)</code> 激活插件。</li>
          <li><code className={codeClass}>client/electron/services/pluginContext.cjs</code>：向插件暴露 Electron 的 <code className={codeClass}>BrowserWindow</code>、<code className={codeClass}>ipcMain</code>，以及本机配置、任务、Agent 工作区服务。</li>
          <li><code className={codeClass}>client/electron/ipc/pluginIpc.cjs</code>：安装、卸载、启用、禁用、更新、打开配置窗口与配置读写等 IPC，全部属于 Electron Main 能力。</li>
          <li><code className={codeClass}>client/src/features/plugins/pages/PluginsPage.tsx</code>：页面全部通过 <code className={codeClass}>window.yibiao.plugins.*</code> 操作，Web 桥接层没有该能力，也不应加载本地代码。</li>
        </ul>
      </section>

      <section className={sectionClass}>
        <span className={kickerClass}>Web 替代路径</span>
        <h2 className="m-0 mt-1 text-[15px] font-semibold leading-6 text-ink">桌面插件能力对应的 Web 功能</h2>
        <div className="mt-4 overflow-x-auto rounded-lg border border-line">
          <table className="w-full min-w-[760px] border-collapse text-left text-[13px]">
            <thead className="bg-surface-subtle">
              <tr>
                <th className="border-b border-line px-4 py-2.5 text-xs font-semibold text-ink-secondary">能力</th>
                <th className="border-b border-line px-4 py-2.5 text-xs font-semibold text-ink-secondary">桌面</th>
                <th className="border-b border-line px-4 py-2.5 text-xs font-semibold text-ink-secondary">Web 版</th>
                <th className="border-b border-line px-4 py-2.5 text-xs font-semibold text-ink-secondary">入口</th>
              </tr>
            </thead>
            <tbody>
              {alternativeRows.map((row) => (
                <tr key={row.capability} className="border-b border-line last:border-b-0">
                  <td className="px-4 py-3 align-top font-medium text-ink">{row.capability}</td>
                  <td className="px-4 py-3 align-top text-ink-secondary">{row.desktop}</td>
                  <td className="px-4 py-3 align-top text-ink-secondary">{row.web}</td>
                  <td className="px-4 py-3 align-top">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!onSectionChange}
                      onClick={() => onSectionChange?.(row.section)}
                    >
                      {row.actionLabel}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className={`${sectionClass} text-[13px] leading-6 text-ink-secondary`}>
        <p className="m-0">
          部署侧如需扩展 Web 版功能，应通过服务端版本发布完成，而不是安装客户端插件。
          如果某个桌面插件提供了模型、解析或工具能力，请先查看原始插件说明，在 Web 版对应设置中寻找等价配置；
          无法覆盖的能力请联系部署管理员或使用部署方提供的反馈渠道。
        </p>
      </section>
    </div>
  );
}
