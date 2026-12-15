/**
 * Error mapping for the P09–P11/P16 internal ops surfaces.
 *
 * Internal UI is bilingual (en/zh) and may show a technical detail behind a
 * disclosure; customer UI must only show localized, controlled messages
 * (handled in customerSecurityMessages.ts). Unknown server errors fall back to
 * a generic localized summary, never to a raw stack or internal code as the
 * main message.
 */
import { AuthApiError } from '../../../auth/api';

type Translate = (en: string, zh?: string) => string;

const KNOWN: Record<string, { en: string; zh: string }> = {
  // Auth / 2FA / step-up
  invalid_credentials: {
    en: 'The password is incorrect.',
    zh: '当前密码不正确。',
  },
  invalid_mfa_code: {
    en: 'The verification code or recovery code is incorrect or has expired.',
    zh: '验证码或恢复码不正确，或已过期。',
  },
  mfa_required: {
    en: 'Two-step verification is required before continuing.',
    zh: '需要先完成两步验证才能继续。',
  },
  mfa_enrollment_required: {
    en: 'Two-step verification must be set up before continuing.',
    zh: '需要先绑定两步验证才能继续。',
  },
  mfa_already_enrolled: {
    en: 'Two-step verification is already enabled on this account.',
    zh: '此账户已启用两步验证。',
  },
  mfa_enrollment_expired: {
    en: 'This setup has expired. Reload and start again.',
    zh: '本次绑定已过期，请刷新页面后重新开始。',
  },
  mfa_not_enabled: {
    en: 'Two-step verification is not enabled on this account.',
    zh: '此账户尚未启用两步验证。',
  },
  internal_mfa_required: {
    en: 'Internal accounts cannot turn off two-step verification.',
    zh: '内部账户不能关闭两步验证。',
  },
  password_upgrade_required: {
    en: 'Change your password to at least 15 characters before turning off two-step verification.',
    zh: '关闭两步验证前，请先将密码修改为至少 15 位。',
  },
  weak_password: {
    en: 'The password does not meet the password policy. Check the requirements shown in the form.',
    zh: '密码不符合策略，请查看表单中的密码要求。',
  },
  rate_limited: {
    en: 'Too many attempts. Wait a few minutes and try again.',
    zh: '尝试次数过多，请等待几分钟后重试。',
  },
  step_up_required: {
    en: 'Re-authentication is required (or has expired). Please verify again.',
    zh: '需要再次认证（或认证已失效），请重新验证。',
  },
  step_up_invalid: {
    en: 'Re-authentication is invalid or has expired. Please verify again.',
    zh: '再次认证无效或已过期，请重新验证。',
  },
  step_up_expired: {
    en: 'Re-authentication has expired. Please verify again.',
    zh: '再次认证已过期，请重新验证。',
  },
  step_up_action_invalid: {
    en: 'This action is not registered for re-authentication.',
    zh: '该操作未注册再次认证。',
  },
  session_expired: {
    en: 'Your session has expired. Sign in again.',
    zh: '登录状态已过期，请重新登录。',
  },
  authentication_required: {
    en: 'Your session has expired. Sign in again.',
    zh: '登录状态已过期，请重新登录。',
  },
  forbidden: {
    en: 'Your account does not have permission to perform this action. Ask an administrator to grant the required permission.',
    zh: '当前账户没有执行该操作的权限，请联系管理员授予所需权限。',
  },
  // P10 employees / RBAC
  cannot_escalate: {
    en: 'Managers can only manage sales accounts and cannot grant roles or permissions. Only a highest administrator can do that.',
    zh: '业务经理只能管理业务员账户，不能授予角色或权限；仅最高管理员可执行。',
  },
  last_admin: {
    en: 'The last highest administrator cannot be suspended or stripped of the administrator role.',
    zh: '不能停用最后一个最高管理员，也不能移除其最高管理员角色。',
  },
  last_admin_protected: {
    en: 'The last highest administrator cannot be suspended or stripped of the administrator role.',
    zh: '不能停用最后一个最高管理员，也不能移除其最高管理员角色。',
  },
  cannot_modify_self: {
    en: 'You cannot perform this action on your own account.',
    zh: '不能对当前登录的本人账户执行此操作。',
  },
  duplicate_email: {
    en: 'This email address is already used by another internal account.',
    zh: '该邮箱已被其他内部账户使用。',
  },
  admin_only_permission: {
    en: 'This permission can only be held by the highest administrator.',
    zh: '该权限仅最高管理员可持有。',
  },
  admin_role_immutable: {
    en: 'The highest administrator role cannot be modified.',
    zh: '最高管理员角色不可修改。',
  },
  role_not_found: {
    en: 'The role no longer exists. Refresh and try again.',
    zh: '角色不存在，请刷新后重试。',
  },
  permission_not_found: {
    en: 'The permission no longer exists. Refresh and try again.',
    zh: '权限不存在，请刷新后重试。',
  },
  user_not_found: {
    en: 'The account no longer exists. Refresh and try again.',
    zh: '账户不存在，请刷新后重试。',
  },
  // P10 customer requests / assignment
  request_not_pending: {
    en: 'This request has already been processed. Refresh to see the latest state.',
    zh: '该申请已被处理，请刷新查看最新状态。',
  },
  account_letter_taken: {
    en: 'This account letter is already used in the company. Choose another letter.',
    zh: '该企业已使用此账户字母，请选择其他字母。',
  },
  duplicate_account_request: {
    en: 'This company already has a pending request for that account letter.',
    zh: '该企业对此账户字母已有待审批申请。',
  },
  self_approval_forbidden: {
    en: 'You cannot approve your own request. Ask another authorised approver.',
    zh: '不能批准自己提交的申请，请由其他有权限的审批人处理。',
  },
  company_not_found: {
    en: 'The customer company no longer exists. Refresh and try again.',
    zh: '客户公司不存在，请刷新后重试。',
  },
  invalid_sales_user: {
    en: 'The selected salesperson is not an active sales account.',
    zh: '所选业务员不是启用中的业务员账户。',
  },
  // P11 deletion
  order_not_deletable: {
    en: 'The order does not meet the logical delete/archive conditions. Check the blockers listed.',
    zh: '订单不满足逻辑删除或归档条件，请查看列出的阻塞项。',
  },
  dispatch_exists: {
    en: 'The order has already been dispatched and can only be archived, not deleted.',
    zh: '订单已出库，只能归档，不能删除。',
  },
  order_not_found: {
    en: 'The order no longer exists. Refresh and try again.',
    zh: '订单不存在，请刷新后重试。',
  },
  self_delete_approval_forbidden: {
    en: 'You cannot approve your own delete request. The highest administrator must use the direct path instead.',
    zh: '不能批准自己的删除申请；最高管理员请使用直接删除/归档路径。',
  },
  conflict: {
    en: 'The data changed while you were working. Refresh and try again.',
    zh: '数据在处理期间发生变化，请刷新后重试。',
  },
  version_conflict: {
    en: 'The record changed while you were working. Refresh and try again.',
    zh: '记录在处理期间发生变化，请刷新后重试。',
  },
  idempotency_conflict: {
    en: 'This request key was already used with different parameters.',
    zh: '该请求标识已用于不同参数，请刷新后重试。',
  },
  // Notifications / workbench
  notification_not_found: {
    en: 'This notification is no longer available.',
    zh: '该通知已不可查看。',
  },
  notification_forbidden: {
    en: 'This notification is no longer available to your account.',
    zh: '当前账户已无权查看该通知。',
  },
  not_found: {
    en: 'The requested item is no longer available.',
    zh: '请求的内容已不可用。',
  },
};

