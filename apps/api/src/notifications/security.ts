/**
 * Outbound notification security primitives (P33/P34).
 *
 * Pure, DB-free helpers shared by the delivery worker, the channel
 * configuration test endpoint and the external alert probe:
 *
 *  - strict webhook URL validation (https only, host allowlist, no userinfo,
 *    no fragments, no IP literals, DNS resolution checked against every
 *    non-public IPv4/IPv6 range including cloud metadata endpoints);
 *  - redirect refusal policy for outbound HTTP calls;
 *  - log redaction for webhook keys, bot secrets, SMTP passwords, bearer
 *    tokens and session cookies. Secret values are never echoed in errors.
 *
 * The caller must still perform the outbound request with `redirect:
 * 'manual'` / no redirect following (see `WEBHOOK_FETCH_POLICY` and
 * `assertNoRedirect`), re-validate the target immediately before sending and
 * pin the connection to a validated address where the HTTP client supports
 * it (DNS-rebinding hardening). Nothing in this module performs network I/O
 * except the injectable DNS lookup used by `validateWebhookUrl`.
 */

import { createHash } from 'node:crypto';
import { lookup as defaultDnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const MAX_WEBHOOK_URL_LENGTH = 2048;
export const DEFAULT_WEBHOOK_PORTS: readonly number[] = Object.freeze([443]);
export const REDIRECT_STATUSES: readonly number[] = Object.freeze([301, 302, 303, 307, 308]);
export const REDACTED = '[REDACTED]';

/** `redirect: 'manual'` is mandatory: a 3xx response is never followed. */
export const WEBHOOK_FETCH_POLICY = Object.freeze({
  redirect: 'manual' as const,
  credentials: 'omit' as const,
  cache: 'no-store' as const,
  referrerPolicy: 'no-referrer' as const,
});

export type WebhookSecurityErrorCode =
  | 'INVALID_URL'
  | 'HTTPS_REQUIRED'
  | 'USERINFO_NOT_ALLOWED'
  | 'FRAGMENT_NOT_ALLOWED'
  | 'IP_LITERAL_NOT_ALLOWED'
  | 'HOST_NOT_ALLOWED'
  | 'PORT_NOT_ALLOWED'
  | 'LOCAL_OR_RESERVED_HOST'
  | 'LOOPBACK_ADDRESS'
  | 'PRIVATE_ADDRESS'
  | 'LINK_LOCAL_ADDRESS'
  | 'METADATA_ADDRESS'
  | 'RESERVED_ADDRESS'
  | 'DNS_RESOLUTION_FAILED'
  | 'DNS_NO_ADDRESSES'
  | 'ALLOWLIST_EMPTY'
  | 'INVALID_ALLOWLIST_ENTRY'
  | 'REDIRECT_BLOCKED';

/**
 * Safe error for webhook policy failures. The message never includes the raw
 * URL, its path/query (which carry webhook keys), or resolved addresses.
 */
export class WebhookSecurityError extends Error {
  readonly code: WebhookSecurityErrorCode;
  readonly hostname?: string;
  readonly addressKind?: IpAddressKind;

  constructor(
    code: WebhookSecurityErrorCode,
    message: string,
    details: { hostname?: string; addressKind?: IpAddressKind } = {}
  ) {
    super(message);
    this.name = 'WebhookSecurityError';
    this.code = code;
    this.hostname = details.hostname;
    this.addressKind = details.addressKind;
  }
}

export type IpAddressKind =
  | 'public'
  | 'loopback'
  | 'private'
  | 'cgnat'
  | 'link_local'
  | 'metadata'
  | 'unspecified'
  | 'broadcast'
  | 'multicast'
  | 'documentation'
  | 'benchmarking'
  | 'reserved'
  | 'invalid';

export interface IpAddressClassification {
  readonly family: 0 | 4 | 6;
  readonly kind: IpAddressKind;
  readonly allowed: boolean;
}

export interface DnsLookupRecord {
  address: string;
  family?: number;
}

export type WebhookDnsLookup = (
  hostname: string,
  options: { all: true; verbatim: true }
) => Promise<readonly DnsLookupRecord[]>;

export interface WebhookAllowlistOptions {
  /** Exact hostnames or `*.example.com` wildcards (subdomains only). */
  allowedHosts: readonly string[];
  /** Defaults to 443 only. */
  allowedPorts?: readonly number[];
}

export interface WebhookUrlOptions extends WebhookAllowlistOptions {
  /** DNS resolver override for tests and workers. Defaults to dns.promises.lookup. */
  lookup?: WebhookDnsLookup;
}

export interface ParsedWebhookUrl {
  /** Canonical URL (normalised hostname, no fragment/userinfo). Never log this. */
  url: string;
  hostname: string;
  port: number;
}

export interface ValidatedWebhookTarget extends ParsedWebhookUrl {
  /** Every resolved address was classified public. */
  addresses: readonly string[];
  /** Log-safe form: `https://host/…`; path and query are hidden. */
  redacted: string;
}

// ---------------------------------------------------------------------------
// Hostname and allowlist validation
// ---------------------------------------------------------------------------

const LOCAL_OR_RESERVED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  'instance-data.ec2.internal',
  'kubernetes.default',
  'kubernetes.default.svc',
  'host.docker.internal',
  'gateway.docker.internal',
  'host.containers.internal',
  'docker.for.mac.localhost',
  'docker.for.win.localhost',
]);

