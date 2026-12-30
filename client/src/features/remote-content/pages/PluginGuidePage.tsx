import type { SectionId } from '../../../shared/types/navigation';
import { PageHeader } from '../../../shared/ui/primitives';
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
    capability: '使用帮助',
    desktop: '插件自带入口或说明',
    web: '使用文档（使用 / 配置）',
    section: 'docs-usage',
    actionLabel: '查看文档',
  },
  {
    capability: '问题反馈',
    desktop: '插件市场或社区反馈',
    web: '问题FAQ（提交问题与回复）',
    section: 'faq',
    actionLabel: '去反馈',
  },
  {
    capability: '公告与版本信息',
    desktop: '公告、更新日志弹窗',
    web: '服务与资源 → 公告 / 更新日志',
    section: 'notices',
    actionLabel: '查看公告',
  },
];

export default function PluginGuidePage({ onSectionChange }: PluginGuidePageProps) {
  return (
    <div className={`${pageShell} remote-content-page remote-plugin-page`}>
      <PageHeader
        title="插件说明"
        subtitle="桌面客户端的插件市场不移植到 Web 版；以下说明差异与 Web 版保留的替代入口。"
      />

      <div className="remote-content-scroll">
        <section className="remote-plugin-hero">
          <strong>结论：桌面插件不在 Web 版运行</strong>
          <p>
            桌面客户端插件以 Node CommonJS 模块安装在本机用户目录，由 Electron Main 进程直接 <code>require</code>{' '}
            加载，并可调用 BrowserWindow、ipcMain、本地文件系统和桌面任务服务。Web 版是多人共用的 Fastify 服务，
            没有 Electron 运行时，也不能把任意第三方 Node 模块加载进服务器进程，因此判定为「不移植」。
          </p>
          <p>
            Web 版保留实际可用的替代路径：模型与解析走系统设置，帮助走使用文档，问题走问题FAQ，
            产品公告与版本记录走本菜单的「公告」「更新日志」。本页仅提供说明，不提供安装、卸载或执行插件的入口。
          </p>
        </section>

        <section className="remote-plugin-section">
          <div className="remote-plugin-section-head">
            <span className="section-kicker">代码依据</span>
            <h3>桌面插件依赖的运行时能力</h3>
          </div>
          <ul className="remote-plugin-evidence">
            <li><code>client/electron/services/pluginService.cjs</code>：从 ZIP 解压、校验 <code>manifest.json</code> / <code>main.cjs</code>，写入 <code>userData/plugins</code>，并通过 <code>require(mainPath)</code> 激活插件。</li>
            <li><code>client/electron/services/pluginContext.cjs</code>：向插件暴露 Electron 的 <code>BrowserWindow</code>、<code>ipcMain</code>，以及本机配置、任务、Agent 工作区服务。</li>
            <li><code>client/electron/ipc/pluginIpc.cjs</code>：安装、卸载、启用、禁用、更新、打开配置窗口与配置读写等 IPC，全部属于 Electron Main 能力。</li>
            <li><code>client/src/features/plugins/pages/PluginsPage.tsx</code>：页面全部通过 <code>window.yibiao.plugins.*</code> 操作，Web 桥接层没有该能力，也不应加载本地代码。</li>
          </ul>
        </section>

        <section className="remote-plugin-section">
          <div className="remote-plugin-section-head">
            <span className="section-kicker">Web 替代路径</span>
            <h3>桌面插件能力对应的 Web 功能</h3>
          </div>
          <div className="remote-plugin-table-wrap">
            <table className="remote-plugin-table">
              <thead>
                <tr>
                  <th>能力</th>
                  <th>桌面</th>
                  <th>Web 版</th>
                  <th>入口</th>
                </tr>
              </thead>
              <tbody>
                {alternativeRows.map((row) => (
                  <tr key={row.capability}>
                    <td>{row.capability}</td>
                    <td>{row.desktop}</td>
                    <td>{row.web}</td>
                    <td>
                      <button
                        type="button"
                        className="secondary-action"
                        onClick={() => onSectionChange?.(row.section)}
                      >
                        {row.actionLabel}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="remote-plugin-section remote-plugin-note">
          <p>
            部署侧如需扩展 Web 版功能，应通过服务端版本发布完成，而不是安装客户端插件。
            如果某个桌面插件提供了模型、解析或工具能力，请先查看原始插件说明，在 Web 版对应设置中寻找等价配置；
            无法覆盖的能力可以通过问题FAQ提出需求。
          </p>
        </section>
      </div>
    </div>
  );
}
