/**
 * Bilingual mapping for admin P03–P08 server errors. Known error codes get a
 * clear, actionable message; unknown errors fall back to the server message
 * (English) plus a generic localized summary when the UI is Chinese.
 */
import { describeAdminApiError } from '../../api/v1Admin';

export interface UiErrorDescription {
  code: string;
  /** Actionable, already-localized message. */
  message: string;
  /** Server message when it adds technical context (internal UI only). */
  technical: string;
  /** Extra server details such as `missingSkuCodes`. */
  details: Record<string, unknown>;
  status: number;
}

type Lang = 'en' | 'zh';

const KNOWN: Record<string, { en: string; zh: string }> = {
  forbidden: {
    en: 'Your account does not have permission to perform this action. Ask an administrator to grant the required permission.',
    zh: '当前账户没有执行该操作的权限，请联系管理员授予所需权限。',
  },
  unauthenticated: {
    en: 'Your session has expired. Sign in again and retry.',
    zh: '登录状态已过期，请重新登录后重试。',
  },
  publish_requires_sku: {
    en: 'Add at least one active SKU before publishing.',
    zh: '发布前至少需要一个启用中的 SKU。',
  },
  publish_requires_image: {
    en: 'Add at least one product image before publishing.',
    zh: '发布前至少需要一张产品图片。',
  },
  publish_requires_primary_image: {
    en: 'Set a primary image before publishing.',
    zh: '发布前请先设置主图。',
  },
  publish_requires_sku_image: {
    en: 'Every active SKU must have a bound image before publishing.',
    zh: '发布前每个启用中的 SKU 都必须绑定一张图片。',
  },
  publish_requirements_unmet: {
    en: 'The publish requirements are not met yet. Review the checklist and fix the listed items.',
    zh: '尚未满足发布条件，请查看清单并补齐缺失项。',
  },
  import_has_errors: {
    en: 'The preview contains error rows. Fix them and upload again; nothing was written.',
    zh: '预览中包含错误行，请修正后重新上传；本次未写入任何数据。',
  },
  preview_expired: {
    en: 'This preview has expired. Upload the file again to create a fresh preview.',
    zh: '预览已过期，请重新上传文件生成新的预览。',
  },
  preview_stale: {
    en: 'Data or permissions changed after the preview. Nothing was written — refresh the preview and confirm again.',
    zh: '预览后数据或权限发生变化，本次未写入任何数据；请重新预览后再确认。',
  },
  publish_condition_violation: {
    en: 'The import would leave a published product without the required SKUs or images. The whole batch was rejected.',
    zh: '导入后已发布产品将不满足发布条件（SKU/图片），整批已拒绝。',
  },
  idempotency_conflict: {
    en: 'This request key was already used for a different payload. Create a new preview and retry.',
    zh: '该请求键已用于不同内容，请重新生成预览后重试。',
  },
  invalid_count: {
    en: 'The counted quantity must be lower than the current on-hand quantity.',
    zh: '实盘数量必须小于当前在库数量。',
  },
  version_conflict: {
    en: 'The record was changed in another session. Reload the latest data and try again.',
    zh: '记录已在其他会话更新，请加载最新数据后重试。',
  },
  step_up_required: {
    en: 'This action requires re-authentication (step-up). Verify your identity and retry.',
    zh: '该操作需要再次验证身份（step-up），请完成验证后重试。',
  },
  invalid_request: {
    en: 'Some fields are invalid. Review the highlighted values and try again.',
    zh: '部分字段不合法，请检查后重试。',
  },
  not_found: {
    en: 'The record could not be found. It may have been removed or you may not have access.',
    zh: '未找到该记录，可能已被移除或当前账户无访问权限。',
  },
  request_failed: {
    en: 'The request failed. Please retry; if the problem persists, contact an administrator.',
    zh: '请求失败，请重试；如持续失败请联系管理员。',
  },
  // --- P12–P15 pricing -------------------------------------------------
  floor_exceeds_base_price: {
    en: 'The floor price cannot be above the base price. Adjust the floor or the base price first.',
    zh: '底价不能高于基础价；请先调整底价或基础价。',
  },
  floor_not_configured: {
    en: 'This SKU has no floor price yet. Set a floor price before creating a floor-price exception.',
    zh: '该 SKU 尚未设置底价；创建低价例外前请先设置底价。',
  },
  exception_not_below_floor: {
    en: 'The exception price must be strictly below the current floor price; otherwise it relaxes nothing and is rejected.',
    zh: '例外允许价必须严格低于当前底价；否则不产生放宽效果，已被拒绝。',
  },
  exception_approved_after_window: {
    en: 'The exception window has already ended; an exception cannot be approved after its end time.',
    zh: '例外有效期已结束；不能在窗口结束后再批准例外。',
  },
  exception_window_invalid: {
    en: 'The exception validity window is invalid: start must be strictly earlier than end.',
    zh: '例外有效期不合法：开始时间必须早于结束时间。',
  },
  exception_scope_required: {
    en: 'A floor-price exception must be scoped to at least one SKU.',
    zh: '低价例外必须至少限定到一个 SKU。',
  },
  exception_not_active: {
    en: 'Only an ACTIVE exception can be revoked.',
    zh: '只有生效中的例外可以撤销。',
  },
  exception_not_found: {
    en: 'The floor-price exception could not be found. Refresh and try again.',
    zh: '未找到该低价例外；请刷新后重试。',
  },
  exception_approver_required: {
    en: 'Only the highest administrator can approve a floor-price exception.',
    zh: '只有最高管理员可以批准低价例外。',
  },
  exception_approver_not_admin: {
    en: 'Only the highest administrator can approve a floor-price exception.',
    zh: '只有最高管理员可以批准低价例外。',
  },
  tier_discount_exceeds_policy: {
    en: 'The tier discount exceeds the configured pricing policy limit. Lower the discount or contact the highest administrator.',
    zh: '等级折扣超过定价策略上限；请降低折扣或联系最高管理员。',
  },
  tier_conflict: {
    en: 'A tier with this code or an active tier with this threshold already exists.',
    zh: '已存在相同编码的等级，或相同门槛的启用等级。',
  },
  tier_not_found: {
    en: 'The customer tier could not be found. Refresh and try again.',
    zh: '未找到该客户等级；请刷新后重试。',
  },
  tier_inactive: {
    en: 'This tier is already inactive.',
    zh: '该等级已停用。',
  },
  replacement_tier_inactive: {
    en: 'The replacement tier must be active.',
    zh: '替代等级必须处于启用状态。',
  },
  replacement_tier_not_found: {
    en: 'The replacement tier could not be found.',
    zh: '未找到替代等级。',
  },
  promotion_overlap: {
    en: 'The promotion window overlaps another active promotion for the same SKU. Adjust the time window or scope, or deactivate the conflicting promotion first.',
    zh: '该促销的时间窗口与同一 SKU 的其他生效促销重叠；请调整时间或范围，或先停用冲突促销。',
  },
  promotion_discount_exceeds_policy: {
    en: 'The promotion discount exceeds the configured pricing policy limit. Lower the discount or contact the highest administrator.',
    zh: '促销折扣超过定价策略上限；请降低折扣或联系最高管理员。',
  },
  promotion_above_base_price: {
    en: 'The fixed promotion price is above the SKU base price. A promotion cannot raise the price.',
    zh: '固定促销价高于该 SKU 基础价；促销不能抬高价格。',
  },
  promotion_not_found: {
    en: 'The promotion could not be found. Refresh and try again.',
    zh: '未找到该促销；请刷新后重试。',
  },
  invalid_company: {
    en: 'The selected customer company does not exist.',
    zh: '所选客户企业不存在。',
  },
  invalid_tier: {
    en: 'The selected tier does not exist.',
    zh: '所选客户等级不存在。',
  },
  invalid_promotion: {
    en: 'The selected promotion does not exist or is not scoped to this SKU.',
    zh: '所选促销不存在，或未包含该 SKU。',
  },
  invalid_sku: {
    en: 'The selected SKU does not exist. Refresh the product list.',
    zh: '所选 SKU 不存在；请刷新产品列表。',
  },
  sku_not_found: {
    en: 'The SKU could not be found. Refresh and try again.',
    zh: '未找到该 SKU；请刷新后重试。',
  },
  step_up_cancelled: {
    en: 'Re-authentication was cancelled; no changes were made.',
    zh: '已取消再次验证，本次未做任何修改。',
  },
};