const LOCAL_OR_RESERVED_SUFFIXES = [
  '.localhost',
  '.local',
  '.localdomain',
  '.internal',
  '.home.arpa',
  '.lan',
  '.corp',
  '.home',
  '.intranet',
  '.private',
  '.svc',
  '.cluster.local',
  '.ec2.internal',
  '.compute.internal',
];

function isLocalOrReservedHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname);
  if (LOCAL_OR_RESERVED_HOSTNAMES.has(host)) return true;
  return LOCAL_OR_RESERVED_SUFFIXES.some(suffix => host.endsWith(suffix));
}

function normalizeHostname(raw: string): string {
  let host = raw.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  // A single trailing DNS root dot is equivalent to the absolute FQDN.
  if (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

/**
 * DNS hostname check (letters, digits, hyphens; at least two labels; a
 * non-numeric TLD). IP literals, underscores, percent-encoding and whitespace
 * are rejected. IPv4-in-IPv6 forms are caught by the IP check before this.
 */
function isValidDnsHostname(host: string): boolean {
  if (host.length === 0 || host.length > 253) return false;
  const labels = host.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (label.length === 0 || label.length > 63) return false;
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) return false;
  }
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || /^[0-9]+$/.test(tld)) return false;
  return true;
}

export interface CompiledWebhookAllowlist {
  /** Exact allowlisted hosts. */
  readonly hosts: readonly string[];
  /** Wildcard suffixes (`example.com` for `*.example.com`); apex is not matched. */
  readonly wildcards: readonly string[];
  readonly allowedPorts: readonly number[];
}

function invalidAllowlist(message: string): WebhookSecurityError {
  return new WebhookSecurityError('INVALID_ALLOWLIST_ENTRY', message);
}

/**
 * Compile and validate the operator-provided allowlist. Fails closed: an empty
 * allowlist disables outbound webhooks, and a misconfigured entry (IP literal,
 * localhost, private suffix, scheme, path, bare wildcard) is rejected instead
 * of silently weakening SSRF protection.
 */
