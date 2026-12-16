/**
 * P33 administration: notification channels (write-only encrypted
 * credentials), WeCom user mappings, template versions and the delivery
 * ledger with bounded manual replay.
 *
 * Honest safety gates in this slice:
 *  - no external transport sends anything yet. Channels only run as explicit
 *    `transport: 'stub'` in non-production; in production every external
 *    channel must remain `disabled` (`external_delivery_gate_pending`). Real
 *    WeCom/SMTP/WebSocket credentials and delivery remain Owner/Environment
 *    gate pending.
 *  - credentials are encrypted with SECURITY_ENCRYPTION_KEY (HKDF + AES-256-GCM,
 *    AAD-bound to channel type + id) and are never returned/logged/audited;
 *  - webhook URLs pass the task-8 SSRF + host allowlist validation before
 *    encryption; config accepts non-secret keys only;
 *  - replay only for dead_letter/uncertain deliveries, bounded count, and the
 *    outbox aggregate is recomputed in the same transaction.
 */

import { randomUUID } from 'node:crypto';
import type { AuthContext, AuthConfig } from '../auth/types.js';
import { consumeStepUpInTransaction } from '../security/stepUpService.js';
import { STEP_UP_ACTIONS, buildStepUpTarget } from '../security/stepUp.js';
import { writeAudit } from '../audit/audit.js';
import type { DbPool } from '../db/pool.js';
import { withTransaction } from '../db/transaction.js';
import { HttpError } from '../http/errors.js';
import {
  WECOM_GROUP_EVENTS,
  INTERNAL_NOTIFICATION_EVENTS,
  isWeComGroupEvent,
  maskEmail,
} from './messages.js';
import {
  isOutboxChannel,
  isOutboxStatus,
  isReplayableStatus,
  planReplay,
  type OutboxChannel,
  type OutboxStatus,
} from './outboxPolicy.js';
import {
  WebhookSecurityError,
  compileWebhookAllowlist,
  validateWebhookUrlSyntax,
} from './security.js';
import {
  ChannelCredentialError,
  decryptChannelCredentials,
  encryptChannelCredentials,
  findForbiddenConfigKeys,
} from './channelSecrets.js';
import { recomputeOutboxStatus } from './worker.js';
import { isUuid, parseLimit, toIso } from './validation.js';

const CHANNEL_TYPES = ['email', 'wecom_group_webhook', 'wecom_ws_alert'] as const;
type ConfigurableChannelType = (typeof CHANNEL_TYPES)[number];
const CHANNEL_STATUSES = ['disabled', 'enabled', 'testing'] as const;
type ChannelStatus = (typeof CHANNEL_STATUSES)[number];
const TEMPLATE_CHANNELS = ['in_app', 'email', 'wecom_group_webhook', 'wecom_ws_alert'] as const;
const TEMPLATE_LOCALES = ['en', 'zh-CN', 'es', 'fr'] as const;
const KNOWN_EVENTS = new Set<string>([...INTERNAL_NOTIFICATION_EVENTS, ...WECOM_GROUP_EVENTS]);
const MAX_REPLAY_COUNT = 5;

export interface ChannelAdminOptions {
  nodeEnv?: string;
  /** Explicit encryption key; falls back to SECURITY_ENCRYPTION_KEY via channelSecrets. */
  encryptionKey?: Parameters<typeof encryptChannelCredentials>[3];
}

function nodeEnv(options?: ChannelAdminOptions): string {
  return options?.nodeEnv ?? process.env.NODE_ENV ?? 'development';
}

function bad(code: string, message: string): HttpError {
  return new HttpError(400, code, message);
}

function conflict(code: string, message: string): HttpError {
  return new HttpError(409, code, message);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function requireChannelType(value: unknown): ConfigurableChannelType {
  if (typeof value !== 'string' || !(CHANNEL_TYPES as readonly string[]).includes(value)) {
    throw bad('invalid_channel_type', 'channelType must be email, wecom_group_webhook or wecom_ws_alert.');
  }
  return value as ConfigurableChannelType;
}

function requireStatus(value: unknown): ChannelStatus {
  if (typeof value !== 'string' || !(CHANNEL_STATUSES as readonly string[]).includes(value)) {
    throw bad('invalid_channel_status', 'status must be disabled, enabled or testing.');
  }
  return value as ChannelStatus;
}

function requireName(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.trim().length > 120) {
    throw bad('invalid_channel_name', 'name must be 1..120 characters.');
  }
  return value.trim();
}

function validateHostList(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.some(entry => typeof entry !== 'string')) {
    throw bad('invalid_allowed_hosts', 'allowedHosts must be an array of hostnames.');
  }
  const hosts = raw.map(entry => (entry as string).trim()).filter(entry => entry.length > 0);
  if (hosts.length === 0) return [];
  if (hosts.length > 20) throw bad('invalid_allowed_hosts', 'allowedHosts may contain at most 20 hosts.');
  try {
    const compiled = compileWebhookAllowlist(hosts);
    return [...compiled.hosts, ...compiled.wildcards.map(suffix => `*.${suffix}`)];
  } catch (error) {
    if (error instanceof WebhookSecurityError) {
      throw bad('invalid_allowed_hosts', 'allowedHosts contains an invalid host entry.');
    }
    throw error;
  }
}

function validateEventTypes(raw: unknown, channelType: ConfigurableChannelType): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.some(entry => typeof entry !== 'string')) {
    throw bad('invalid_event_types', 'eventTypes must be an array of event names.');
  }
  const events = [...new Set(raw.map(entry => (entry as string).trim()).filter(Boolean))];
  if (events.length > 100) throw bad('invalid_event_types', 'eventTypes may contain at most 100 events.');
  for (const event of events) {
    if (!KNOWN_EVENTS.has(event)) throw bad('invalid_event_types', `Unknown event type in eventTypes: ${event}.`);
    if (channelType === 'wecom_group_webhook' && !isWeComGroupEvent(event)) {
      throw bad('invalid_event_types', 'wecom_group_webhook channels accept only minimal group-summary events.');
    }
  }
  return events;
}

