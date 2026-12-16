import type { MfaStateDto } from '../../../auth/api';
import { customerText, type CustomerLocale } from '../../../i18n/customerMessages';
import { securityText } from './customerSecurityMessages';

/**
 * P09 password policy copy (R08-Q02): at least 12 characters when the account
 * has verified 2FA, at least 15 characters otherwise. Kept in one place so the
 * sign-in reminder, account settings and security centre never disagree.
 */
export function isMfaActive(mfa: MfaStateDto | null | undefined, internalUser: boolean): boolean {
  if (mfa) return mfa.state === 'verified' || (mfa.enrolled === true && mfa.verified === true);
  return internalUser;
}

export function passwordMinLength(mfa: MfaStateDto | null | undefined, internalUser: boolean): 12 | 15 {
  return isMfaActive(mfa, internalUser) ? 12 : 15;
}

export interface PasswordPolicyCopy {
  minLength: 12 | 15;
  /** Hint under the new-password field. */
  hint: string;
  /** Additional character-class / identity-word rule. */
  ruleHint: string;
  /** Error when the typed password is shorter than the policy allows. */
  tooShort: string;
}

export function passwordPolicyCopy(input: {
  internal: boolean;
  locale: CustomerLocale;
  mfaActive: boolean;
}): PasswordPolicyCopy {
  const { internal, locale, mfaActive } = input;
  const minLength: 12 | 15 = mfaActive ? 12 : 15;
  const ruleHint = internal
    ? 'Use at least 3 character types (letters, numbers, symbols) and avoid common words or your username. / 请使用至少 3 类字符（字母、数字、符号），并避免常见词或用户名。'
    : securityText(
        locale,
        'Use at least 3 character types (letters, numbers, symbols) and avoid common words or your username.'
      );
  if (internal) {
    return {
      minLength,
      hint:
        minLength === 12
          ? 'At least 12 characters with a letter and a number. / 至少12个字符，包含字母及数字。'
          : 'At least 15 characters with a letter and a number. / 至少15个字符，包含字母及数字。',
      ruleHint,
      tooShort:
        minLength === 12
          ? 'Password must be at least 12 characters. / 密码至少需要 12 个字符。'
          : 'Password must be at least 15 characters. / 未启用两步验证时，密码至少需要 15 个字符。',
    };
  }
  return {
    minLength,
    hint:
      minLength === 12
        ? customerText(locale, 'At least 12 characters with a letter and a number.')
        : securityText(locale, 'At least 15 characters with a letter and a number.'),
    ruleHint,
    tooShort: customerText(
      locale,
      minLength === 12 ? 'Password must be at least 12 characters.' : 'Password must be at least 15 characters.'
    ),
  };
}
