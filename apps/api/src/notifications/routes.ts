/**
 * HTTP routes for in-app notifications (P16).
 *
 * Mount points (Lead integration):
 *   app.use('/api/notifications', createNotificationsRouter(pool, config));
 *   app.use('/api/customer/notifications', createCustomerNotificationsRouter(pool, config));
 *
 * Internal routes require an internal session with `notifications.read` and a
 * valid double-submit CSRF token on POST/PUT. Customer routes require a
 * customer session. Every query is scoped to the authenticated recipient.
 */

import { Router, type Request } from 'express';
import { requireCsrfForUnsafeMethods } from '../http/csrf.js';
import { asyncHandler } from '../http/errors.js';
import { requireAuth, requirePermission, requireUserType } from '../auth/session.js';
import type { AuthConfig } from '../auth/types.js';
import type { DbPool } from '../db/pool.js';
import {
  getCustomerNotification,
  getCustomerUnreadCount,
  getInternalNotification,
  getInternalUnreadCount,
  getNotificationPreferences,
  listCustomerNotifications,
  listInternalNotifications,
  listNotificationCategories,
  markAllCustomerNotificationsRead,
  markAllInternalNotificationsRead,
  markCustomerNotificationRead,
  markInternalNotificationRead,
  parseInternalLocale,
  parseNotificationCategory,
  parsePreferenceUpdates,
  parseUnreadFlag,
  updateNotificationPreferences,
} from './service.js';
import { parseLimit, singleQueryValue } from './validation.js';

function readLimit(req: Request): number {
  return parseLimit(req.query.limit, {
    fallback: 20,
    max: 50,
    code: 'invalid_limit',
    field: 'limit',
  });
}

function noStore(res: { setHeader(name: string, value: string): void }): void {
  res.setHeader('Cache-Control', 'no-store');
}

export function createNotificationsRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('internal'),
    requirePermission('notifications.read'),
    requireCsrfForUnsafeMethods(config.cookieSecure),
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const locale = parseInternalLocale(req.query.locale);
      const category = parseNotificationCategory(req.query.category);
      const unreadOnly = parseUnreadFlag(req.query.unread);
      const limit = readLimit(req);
      const cursor = singleQueryValue(req.query.cursor) ?? null;
      res.status(200).json(
        await listInternalNotifications(pool, req.auth!, {
          category,
          unreadOnly,
          limit,
          cursor,
          locale,
        })
      );
    })
  );

  router.get(
    '/unread-count',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getInternalUnreadCount(pool, req.auth!));
    })
  );

  router.get(
    '/categories',
    asyncHandler(async (req, res) => {
      res.status(200).json({ categories: await listNotificationCategories(pool, req.auth!) });
    })
  );

  router.get(
    '/preferences',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getNotificationPreferences(pool, req.auth!));
    })
  );

  router.put(
    '/preferences',
    asyncHandler(async (req, res) => {
      const updates = parsePreferenceUpdates(req.body);
      res.status(200).json(await updateNotificationPreferences(pool, req.auth!, updates));
    })
  );

  router.post(
    '/read-all',
    asyncHandler(async (req, res) => {
      const category = parseNotificationCategory((req.body ?? {}).category);
      res.status(200).json(await markAllInternalNotificationsRead(pool, req.auth!, category));
    })
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      const locale = parseInternalLocale(req.query.locale);
      res
        .status(200)
        .json(await getInternalNotification(pool, req.auth!, req.params.id, locale));
    })
  );

  router.post(
    '/:id/read',
    asyncHandler(async (req, res) => {
      const locale = parseInternalLocale(req.query.locale ?? (req.body ?? {}).locale);
      res
        .status(200)
        .json(await markInternalNotificationRead(pool, req.auth!, req.params.id, locale));
    })
  );

  return router;
}

export function createCustomerNotificationsRouter(pool: DbPool, config: AuthConfig): Router {
  const router = Router();
  router.use(
    requireAuth(pool, config),
    requireUserType('customer'),
    requireCsrfForUnsafeMethods(config.cookieSecure),
    (_req, res, next) => {
      noStore(res);
      next();
    }
  );

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      const category = parseNotificationCategory(req.query.category);
      const unreadOnly = parseUnreadFlag(req.query.unread);
      const limit = readLimit(req);
      const cursor = singleQueryValue(req.query.cursor) ?? null;
      res
        .status(200)
        .json(await listCustomerNotifications(pool, req.auth!, { category, unreadOnly, limit, cursor }));
    })
  );

  router.get(
    '/unread-count',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getCustomerUnreadCount(pool, req.auth!));
    })
  );

  router.post(
    '/read-all',
    asyncHandler(async (req, res) => {
      const category = parseNotificationCategory((req.body ?? {}).category);
      res.status(200).json(await markAllCustomerNotificationsRead(pool, req.auth!, category));
    })
  );

  router.get(
    '/:id',
    asyncHandler(async (req, res) => {
      res.status(200).json(await getCustomerNotification(pool, req.auth!, req.params.id));
    })
  );

  router.post(
    '/:id/read',
    asyncHandler(async (req, res) => {
      res.status(200).json(await markCustomerNotificationRead(pool, req.auth!, req.params.id));
    })
  );

  return router;
}