export function errorCode(error: unknown): string {
  if (error instanceof AuthApiError) return error.code;
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return 'request_failed';
}

export function errorStatus(error: unknown): number {
  if (error instanceof AuthApiError) return error.status;
  if (error && typeof error === 'object' && 'status' in error) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === 'number') return status;
  }
  return 0;
}

export function errorDetails(error: unknown): Record<string, unknown> {
  if (error instanceof AuthApiError) return error.details;
  if (error && typeof error === 'object' && 'details' in error) {
    const details = (error as { details?: unknown }).details;
    if (details && typeof details === 'object') return details as Record<string, unknown>;
  }
  return {};
}

/** Raw server message (English), used only behind a technical-detail disclosure. */
export function errorTechnical(error: unknown): string {
  if (error instanceof AuthApiError) {
    const server = error.details as { error?: { message?: string } };
    return server.error?.message ?? error.message;
  }
  return error instanceof Error ? error.message : String(error ?? '');
}

/**
 * Localized, actionable message for internal UI. Unknown errors get a generic
 * localized summary; pass `showServerMessage` when a server-provided message is
 * safe and useful (e.g. validation details).
 */
export function opsErrorMessage(
  error: unknown,
  t: Translate,
  options: { showServerMessage?: boolean } = {}
): string {
  const code = errorCode(error);
  const known = KNOWN[code];
  if (known) return t(known.en, known.zh);
  if (code === 'invalid_request' || code === 'validation_failed') {
    const message = errorTechnical(error);
    if (options.showServerMessage && message && !/^[a-z_]+$/.test(message)) return message;
    return t('Some fields are invalid. Check the form and try again.', '部分字段无效，请检查表单后重试。');
  }
  const status = errorStatus(error);
  if (status === 403) {
    return t(
      'Your account does not have permission to perform this action.',
      '当前账户没有执行该操作的权限。'
    );
  }
  if (status === 404) return t('The requested item is no longer available.', '请求的内容已不可用。');
  if (status === 409) {
    return t(
      'The data changed while you were working. Refresh and try again.',
      '数据在处理期间发生变化，请刷新后重试。'
    );
  }
  return t(
    'The operation failed. Please retry or contact an administrator.',
    '操作失败，请重试或联系管理员。'
  );
}

/** Step-up specific mapping; keeps the dialog open with a retryable message. */
export function stepUpErrorMessage(error: unknown, t: Translate): string {
  const code = errorCode(error);
  if (code === 'invalid_credentials') return t('The password is incorrect.', '当前密码不正确。');
  if (code === 'invalid_mfa_code') {
    return t(
      'The verification code or recovery code is incorrect or has expired.',
      '验证码或恢复码不正确，或已过期。'
    );
  }
  if (code === 'rate_limited') {
    return t('Too many attempts. Wait a few minutes and try again.', '尝试次数过多，请等待几分钟后重试。');
  }
  if (code === 'step_up_required' || code === 'step_up_invalid' || code === 'step_up_expired') {
    return t(
      'Re-authentication has expired or was already used. Please verify again.',
      '再次认证已过期或已使用，请重新验证。'
    );
  }
  if (code === 'mfa_required' || code === 'mfa_enrollment_required') {
    return t('Two-step verification is required first.', '请先完成两步验证。');
  }
  return opsErrorMessage(error, t);
}

/** True when the error means "the operation needs a fresh step-up token". */
export function isStepUpError(error: unknown): boolean {
  const code = errorCode(error);
  return (
    code === 'step_up_required' ||
    code === 'step_up_invalid' ||
    code === 'step_up_expired' ||
    code === 'step_up_action_invalid'
  );
}

export function isAuthError(error: unknown): error is AuthApiError {
  return error instanceof AuthApiError;
}
