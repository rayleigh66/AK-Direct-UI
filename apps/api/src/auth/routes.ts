import { Router, type Request } from 'express';
import type { DbPool } from '../db/pool.js';
import { asyncHandler, HttpError } from '../http/errors.js';
import { ensureCsrfToken, requireCsrf } from '../http/csrf.js';
import { requestIp, requestUserAgent } from '../http/request.js';
import { STEP_UP_HEADER } from '../security/stepUp.js';
import { issueStepUpForSession } from '../security/stepUpService.js';
import {
  changePassword,
  dismissPasswordReminder,
  login,
  logout,
  setCustomerLocale,
} from './service.js';
import {
  adminResetUserMfa,
  adminRevokeUserSessions,
  disableCustomerMfa,
  getInternalSecurityView,
  listOwnSessions,
  publicMfa,
  regenerateRecoveryCodes,
  remainingRecoveryCodes,
  revokeOwnSession,
  startMfaEnrollment,
  verifyMfaEnrollment,
  verifyPendingMfa,
  type MfaRequestMeta,
} from './mfaService.js';
import {
  clearSessionCookie,
  requireAuth,
  setSessionCookie,
} from './session.js';
import type { AuthConfig } from './types.js';

function readString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(400, 'invalid_request', `${field} is required.`);
  }
  if (value.length > maxLength) {
    throw new HttpError(400, 'invalid_request', `${field} is too long.`);
  }
  return value;
}

function optionalString(value: unknown, field: string, maxLength: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new HttpError(400, 'invalid_request', `${field} must be a string.`);
  }
  if (value.length > maxLength) {
    throw new HttpError(400, 'invalid_request', `${field} is too long.`);
  }
  return value;
}

function requestMeta(req: Request): MfaRequestMeta {
  return {
    ip: requestIp(req),
    userAgent: requestUserAgent(req),
    requestId: req.get('x-request-id') ?? undefined,
  };
}

