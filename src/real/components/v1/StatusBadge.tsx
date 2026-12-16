import React from 'react';

export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'orange' | 'danger';

export type StatusKind =
  | 'publish'
  | 'sku'
  | 'inventory'
  | 'discrepancy'
  | 'freeze'
  | 'import'
  | 'importBatch'
  | 'source'
  | 'imageAction'
  | 'priceSource'
  | 'approvalKind'
  | 'pricingMode'
  | 'generic';

export interface StatusBadgeProps {
  kind?: StatusKind;
  value?: string;
  /** Explicit label overrides the built-in mapping. */
  label?: React.ReactNode;
  tone?: StatusTone;
  language?: 'en' | 'zh';
  size?: 'sm' | 'md';
  withDot?: boolean;
  testId?: string;
  className?: string;
}

const TONE_CLASS: Record<StatusTone, string> = {
  neutral: 'border-slate-200 bg-slate-100 text-slate-700',
  info: 'border-sky-200 bg-sky-50 text-sky-800',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  warning: 'border-amber-200 bg-amber-50 text-amber-900',
  orange: 'border-orange-200 bg-orange-50 text-orange-900',
  danger: 'border-rose-200 bg-rose-50 text-rose-800',
};

const DOT_CLASS: Record<StatusTone, string> = {
  neutral: 'bg-slate-500',
  info: 'bg-sky-700',
  success: 'bg-emerald-700',
  warning: 'bg-amber-700',
  orange: 'bg-orange-700',
  danger: 'bg-rose-700',
};

interface Mapping {
  tone: StatusTone;
  en: string;
  zh: string;
}

const MAP: Record<Exclude<StatusKind, 'generic'>, Record<string, Mapping>> = {
  publish: {
    published: { tone: 'success', en: 'Published', zh: '已发布' },
    draft: { tone: 'neutral', en: 'Draft', zh: '草稿' },
    true: { tone: 'success', en: 'Published', zh: '已发布' },
    false: { tone: 'neutral', en: 'Draft', zh: '草稿' },
  },
  sku: {
    active: { tone: 'success', en: 'Active', zh: '启用' },
    discontinued: { tone: 'neutral', en: 'Discontinued', zh: '停用' },
  },
  inventory: {
    normal: { tone: 'success', en: 'Normal', zh: '正常' },
    frozen: { tone: 'orange', en: 'Sales frozen', zh: '销售冻结' },
    discrepancy: { tone: 'warning', en: 'Discrepancy open', zh: '存在差异' },
  },
  discrepancy: {
    OPEN: { tone: 'warning', en: 'Open', zh: '待处理' },
    RESOLVED: { tone: 'success', en: 'Resolved', zh: '已处理' },
    DISMISSED: { tone: 'neutral', en: 'Dismissed', zh: '已关闭' },
  },
  freeze: {
    ACTIVE: { tone: 'orange', en: 'Sales frozen', zh: '冻结中' },
    RELEASED: { tone: 'success', en: 'Released', zh: '已释放' },
  },
  import: {
    CREATE: { tone: 'success', en: 'Create', zh: '新增' },
    UPDATE: { tone: 'info', en: 'Update', zh: '更新' },
    NO_CHANGE: { tone: 'neutral', en: 'Unchanged', zh: '无变化' },
    ERROR: { tone: 'danger', en: 'Error', zh: '错误' },
    SKIP: { tone: 'neutral', en: 'Skip', zh: '跳过' },
  },
  importBatch: {
    PREVIEWED: { tone: 'info', en: 'Previewed', zh: '已预览' },
    COMMITTED: { tone: 'success', en: 'Committed', zh: '已提交' },
    FAILED: { tone: 'danger', en: 'Failed', zh: '失败' },
    CANCELLED: { tone: 'neutral', en: 'Cancelled', zh: '已取消' },
  },
  source: {
    MANUAL: { tone: 'neutral', en: 'Manual', zh: '手动' },
    IMPORT: { tone: 'info', en: 'Import', zh: '导入' },
    IMAGE_WORKBENCH: { tone: 'info', en: 'Image workbench', zh: '图片工作台' },
    PUBLISH: { tone: 'success', en: 'Publish', zh: '发布' },
    SYSTEM: { tone: 'neutral', en: 'System', zh: '系统' },
  },
  priceSource: {
    base_price: { tone: 'neutral', en: 'Base price', zh: '基础价' },
    tier_discount: { tone: 'info', en: 'Tier discount', zh: '等级折扣' },
    promotion: { tone: 'orange', en: 'Promotion', zh: '促销' },
    tier_promotion: { tone: 'orange', en: 'Tier + promotion', zh: '等级折扣 + 促销' },
    manual_override: { tone: 'warning', en: 'Manual override', zh: '人工改价' },
    base_reference: { tone: 'neutral', en: 'Base reference', zh: '基础参考价' },
  },
  approvalKind: {
    PRICE_CHANGE: { tone: 'info', en: 'Price change approval', zh: '改价审批' },
    BELOW_FLOOR: { tone: 'danger', en: 'Below-floor approval', zh: '低于底价审批' },
  },
  pricingMode: {
    v1_engine: { tone: 'info', en: 'Engine pricing', zh: '引擎定价' },
    base_reference: { tone: 'neutral', en: 'Base reference', zh: '基础参考价' },
  },
  imageAction: {
    UPLOADED: { tone: 'success', en: 'Uploaded', zh: '已上传' },
    BOUND: { tone: 'success', en: 'Bound', zh: '已绑定' },
    UNBOUND: { tone: 'neutral', en: 'Unbound', zh: '已解绑' },
    REPLACED: { tone: 'info', en: 'Replaced', zh: '已替换' },
    PRIMARY_CHANGED: { tone: 'info', en: 'Primary changed', zh: '主图变更' },
    REORDERED: { tone: 'info', en: 'Reordered', zh: '已排序' },
    REMOVED: { tone: 'danger', en: 'Removed', zh: '已删除' },
    RESTORED: { tone: 'info', en: 'Restored', zh: '已恢复' },
    METADATA_CHANGED: { tone: 'info', en: 'Metadata changed', zh: '元数据变更' },
  },
};

export function statusMapping(
  kind: StatusKind,
  value: string | undefined,
  language: 'en' | 'zh' = 'en'
): { tone: StatusTone; label: string } {
  if (kind === 'generic' || value === undefined) {
    return { tone: 'neutral', label: language === 'zh' ? '状态更新中' : 'Status updating' };
  }
  const mapping = MAP[kind][value];
  if (!mapping) {
    return { tone: 'neutral', label: language === 'zh' ? '状态更新中' : 'Status updating' };
  }
  return { tone: mapping.tone, label: language === 'zh' ? mapping.zh : mapping.en };
}

/** Status pill with semantic tone + text (never colour alone). */
export const StatusBadge: React.FC<StatusBadgeProps> = ({
  kind = 'generic',
  value,
  label,
  tone,
  language = 'en',
  size = 'sm',
  withDot = true,
  testId,
  className = '',
}) => {
  const mapped = statusMapping(kind, value, language);
  const finalTone = tone ?? mapped.tone;
  const text = label ?? mapped.label;
  return (
    <span
      data-testid={testId}
      data-tone={finalTone}
      className={`inline-flex max-w-full items-center gap-1.5 rounded-full border font-bold ${
        size === 'sm' ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]'
      } ${TONE_CLASS[finalTone]} ${className}`}
    >
      {withDot && <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_CLASS[finalTone]}`} />}
      <span className="truncate">{text}</span>
    </span>
  );
};