function validateEmailAddress(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length > 320 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value.trim())) {
    throw bad('invalid_channel_config', `${field} must be a valid email address.`);
  }
  return value.trim();
}

function validatePublicHostname(value: unknown, field: string): string {
  if (typeof value !== 'string') throw bad('invalid_channel_config', `${field} must be a hostname.`);
  const host = value.trim().toLowerCase();
  let compiled: ReturnType<typeof compileWebhookAllowlist> | null = null;
  try {
    compiled = compileWebhookAllowlist([host]);
  } catch {
    compiled = null;
  }
  if (!compiled || compiled.hosts[0] !== host) {
    throw bad('invalid_channel_config', `${field} must be a valid public hostname.`);
  }
  return host;
}

interface NormalizedChannelInput {
  config: Record<string, unknown>;
  credentials: Record<string, unknown> | null;
  allowedHosts: string[];
  eventTypes: string[];
  status: ChannelStatus;
}

function validateChannelInput(
  channelType: ConfigurableChannelType,
  rawConfig: unknown,
  rawCredentials: unknown,
  rawHosts: unknown,
  rawEvents: unknown,
  status: ChannelStatus
): NormalizedChannelInput {
  const config = asRecord(rawConfig ?? {}) ?? {};
  if (findForbiddenConfigKeys(config).length > 0) {
    throw bad('secret_in_config', 'Secrets must be supplied as write-only credentials, not in config.');
  }
  const allowedHosts = validateHostList(rawHosts);
  const eventTypes = validateEventTypes(rawEvents, channelType);
  const credentials = asRecord(rawCredentials ?? null);
  if (config.transport !== undefined && config.transport !== 'stub') {
    throw conflict(
      'external_delivery_gate_pending',
      'Real external transports are Owner/Environment gate pending; only transport "stub" is accepted.'
    );
  }
  const normalized: Record<string, unknown> = { ...config, transport: 'stub' };

  if (channelType === 'wecom_group_webhook') {
    for (const key of Object.keys(config)) {
      if (!['groupName', 'mentionPolicy', 'transport'].includes(key)) {
        throw bad('invalid_channel_config', `Unknown channel config key: ${key}.`);
      }
    }
    if (config.groupName !== undefined) {
      if (typeof config.groupName !== 'string' || config.groupName.trim().length === 0 || config.groupName.length > 120) {
        throw bad('invalid_channel_config', 'groupName must be 1..120 characters.');
      }
      normalized.groupName = config.groupName.trim();
    }
    if (config.mentionPolicy !== undefined && config.mentionPolicy !== 'current_sales_only') {
      throw bad('invalid_channel_config', 'mentionPolicy must be current_sales_only.');
    }
    normalized.mentionPolicy = 'current_sales_only';
    if (credentials) {
      if (Object.keys(credentials).some(key => key !== 'webhookUrl')) {
        throw bad('invalid_channel_credentials', 'wecom_group_webhook credentials only accept webhookUrl.');
      }
      if (typeof credentials.webhookUrl !== 'string') {
        throw bad('invalid_channel_credentials', 'webhookUrl is required.');
      }
      if (allowedHosts.length === 0) {
        throw bad('invalid_allowed_hosts', 'A webhook channel requires an explicit host allowlist.');
      }
      try {
        const parsed = validateWebhookUrlSyntax(credentials.webhookUrl, { allowedHosts, allowedPorts: [443] });
        normalized.host = parsed.hostname;
      } catch (error) {
        if (error instanceof WebhookSecurityError) {
          throw bad('invalid_webhook_url', 'Webhook URL is not allowed by the SSRF policy and host allowlist.');
        }
        throw error;
      }
    }
  } else if (channelType === 'email') {
    for (const key of Object.keys(config)) {
      if (!['smtpHost', 'smtpPort', 'fromAddress', 'tls', 'transport'].includes(key)) {
        throw bad('invalid_channel_config', `Unknown channel config key: ${key}.`);
      }
    }
    if (config.smtpHost !== undefined) normalized.smtpHost = validatePublicHostname(config.smtpHost, 'smtpHost');
    if (config.smtpPort !== undefined) {
      const port = Number(config.smtpPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw bad('invalid_channel_config', 'smtpPort must be an integer between 1 and 65535.');
      }
      normalized.smtpPort = port;
    }
    if (config.fromAddress !== undefined) normalized.fromAddress = validateEmailAddress(config.fromAddress, 'fromAddress');
    if (config.tls !== undefined && typeof config.tls !== 'boolean') {
      throw bad('invalid_channel_config', 'tls must be a boolean.');
    }
    if (credentials) {
      for (const [key, value] of Object.entries(credentials)) {
        if (!['smtpUsername', 'smtpPassword'].includes(key)) {
          throw bad('invalid_channel_credentials', `Unknown email credential field: ${key}.`);
        }
        if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
          throw bad('invalid_channel_credentials', 'Email credentials must be non-empty strings.');
        }
      }
      if (!credentials.smtpPassword) throw bad('invalid_channel_credentials', 'smtpPassword is required.');
    }
  } else {
    for (const key of Object.keys(config)) {
      if (!['endpointHost', 'transport'].includes(key)) {
        throw bad('invalid_channel_config', `Unknown channel config key: ${key}.`);
      }
    }
    if (config.endpointHost !== undefined) {
      normalized.endpointHost = validatePublicHostname(config.endpointHost, 'endpointHost');
    }
    if (credentials) {
      for (const [key, value] of Object.entries(credentials)) {
        if (!['botId', 'secret'].includes(key)) {
          throw bad('invalid_channel_credentials', `Unknown wecom_ws_alert credential field: ${key}.`);
        }
        if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
          throw bad('invalid_channel_credentials', 'WebSocket credentials must be non-empty strings.');
        }
      }
      if (!credentials.secret) throw bad('invalid_channel_credentials', 'secret is required.');
    }
  }

  if (status !== 'disabled' && allowedHosts.length === 0) {
    throw bad('invalid_allowed_hosts', 'allowedHosts is required before a channel can be enabled or tested.');
  }
  if (status !== 'disabled' && eventTypes.length === 0) {
    throw bad('invalid_event_types', 'eventTypes is required before a channel can be enabled or tested.');
  }
  return { config: normalized, credentials, allowedHosts, eventTypes, status };
}