export function createAuthRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  // Auth responses carry sessions, one-time recovery codes and step-up tokens;
  // never let intermediaries cache them.
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  const csrfRequired = requireCsrf(config.cookieSecure);
  // Auth-flow endpoints may be reached by a password-only (MFA-pending)
  // session; every business router uses requireAuth WITHOUT this option.
  const authFlowRequired = requireAuth(pool, config, { allowMfaIncomplete: true });
  const fullAuthRequired = requireAuth(pool, config);

  router.get('/csrf', (req, res) => {
    const csrfToken = ensureCsrfToken(req, res, config.cookieSecure);
    res.status(200).json({ csrfToken });
  });

  router.post(
    '/login',
    csrfRequired,
    asyncHandler(async (req, res) => {
      const username = readString(req.body?.username, 'username', 320);
      const password = readString(req.body?.password, 'password', 1024);
      const totpCode = optionalString(req.body?.totpCode, 'totpCode', 64);
      const result = await login(pool, config, {
        username,
        password,
        ...(totpCode !== undefined ? { totpCode } : {}),
        ip: requestIp(req),
        userAgent: requestUserAgent(req),
      });
      setSessionCookie(res, config, result.session.token, result.session.absoluteExpiresAt);
      if (result.kind === 'mfa_pending') {
        // No user/permission DTO is returned before the second factor passes.
        res.status(200).json({ mfa: result.mfa });
        return;
      }
      res.status(200).json({ user: result.user, mfa: result.mfa });
    })
  );

  router.get(
    '/session',
    authFlowRequired,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const pending = auth.mfa.required && !auth.mfa.verified;
      if (pending) {
        res.status(200).json({
          user: null,
          mfa: publicMfa(auth, { expiresAt: auth.session.absoluteExpiresAt }),
        });
        return;
      }
      let recoveryCodesRemaining: number | undefined;
      if (auth.mfa.verified) {
        recoveryCodesRemaining = await remainingRecoveryCodes(pool, auth);
      }
      res.status(200).json({
        user: auth.user,
        mfa: publicMfa(auth, { recoveryCodesRemaining }),
      });
    })
  );

  router.get(
    '/mfa/status',
    authFlowRequired,
    asyncHandler(async (req, res) => {
      const auth = req.auth!;
      const pending = auth.mfa.required && !auth.mfa.verified;
      let recoveryCodesRemaining: number | undefined;
      if (auth.mfa.verified) {
        recoveryCodesRemaining = await remainingRecoveryCodes(pool, auth);
      }
      res.status(200).json({
        mfa: publicMfa(auth, {
          ...(pending ? { expiresAt: auth.session.absoluteExpiresAt } : {}),
          ...(recoveryCodesRemaining !== undefined ? { recoveryCodesRemaining } : {}),
        }),
      });
    })
  );

  router.post(
    '/logout',
    authFlowRequired,
    csrfRequired,
    asyncHandler(async (req, res) => {
      await logout(pool, req.auth!);
      clearSessionCookie(res, config);
      res.status(200).json({ status: 'ok' });
    })
  );

  router.post(
    '/dismiss-password-reminder',
    authFlowRequired,
    csrfRequired,
    asyncHandler(async (req, res) => {
      res.status(200).json({ user: await dismissPasswordReminder(pool, req.auth!) });
    })
  );

  router.put(
    '/locale',
    authFlowRequired,
    csrfRequired,
    asyncHandler(async (req, res) => {
      res.status(200).json(await setCustomerLocale(pool, req.auth!, req.body));
    })
  );

  router.post(
    '/change-password',
    authFlowRequired,
    csrfRequired,
    asyncHandler(async (req, res) => {
      const currentPassword = readString(req.body?.currentPassword, 'currentPassword', 1024);
      const newPassword = readString(req.body?.newPassword, 'newPassword', 1024);
      const result = await changePassword(
        pool,
        config,
        req.auth!,
        currentPassword,
        newPassword,
        { ip: requestIp(req), userAgent: requestUserAgent(req) }
      );
      setSessionCookie(res, config, result.session.token, result.session.absoluteExpiresAt);
      res.status(200).json({ user: result.user, mfa: result.mfa });
    })
  );

  // --- P09 MFA enrollment, verification and recovery ----------------------

  router.post(
    '/mfa/enroll/start',
    authFlowRequired,
    csrfRequired,
    asyncHandler(async (req, res) => {
      res.status(200).json(await startMfaEnrollment(pool, req.auth!, config, requestMeta(req)));
    })
  );

  router.post(
    '/mfa/enroll/verify',
    authFlowRequired,
    csrfRequired,
    asyncHandler(async (req, res) => {
      const code = readString(req.body?.code, 'code', 64);
      const result = await verifyMfaEnrollment(pool, req.auth!, config, { code }, requestMeta(req));
      if (result.session) {
        setSessionCookie(res, config, result.session.token, result.session.absoluteExpiresAt);
      }
      res.status(200).json({
        user: result.user,
        mfa: result.mfa,
        recoveryCodes: result.recoveryCodes ?? [],
        recoveryCodesRemaining: result.recoveryCodesRemaining ?? 0,
      });
    })
  );

  const verifyPendingHandler = asyncHandler(async (req, res) => {
    const code =
      optionalString(req.body?.code, 'code', 64) ??
      optionalString(req.body?.totpCode, 'totpCode', 64);
    const recoveryCode = optionalString(req.body?.recoveryCode, 'recoveryCode', 128);
    const result = await verifyPendingMfa(
      pool,
      req.auth!,
      config,
      { code, recoveryCode },
      requestMeta(req)
    );
    if (result.session) {
      setSessionCookie(res, config, result.session.token, result.session.absoluteExpiresAt);
    }
    res.status(200).json({
      user: result.user,
      mfa: result.mfa,
      ...(result.recoveryCodesRemaining !== undefined
        ? { recoveryCodesRemaining: result.recoveryCodesRemaining }
        : {}),
    });
  });

  router.post('/mfa/verify', authFlowRequired, csrfRequired, verifyPendingHandler);

  router.post(
    '/mfa/recover',
    authFlowRequired,
    csrfRequired,
    asyncHandler(async (req, res) => {
      const recoveryCode = readString(req.body?.recoveryCode, 'recoveryCode', 128);
      const result = await verifyPendingMfa(
        pool,
        req.auth!,
        config,
        { recoveryCode },
        requestMeta(req)
      );
      if (result.session) {
        setSessionCookie(res, config, result.session.token, result.session.absoluteExpiresAt);
      }
      res.status(200).json({
        user: result.user,
        mfa: result.mfa,
        recoveryCodesRemaining: result.recoveryCodesRemaining,
      });
    })
  );

  router.post(
    '/mfa/recovery-codes/regenerate',
    fullAuthRequired,
    csrfRequired,
    asyncHandler(async (req, res) => {
      const password = readString(req.body?.password, 'password', 1024);
      const code =
        optionalString(req.body?.code, 'code', 64) ??
        optionalString(req.body?.totpCode, 'totpCode', 64);
      const recoveryCode = optionalString(req.body?.recoveryCode, 'recoveryCode', 128);
      res.status(200).json(
        await regenerateRecoveryCodes(
          pool,
          req.auth!,
          config,
          { password, code, recoveryCode },
          requestMeta(req)
        )
      );
    })
  );

  router.post(
    '/mfa/disable',
    fullAuthRequired,
    csrfRequired,
    asyncHandler(async (req, res) => {
      const password = readString(req.body?.password, 'password', 1024);
      const code =
        optionalString(req.body?.code, 'code', 64) ??
        optionalString(req.body?.totpCode, 'totpCode', 64);
      const recoveryCode = optionalString(req.body?.recoveryCode, 'recoveryCode', 128);
      const result = await disableCustomerMfa(
        pool,
        req.auth!,
        config,
        { password, code, recoveryCode },
        requestMeta(req)
      );
      setSessionCookie(res, config, result.session.token, result.session.absoluteExpiresAt);
      res.status(200).json({ user: result.user, mfa: result.mfa });
    })
  );

  // --- Step-up re-authentication (header-only token consumption) -----------

  const stepUpHandler = asyncHandler(async (req, res) => {
    const result = await issueStepUpForSession(pool, req.auth!, config, {
      action: req.body?.action,
      target: req.body?.target,
      params: req.body?.params,
      payload: req.body?.payload,
      password: req.body?.password,
      code: req.body?.code,
      totpCode: req.body?.totpCode,
      recoveryCode: req.body?.recoveryCode,
      ip: requestIp(req),
      userAgent: requestUserAgent(req),
      requestId: req.get('x-request-id') ?? undefined,
    });
    res.status(200).json(result);
  });
  router.post('/mfa/step-up', fullAuthRequired, csrfRequired, stepUpHandler);
  // Architecture §4.1 canonical path (alias of /mfa/step-up).
  router.post('/step-up', fullAuthRequired, csrfRequired, stepUpHandler);

  // --- Session management (self-service) -----------------------------------

  router.get(
    '/sessions',
    fullAuthRequired,
    asyncHandler(async (req, res) => {
      res.status(200).json({ sessions: await listOwnSessions(pool, req.auth!) });
    })
  );

  router.post(
    '/sessions/:id/revoke',
    fullAuthRequired,
    csrfRequired,
    asyncHandler(async (req, res) => {
      const result = await revokeOwnSession(pool, req.auth!, req.params.id, requestMeta(req));
      if (result.revokedCurrent) clearSessionCookie(res, config);
      res.status(200).json({ status: 'ok', revokedCurrent: result.revokedCurrent });
    })
  );

  return router;
}

