/**
 * P33/P34 admin routes.
 *
 * Mount points (Lead integration):
 *   app.use('/api/admin/notifications', createNotificationAdminRouter(auth.pool, auth.config));
 *   app.use('/api/admin/alerts', createAlertAdminRouter(auth.pool, auth.config));
 *
 * Mount the notifications admin router before the legacy `/api/admin` router
 * (only `/channels`, `/wecom-mappings`, `/templates`, `/deliveries` are matched;
 * unmatched paths pass through). Permissions: `notifications.config.manage`
 * for channels/templates/mappings/deliveries, `alerts.manage` for incidents;
 * both are admin-only in the permission catalogue. CSRF double-submit applies
 * to all state-changing methods.
 */

import { Router, type Request } from 'express';
import { requireAuth, requirePermission, requireUserType } from '../auth/session.js';
import type { AuthConfig } from '../auth/types.js';
import type { DbPool } from '../db/pool.js';
import { requireCsrfForUnsafeMethods } from '../http/csrf.js';
import { asyncHandler, HttpError } from '../http/errors.js';
import { runHighRiskWithStepUpAudit } from '../security/stepUpService.js';
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';
import { isUuid, singleQueryValue } from './validation.js';
import {
  activateNotificationTemplate,
  createNotificationChannel,
  createNotificationTemplate,
  listNotificationChannels,
  listNotificationDeliveries,
  listNotificationTemplates,
  listWecomMappings,
  putWecomMappings,
  retryNotificationDelivery,
  testNotificationChannel,
  updateNotificationChannel,
  type ChannelAdminOptions,
} from './channelAdmin.js';
import {
  acknowledgeAlertIncident,
  listAlertIncidents,
  resolveAlertIncident,
} from './alertAdmin.js';

function noStore(res: { setHeader(name: string, value: string): void }): void {
  res.setHeader('Cache-Control', 'no-store');
}

function queryText(req: Request, key: string): string | undefined {
  return singleQueryValue(req.query[key]);
}

export function createNotificationAdminRouter(
  pool: DbPool,
  config: AuthConfig,
  options: ChannelAdminOptions = {}
): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requirePermission('notifications.config.manage'),
    requireCsrfForUnsafeMethods(config.cookieSecure),
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );

  router.get(
    '/channels',
    asyncHandler(async (_req, res) => {
      res.status(200).json({ channels: await listNotificationChannels(pool) });
    })
  );

  router.post(
    '/channels',
    asyncHandler(async (req, res) => {
      res.status(201).json({ channel: await createNotificationChannel(pool, req.auth!, req.body, { ...options, encryptionKey: config.securityEncryptionKey }) });
    })
  );

  router.patch(
    '/channels/:id',
    asyncHandler(async (req, res) => {
      res.status(200).json({
        channel: await updateNotificationChannel(pool, req.auth!, req.params.id, req.body, { ...options, encryptionKey: config.securityEncryptionKey }),
      });
    })
  );

  router.post(
    '/channels/:id/test',
    asyncHandler(async (req, res) => {
      if (!isUuid(req.params.id)) throw new HttpError(404, 'channel_not_found', 'Notification channel not found.');
      const channelId = req.params.id.toLowerCase();
      const ctx = { action: STEP_UP_ACTIONS.CHANNEL_TEST, target: buildStepUpTarget('channel', channelId) };
      const result = await runHighRiskWithStepUpAudit(pool, req.auth!, req, ctx, () =>
        testNotificationChannel(pool, config, req, channelId, options)
      );
      res.status(200).json(result);
    })
  );

  router.get(
    '/wecom-mappings',
    asyncHandler(async (_req, res) => {
      res.status(200).json({ mappings: await listWecomMappings(pool) });
    })
  );

  router.put(
    '/wecom-mappings',
    asyncHandler(async (req, res) => {
      res.status(200).json({ mappings: await putWecomMappings(pool, req.auth!, req.body) });
    })
  );

  router.get(
    '/templates',
    asyncHandler(async (req, res) => {
      res.status(200).json({
        templates: await listNotificationTemplates(pool, {
          channel: queryText(req, 'channel'),
          locale: queryText(req, 'locale'),
          templateKey: queryText(req, 'templateKey'),
        }),
      });
    })
  );

  router.post(
    '/templates',
    asyncHandler(async (req, res) => {
      res.status(201).json({ template: await createNotificationTemplate(pool, req.auth!, req.body) });
    })
  );

  router.post(
    '/templates/:id/activate',
    asyncHandler(async (req, res) => {
      res.status(200).json({ template: await activateNotificationTemplate(pool, req.auth!, req.params.id) });
    })
  );

  router.get(
    '/deliveries',
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listNotificationDeliveries(pool, {
          status: queryText(req, 'status'),
          channel: queryText(req, 'channel'),
          outboxId: queryText(req, 'outboxId'),
          limit: req.query.limit,
        })
      );
    })
  );

  router.post(
    '/deliveries/:id/retry',
    asyncHandler(async (req, res) => {
      res.status(200).json(await retryNotificationDelivery(pool, req.auth!, req.params.id));
    })
  );

  return router;
}

export function createAlertAdminRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requirePermission('alerts.manage'),
    requireCsrfForUnsafeMethods(config.cookieSecure),
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );

  router.get(
    '/incidents',
    asyncHandler(async (req, res) => {
      res.status(200).json(
        await listAlertIncidents(pool, {
          status: queryText(req, 'status'),
          category: queryText(req, 'category'),
          severity: queryText(req, 'severity'),
          limit: req.query.limit,
        })
      );
    })
  );

  router.post(
    '/incidents/:id/ack',
    asyncHandler(async (req, res) => {
      res.status(200).json({ incident: await acknowledgeAlertIncident(pool, req.auth!, req.params.id) });
    })
  );

  router.post(
    '/incidents/:id/resolve',
    asyncHandler(async (req, res) => {
      res.status(200).json({ incident: await resolveAlertIncident(pool, req.auth!, req.params.id, req.body) });
    })
  );

  return router;
}
