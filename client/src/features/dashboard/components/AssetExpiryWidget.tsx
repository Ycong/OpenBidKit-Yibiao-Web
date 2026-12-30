// 仪表盘：资质到期聚合卡片。跨公司/工具库（资产级）+ 人员库（证书级）列出最近到期/已过期项。
// 两源归一为 {label, sub, section, daysUntil}，按 daysUntil 排序取前 6。行可点击跳转到对应库。
import { useEffect } from 'react';
import {
  useExpiringAssets,
  type AssetLibraryId,
  type AssetExpiringItem,
} from '../../asset-library/api/assetLibrary';
import { useExpiringPersonnel } from '../../personnel/api/personnel';
import { Badge, Card, CardBody, CardHeader, EmptyState } from '../../../shared/ui/primitives';
import type { SectionId } from '../../../shared/types/navigation';

interface AssetExpiryWidgetProps {
  onSectionChange: (section: SectionId) => void;
  onCountChange?: (count: number) => void;
}

const LIBRARY_LABEL: Record<AssetLibraryId, string> = {
  tool: '工具模板库',
  company: '公司资质库',
  personnel: '人员资质库',
};

const LIBRARY_SECTION: Record<AssetLibraryId, SectionId> = {
  tool: 'tool-asset-library',
  company: 'company-qualification-library',
  personnel: 'personnel-qualification-library',
};

interface NormalizedItem {
  key: string;
  label: string;
  sub: string;
  section: SectionId;
  daysUntil: number;
}

function AssetExpiryWidget({ onSectionChange, onCountChange }: AssetExpiryWidgetProps) {
  const { data: assetData, isLoading: assetLoading } = useExpiringAssets(30);
  const { data: personnelData, isLoading: personnelLoading } = useExpiringPersonnel(30);

  const assetItems: NormalizedItem[] = (assetData ?? []).map((item: AssetExpiringItem) => {
    const lib = item.library as AssetLibraryId;
    return {
      key: `asset-${item.library}-${item.id}`,
      label: item.name,
      sub: LIBRARY_LABEL[lib],
      section: LIBRARY_SECTION[lib],
      daysUntil: item.daysUntil,
    };
  });

  const personnelItems: NormalizedItem[] = (personnelData ?? []).map((item) => ({
    key: `personnel-${item.certId}`,
    label: `${item.profileName} · ${item.certName}`,
    sub: '人员资质库',
    section: 'personnel-qualification-library',
    daysUntil: item.daysUntil,
  }));

  const merged = [...assetItems, ...personnelItems].sort((a, b) => a.daysUntil - b.daysUntil);
  const items = merged.slice(0, 6);
  const isLoading = assetLoading || personnelLoading;
  const expiredCount = merged.filter((i) => i.daysUntil < 0).length;
  const expiringCount = merged.length - expiredCount;

  useEffect(() => {
    onCountChange?.(merged.length);
  }, [merged.length, onCountChange]);

  return (
    <Card>
      <CardHeader
        title="资质到期预警"
        actions={(
          <div className="flex gap-1">
            {expiringCount > 0 ? <Badge tone="warning">临期 {expiringCount}</Badge> : null}
            {expiredCount > 0 ? <Badge tone="danger">已过期 {expiredCount}</Badge> : null}
          </div>
        )}
      />
      <CardBody className="p-2">
        {!isLoading && merged.length === 0 ? (
          <EmptyState title="暂无临期资质" description="30 天内到期的公司、工具与人员资质会显示在这里。" />
        ) : (
          <ul className="flex flex-col gap-0.5">
            {items.map((item) => {
              const tone = item.daysUntil < 0 ? 'danger' : 'warning';
              const text = item.daysUntil < 0
                ? `已过期 ${Math.abs(item.daysUntil)} 天`
                : item.daysUntil === 0
                  ? '今日到期'
                  : `${item.daysUntil} 天后到期`;
              return (
                <li key={item.key}>
                  <button
                    type="button"
                    onClick={() => onSectionChange(item.section)}
                    className="flex w-full flex-col gap-1 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-surface-subtle"
                  >
                    <span className="truncate text-[13px] font-medium text-ink" title={item.label}>{item.label}</span>
                    <span className="flex items-center justify-between gap-2">
                      <small className="truncate text-xs text-ink-muted">{item.sub}</small>
                      <Badge tone={tone} className="shrink-0">{text}</Badge>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </CardBody>
    </Card>
  );
}

export default AssetExpiryWidget;