export function compileWebhookAllowlist(
  allowedHosts: readonly string[],
  allowedPorts: readonly number[] = DEFAULT_WEBHOOK_PORTS
): CompiledWebhookAllowlist {
  if (!Array.isArray(allowedHosts) || allowedHosts.length === 0) {
    throw new WebhookSecurityError(
      'ALLOWLIST_EMPTY',
      'Webhook allowlist is empty; outbound webhooks are disabled.'
    );
  }
  if (!Array.isArray(allowedPorts) || allowedPorts.length === 0) {
    throw invalidAllowlist('Webhook allowlist must permit at least one HTTPS port.');
  }
  const ports: number[] = [];
  for (const port of allowedPorts) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw invalidAllowlist('Webhook allowlist ports must be integers between 1 and 65535.');
    }
    if (!ports.includes(port)) ports.push(port);
  }

  const hosts = new Set<string>();
  const wildcards = new Set<string>();
  for (const rawEntry of allowedHosts) {
    if (typeof rawEntry !== 'string') {
      throw invalidAllowlist('Webhook allowlist entries must be hostnames.');
    }
    // Blank entries are ignored; an entirely blank allowlist disables webhooks
    // (ALLOWLIST_EMPTY) rather than being treated as a valid empty policy.
    if (rawEntry.trim().length === 0) continue;
    let entry = rawEntry.trim().toLowerCase();
    if (entry.endsWith('.')) entry = entry.slice(0, -1);
    if (entry.length === 0) continue;
    const wildcard = entry.startsWith('*.');
    const hostPart = wildcard ? entry.slice(2) : entry;
    if (hostPart.length === 0 || /[\s/\\?#@:*]/.test(hostPart) || hostPart.includes('://')) {
      throw invalidAllowlist(
        'Webhook allowlist entries must be bare hostnames (no scheme, port, path or wildcard other than a leading *.).'
      );
    }
    if (wildcard) {
      if (!isValidDnsHostname(hostPart)) {
        throw invalidAllowlist('Webhook allowlist wildcard entries must be of the form *.example.com.');
      }
      if (isLocalOrReservedHostname(hostPart) || hostPart.split('.').length < 2) {
        throw invalidAllowlist('Webhook allowlist wildcard entries must target a public registrable domain.');
      }
      wildcards.add(hostPart);
      continue;
    }
    entry = hostPart;
    if (isIP(entry)) {
      throw invalidAllowlist('Webhook allowlist entries must be DNS hostnames, not IP literals.');
    }
    if (!isValidDnsHostname(entry)) {
      throw invalidAllowlist('Webhook allowlist entries must be valid DNS hostnames.');
    }
    if (isLocalOrReservedHostname(entry)) {
      throw invalidAllowlist('Webhook allowlist must not include localhost, local or reserved hostnames.');
    }
    hosts.add(entry);
  }

  if (hosts.size === 0 && wildcards.size === 0) {
    throw new WebhookSecurityError(
      'ALLOWLIST_EMPTY',
      'Webhook allowlist is empty; outbound webhooks are disabled.'
    );
  }
  return {
    hosts: Object.freeze([...hosts].sort()),
    wildcards: Object.freeze([...wildcards].sort()),
    allowedPorts: Object.freeze(ports),
  };
}

/** Parse a comma-separated environment allowlist. Empty input means disabled. */
export function parseAllowedHosts(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map(entry => entry.trim())
    .filter(entry => entry.length > 0);
}

/** True when `hostname` is allowlisted; wildcards match subdomains, never the apex. */
export function isAllowlistedWebhookHost(
  hostname: string,
  allowlist: Pick<CompiledWebhookAllowlist, 'hosts' | 'wildcards'>
): boolean {
  const host = normalizeHostname(hostname);
  if (allowlist.hosts.includes(host)) return true;
  return allowlist.wildcards.some(
    suffix => host.length > suffix.length + 1 && host.endsWith(`.${suffix}`)
  );
}

// ---------------------------------------------------------------------------
// IP address classification (SSRF)
// ---------------------------------------------------------------------------

function parseIpv4(address: string): number[] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const value = Number(part);
    if (value < 0 || value > 255) return null;
    bytes.push(value);
  }
  return bytes;
}

/** Parse an IPv6 address (including dotted-quad tails) into 16 bytes. */
function parseIpv6(address: string): number[] | null {
  let text = address.trim().toLowerCase();
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
  if (text.length === 0 || text.includes('%')) return null;

  const dotted = text.match(/^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted) {
    const v4 = parseIpv4(dotted[2]);
    if (!v4) return null;
    const high = ((v4[0] << 8) | v4[1]).toString(16);
    const low = ((v4[2] << 8) | v4[3]).toString(16);
    text = `${dotted[1]}${high}:${low}`;
  }

  const halves = text.split('::');
  if (halves.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (part === '') return [];
    const out: number[] = [];
    for (const group of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      out.push(parseInt(group, 16));
    }
    return out;
  };

  let groups: number[];
  if (halves.length === 2) {
    const left = parseGroups(halves[0]);
    const right = parseGroups(halves[1]);
    if (!left || !right) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const parsed = parseGroups(text);
    if (!parsed || parsed.length !== 8) return null;
    groups = parsed;
  }

  const bytes: number[] = [];
  for (const group of groups) bytes.push((group >> 8) & 0xff, group & 0xff);
  return bytes;
}