interface ChannelRow {
  id: string;
  channel_type: ConfigurableChannelType;
  name: string;
  status: ChannelStatus;
  config: Record<string, unknown>;
  credentials_ciphertext: string | null;
  credentials_key_version: number | null;
  allowed_hosts: string[];
  event_types: string[];
  last_tested_at: Date | null;
  created_by_user_id: string | null;
  updated_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
  consecutive_failures?: number | null;
  last_success_at?: Date | null;
  last_failure_at?: Date | null;
  last_error_code?: string | null;
  last_checked_at?: Date | null;
}

export interface NotificationChannelDto {
  id: string;
  channelType: ConfigurableChannelType;
  name: string;
  status: ChannelStatus;
  config: Record<string, unknown>;
  allowedHosts: string[];
  eventTypes: string[];
  credentialsConfigured: boolean;
  credentialsKeyVersion: number | null;
  deliveryMode: 'stub' | 'unconfigured';
  hostSummary: string | null;
  lastTestedAt: string | null;
  createdByUserId: string | null;
  updatedByUserId: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  health: {
    consecutiveFailures: number;
    lastSuccessAt: string | null;
    lastFailureAt: string | null;
    lastErrorCode: string | null;
    lastCheckedAt: string | null;
  } | null;
}

const CHANNEL_SELECT = `
  SELECT ch.*, h.consecutive_failures, h.last_success_at, h.last_failure_at,
         h.last_error_code, h.last_checked_at
  FROM notification_channels ch
  LEFT JOIN channel_health h ON h.channel_id = ch.id
`;

function toChannelDto(row: ChannelRow): NotificationChannelDto {
  const configured = row.credentials_ciphertext !== null;
  const config = row.config ?? {};
  return {
    id: row.id,
    channelType: row.channel_type,
    name: row.name,
    status: row.status,
    config,
    allowedHosts: row.allowed_hosts ?? [],
    eventTypes: row.event_types ?? [],
    credentialsConfigured: configured,
    credentialsKeyVersion: row.credentials_key_version,
    deliveryMode: configured && config.transport === 'stub' ? 'stub' : 'unconfigured',
    hostSummary:
      row.channel_type === 'wecom_group_webhook'
        ? typeof config.host === 'string'
          ? `https://${config.host}/…`
          : null
        : typeof config.smtpHost === 'string'
          ? config.smtpHost
          : typeof config.endpointHost === 'string'
            ? config.endpointHost
            : null,
    lastTestedAt: toIso(row.last_tested_at),
    createdByUserId: row.created_by_user_id,
    updatedByUserId: row.updated_by_user_id,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    health:
      row.consecutive_failures === undefined || row.consecutive_failures === null
        ? null
        : {
            consecutiveFailures: Number(row.consecutive_failures),
            lastSuccessAt: toIso(row.last_success_at),
            lastFailureAt: toIso(row.last_failure_at),
            lastErrorCode: row.last_error_code ?? null,
            lastCheckedAt: toIso(row.last_checked_at),
          },
  };
}

function auditChannel(row: ChannelRow) {
  return {
    channelType: row.channel_type,
    name: row.name,
    status: row.status,
    allowedHosts: row.allowed_hosts,
    eventTypes: row.event_types,
    config: row.config,
    credentialsConfigured: row.credentials_ciphertext !== null,
  };
}

function channelUuid(raw: string): string {
  if (!isUuid(raw)) throw new HttpError(404, 'channel_not_found', 'Notification channel not found.');
  return raw.toLowerCase();
}

export async function listNotificationChannels(pool: DbPool): Promise<NotificationChannelDto[]> {
  const result = await pool.query<ChannelRow>(`${CHANNEL_SELECT} ORDER BY ch.channel_type, ch.created_at, ch.id`);
  return result.rows.map(toChannelDto);
}

export async function createNotificationChannel(
  pool: DbPool,
  auth: AuthContext,
  body: unknown,
  options: ChannelAdminOptions = {}
): Promise<NotificationChannelDto> {
  const input = asRecord(body);
  if (!input) throw bad('invalid_request', 'Request body must be an object.');
  const channelType = requireChannelType(input.channelType);
  const name = requireName(input.name);
  const status = input.status === undefined ? 'disabled' : requireStatus(input.status);
  const id = randomUUID();
  const normalized = validateChannelInput(
    channelType,
    input.config,
    input.credentials,
    input.allowedHosts,
    input.eventTypes,
    status
  );
  if (normalized.status !== 'disabled') {
    if (nodeEnv(options) === 'production') {
      throw conflict(
        'external_delivery_gate_pending',
        'External notification channels must stay disabled in production until real credentials and transports are verified.'
      );
    }
    if (!normalized.credentials) {
      throw bad('invalid_channel_credentials', 'Credentials are required before enabling a channel.');
    }
  }
  if (channelType === 'wecom_group_webhook' && !normalized.credentials) {
    throw bad('invalid_channel_credentials', 'webhookUrl is required for a WeCom group webhook channel.');
  }
  let ciphertext: string | null = null;
  let keyVersion: number | null = null;
  if (normalized.credentials) {
    try {
      const encrypted = encryptChannelCredentials(normalized.credentials, channelType, id, options.encryptionKey);
      ciphertext = encrypted.ciphertext;
      keyVersion = encrypted.keyVersion;
    } catch (error) {
      if (error instanceof ChannelCredentialError) {
        throw new HttpError(500, 'channel_credentials_unavailable', 'Channel credentials could not be encrypted.');
      }
      throw error;
    }
  }
  return withTransaction(pool, async client => {
    const inserted = await client.query<ChannelRow>(
      `INSERT INTO notification_channels
        (id, channel_type, name, status, config, credentials_ciphertext, credentials_key_version,
         allowed_hosts, event_types, created_by_user_id, updated_by_user_id)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8::text[], $9::text[], $10, $10)
       RETURNING *`,
      [
        id,
        channelType,
        name,
        normalized.status,
        JSON.stringify(normalized.config),
        ciphertext,
        keyVersion,
        normalized.allowedHosts,
        normalized.eventTypes,
        auth.user.id,
      ]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'NOTIFICATION_CHANNEL_CREATED',
      targetType: 'notification_channel',
      targetId: id,
      details: auditChannel(inserted.rows[0]),
    });
    return toChannelDto(inserted.rows[0]);
  });
}