export function describeUiError(err: unknown, language: Lang): UiErrorDescription {
  const info = describeAdminApiError(err);
  const known = KNOWN[info.code];
  const missing = info.details.missingSkuCodes;
  let message: string;
  if (known) {
    message = language === 'zh' ? known.zh : known.en;
    const reasons = info.details.reasons;
    const codes = Array.isArray(reasons)
      ? reasons
          .map(item => (item && typeof item === 'object' ? String((item as { code?: unknown }).code ?? '') : ''))
          .filter(Boolean)
      : [];
    if (info.code.startsWith('publish_requires_') && codes.length > 1) {
      const extra = codes
        .filter(code => code !== info.code)
        .map(code => KNOWN[code])
        .filter(Boolean)
        .map(entry => (language === 'zh' ? entry.zh : entry.en));
      if (extra.length) message = `${message} ${extra.join(' ')}`;
    }
    if (
      info.code === 'publish_requires_sku_image' &&
      Array.isArray(missing) &&
      missing.length
    ) {
      const list = missing.map(String).join(', ');
      message =
        language === 'zh'
          ? `${message} 缺少图片的 SKU：${list}`
          : `${message} Missing images for: ${list}`;
    }
    const overlaps = info.details.overlaps;
    if (info.code === 'promotion_overlap' && Array.isArray(overlaps) && overlaps.length) {
      const skuIds = Array.from(
        new Set(
          overlaps
            .map(item => (item && typeof item === 'object' ? String((item as { skuId?: unknown }).skuId ?? '') : ''))
            .filter(Boolean)
        )
      );
      if (skuIds.length) {
        message =
          language === 'zh'
            ? `${message} 冲突 SKU：${skuIds.join(', ')}`
            : `${message} Conflicting SKU(s): ${skuIds.join(', ')}`;
      }
    }
  } else if (info.status === 0) {
    message =
      language === 'zh'
        ? `请求失败：${info.message || '网络或服务异常'}`
        : info.message || 'The request failed.';
  } else if (language === 'zh' && !/[\u3400-\u9fff]/.test(info.message)) {
    message = `操作未完成（${info.status}）：请核对输入或权限后重试。`;
  } else {
    message = info.message;
  }
  return {
    code: info.code,
    message,
    technical: info.message,
    details: info.details,
    status: info.status,
  };
}

/** List of missing SKU codes from a publish-condition error, when present. */
export function missingSkuCodesFromError(err: unknown): string[] {
  const info = describeAdminApiError(err);
  const candidates = [info.details.missingSkuCodes, info.details.missing_sku_codes];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate.map(String);
  }
  return [];
}

/** Error row numbers from an `import_has_errors` error, when present. */
export function errorRowsFromError(err: unknown): number[] {
  const info = describeAdminApiError(err);
  const candidates = [info.details.errorRows, info.details.rows, info.details.error_rows];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate
        .map(item => (typeof item === 'number' ? item : Number((item as { rowNumber?: number })?.rowNumber)))
        .filter(value => Number.isFinite(value));
    }
  }
  return [];
}