function classifyIpv4Bytes(bytes: readonly number[]): IpAddressKind {
  const [a, b, c, d] = bytes;
  const address = `${a}.${b}.${c}.${d}`;

  // Cloud metadata endpoints (AWS/GCP/Azure/DO, ECS task metadata, Oracle,
  // Alibaba). Some sit inside link-local/CGNAT/reserved ranges, so they are
  // classified explicitly first.
  if (
    address === '169.254.169.254' ||
    address === '169.254.170.2' ||
    address === '192.0.0.192' ||
    address === '100.100.100.200'
  ) {
    return 'metadata';
  }

  if (a === 0) return address === '0.0.0.0' ? 'unspecified' : 'reserved';
  if (a === 127) return 'loopback';
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 169 && b === 254) return 'link_local';
  if (a === 100 && b >= 64 && b <= 127) return 'cgnat';
  if (a === 192 && b === 0 && c === 0) return 'reserved';
  if (a === 192 && b === 0 && c === 2) return 'documentation';
  if (a === 198 && b === 51 && c === 100) return 'documentation';
  if (a === 203 && b === 0 && c === 113) return 'documentation';
  if (a === 198 && (b === 18 || b === 19)) return 'benchmarking';
  if (a === 192 && b === 88 && c === 99) return 'reserved';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a >= 240) return address === '255.255.255.255' ? 'broadcast' : 'reserved';
  return 'public';
}

function classifyIpv6Bytes(bytes: readonly number[]): IpAddressKind {
  const hextet = (index: number): number => (bytes[index * 2] << 8) | bytes[index * 2 + 1];
  const zeroThrough = (count: number): boolean => bytes.slice(0, count).every(byte => byte === 0);

  if (bytes.every(byte => byte === 0)) return 'unspecified';
  if (zeroThrough(15) && bytes[15] === 1) return 'loopback';

  // IPv4-mapped (::ffff:0:0/96) and the deprecated IPv4-compatible (::/96)
  // forms: classify the embedded IPv4 address so metadata/private/loopback
  // targets cannot bypass the check through an IPv6 spelling.
  if (zeroThrough(10) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return classifyIpv4Bytes(bytes.slice(12));
  }
  if (zeroThrough(8) && bytes[8] === 0xff && bytes[9] === 0xff && bytes[10] === 0 && bytes[11] === 0) {
    return 'reserved'; // IPv4-translated ::ffff:0:0:0/96
  }
  if (zeroThrough(12)) return classifyIpv4Bytes(bytes.slice(12));

  // NAT64 (64:ff9b::/32) and local-use NAT64: blocked outright so an
  // embedded private IPv4 target cannot be reached through translation.
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b) {
    return 'reserved';
  }
  // Benchmarking 2001:2::/48, 6to4 (2002::/16, can tunnel to arbitrary IPv4),
  // Teredo/ORCHID (2001:0000::/28), documentation (2001:db8::/32, 3fff::/20),
  // discard-only 100::/64. Checked in this order so benchmarking and
  // documentation get their own kind before the broader 2001:0000::/28 range.
  if (
    bytes[0] === 0x20 &&
    bytes[1] === 0x01 &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x02 &&
    bytes[4] === 0 &&
    bytes[5] === 0
  ) {
    return 'benchmarking';
  }
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return 'reserved';
  if (bytes[0] === 0x20 && bytes[1] === 0x01) {
    const second = hextet(1);
    const masked = second & 0xfff0;
    if (masked === 0x0000 || masked === 0x0010 || masked === 0x0020) return 'reserved';
  }
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) {
    return 'documentation';
  }
  if (bytes[0] === 0x3f && bytes[1] === 0xff && (bytes[2] & 0xf0) === 0x00) return 'documentation';
  if (bytes[0] === 0x01 && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 0 && bytes[4] === 0 && bytes[5] === 0 && bytes[6] === 0 && bytes[7] === 0) {
    return 'reserved';
  }
  // Unique local addresses fc00::/7 (includes AWS IPv6 IMDS fd00:ec2::254).
  if ((bytes[0] & 0xfe) === 0xfc) {
    if (
      bytes[0] === 0xfd &&
      bytes[1] === 0x00 &&
      bytes[2] === 0x0e &&
      bytes[3] === 0xc2 &&
      bytes[4] === 0 &&
      bytes[5] === 0 &&
      bytes[6] === 0 &&
      bytes[7] === 0 &&
      bytes[8] === 0 &&
      bytes[9] === 0 &&
      bytes[10] === 0 &&
      bytes[11] === 0 &&
      bytes[12] === 0 &&
      bytes[13] === 0 &&
      // AWS IPv6 IMDS is fd00:ec2::254 where `254` is the hex hextet 0x0254.
      bytes[14] === 0x02 &&
      bytes[15] === 0x54
    ) {
      return 'metadata';
    }
    return 'private';
  }
  // Link-local fe80::/10 and deprecated site-local fec0::/10.
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return 'link_local';
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0xc0) return 'reserved';
  if (bytes[0] === 0xff) return 'multicast';
  // Only global unicast (2000::/3) is public after the exclusions above.
  if ((bytes[0] & 0xe0) === 0x20) return 'public';
  return 'reserved';
}