export async function updateNotificationChannel(
  pool: DbPool,
  auth: AuthContext,
  rawId: string,
  body: unknown,
  options: ChannelAdminOptions = {}
): Promise<NotificationChannelDto> {
  const id = channelUuid(rawId);
  const input = asRecord(body);
  if (!input) throw bad('invalid_request', 'Request body must be an object.');
  return withTransaction(pool, async client => {
    const existingResult = await client.query<ChannelRow>(
      'SELECT * FROM notification_channels WHERE id = $1 FOR UPDATE',
      [id]
    );
    const existing = existingResult.rows[0];
    if (!existing) throw new HttpError(404, 'channel_not_found', 'Notification channel not found.');
    const name = input.name === undefined ? existing.name : requireName(input.name);
    const status = input.status === undefined ? existing.status : requireStatus(input.status);
    const nextConfig = input.config === undefined ? existing.config : input.config;
    const nextHosts = input.allowedHosts === undefined ? existing.allowed_hosts : input.allowedHosts;
    const nextEvents = input.eventTypes === undefined ? existing.event_types : input.eventTypes;
    let nextCredentials: Record<string, unknown> | null = null;
    if (input.credentials !== undefined && input.credentials !== null) {
      const parsed = asRecord(input.credentials);
      if (!parsed) throw bad('invalid_channel_credentials', 'credentials must be an object.');
      nextCredentials = parsed;
    }
    let existingUrl: string | null = null;
    if (
      existing.channel_type === 'wecom_group_webhook' &&
      nextCredentials === null &&
      existing.credentials_ciphertext &&
      (input.allowedHosts !== undefined || status !== 'disabled')
    ) {
      try {
        const decrypted = decryptChannelCredentials(existing.credentials_ciphertext, existing.channel_type, existing.id, options.encryptionKey);
        existingUrl = typeof decrypted.webhookUrl === 'string' ? decrypted.webhookUrl : null;
      } catch (error) {
        if (error instanceof ChannelCredentialError) {
          throw new HttpError(500, 'channel_credentials_unavailable', 'Channel credentials could not be decrypted.');
        }
        throw error;
      }
    }
    // `config.host` is a server-derived, non-secret summary; strip it before
    // re-validating so an update cannot forge the displayed webhook host.
    let configForValidation = nextConfig;
    if (
      existing.channel_type === 'wecom_group_webhook' &&
      nextConfig &&
      typeof nextConfig === 'object' &&
      !Array.isArray(nextConfig)
    ) {
      const { host: _derivedHost, ...rest } = nextConfig as Record<string, unknown>;
      configForValidation = rest;
    }
    const credentialInput = nextCredentials ?? (existingUrl ? { webhookUrl: existingUrl } : null);
    const normalized = validateChannelInput(
      existing.channel_type,
      configForValidation,
      credentialInput,
      nextHosts,
      nextEvents,
      status
    );
    if (normalized.status !== 'disabled' && nodeEnv(options) === 'production') {
      throw conflict(
        'external_delivery_gate_pending',
        'External notification channels must stay disabled in production until real credentials and transports are verified.'
      );
    }
    if (normalized.status !== 'disabled' && !nextCredentials && !existing.credentials_ciphertext) {
      throw bad('invalid_channel_credentials', 'Credentials are required before enabling a channel.');
    }
    if (existing.channel_type === 'wecom_group_webhook' && nextCredentials === null && existingUrl !== null) {
      try {
        normalized.config = {
          ...normalized.config,
          host: validateWebhookUrlSyntax(existingUrl, {
            allowedHosts: normalized.allowedHosts,
            allowedPorts: [443],
          }).hostname,
        };
      } catch (error) {
        if (error instanceof WebhookSecurityError) {
          throw bad('invalid_webhook_url', 'Webhook URL is not allowed by the updated host allowlist.');
        }
        throw error;
      }
    }
    let ciphertext = existing.credentials_ciphertext;
    let keyVersion = existing.credentials_key_version;
    if (nextCredentials) {
      try {
        const encrypted = encryptChannelCredentials(nextCredentials, existing.channel_type, existing.id, options.encryptionKey);
        ciphertext = encrypted.ciphertext;
        keyVersion = encrypted.keyVersion;
      } catch (error) {
        if (error instanceof ChannelCredentialError) {
          throw new HttpError(500, 'channel_credentials_unavailable', 'Channel credentials could not be encrypted.');
        }
        throw error;
      }
    }
    const updated = await client.query<ChannelRow>(
      `UPDATE notification_channels
       SET name = $2, status = $3, config = $4::jsonb, credentials_ciphertext = $5,
           credentials_key_version = $6, allowed_hosts = $7::text[], event_types = $8::text[],
           updated_by_user_id = $9, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [
        id,
        name,
        normalized.status,
        JSON.stringify(normalized.config),
        ciphertext,
        keyVersion,
        normalized.allowedHosts,
        normalized.eventTypes,
        auth.user.id,
      ]
    );
    const row = updated.rows[0];
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'NOTIFICATION_CHANNEL_UPDATED',
      targetType: 'notification_channel',
      targetId: id,
      details: { ...auditChannel(row), credentialsRotated: nextCredentials !== null },
    });
    return toChannelDto(row);
  });
}

// ---------------------------------------------------------------------------
// WeCom mappings
// ---------------------------------------------------------------------------

export interface WecomMappingDto {
  internalUserId: string;
  internalName: string;
  internalEmail: string;
  wecomUserId: string;
  active: boolean;
  updatedAt: string | null;
}

const WECOM_USERID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,127}$/;

export async function listWecomMappings(pool: DbPool): Promise<WecomMappingDto[]> {
  const result = await pool.query<{
    internal_user_id: string;
    name: string;
    email: string;
    wecom_userid: string;
    active: boolean;
    updated_at: Date;
  }>(
    `SELECT m.internal_user_id, iu.name, iu.email, m.wecom_userid, m.active, m.updated_at
     FROM wecom_user_mappings m JOIN internal_users iu ON iu.id = m.internal_user_id
     ORDER BY iu.name, iu.id`
  );
  return result.rows.map(row => ({
    internalUserId: row.internal_user_id,
    internalName: row.name,
    internalEmail: row.email,
    wecomUserId: row.wecom_userid,
    active: row.active,
    updatedAt: toIso(row.updated_at),
  }));
}

export async function putWecomMappings(pool: DbPool, auth: AuthContext, body: unknown): Promise<WecomMappingDto[]> {
  const input = asRecord(body);
  const raw = input?.mappings;
  if (!Array.isArray(raw)) throw bad('invalid_mappings', 'mappings must be an array.');
  if (raw.length > 500) throw bad('invalid_mappings', 'Too many mappings.');
  return withTransaction(pool, async client => {
    for (const entry of raw) {
      const row = asRecord(entry);
      if (!row) throw bad('invalid_mappings', 'Each mapping must be an object.');
      const internalUserId = typeof row.internalUserId === 'string' ? row.internalUserId.trim() : '';
      if (!isUuid(internalUserId)) throw bad('invalid_mappings', 'internalUserId must be a UUID.');
      const active = row.active === undefined ? true : row.active;
      if (typeof active !== 'boolean') throw bad('invalid_mappings', 'active must be a boolean.');
      const user = await client.query<{ id: string }>(
        `SELECT id FROM internal_users WHERE id = $1 AND status = 'active'`,
        [internalUserId]
      );
      if (!user.rows[0]) throw bad('invalid_mappings', 'Mapping target must be an active internal user.');
      if (!active) {
        await client.query(
          `UPDATE wecom_user_mappings SET active = false, updated_at = now() WHERE internal_user_id = $1`,
          [internalUserId]
        );
        continue;
      }
      const wecomUserId = typeof row.wecomUserId === 'string' ? row.wecomUserId.trim() : '';
      if (!WECOM_USERID_PATTERN.test(wecomUserId) || wecomUserId.startsWith('@') || wecomUserId.toLowerCase() === 'all') {
        throw bad('invalid_wecom_userid', 'wecomUserId is invalid (never @all or blank).');
      }
      try {
        await client.query(
          `INSERT INTO wecom_user_mappings (internal_user_id, wecom_userid, active, mapped_by_user_id, updated_at)
           VALUES ($1, $2, true, $3, now())
           ON CONFLICT (internal_user_id) DO UPDATE SET
             wecom_userid = EXCLUDED.wecom_userid, active = true,
             mapped_by_user_id = EXCLUDED.mapped_by_user_id, updated_at = now()`,
          [internalUserId, wecomUserId, auth.user.id]
        );
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw conflict('wecom_userid_conflict', 'This WeCom UserID is already mapped to another active user.');
        }
        throw error;
      }
    }
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'WECOM_MAPPINGS_UPDATED',
      targetType: 'wecom_user_mapping',
      details: {
        entries: raw.map(entry => {
          const row = entry as Record<string, unknown>;
          return {
            internalUserId: row.internalUserId,
            active: row.active === undefined ? true : row.active,
            wecomUserIdSet: typeof row.wecomUserId === 'string' && row.wecomUserId.trim().length > 0,
          };
        }),
      },
    });
    const result = await client.query<{
      internal_user_id: string;
      name: string;
      email: string;
      wecom_userid: string;
      active: boolean;
      updated_at: Date;
    }>(
      `SELECT m.internal_user_id, iu.name, iu.email, m.wecom_userid, m.active, m.updated_at
       FROM wecom_user_mappings m JOIN internal_users iu ON iu.id = m.internal_user_id
       ORDER BY iu.name, iu.id`
    );
    return result.rows.map(row => ({
      internalUserId: row.internal_user_id,
      internalName: row.name,
      internalEmail: row.email,
      wecomUserId: row.wecom_userid,
      active: row.active,
      updatedAt: toIso(row.updated_at),
    }));
  });
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export interface NotificationTemplateDto {
  id: string;
  templateKey: string;
  channel: string;
  locale: string;
  subjectTemplate: string | null;
  bodyTemplate: string;
  version: number;
  active: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

interface TemplateRow {
  id: string;
  template_key: string;
  channel: string;
  locale: string;
  subject_template: string | null;
  body_template: string;
  version: number;
  active: boolean;
  created_at: Date;
  updated_at: Date;
}

function toTemplateDto(row: TemplateRow): NotificationTemplateDto {
  return {
    id: row.id,
    templateKey: row.template_key,
    channel: row.channel,
    locale: row.locale,
    subjectTemplate: row.subject_template,
    bodyTemplate: row.body_template,
    version: Number(row.version),
    active: row.active,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function listNotificationTemplates(
  pool: DbPool,
  filters: { channel?: string; locale?: string; templateKey?: string } = {}
): Promise<NotificationTemplateDto[]> {
  const clauses: string[] = ['TRUE'];
  const params: unknown[] = [];
  if (filters.channel !== undefined) {
    if (!(TEMPLATE_CHANNELS as readonly string[]).includes(filters.channel)) {
      throw bad('invalid_channel', 'channel filter is invalid.');
    }
    params.push(filters.channel);
    clauses.push(`channel = $${params.length}`);
  }
  if (filters.locale !== undefined) {
    if (!(TEMPLATE_LOCALES as readonly string[]).includes(filters.locale)) {
      throw bad('invalid_locale', 'locale filter is invalid.');
    }
    params.push(filters.locale);
    clauses.push(`locale = $${params.length}`);
  }
  if (filters.templateKey !== undefined) {
    params.push(filters.templateKey);
    clauses.push(`template_key = $${params.length}`);
  }
  params.push(200);
  const result = await pool.query<TemplateRow>(
    `SELECT * FROM notification_templates WHERE ${clauses.join(' AND ')}
     ORDER BY template_key, channel, locale, version DESC LIMIT $${params.length}`,
    params
  );
  return result.rows.map(toTemplateDto);
}

export async function createNotificationTemplate(
  pool: DbPool,
  auth: AuthContext,
  body: unknown
): Promise<NotificationTemplateDto> {
  const input = asRecord(body);
  if (!input) throw bad('invalid_request', 'Request body must be an object.');
  const templateKey = typeof input.templateKey === 'string' ? input.templateKey.trim() : '';
  if (!/^[a-z][a-z0-9_.]{1,79}$/.test(templateKey)) {
    throw bad('invalid_template_key', 'templateKey must match ^[a-z][a-z0-9_.]{1,79}$.');
  }
  const channel = typeof input.channel === 'string' ? input.channel : '';
  if (!(TEMPLATE_CHANNELS as readonly string[]).includes(channel)) throw bad('invalid_channel', 'channel is invalid.');
  const locale = typeof input.locale === 'string' ? input.locale : 'en';
  if (!(TEMPLATE_LOCALES as readonly string[]).includes(locale)) throw bad('invalid_locale', 'locale is invalid.');
  const bodyTemplate = typeof input.bodyTemplate === 'string' ? input.bodyTemplate : '';
  if (bodyTemplate.trim().length === 0 || bodyTemplate.length > 20_000) {
    throw bad('invalid_body_template', 'bodyTemplate must be 1..20000 characters.');
  }
  let subjectTemplate: string | null = null;
  if (input.subjectTemplate !== undefined && input.subjectTemplate !== null) {
    if (typeof input.subjectTemplate !== 'string' || input.subjectTemplate.length > 300) {
      throw bad('invalid_subject_template', 'subjectTemplate must be a string of at most 300 characters.');
    }
    subjectTemplate = input.subjectTemplate;
  }
  return withTransaction(pool, async client => {
    const versionResult = await client.query<{ next: number }>(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next FROM notification_templates
       WHERE template_key = $1 AND channel = $2 AND locale = $3`,
      [templateKey, channel, locale]
    );
    const version = Number(versionResult.rows[0]?.next ?? 1);
    const inserted = await client.query<TemplateRow>(
      `INSERT INTO notification_templates
        (id, template_key, channel, locale, subject_template, body_template, version, active,
         created_by_user_id, updated_by_user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, false, $8, $8) RETURNING *`,
      [randomUUID(), templateKey, channel, locale, subjectTemplate, bodyTemplate, version, auth.user.id]
    );
    const row = inserted.rows[0];
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'NOTIFICATION_TEMPLATE_CREATED',
      targetType: 'notification_template',
      targetId: row.id,
      details: { templateKey, channel, locale, version },
    });
    return toTemplateDto(row);
  });
}