// Re-exported for the admin router to share the same request metadata helper.
export { STEP_UP_HEADER };

/** Admin security endpoints live under /api/admin but share MFA primitives. */
export function createSecurityAdminHandlers(pool: DbPool, config: AuthConfig) {
  return {
    resetMfa: asyncHandler(async (req, res) => {
      const reason = readString(req.body?.reason, 'reason', 500);
      const stepUpToken = req.get(STEP_UP_HEADER);
      res.status(200).json({
        status: 'ok',
        ...(await adminResetUserMfa(
          pool,
          req.auth!,
          config,
          req.params.id,
          { reason, stepUpToken },
          requestMeta(req)
        )),
      });
    }),
    revokeSessions: asyncHandler(async (req, res) => {
      const scope = req.body?.scope;
      const sessionId = req.body?.sessionId;
      const reason = req.body?.reason;
      const stepUpToken = req.get(STEP_UP_HEADER);
      res.status(200).json({
        status: 'ok',
        ...(await adminRevokeUserSessions(
          pool,
          req.auth!,
          config,
          req.params.id,
          { scope, sessionId, reason, stepUpToken },
          requestMeta(req)
        )),
      });
    }),
    securityView: asyncHandler(async (req, res) => {
      res.status(200).json(await getInternalSecurityView(pool, req.auth!, req.params.id));
    }),
  };
}