/**
 * Classify a literal IPv4/IPv6 address. Only `kind === 'public'` is allowed.
 * Never performs DNS resolution.
 */
export function classifyIpAddress(rawAddress: string): IpAddressClassification {
  const address = typeof rawAddress === 'string' ? rawAddress.trim() : '';
  if (address.length === 0 || address.includes('%')) {
    return { family: 0, kind: 'invalid', allowed: false };
  }
  const unbracketed =
    address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address;
  const family = isIP(unbracketed);
  if (family === 4) {
    const bytes = parseIpv4(unbracketed);
    if (!bytes) return { family: 4, kind: 'invalid', allowed: false };
    const kind = classifyIpv4Bytes(bytes);
    return { family: 4, kind, allowed: kind === 'public' };
  }
  if (family === 6) {
    const bytes = parseIpv6(unbracketed);
    if (!bytes) return { family: 6, kind: 'invalid', allowed: false };
    const kind = classifyIpv6Bytes(bytes);
    return { family: 6, kind, allowed: kind === 'public' };
  }
  return { family: 0, kind: 'invalid', allowed: false };
}

function addressKindToErrorCode(kind: IpAddressKind): WebhookSecurityErrorCode {
  switch (kind) {
    case 'loopback':
      return 'LOOPBACK_ADDRESS';
    case 'private':
    case 'cgnat':
      return 'PRIVATE_ADDRESS';
    case 'link_local':
      return 'LINK_LOCAL_ADDRESS';
    case 'metadata':
      return 'METADATA_ADDRESS';
    default:
      return 'RESERVED_ADDRESS';
  }
}

function addressKindMessage(kind: IpAddressKind): string {
  switch (kind) {
    case 'loopback':
      return 'Webhook host resolves to a loopback address and is not allowed.';
    case 'private':
    case 'cgnat':
      return 'Webhook host resolves to a private network address and is not allowed.';
    case 'link_local':
      return 'Webhook host resolves to a link-local address and is not allowed.';
    case 'metadata':
      return 'Webhook host resolves to a cloud metadata address and is not allowed.';
    default:
      return 'Webhook host resolves to a non-public address and is not allowed.';
  }
}

// ---------------------------------------------------------------------------
// Webhook URL validation
// ---------------------------------------------------------------------------

/**
 * Synchronous structural validation: https, allowlisted host, no userinfo, no
 * fragment, no IP literal, no local/reserved hostname, allowed port only.
 * Throws `WebhookSecurityError`; messages never echo the raw URL or its query.
 */