export async function activateNotificationTemplate(
  pool: DbPool,
  auth: AuthContext,
  rawId: string
): Promise<NotificationTemplateDto> {
  if (!isUuid(rawId)) throw new HttpError(404, 'template_not_found', 'Notification template not found.');
  const id = rawId.toLowerCase();
  return withTransaction(pool, async client => {
    const found = await client.query<TemplateRow>('SELECT * FROM notification_templates WHERE id = $1 FOR UPDATE', [id]);
    const row = found.rows[0];
    if (!row) throw new HttpError(404, 'template_not_found', 'Notification template not found.');
    await client.query(
      `UPDATE notification_templates SET active = false, updated_at = now()
       WHERE template_key = $1 AND channel = $2 AND locale = $3 AND id <> $4 AND active = true`,
      [row.template_key, row.channel, row.locale, id]
    );
    const updated = await client.query<TemplateRow>(
      `UPDATE notification_templates SET active = true, updated_by_user_id = $2, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [id, auth.user.id]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'NOTIFICATION_TEMPLATE_ACTIVATED',
      targetType: 'notification_template',
      targetId: id,
      details: { templateKey: row.template_key, channel: row.channel, locale: row.locale, version: row.version },
    });
    return toTemplateDto(updated.rows[0]);
  });
}

// ---------------------------------------------------------------------------
// Delivery ledger
// ---------------------------------------------------------------------------

export interface DeliveryDto {
  id: string;
  outboxId: string | null;
  notificationId: string | null;
  channel: OutboxChannel;
  channelId: string | null;
  recipientType: 'internal' | 'customer';
  recipientId: string;
  destinationMasked: string;
  templateKey: string | null;
  templateVersion: number | null;
  locale: string | null;
  status: OutboxStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  deliveredAt: string | null;
  lastErrorCode: string | null;
  lastErrorSummary: string | null;
  responseCode: number | null;
  replayCount: number;
  createdAt: string | null;
  updatedAt: string | null;
}

interface DeliveryRow {
  id: string;
  outbox_id: string | null;
  notification_id: string | null;
  channel: OutboxChannel;
  channel_id: string | null;
  recipient_type: 'internal' | 'customer';
  recipient_id: string;
  destination: string;
  template_key: string | null;
  template_version: number | null;
  locale: string | null;
  status: OutboxStatus;
  attempts: number;
  max_attempts: number;
  next_attempt_at: Date;
  last_attempt_at: Date | null;
  delivered_at: Date | null;
  last_error_code: string | null;
  last_error_summary: string | null;
  response_code: number | null;
  replay_count: number;
  created_at: Date;
  updated_at: Date;
}

function maskDestination(destination: string): string {
  if (destination.includes('@')) return maskEmail(destination);
  if (/^in_app:[0-9a-f-]{36}$/i.test(destination)) return 'in_app';
  return destination.length > 24 ? `${destination.slice(0, 8)}…` : destination;
}

function toDeliveryDto(row: DeliveryRow): DeliveryDto {
  return {
    id: row.id,
    outboxId: row.outbox_id,
    notificationId: row.notification_id,
    channel: row.channel,
    channelId: row.channel_id,
    recipientType: row.recipient_type,
    recipientId: row.recipient_id,
    destinationMasked: maskDestination(row.destination),
    templateKey: row.template_key,
    templateVersion: row.template_version,
    locale: row.locale,
    status: row.status,
    attempts: Number(row.attempts),
    maxAttempts: Number(row.max_attempts),
    nextAttemptAt: toIso(row.next_attempt_at),
    lastAttemptAt: toIso(row.last_attempt_at),
    deliveredAt: toIso(row.delivered_at),
    lastErrorCode: row.last_error_code,
    lastErrorSummary: row.last_error_summary,
    responseCode: row.response_code,
    replayCount: Number(row.replay_count),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function listNotificationDeliveries(
  pool: DbPool,
  filters: { status?: string; channel?: string; outboxId?: string; limit?: unknown }
): Promise<{ items: DeliveryDto[]; hasMore: boolean; limit: number }> {
  const limit = parseLimit(filters.limit, { fallback: 50, max: 200, code: 'invalid_limit', field: 'limit' });
  const clauses: string[] = ['TRUE'];
  const params: unknown[] = [];
  if (filters.status !== undefined) {
    if (!isOutboxStatus(filters.status)) throw bad('invalid_filter', 'status filter is invalid.');
    params.push(filters.status);
    clauses.push(`status = $${params.length}`);
  }
  if (filters.channel !== undefined) {
    if (!isOutboxChannel(filters.channel)) throw bad('invalid_filter', 'channel filter is invalid.');
    params.push(filters.channel);
    clauses.push(`channel = $${params.length}`);
  }
  if (filters.outboxId !== undefined) {
    if (!isUuid(filters.outboxId)) throw bad('invalid_filter', 'outboxId filter must be a UUID.');
    params.push(filters.outboxId.toLowerCase());
    clauses.push(`outbox_id = $${params.length}`);
  }
  params.push(limit + 1);
  const result = await pool.query<DeliveryRow>(
    `SELECT * FROM notification_deliveries WHERE ${clauses.join(' AND ')}
     ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
    params
  );
  const hasMore = result.rows.length > limit;
  return {
    items: (hasMore ? result.rows.slice(0, limit) : result.rows).map(toDeliveryDto),
    hasMore,
    limit,
  };
}

export async function retryNotificationDelivery(
  pool: DbPool,
  auth: AuthContext,
  rawId: string
): Promise<{ delivery: DeliveryDto; outboxStatus: OutboxStatus | null }> {
  if (!isUuid(rawId)) throw new HttpError(404, 'delivery_not_found', 'Notification delivery not found.');
  const id = rawId.toLowerCase();
  return withTransaction(pool, async client => {
    const found = await client.query<DeliveryRow>('SELECT * FROM notification_deliveries WHERE id = $1 FOR UPDATE', [id]);
    const row = found.rows[0];
    if (!row) throw new HttpError(404, 'delivery_not_found', 'Notification delivery not found.');
    if (!isReplayableStatus(row.status)) {
      throw conflict('delivery_not_replayable', 'Only dead_letter or uncertain deliveries can be replayed after verification.');
    }
    const replayCount = Number(row.replay_count);
    if (replayCount >= MAX_REPLAY_COUNT) {
      throw conflict('replay_limit_reached', 'This delivery reached the maximum replay count.');
    }
    const now = new Date();
    const plan = planReplay({ status: row.status, replayCount, now });
    if (!plan.allowed) {
      throw conflict('delivery_not_replayable', 'Only dead_letter or uncertain deliveries can be replayed.');
    }
    const updated = await client.query<DeliveryRow>(
      `UPDATE notification_deliveries
       SET status = 'pending', attempts = 0, next_attempt_at = $2, last_error_code = NULL,
           last_error_summary = NULL, delivered_at = NULL, replay_count = $3, updated_at = $2
       WHERE id = $1 RETURNING *`,
      [id, now, plan.replayCount]
    );
    let outboxStatus: OutboxStatus | null = null;
    if (row.outbox_id) outboxStatus = await recomputeOutboxStatus(client, row.outbox_id, now);
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'NOTIFICATION_DELIVERY_REPLAYED',
      targetType: 'notification_delivery',
      targetId: id,
      details: {
        outboxId: row.outbox_id,
        channel: row.channel,
        previousStatus: row.status,
        replayCount: plan.replayCount,
        outboxStatus,
      },
    });
    return { delivery: toDeliveryDto(updated.rows[0]), outboxStatus };
  });
}


