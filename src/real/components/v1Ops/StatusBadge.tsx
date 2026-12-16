import React from 'react';
import { useInternalLanguage } from '../../internalLanguage';

export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'orange';

const TONE_CLASS: Record<StatusTone, string> = {
  neutral: 'border-slate-200 bg-slate-100 text-slate-700',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-800',
  warning: 'border-amber-200 bg-amber-50 text-amber-900',
  danger: 'border-rose-200 bg-rose-50 text-rose-800',
  info: 'border-sky-200 bg-sky-50 text-sky-800',
  orange: 'border-orange-200 bg-orange-50 text-orange-900',
};

const DOT_CLASS: Record<StatusTone, string> = {
  neutral: 'bg-slate-400',
  success: 'bg-emerald-500',
  warning: 'bg-amber-500',
  danger: 'bg-rose-500',
  info: 'bg-sky-500',
  orange: 'bg-[var(--orange)]',
};

interface AutoStatus {
  tone: StatusTone;
  en: string;
  zh: string;
}

const AUTO: Record<string, AutoStatus> = {
  active: { tone: 'success', en: 'Active', zh: '启用' },
  ACTIVE: { tone: 'success', en: 'Active', zh: '启用' },
  suspended: { tone: 'danger', en: 'Suspended', zh: '已停用' },
  SUSPENDED: { tone: 'danger', en: 'Suspended', zh: '已停用' },
  PENDING: { tone: 'warning', en: 'Pending', zh: '待处理' },
  APPROVED: { tone: 'success', en: 'Approved', zh: '已通过' },
  REJECTED: { tone: 'danger', en: 'Rejected', zh: '已拒绝' },
  CANCELLED: { tone: 'neutral', en: 'Cancelled', zh: '已取消' },
  EXECUTED: { tone: 'success', en: 'Executed', zh: '已执行' },
  DELETE: { tone: 'danger', en: 'Delete', zh: '逻辑删除' },
  ARCHIVE: { tone: 'info', en: 'Archive', zh: '归档' },
  soft_deleted: { tone: 'danger', en: 'Deleted', zh: '已删除' },
  archived: { tone: 'info', en: 'Archived', zh: '已归档' },
  enrolled: { tone: 'success', en: '2FA enabled', zh: '已启用两步验证' },
  verified: { tone: 'success', en: 'Verified', zh: '已验证' },
  verify_required: { tone: 'warning', en: 'Verification required', zh: '需验证' },
  enrollment_required: { tone: 'warning', en: 'Setup required', zh: '需绑定' },
  not_required: { tone: 'neutral', en: 'Not required', zh: '无需' },
  mandatory: { tone: 'orange', en: 'Required', zh: '必达' },
  mandatory_category_locked: { tone: 'orange', en: 'Required', zh: '必达' },
  overdue: { tone: 'danger', en: 'Overdue', zh: '已超期' },
  due_soon: { tone: 'warning', en: 'Due soon', zh: '即将到期' },
  normal: { tone: 'neutral', en: 'Normal', zh: '正常' },
  unread: { tone: 'orange', en: 'Unread', zh: '未读' },
  read: { tone: 'neutral', en: 'Read', zh: '已读' },
  admin: { tone: 'danger', en: 'Highest admin', zh: '最高管理员' },
  business_admin: { tone: 'info', en: 'Business manager', zh: '业务经理' },
  sales: { tone: 'neutral', en: 'Sales', zh: '业务员' },
  auditor: { tone: 'neutral', en: 'Auditor', zh: '审计' },
  sales_writer: { tone: 'neutral', en: 'Sales writer', zh: '销售写' },
  customer: { tone: 'neutral', en: 'Customer', zh: '客户' },
  revoked: { tone: 'danger', en: 'Revoked', zh: '已撤销' },
  REVOKED: { tone: 'danger', en: 'Revoked', zh: '已撤销' },
  FAILED: { tone: 'danger', en: 'Failed', zh: '失败' },
  DELIVERED: { tone: 'success', en: 'Delivered', zh: '已送达' },
  READY: { tone: 'info', en: 'Ready', zh: '就绪' },
};

const ROLE_LABELS: Record<string, { en: string; zh: string }> = {
  admin: { en: 'Highest admin', zh: '最高管理员' },
  business_admin: { en: 'Business manager', zh: '业务经理' },
  sales: { en: 'Sales', zh: '业务员' },
  auditor: { en: 'Auditor', zh: '审计' },
  sales_writer: { en: 'Sales writer', zh: '销售写' },
  customer: { en: 'Customer', zh: '客户' },
};

export interface StatusBadgeProps {
  /** Raw enum value (e.g. PENDING, active, ARCHIVED). */
  value: string;
  /** Localized display label; when omitted a built-in en/zh mapping is used. */
  label?: string;
  tone?: StatusTone;
  size?: 'sm' | 'md';
  withDot?: boolean;
  kind?: string;
  testId?: string;
  className?: string;
}

/**
 * Shared V1 status badge: maps known account/request/delete/MFA enums to a
 * consistent tone and localized label. Unknown values render neutrally.
 */
export const StatusBadge: React.FC<StatusBadgeProps> = ({
  value,
  label,
  tone,
  size = 'sm',
  withDot = false,
  testId,
  className = '',
}) => {
  const { language } = useInternalLanguage();
  const auto = AUTO[value] ?? AUTO[value.toLowerCase()];
  const resolvedTone = tone ?? auto?.tone ?? 'neutral';
  const displayLabel = label ?? (auto ? (language === 'zh' ? auto.zh : auto.en) : value);
  return (
    <span
      data-testid={testId}
      data-status-value={value}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border font-bold leading-none ${
        size === 'md' ? 'px-2.5 py-1 text-[11px]' : 'px-2 py-1 text-[10px]'
      } ${TONE_CLASS[resolvedTone]} ${className}`}
    >
      {withDot && <span className={`h-1.5 w-1.5 rounded-full ${DOT_CLASS[resolvedTone]}`} aria-hidden="true" />}
      {displayLabel}
    </span>
  );
};

/** Localized role chip (admin / business_admin / sales / auditor / sales_writer). */
export const RoleBadge: React.FC<{ role: string; testId?: string }> = ({ role, testId }) => {
  const { language } = useInternalLanguage();
  const label = ROLE_LABELS[role];
  return (
    <StatusBadge
      value={role}
      label={label ? (language === 'zh' ? label.zh : label.en) : role}
      tone={AUTO[role]?.tone ?? 'neutral'}
      testId={testId}
    />
  );
};