export function validateWebhookUrlSyntax(
  rawUrl: string,
  options: WebhookAllowlistOptions
): ParsedWebhookUrl {
  if (typeof rawUrl !== 'string') {
    throw new WebhookSecurityError('INVALID_URL', 'Webhook URL is invalid.');
  }
  if (rawUrl.length > MAX_WEBHOOK_URL_LENGTH) {
    throw new WebhookSecurityError('INVALID_URL', 'Webhook URL is too long.');
  }
  // Reject control characters anywhere (including trailing newlines) before
  // trimming or URL normalisation can reinterpret them.
  if (/[\u0000-\u001f\u007f]/.test(rawUrl)) {
    throw new WebhookSecurityError('INVALID_URL', 'Webhook URL contains unsafe characters.');
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_WEBHOOK_URL_LENGTH) {
    throw new WebhookSecurityError('INVALID_URL', 'Webhook URL is invalid.');
  }
  // Reject embedded whitespace and backslashes before URL normalisation can
  // reinterpret them (WHATWG treats `\` as `/` for https).
  if (/[\s\\]/.test(trimmed)) {
    throw new WebhookSecurityError('INVALID_URL', 'Webhook URL contains unsafe characters.');
  }

  const allowlist = compileWebhookAllowlist(options.allowedHosts, options.allowedPorts);

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new WebhookSecurityError('INVALID_URL', 'Webhook URL is invalid.');
  }
  if (parsed.protocol !== 'https:') {
    throw new WebhookSecurityError('HTTPS_REQUIRED', 'Webhook URL must use https.');
  }

  // Reject `@` in the raw authority even when it produces empty userinfo
  // (`https://@host/...`), which the URL parser would otherwise normalise away.
  const schemeIndex = trimmed.indexOf('://');
  if (schemeIndex >= 0) {
    const authorityStart = schemeIndex + 3;
    const authorityEndMatch = /[/?#]/.exec(trimmed.slice(authorityStart));
    const authority = trimmed.slice(
      authorityStart,
      authorityEndMatch ? authorityStart + authorityEndMatch.index : trimmed.length
    );
    if (authority.includes('@')) {
      throw new WebhookSecurityError(
        'USERINFO_NOT_ALLOWED',
        'Webhook URL must not contain credentials or userinfo.'
      );
    }
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new WebhookSecurityError(
      'USERINFO_NOT_ALLOWED',
      'Webhook URL must not contain credentials or userinfo.'
    );
  }
  if (parsed.hash !== '' || trimmed.includes('#')) {
    throw new WebhookSecurityError(
      'FRAGMENT_NOT_ALLOWED',
      'Webhook URL must not contain a fragment.'
    );
  }

  let port = 443;
  if (parsed.port !== '') {
    const parsedPort = Number(parsed.port);
    if (!Number.isInteger(parsedPort) || !allowlist.allowedPorts.includes(parsedPort)) {
      throw new WebhookSecurityError('PORT_NOT_ALLOWED', 'Webhook URL port is not allowed.');
    }
    port = parsedPort;
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (hostname.length === 0) {
    throw new WebhookSecurityError('INVALID_URL', 'Webhook URL is invalid.');
  }
  if (isIP(hostname)) {
    throw new WebhookSecurityError(
      'IP_LITERAL_NOT_ALLOWED',
      'Webhook URL must use an allowlisted DNS hostname, not an IP literal.'
    );
  }
  if (!isValidDnsHostname(hostname)) {
    throw new WebhookSecurityError('INVALID_URL', 'Webhook URL hostname is invalid.');
  }
  if (isLocalOrReservedHostname(hostname)) {
    throw new WebhookSecurityError(
      'LOCAL_OR_RESERVED_HOST',
      'Webhook host is a local or reserved name and is not allowed.',
      { hostname }
    );
  }
  if (!isAllowlistedWebhookHost(hostname, allowlist)) {
    throw new WebhookSecurityError('HOST_NOT_ALLOWED', 'Webhook host is not in the allowlist.', {
      hostname,
    });
  }

  // Canonical URL: normalised hostname, normalised path/query, no userinfo or
  // fragment, explicit default port removed.
  const portSuffix = port === 443 ? '' : `:${port}`;
  const canonical = `https://${hostname}${portSuffix}${parsed.pathname}${parsed.search}`;
  return { url: canonical, hostname, port };
}

async function defaultLookup(
  hostname: string,
  options: { all: true; verbatim: true }
): Promise<readonly DnsLookupRecord[]> {
  const records = await defaultDnsLookup(hostname, options);
  return Array.isArray(records) ? records : [];
}

/**
 * Full webhook URL validation: structural checks plus DNS resolution where
 * EVERY resolved address must be public. Fails closed on resolution errors,
 * empty answers and mixed public/private answers. Returns the validated
 * addresses so the sender can pin the connection.
 */
export async function validateWebhookUrl(
  rawUrl: string,
  options: WebhookUrlOptions
): Promise<ValidatedWebhookTarget> {
  const parsed = validateWebhookUrlSyntax(rawUrl, options);
  const lookup = options.lookup ?? defaultLookup;

  let records: readonly DnsLookupRecord[];
  try {
    records = await lookup(parsed.hostname, { all: true, verbatim: true });
  } catch {
    throw new WebhookSecurityError(
      'DNS_RESOLUTION_FAILED',
      'Webhook host could not be resolved.',
      { hostname: parsed.hostname }
    );
  }
  if (!Array.isArray(records) || records.length === 0) {
    throw new WebhookSecurityError('DNS_NO_ADDRESSES', 'Webhook host did not resolve to any address.', {
      hostname: parsed.hostname,
    });
  }

  const addresses: string[] = [];
  for (const record of records) {
    const address = typeof record === 'string' ? record : record?.address;
    const classification = classifyIpAddress(typeof address === 'string' ? address : '');
    if (!classification.allowed) {
      const code = addressKindToErrorCode(classification.kind);
      throw new WebhookSecurityError(code, addressKindMessage(classification.kind), {
        hostname: parsed.hostname,
        addressKind: classification.kind,
      });
    }
    addresses.push(address as string);
  }

  return {
    ...parsed,
    addresses,
    redacted: redactWebhookUrl(parsed.url),
  };
}

/** True for the HTTP statuses that must never be followed (301/302/303/307/308). */
export function isRedirectStatus(status: number): boolean {
  return REDIRECT_STATUSES.includes(status);
}

/**
 * Reject a redirect response. Outbound webhook/alert HTTP clients must use
 * `redirect: 'manual'` (or equivalent) and call this for every response.
 */
export function assertNoRedirect(status: number): void {
  if (isRedirectStatus(status)) {
    throw new WebhookSecurityError(
      'REDIRECT_BLOCKED',
      'Webhook redirects are not followed.'
    );
  }
}

// ---------------------------------------------------------------------------
// Log redaction and secret handling
// ---------------------------------------------------------------------------

/**
 * Log-safe webhook identifier: `https://host/…`. Path, query, fragment and
 * userinfo (where bot keys often live) are always removed. Never throws.
 */
export function redactWebhookUrl(rawUrl: string): string {
  try {
    const parsed = new URL(String(rawUrl).trim());
    let hostname = parsed.hostname.replace(/^\[|\]$/g, '');
    if (hostname.length === 0) return '[invalid webhook url]';
    if (hostname.includes(':')) hostname = `[${hostname}]`;
    const port = parsed.port ? `:${parsed.port}` : '';
    return `${parsed.protocol}//${hostname}${port}/…`;
  } catch {
    return '[invalid webhook url]';
  }
}

/**
 * Stable, non-reversible fingerprint for credential rotation audit logs.
 * Never use a fingerprint as a credential.
 */
export function secretFingerprint(secret: string): string {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new Error('secretFingerprint requires a non-empty secret.');
  }
  return `sha256:${createHash('sha256').update(secret, 'utf8').digest('hex').slice(0, 12)}`;
}