// ---------------------------------------------------------------------------
// P33: channel test (step-up; stub / dedicated test target only)
// ---------------------------------------------------------------------------

export interface ChannelTestResult {
  ok: boolean;
  mode: 'stub';
  externalSent: false;
  message: string;
  channel: {
    id: string;
    channelType: ConfigurableChannelType;
    name: string;
    status: ChannelStatus;
    transport: 'stub';
    eventTypes: string[];
    allowedHosts: string[];
    credentialsConfigured: boolean;
    mappingCount: number | null;
  };
  messagePreview: string | null;
  testedAt: string;
  stepUpChallengeId: string;
}

/**
 * Validate and "test" a channel without any external network call.
 *
 * Step-up: action `CHANNEL_TEST`, target `channel:<channelId>`, params `{}`.
 * This build only supports stub channels: production is rejected with 409
 * `external_delivery_gate_pending`, real transports are rejected, credentials
 * must decrypt under the current key, and webhook URLs are re-validated against
 * the channel allowlist (syntax + SSRF shape; no DNS/HTTP is performed).
 * The response is explicit that no external message was sent.
 */
export async function testNotificationChannel(
  pool: DbPool,
  config: AuthConfig,
  req: { auth?: AuthContext; get(name: string): string | undefined },
  rawId: string,
  options: ChannelAdminOptions = {}
): Promise<ChannelTestResult> {
  const auth = req.auth;
  if (!auth) throw new HttpError(401, 'authentication_required', 'Sign in is required.');
  const id = channelUuid(rawId);
  const env = nodeEnv(options);
  if (env === 'production') {
    throw conflict(
      'external_delivery_gate_pending',
      'Channel test sends are disabled in production until real credentials and transports are verified (Owner/Environment gate).'
    );
  }
  return withTransaction(pool, async client => {
    const found = await client.query<ChannelRow>('SELECT * FROM notification_channels WHERE id = $1 FOR UPDATE', [id]);
    const channel = found.rows[0];
    if (!channel) throw new HttpError(404, 'channel_not_found', 'Notification channel not found.');
    if (channel.status === 'disabled') {
      throw conflict('channel_disabled', 'Enable (or test-configure) the channel before testing it.');
    }
    if (!channel.credentials_ciphertext || !channel.allowed_hosts || channel.allowed_hosts.length === 0) {
      throw bad('invalid_channel_credentials', 'Channel credentials and allowedHosts are required before testing.');
    }
    if (channel.config?.transport !== 'stub') {
      throw conflict(
        'external_delivery_gate_pending',
        'Only stub transport channels can be tested in this build; real external delivery is Owner/Environment gate pending.'
      );
    }
    const consumed = await consumeStepUpInTransaction(client, auth, config.securityEncryptionKey, {
      action: STEP_UP_ACTIONS.CHANNEL_TEST,
      target: buildStepUpTarget('channel', id),
      params: {},
      token: req.get('X-Step-Up-Token') ?? undefined,
    });
    let decrypted: Record<string, unknown>;
    try {
      decrypted = decryptChannelCredentials(channel.credentials_ciphertext, channel.channel_type, channel.id, options.encryptionKey ?? config.securityEncryptionKey);
    } catch (error) {
      if (error instanceof ChannelCredentialError) {
        throw new HttpError(500, 'channel_credentials_unavailable', 'Channel credentials could not be decrypted.');
      }
      throw error;
    }
    let messagePreview: string | null = null;
    if (channel.channel_type === 'wecom_group_webhook') {
      const webhookUrl = typeof decrypted.webhookUrl === 'string' ? decrypted.webhookUrl : '';
      try {
        validateWebhookUrlSyntax(webhookUrl, { allowedHosts: channel.allowed_hosts, allowedPorts: [443] });
      } catch (error) {
        if (error instanceof WebhookSecurityError) {
          throw bad('invalid_webhook_url', 'Webhook URL is not allowed by the current SSRF policy/host allowlist.');
        }
        throw error;
      }
      messagePreview = 'WeCom group stub test: fixed minimal summary + @current salesperson only; no message was sent.';
    } else if (channel.channel_type === 'email') {
      if (!decrypted.smtpPassword) throw bad('invalid_channel_credentials', 'SMTP credentials are incomplete.');
      messagePreview = 'SMTP stub test: message builder validated; no email was sent.';
    } else {
      if (!decrypted.secret) throw bad('invalid_channel_credentials', 'WebSocket credentials are incomplete.');
      messagePreview = 'WeCom WebSocket alert stub test: credentials decryptable; no connection was opened and no message was sent.';
    }
    const mappingCount =
      channel.channel_type === 'wecom_group_webhook'
        ? Number(
            (
              await client.query<{ count: string }>(
                'SELECT COUNT(*)::text AS count FROM wecom_user_mappings WHERE active = true'
              )
            ).rows[0]?.count ?? 0
          )
        : null;
    const testedAt = new Date();
    await client.query(
      'UPDATE notification_channels SET last_tested_at = $2, updated_at = $2 WHERE id = $1',
      [id, testedAt]
    );
    await writeAudit(client, {
      actorType: 'internal',
      actorId: auth.user.id,
      actorLabel: auth.user.username,
      action: 'NOTIFICATION_CHANNEL_TESTED',
      targetType: 'notification_channel',
      targetId: id,
      details: {
        channelType: channel.channel_type,
        name: channel.name,
        mode: 'stub',
        externalSent: false,
        stepUpChallengeId: consumed.challengeId,
      },
    });
    return {
      ok: true,
      mode: 'stub',
      externalSent: false,
      message: 'Stub transport only: configuration and credentials were validated; no external message was sent (Owner/Environment gate for real delivery).',
      channel: {
        id: channel.id,
        channelType: channel.channel_type,
        name: channel.name,
        status: channel.status,
        transport: 'stub',
        eventTypes: channel.event_types ?? [],
        allowedHosts: channel.allowed_hosts ?? [],
        credentialsConfigured: true,
        mappingCount,
      },
      messagePreview,
      testedAt: testedAt.toISOString(),
      stepUpChallengeId: consumed.challengeId,
    };
  });
}

export type { ConfigurableChannelType, ChannelStatus };