const SECRET_NAME_PATTERN =
  '(?:[A-Za-z0-9_]*(?:key|token|secret|password|passwd|pwd|signature|sig))';
const SECRET_KV_REGEX = new RegExp(
  `(${SECRET_NAME_PATTERN})(["']?)(\\s*[:=]\\s*)(["']?)([^"'\\s,&;}\\u3000-\\u303f\\uff00-\\uffef]+)`,
  'gi'
);

/**
 * Redact secrets from arbitrary log text:
 *  - explicit secret values (webhook keys, bot secrets, SMTP passwords);
 *  - URL userinfo (`scheme://user:pass@host`);
 *  - Authorization / Cookie headers;
 *  - Bearer/Basic tokens;
 *  - `key=…`, `secret: …`, `token=…`, `password=…`-style pairs (query strings,
 *    JSON fragments, key=value log lines), including prefixed names such as
 *    `webhook_key` / `bot_secret`.
 */
export function redactSensitiveText(text: string, secrets: readonly string[] = []): string {
  if (typeof text !== 'string' || text.length === 0) return text;
  let result = text;

  const values = [...new Set(secrets.filter(value => typeof value === 'string' && value.length > 0))]
    .sort((left, right) => right.length - left.length);
  for (const secret of values) {
    result = result.split(secret).join(REDACTED);
  }

  // Userinfo inside URLs (but not an @ that belongs to the path/query).
  result = result.replace(
    /\b([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi,
    (_match, scheme: string) => `${scheme}${REDACTED}@`
  );

  // Header-style credentials.
  result = result.replace(
    /(\b(?:authorization|proxy-authorization|cookie|set-cookie)\b\s*[:=]\s*)([^\r\n]+)/gi,
    (_match, prefix: string) => `${prefix}${REDACTED}`
  );
  result = result.replace(
    /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi,
    (_match, scheme: string) => `${scheme} ${REDACTED}`
  );

  // key=value / key: value / "key": "value" pairs. The optional name/value
  // quotes keep JSON fragments valid while the secret value is replaced.
  result = result.replace(
    SECRET_KV_REGEX,
    (
      _match,
      name: string,
      nameQuote: string,
      separator: string,
      valueQuote: string
    ) => `${name}${nameQuote}${separator}${valueQuote}${REDACTED}`
  );

  return result;
}

export interface RedactForLogOptions {
  /** Known secret values that must be scrubbed even if they appear bare. */
  secrets?: readonly string[];
  maxDepth?: number;
  maxStringLength?: number;
  maxArrayLength?: number;
}

const SENSITIVE_LOG_KEY =
  /(?:^key$|^secret$|pass(?:word|wd)?|secret|token|authorization|cookie|session|credential|api[-_]?key|apikey|private[-_]?key|encryption[-_]?key|recovery[-_]?code|webhook[-_]?url|webhook[-_]?key|bot[-_]?secret|smtp[-_]?pass|dsn|connection[-_]?string)/i;
const URL_LOG_KEY = /(?:url|uri|destination|endpoint|webhook)/i;

function redactStringForLog(
  value: string,
  secrets: readonly string[],
  maxStringLength: number
): string {
  const redacted = redactSensitiveText(value, secrets);
  return redacted.length > maxStringLength
    ? `${redacted.slice(0, Math.max(0, maxStringLength - 1))}…`
    : redacted;
}

function redactUrlForLog(value: string, secrets: readonly string[]): string {
  const trimmed = value.trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return redactWebhookUrl(trimmed);
  return redactSensitiveText(value, secrets);
}

function redactValue(
  value: unknown,
  options: Required<Pick<RedactForLogOptions, 'maxDepth' | 'maxStringLength' | 'maxArrayLength'>> & {
    secrets: readonly string[];
  },
  depth: number,
  seen: WeakSet<object>
): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return redactStringForLog(value, options.secrets, options.maxStringLength);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function') return '[Function]';
  if (typeof value === 'symbol') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return redactErrorForLog(value, { secrets: options.secrets });
  if (depth >= options.maxDepth) return '[Truncated]';
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    if (Array.isArray(value)) {
      const items = value
        .slice(0, options.maxArrayLength)
        .map(item => redactValue(item, options, depth + 1, seen));
      if (value.length > options.maxArrayLength) {
        items.push(`[+${value.length - options.maxArrayLength} more]`);
      }
      return items;
    }
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_LOG_KEY.test(key)) {
        out[key] = REDACTED;
      } else if (URL_LOG_KEY.test(key) && typeof entry === 'string') {
        out[key] = redactUrlForLog(entry, options.secrets);
      } else {
        out[key] = redactValue(entry, options, depth + 1, seen);
      }
    }
    return out;
  }
  return String(value);
}

/**
 * Deep-redact a value before logging. Sensitive keys (webhook URLs/keys,
 * secrets, tokens, passwords, Authorization/Cookie, session, DSNs) become
 * `[REDACTED]`; URL-valued keys are reduced to `scheme://host/…`; other strings
 * pass through pattern redaction. Handles circular structures and caps depth,
 * string length and array length. The return value is JSON-serialisable.
 */
export function redactForLog(value: unknown, options: RedactForLogOptions = {}): unknown {
  const maxDepth = options.maxDepth ?? 6;
  const maxStringLength = options.maxStringLength ?? 500;
  const maxArrayLength = options.maxArrayLength ?? 50;
  return redactValue(
    value,
    {
      secrets: options.secrets ?? [],
      maxDepth,
      maxStringLength,
      maxArrayLength,
    },
    0,
    new WeakSet<object>()
  );
}

export interface RedactedErrorForLog {
  name: string;
  code?: string;
  message: string;
  stack?: string;
}

/**
 * Safe error summary for logs or `last_error_summary`. Only name, optional
 * code, message and (optionally) stack are kept; all are redacted and length
 * capped. No arbitrary enumerable error properties are copied.
 */
export function redactErrorForLog(
  error: unknown,
  options: { secrets?: readonly string[]; includeStack?: boolean; maxLength?: number } = {}
): RedactedErrorForLog {
  const secrets = options.secrets ?? [];
  const maxLength = options.maxLength ?? 500;
  const name = error instanceof Error ? error.name || 'Error' : 'Error';
  const rawCode =
    error instanceof Error ? (error as Error & { code?: unknown }).code : undefined;
  const code =
    typeof rawCode === 'string' || typeof rawCode === 'number' ? String(rawCode) : undefined;
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'Unexpected error';
  const redactAndCap = (text: string, limit: number): string => {
    const redacted = redactSensitiveText(text, secrets);
    return redacted.length > limit ? `${redacted.slice(0, Math.max(0, limit - 1))}…` : redacted;
  };

  const summary: RedactedErrorForLog = {
    name,
    message: redactAndCap(rawMessage, maxLength),
  };
  if (code !== undefined) summary.code = redactAndCap(code, 64);
  if (options.includeStack !== false && error instanceof Error && error.stack) {
    summary.stack = redactAndCap(error.stack, 2000);
  }
  return summary;
}
