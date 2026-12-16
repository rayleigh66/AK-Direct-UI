// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const { stepUpRun } = vi.hoisted(() => ({ stepUpRun: vi.fn() }));

vi.mock('../src/real/components/v1Ops/StepUpProvider', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/real/components/v1Ops/StepUpProvider')>();
  return {
    ...actual,
    useStepUp: () => ({ run: stepUpRun, active: false }),
  };
});

vi.mock('../src/real/api/v1Analytics', async () => {
  const actual = await vi.importActual<typeof import('../src/real/api/v1Analytics')>('../src/real/api/v1Analytics');
  return {
    ...actual,
    listAuditLogs: vi.fn(),
    createAuditExport: vi.fn(),
    listExportJobs: vi.fn(),
    downloadExportJob: vi.fn(),
    listAuditArchives: vi.fn(),
    getAuditArchive: vi.fn(),
    createAuditArchive: vi.fn(),
    listBackups: vi.fn(),
    createBackup: vi.fn(),
    listRestoreDrills: vi.fn(),
    createRestoreDrill: vi.fn(),
    listMaintenanceWindows: vi.fn(),
    createMaintenanceWindow: vi.fn(),
    approveMaintenanceWindow: vi.fn(),
    startMaintenanceWindow: vi.fn(),
    endMaintenanceWindow: vi.fn(),
    cancelMaintenanceWindow: vi.fn(),
    listThresholds: vi.fn(),
    updateThresholds: vi.fn(),
    getSecuritySummary: vi.fn(),
    listAlertIncidents: vi.fn(),
    acknowledgeAlertIncident: vi.fn(),
    resolveAlertIncident: vi.fn(),
    listNotificationChannels: vi.fn(),
  };
});

import { AuditOpsView } from '../src/real/views/v1Ops/AuditOpsView';
import { SecurityCenterView } from '../src/real/views/v1Ops/SecurityCenterView';
import { InternalLanguageProvider } from '../src/real/internalLanguage';
import * as analyticsApi from '../src/real/api/v1Analytics';
import { AuthApiError } from '../src/auth/api';

function expectText(element: Element | null, matcher: string | RegExp) {
  expect(element).toBeTruthy();
  const value = element?.textContent ?? '';
  if (typeof matcher === 'string') expect(value).toContain(matcher);
  else expect(value).toMatch(matcher);
}

const admin = {
  id: 'admin-1',
  type: 'internal' as const,
  username: 'admin@aoking.example',
  displayName: 'Admin',
  roles: ['admin'],
  permissions: [
    'audit.read',
    'audit.export',
    'audit.archive.manage',
    'ops.backup.manage',
    'ops.maintenance.manage',
    'thresholds.business.manage',
    'thresholds.finance_security.manage',
    'alerts.manage',
    'notifications.config.manage',
    'security.manage',
  ],
  mustChangePassword: false,
};
const manager = {
  ...admin,
  id: 'mgr-1',
  username: 'manager@aoking.example',
  roles: ['manager'],
  permissions: ['thresholds.business.manage'],
};
const auditor = { ...admin, id: 'aud-1', username: 'auditor@aoking.example', roles: ['auditor'], permissions: ['audit.read'] };

const auditRows = [
  {
    id: 'log-1',
    actorType: 'internal',
    actorId: 'u-1',
    actorLabel: 'admin',
    actorRole: 'admin',
    action: 'ORDER_DELETE_APPROVED',
    targetType: 'order',
    targetId: 'ord-1',
    details: { orderNo: 'OD2612150001' },
    reason: 'Customer requested cancellation',
    onBehalfOfUserId: null,
    stepUpChallengeId: 'chal-1',
    privileged: true,
    source: 'api',
    beforeData: { status: 'CONFIRMED' },
    afterData: { status: 'DELETED' },
    archivedAt: '2026-12-16T04:30:00.000Z',
    archiveRunId: 'run-1',
    createdAt: '2026-12-16T04:00:00.000Z',
  },
  {
    id: 'log-2',
    actorType: 'internal',
    actorId: 'u-2',
    actorLabel: 'manager',
    actorRole: 'manager',
    action: 'MAINTENANCE_WINDOW_STARTED',
    targetType: 'maintenance_window',
    targetId: 'win-1',
    details: { mode: 'MAINTENANCE' },
    reason: 'Planned upgrade',
    onBehalfOfUserId: null,
    stepUpChallengeId: 'chal-2',
    privileged: true,
    source: 'api',
    beforeData: null,
    afterData: null,
    createdAt: '2026-12-15T04:00:00.000Z',
  },
];

const archiveRun = {
  id: 'run-1',
  category: 'STANDARD',
  status: 'completed',
  periodStart: '2025-01-01T00:00:00.000Z',
  periodEnd: '2026-01-01T00:00:00.000Z',
  rowCount: 12,
  startedAt: '2026-12-16T03:00:00.000Z',
  completedAt: '2026-12-16T03:10:00.000Z',
  archiveStorageKey: 'archives/run-1.enc',
  archiveSha256: 'c'.repeat(64),
  encryptionKeyRef: 'key-v1',
  errorCode: null,
  createdAt: '2026-12-16T02:00:00.000Z',
};

const backupRow = {
  id: 'b-1',
  backupType: 'daily_full',
  status: 'completed',
  startedAt: '2026-12-16T01:00:00.000Z',
  completedAt: '2026-12-16T01:10:00.000Z',
  sourceSnapshotAt: null,
  sizeBytes: 1048576,
  checksumSha256: 'd'.repeat(64),
  storageLocationRef: 'offsite://backups/2026-12-16',
  encryptionKeyRef: 'key-v1',
  manifest: {},
  rpoMinutes: 60,
  errorCode: null,
  notes: 'Nightly backup',
  createdAt: '2026-12-16T01:00:00.000Z',
};

const drillRow = {
  id: 'd-1',
  backupRunId: 'b-1',
  status: 'passed',
  startedAt: '2026-12-16T02:00:00.000Z',
  completedAt: '2026-12-16T02:30:00.000Z',
  durationSeconds: 1800,
  rpoMinutes: 15,
  rtoMinutes: 30,
  notes: 'Restore verified in staging',
  createdAt: '2026-12-16T02:00:00.000Z',
};

const thresholdRows = [
  { category: 'SALES', thresholdKey: 'default_monthly_target_cents', value: 10000000, description: 'Default monthly target used when no explicit target is set.', updatedByUserId: 'admin', updatedAt: '2026-12-01T00:00:00.000Z' },
  { category: 'CUSTOMER', thresholdKey: 'active_days', value: 30, description: 'Days since last confirmed purchase to classify a customer as active.', updatedByUserId: 'admin', updatedAt: '2026-12-01T00:00:00.000Z' },
  { category: 'CUSTOMER', thresholdKey: 'dormant_days', value: 90, description: 'Days since last confirmed purchase to classify a customer as dormant.', updatedByUserId: 'admin', updatedAt: '2026-12-01T00:00:00.000Z' },
  { category: 'FINANCE', thresholdKey: 'receipt_variance_cents', value: 100, description: 'Receipt/confirmation variance alert threshold (cents).', updatedByUserId: 'admin', updatedAt: '2026-12-01T00:00:00.000Z' },
  { category: 'SECURITY', thresholdKey: 'failed_login_threshold', value: 5, description: 'Failed login alert threshold per window.', updatedByUserId: 'admin', updatedAt: '2026-12-01T00:00:00.000Z' },
  { category: 'OPS', thresholdKey: 'backup_age_alert_hours', value: 26, description: 'Hours without a completed backup before an alert is raised.', updatedByUserId: 'admin', updatedAt: '2026-12-01T00:00:00.000Z' },
];

const alertRows = [
  {
    id: 'inc-1',
    incidentKey: 'backup:age:2026-12-16',
    category: 'backup',
    severity: 'warning',
    title: 'Backup older than threshold',
    summary: 'Last completed backup is older than the configured threshold.',
    status: 'open',
    source: 'monitor',
    details: { ageHours: 30 },
    detectedAt: '2026-12-16T03:00:00.000Z',
    firstNotifiedAt: '2026-12-16T03:00:00.000Z',
    acknowledgedAt: null,
    acknowledgedByLabel: null,
    resolvedAt: null,
    resolvedByLabel: null,
    resolutionNote: null,
  },
  {
    id: 'inc-2',
    incidentKey: 'outbox:lag:2026-12-15',
    category: 'outbox',
    severity: 'critical',
    title: 'Outbox backlog',
    summary: 'Pending outbox events exceed threshold.',
    status: 'acknowledged',
    source: 'monitor',
    details: { pending: 120 },
    detectedAt: '2026-12-15T03:00:00.000Z',
    firstNotifiedAt: '2026-12-15T03:00:00.000Z',
    acknowledgedAt: '2026-12-15T04:00:00.000Z',
    acknowledgedByLabel: 'admin',
    resolvedAt: null,
    resolvedByLabel: null,
    resolutionNote: null,
  },
];

const channelRows = [
  {
    id: 'ch-1',
    channelType: 'email',
    name: 'Ops email',
    status: 'enabled',
    eventTypes: ['alert', 'delivery_failed'],
    allowedHosts: ['smtp.example'],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  },
];

const securitySummary = {
  generatedAt: '2026-12-16T05:00:00.000Z',
  accounts: {
    internalTotal: 8,
    internalActive: 7,
    internalMfaActive: 6,
    internalMfaCoveragePercent: 85.7,
    customerTotal: 20,
    customerActive: 18,
    customerMfaActive: 3,
  },
  sessions: { activeInternal: 4, activeCustomer: 11 },
  loginSecurity: { failedAttemptsLast24h: 2, lockedKeysNow: 1 },
  alerts: { open: 2, acknowledged: 1, resolved: 10, openCritical: 1, openWarning: 1, total: 13 },
  audit: { total: 500, last24h: 20, archived: 300, unarchived: 200, pendingArchiveRuns: 1, lastArchiveCompletedAt: '2026-12-16T03:10:00.000Z' },
  maintenance: { active: { id: 'win-1', mode: 'MAINTENANCE', startedAt: '2026-12-16T04:00:00.000Z' }, requested: 1, approved: 1 },
  backups: { lastCompletedAt: '2026-12-16T01:10:00.000Z', lastCompletedType: 'daily_full', ageHours: 3.8, ageAlertThresholdHours: 26, ageBreach: false, failedLast7d: 0 },
  notifications: { channelsTotal: 2, channelsEnabled: 1, deliveriesPending: 4, deliveriesRetry: 1, deliveriesDeadLetter: 2, deliveriesUncertain: 0 },
  notes: ['Coverage percent is N/A when there are no active internal accounts.'],
};

function renderAudit(user = admin, initialTab?: Parameters<typeof AuditOpsView>[0]['initialTab']) {
  const onNavigate = vi.fn();
  render(
    <InternalLanguageProvider userKey={user.username}>
      <AuditOpsView user={user} onNavigate={onNavigate} initialTab={initialTab} />
    </InternalLanguageProvider>
  );
  return onNavigate;
}

let windows: Array<Record<string, unknown>> = [];

function makeWindow(id: string, status: string, mode = 'MAINTENANCE') {
  return {
    id,
    mode,
    status,
    reason: 'Planned database upgrade',
    backupRunId: mode === 'RESTORE' ? 'b-1' : null,
    restoreDrillId: null,
    requestedByUserId: 'mgr-1',
    requestedByLabel: 'manager',
    requestedAt: '2026-12-16T02:00:00.000Z',
    approvedByUserId: status === 'REQUESTED' ? null : 'admin-1',
    approvedByLabel: status === 'REQUESTED' ? null : 'admin',
    approvedAt: status === 'REQUESTED' ? null : '2026-12-16T02:30:00.000Z',
    startedAt: status === 'ACTIVE' || status === 'COMPLETED' ? '2026-12-16T03:00:00.000Z' : null,
    endedAt: status === 'COMPLETED' ? '2026-12-16T04:00:00.000Z' : null,
    notes: null,
    createdAt: '2026-12-16T02:00:00.000Z',
    updatedAt: '2026-12-16T02:00:00.000Z',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  stepUpRun.mockImplementation(async (request: { execute: (input: { stepUpToken: string }) => Promise<unknown> }) =>
    request.execute({ stepUpToken: 'stepup-token-1' })
  );
  vi.mocked(analyticsApi.listAuditLogs).mockResolvedValue({
    logs: auditRows as never,
    total: 2,
    limit: 50,
    offset: 0,
    hasMore: false,
    filters: {},
  });
  vi.mocked(analyticsApi.createAuditExport).mockResolvedValue({
    export: {
      id: 'exp-audit-1',
      reportType: 'AUDIT_LOGS',
      format: 'CSV',
      scope: 'ALL',
      status: 'completed',
      requestedByUserId: 'admin-1',
      requestedByLabel: 'admin',
      params: {},
      rowCount: 2,
      byteSize: 200,
      sha256: 'e'.repeat(64),
      expiresAt: '2026-12-23T05:00:00.000Z',
      completedAt: '2026-12-16T05:00:00.000Z',
      createdAt: '2026-12-16T05:00:00.000Z',
      errorCode: null,
      downloadPath: '/api/admin/exports/exp-audit-1/download',
    },
    idempotentReplay: false,
  });
  vi.mocked(analyticsApi.listExportJobs).mockResolvedValue({ exports: [], limit: 50, offset: 0 });
  vi.mocked(analyticsApi.downloadExportJob).mockResolvedValue('aoking-audit-exp-audit-1.csv');
  vi.mocked(analyticsApi.listAuditArchives).mockResolvedValue([archiveRun] as never);
  vi.mocked(analyticsApi.getAuditArchive).mockResolvedValue({
    run: archiveRun as never,
    items: [{ auditLogId: 'log-1', auditCreatedAt: '2026-12-15T04:00:00.000Z' }],
    itemsTruncated: false,
    note: 'Archived audit rows are never deleted.',
  } as never);
  vi.mocked(analyticsApi.createAuditArchive).mockResolvedValue({ ...archiveRun, id: 'run-new', status: 'pending', rowCount: 0 } as never);
  vi.mocked(analyticsApi.listBackups).mockResolvedValue([backupRow] as never);
  vi.mocked(analyticsApi.createBackup).mockResolvedValue({ ...backupRow, id: 'b-new' } as never);
  vi.mocked(analyticsApi.listRestoreDrills).mockResolvedValue([drillRow] as never);
  vi.mocked(analyticsApi.createRestoreDrill).mockResolvedValue({ ...drillRow, id: 'd-new' } as never);
  windows = [makeWindow('win-1', 'REQUESTED')];
  vi.mocked(analyticsApi.listMaintenanceWindows).mockImplementation(async () => windows as never);
  vi.mocked(analyticsApi.createMaintenanceWindow).mockImplementation(async input => {
    const created = makeWindow('win-new', 'REQUESTED', String((input as { mode?: string }).mode ?? 'MAINTENANCE'));
    windows = [created, ...windows];
    return created as unknown as Awaited<ReturnType<typeof analyticsApi.createMaintenanceWindow>>;
  });
  vi.mocked(analyticsApi.approveMaintenanceWindow).mockImplementation(async id => {
    const target = windows.find(window => window.id === id) as Record<string, unknown>;
    const updated = { ...target, status: 'APPROVED', approvedByUserId: 'admin-1', approvedByLabel: 'admin', approvedAt: '2026-12-16T02:30:00.000Z' };
    windows = windows.map(window => (window.id === id ? updated : window));
    return updated as unknown as Awaited<ReturnType<typeof analyticsApi.approveMaintenanceWindow>>;
  });
  vi.mocked(analyticsApi.startMaintenanceWindow).mockImplementation(async id => {
    const target = windows.find(window => window.id === id) as Record<string, unknown>;
    const updated = { ...target, status: 'ACTIVE', startedAt: '2026-12-16T03:00:00.000Z' };
    windows = windows.map(window => (window.id === id ? updated : window));
    return updated as unknown as Awaited<ReturnType<typeof analyticsApi.startMaintenanceWindow>>;
  });
  vi.mocked(analyticsApi.endMaintenanceWindow).mockImplementation(async id => {
    const target = windows.find(window => window.id === id) as Record<string, unknown>;
    const updated = { ...target, status: 'COMPLETED', endedAt: '2026-12-16T04:00:00.000Z' };
    windows = windows.map(window => (window.id === id ? updated : window));
    return updated as unknown as Awaited<ReturnType<typeof analyticsApi.endMaintenanceWindow>>;
  });
  vi.mocked(analyticsApi.cancelMaintenanceWindow).mockImplementation(async id => {
    const target = windows.find(window => window.id === id) as Record<string, unknown>;
    const updated = { ...target, status: 'CANCELLED' };
    windows = windows.map(window => (window.id === id ? updated : window));
    return updated as unknown as Awaited<ReturnType<typeof analyticsApi.cancelMaintenanceWindow>>;
  });
  vi.mocked(analyticsApi.listThresholds).mockResolvedValue(thresholdRows as never);
  vi.mocked(analyticsApi.updateThresholds).mockResolvedValue({ updated: [{ category: 'CUSTOMER', thresholdKey: 'active_days' }], stepUpChallengeId: 'chal-1' } as never);
  vi.mocked(analyticsApi.getSecuritySummary).mockResolvedValue(securitySummary as never);
  vi.mocked(analyticsApi.listAlertIncidents).mockResolvedValue({ items: alertRows as never, hasMore: false, limit: 100 });
  vi.mocked(analyticsApi.acknowledgeAlertIncident).mockResolvedValue({ ...alertRows[0], status: 'acknowledged' } as never);
  vi.mocked(analyticsApi.resolveAlertIncident).mockResolvedValue({ ...alertRows[0], status: 'resolved', resolutionNote: 'Checked backup job' } as never);
  vi.mocked(analyticsApi.listNotificationChannels).mockResolvedValue(channelRows as never);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('AuditOpsView (P35/P36)', () => {
  it('auditor: only the audit tab is available; filters, detail and a permission-aware export bar', async () => {
    renderAudit(auditor);
    expect(await screen.findByTestId('audit-ops-view')).toBeTruthy();
    expect(screen.queryByTestId('audit-ops-tab-archives')).toBeNull();
    expect(screen.queryByTestId('audit-ops-tab-maintenance')).toBeNull();
    expect(screen.queryByTestId('audit-ops-tab-thresholds')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('audit-row-log-1')).toBeTruthy());
    expectText(screen.getByTestId('audit-row-log-1'), 'ORDER_DELETE_APPROVED');
    expectText(screen.getByTestId('audit-row-log-1'), 'Privileged');
    expectText(screen.getByTestId('audit-row-log-1'), 'Archived');
    // No audit.export → explicit permission hint, no export button.
    expect(screen.getByTestId('audit-export-no-permission')).toBeTruthy();
    expect(screen.queryByTestId('audit-export-run')).toBeNull();

    // Filters are sent to the server (exact actor/action/etc. + debounce for text).
    fireEvent.change(screen.getByTestId('audit-filter-action'), { target: { value: 'ORDER_DELETE_APPROVED' } });
    fireEvent.change(screen.getByTestId('audit-filter-archived'), { target: { value: 'false' } });
    fireEvent.change(screen.getByTestId('audit-filter-privileged'), { target: { value: 'true' } });
    fireEvent.change(screen.getByTestId('audit-filter-from'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByTestId('audit-filter-to'), { target: { value: '2026-12-16' } });
    await waitFor(() =>
      expect(analyticsApi.listAuditLogs).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: 'ORDER_DELETE_APPROVED',
          archived: 'false',
          privileged: 'true',
          from: '2026-12-01T00:00:00.000Z',
          to: '2026-12-16T00:00:00.000Z',
        })
      )
    );

    // Detail modal shows masked details + before/after without exposing secrets.
    fireEvent.click(screen.getByTestId('audit-detail-open-log-1'));
    expect(await screen.findByTestId('audit-detail-modal')).toBeTruthy();
    expectText(screen.getByTestId('audit-detail-body'), 'OD2612150001');
    expectText(screen.getByTestId('audit-detail-body'), 'Customer requested cancellation');
    expectText(screen.getByTestId('audit-detail-body'), 'CONFIRMED');
    expectText(screen.getByTestId('audit-detail-body'), /Append-only|append-only/);
    fireEvent.click(screen.getByTestId('audit-detail-modal-close'));
    await waitFor(() => expect(screen.queryByTestId('audit-detail-modal')).toBeNull());
  });

  it('admin: paginates the audit log and exports the current filters to CSV with authenticated download', async () => {
    vi.mocked(analyticsApi.listAuditLogs).mockResolvedValue({
      logs: auditRows as never,
      total: 120,
      limit: 50,
      offset: 0,
      hasMore: true,
      filters: {},
    });
    renderAudit(admin);
    await waitFor(() => expect(screen.getByTestId('audit-row-log-1')).toBeTruthy());
    // Page size and offset are sent to the server.
    fireEvent.click(screen.getByTestId('audit-pagination-next'));
    await waitFor(() => expect(analyticsApi.listAuditLogs).toHaveBeenLastCalledWith(expect.objectContaining({ limit: 50, offset: 50 })));
    fireEvent.change(screen.getByTestId('audit-filter-q'), { target: { value: 'order' } });
    fireEvent.click(screen.getByTestId('audit-filter-clear'));
    await waitFor(() => expect(analyticsApi.listAuditLogs).toHaveBeenLastCalledWith(expect.objectContaining({ q: undefined, offset: 0 })));

    fireEvent.change(screen.getByTestId('audit-export-format'), { target: { value: 'XLSX' } });
    fireEvent.click(screen.getByTestId('audit-export-run'));
    await waitFor(() =>
      expect(analyticsApi.createAuditExport).toHaveBeenCalledWith({
        format: 'XLSX',
        idempotencyKey: expect.any(String),
        params: expect.objectContaining({}),
      })
    );
    await waitFor(() => expect(analyticsApi.downloadExportJob).toHaveBeenCalledWith('exp-audit-1', '/api/admin/exports/exp-audit-1/download'));
    expectText(await screen.findByTestId('audit-export-notice'), /Export created/);
  });

  it('archives: requests a pending run, shows run details and searches archived logs with archiveRunId', async () => {
    renderAudit(admin, 'archives');
    expect(await screen.findByTestId('archives-table')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('archive-row-run-1')).toBeTruthy());
    expectText(screen.getByTestId('archive-row-run-1'), 'STANDARD');
    expectText(screen.getByTestId('archive-row-run-1'), 'completed');

    // Detail modal lists items and explains non-destructive archiving.
    fireEvent.click(screen.getByTestId('archive-detail-open-run-1'));
    expect(await screen.findByTestId('archive-detail-modal')).toBeTruthy();
    await waitFor(() => expectText(screen.getByTestId('archive-detail-body'), 'Archived audit rows are never deleted.'));
    expectText(screen.getByTestId('archive-detail-body'), 'log-1');
    fireEvent.click(screen.getByTestId('archive-detail-modal-close'));
    await waitFor(() => expect(screen.queryByTestId('archive-detail-modal')).toBeNull());

    // Search archived logs: switches to audit with archiveRunId + archived=true.
    fireEvent.click(screen.getByTestId('archive-search-run-1'));
    expect(await screen.findByTestId('audit-archive-filter')).toBeTruthy();
    await waitFor(() =>
      expect(analyticsApi.listAuditLogs).toHaveBeenLastCalledWith(expect.objectContaining({ archiveRunId: 'run-1', archived: 'true' }))
    );
    expectText(screen.getByTestId('audit-archive-filter'), /run-1/);
    expect((screen.getByTestId('audit-filter-archived') as HTMLSelectElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('audit-archive-filter-clear'));
    await waitFor(() => expect(screen.queryByTestId('audit-archive-filter')).toBeNull());

    // Request a new archive run (creates pending; script performs the archive).
    fireEvent.click(screen.getByTestId('audit-ops-tab-archives'));
    await screen.findByTestId('archives-table');
    fireEvent.click(screen.getByTestId('archive-create'));
    await screen.findByTestId('archive-create-modal');
    fireEvent.change(screen.getByTestId('archive-create-category'), { target: { value: 'AUTH' } });
    fireEvent.change(screen.getByTestId('archive-create-start'), { target: { value: '2025-01-01' } });
    fireEvent.change(screen.getByTestId('archive-create-end'), { target: { value: '2025-07-01' } });
    fireEvent.submit(document.getElementById('archive-create-form') as HTMLFormElement);
    await waitFor(() =>
      expect(analyticsApi.createAuditArchive).toHaveBeenCalledWith({
        category: 'AUTH',
        periodStart: '2025-01-01T00:00:00.000Z',
        periodEnd: '2025-07-01T00:00:00.000Z',
      })
    );
    expectText(await screen.findByTestId('audit-ops-notice'), /pending/);
  });

  it('backups & drills: validates terminal backup metadata and records metadata only', async () => {
    renderAudit(admin, 'backups');
    expect(await screen.findByTestId('backups-section')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('backup-row-b-1')).toBeTruthy());
    expectText(screen.getByTestId('backups-explainer'), /no web button to restore/i);
    expectText(screen.getByTestId('backup-row-b-1'), 'Nightly backup');
    expectText(screen.getByTestId('drill-row-d-1'), 'passed');

    // Completed state requires checksum + storage reference (client-side guard).
    fireEvent.click(screen.getByTestId('backup-create'));
    await screen.findByTestId('backup-modal');
    fireEvent.change(screen.getByTestId('backup-form-type'), { target: { value: 'pre_upgrade' } });
    fireEvent.change(screen.getByTestId('backup-form-status'), { target: { value: 'completed' } });
    fireEvent.submit(document.getElementById('backup-form') as HTMLFormElement);
    expect(await screen.findByTestId('backup-form-error')).toBeTruthy();
    expect(analyticsApi.createBackup).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('backup-form-checksum'), { target: { value: 'f'.repeat(64) } });
    fireEvent.change(screen.getByTestId('backup-form-storage'), { target: { value: 'offsite://backups/pre-upgrade' } });
    fireEvent.change(screen.getByTestId('backup-form-size'), { target: { value: '2048' } });
    fireEvent.change(screen.getByTestId('backup-form-rpo'), { target: { value: '30' } });
    fireEvent.submit(document.getElementById('backup-form') as HTMLFormElement);
    await waitFor(() =>
      expect(analyticsApi.createBackup).toHaveBeenCalledWith(
        expect.objectContaining({
          backupType: 'pre_upgrade',
          status: 'completed',
          checksumSha256: 'f'.repeat(64),
          storageLocationRef: 'offsite://backups/pre-upgrade',
          sizeBytes: 2048,
          rpoMinutes: 30,
        })
      )
    );
    expectText(await screen.findByTestId('audit-ops-notice'), /No backup artifact is created/);

    // Record a restore drill linked to a backup run.
    fireEvent.click(screen.getByTestId('drill-create'));
    await screen.findByTestId('drill-modal');
    fireEvent.change(screen.getByTestId('drill-form-backup'), { target: { value: 'b-1' } });
    fireEvent.change(screen.getByTestId('drill-form-duration'), { target: { value: '900' } });
    fireEvent.change(screen.getByTestId('drill-form-rpo'), { target: { value: '15' } });
    fireEvent.change(screen.getByTestId('drill-form-rto'), { target: { value: '45' } });
    fireEvent.submit(document.getElementById('drill-form') as HTMLFormElement);
    await waitFor(() =>
      expect(analyticsApi.createRestoreDrill).toHaveBeenCalledWith(
        expect.objectContaining({ backupRunId: 'b-1', status: 'passed', durationSeconds: 900, rpoMinutes: 15, rtoMinutes: 45 })
      )
    );
  });

  it('maintenance: approve and start use step-up MAINTENANCE_APPROVE on maintenance:<id>; end is no-step-up with notes; cancel works', async () => {
    renderAudit(admin, 'maintenance');
    expect(await screen.findByTestId('maintenance-section')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('maintenance-row-win-1')).toBeTruthy());
    expectText(screen.getByTestId('maintenance-explainer'), /MAINTENANCE_APPROVE/);

    // Approve (step-up).
    fireEvent.click(screen.getByTestId('maintenance-approve-win-1'));
    await waitFor(() => expect(analyticsApi.approveMaintenanceWindow).toHaveBeenCalledWith('win-1', 'stepup-token-1'));
    expect(stepUpRun).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'MAINTENANCE_APPROVE',
        target: 'maintenance:win-1',
        params: {},
        execute: expect.any(Function),
      })
    );
    expectText(await screen.findByTestId('audit-ops-notice'), /approved/i);
    // Reloaded as APPROVED → start button appears (needs a separate step-up).
    await waitFor(() => expect(screen.getByTestId('maintenance-start-win-1')).toBeTruthy());

    // Start (step-up), then ACTIVE banner + end button.
    fireEvent.click(screen.getByTestId('maintenance-start-win-1'));
    await waitFor(() => expect(analyticsApi.startMaintenanceWindow).toHaveBeenCalledWith('win-1', 'stepup-token-1'));
    expect(stepUpRun).toHaveBeenLastCalledWith(
      expect.objectContaining({ action: 'MAINTENANCE_APPROVE', target: 'maintenance:win-1', params: {} })
    );
    expect(await screen.findByTestId('maintenance-active-banner')).toBeTruthy();
    expectText(screen.getByTestId('maintenance-active-banner'), /503 maintenance_mode/);
    await waitFor(() => expect(screen.getByTestId('maintenance-end-win-1')).toBeTruthy());

    // End: no step-up, notes forwarded, linked backup/drill forwarded when present.
    fireEvent.click(screen.getByTestId('maintenance-end-win-1'));
    expect(await screen.findByTestId('maintenance-confirm-dialog')).toBeTruthy();
    fireEvent.change(screen.getByTestId('maintenance-end-notes'), { target: { value: 'Service verified' } });
    const before = stepUpRun.mock.calls.length;
    fireEvent.click(screen.getByTestId('maintenance-confirm-dialog-confirm'));
    await waitFor(() => expect(analyticsApi.endMaintenanceWindow).toHaveBeenCalledWith('win-1', { notes: 'Service verified' }));
    expect(stepUpRun.mock.calls.length).toBe(before);
    expectText(await screen.findByTestId('audit-ops-notice'), /completed/i);

    // Cancel path for a new REQUESTED window: ConfirmDialog, no step-up.
    fireEvent.click(screen.getByTestId('maintenance-create'));
    await screen.findByTestId('maintenance-modal');
    fireEvent.change(screen.getByTestId('maintenance-form-reason'), { target: { value: 'Short network maintenance' } });
    fireEvent.submit(document.getElementById('maintenance-form') as HTMLFormElement);
    await waitFor(() => expect(analyticsApi.createMaintenanceWindow).toHaveBeenCalledWith({ mode: 'MAINTENANCE', reason: 'Short network maintenance' }));
    await waitFor(() => expect(screen.getByTestId('maintenance-row-win-new')).toBeTruthy());
    fireEvent.click(screen.getByTestId('maintenance-cancel-win-new'));
    await screen.findByTestId('maintenance-confirm-dialog');
    fireEvent.click(screen.getByTestId('maintenance-confirm-dialog-confirm'));
    await waitFor(() => expect(analyticsApi.cancelMaintenanceWindow).toHaveBeenCalledWith('win-new'));
  });

  it('thresholds: business changes save without step-up; FINANCE/SECURITY/OPS require SECURITY_POLICY_CHANGE bound to the exact updates', async () => {
    renderAudit(admin, 'thresholds');
    expect(await screen.findByTestId('thresholds-section')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('threshold-row-CUSTOMER-active_days')).toBeTruthy());
    expectText(screen.getByTestId('thresholds-explainer'), /SECURITY_POLICY_CHANGE/);

    // Business threshold: no step-up, only the changed key, typed number.
    fireEvent.change(screen.getByTestId('threshold-input-CUSTOMER-active_days'), { target: { value: '45' } });
    expect((screen.getByTestId('thresholds-save-business') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId('thresholds-save-business'));
    await waitFor(() =>
      expect(analyticsApi.updateThresholds).toHaveBeenCalledWith([{ category: 'CUSTOMER', thresholdKey: 'active_days', value: 45 }])
    );
    expect(stepUpRun).not.toHaveBeenCalled();
    expectText(await screen.findByTestId('audit-ops-notice'), /Saved 1 business threshold/);

    // Admin threshold: step-up bound to the exact `{ updates }` array.
    fireEvent.change(screen.getByTestId('threshold-input-FINANCE-receipt_variance_cents'), { target: { value: '250' } });
    fireEvent.click(screen.getByTestId('thresholds-save-admin'));
    const expectedUpdates = [{ category: 'FINANCE', thresholdKey: 'receipt_variance_cents', value: 250 }];
    await waitFor(() =>
      expect(stepUpRun).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'SECURITY_POLICY_CHANGE',
          target: 'thresholds:policy',
          params: { updates: expectedUpdates },
        })
      )
    );
    await waitFor(() => expect(analyticsApi.updateThresholds).toHaveBeenLastCalledWith(expectedUpdates, 'stepup-token-1'));
    expectText(await screen.findByTestId('audit-ops-notice'), /Saved 1 finance\/security\/ops threshold/);
  });

  it('thresholds: manager can edit business keys but sees finance/security/ops as read-only', async () => {
    renderAudit(manager);
    expect(await screen.findByTestId('thresholds-section')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('threshold-row-CUSTOMER-active_days')).toBeTruthy());
    expect(screen.queryByTestId('audit-ops-tab-audit')).toBeNull();
    expect(screen.queryByTestId('audit-ops-tab-alerts')).toBeNull();
    expect(screen.getByTestId('thresholds-admin-readonly')).toBeTruthy();
    expect(screen.queryByTestId('thresholds-save-admin')).toBeNull();
    expect(screen.getByTestId('threshold-value-FINANCE-receipt_variance_cents')).toBeTruthy();
    expect(screen.queryByTestId('threshold-input-FINANCE-receipt_variance_cents')).toBeNull();
    expect(screen.queryByTestId('thresholds-save-business')).toBeTruthy();
  });

  it('alerts: acknowledge and resolve with a mandatory note; channels are read-only with no test-send button', async () => {
    renderAudit(admin, 'alerts');
    expect(await screen.findByTestId('alerts-section')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('alerts-row-inc-1')).toBeTruthy());
    expectText(screen.getByTestId('alerts-row-inc-1'), 'Backup older than threshold');
    expectText(screen.getByTestId('alerts-row-inc-2'), 'Outbox backlog');
    // Channels summary (read-only; no test-send controls, no credentials).
    expect(await screen.findByTestId('channel-row-ch-1')).toBeTruthy();
    expectText(screen.getByTestId('channels-summary'), /read-only summary/);
    expect(screen.queryByTestId('channel-test-ch-1')).toBeNull();
    expectText(screen.getByTestId('alerts-explainer'), /test alert endpoint is not available/);

    // Acknowledge an open incident.
    fireEvent.click(screen.getByTestId('alert-ack-inc-1'));
    await waitFor(() => expect(analyticsApi.acknowledgeAlertIncident).toHaveBeenCalledWith('inc-1'));

    // Resolve requires a non-empty note.
    fireEvent.click(screen.getByTestId('alert-resolve-inc-1'));
    expect(await screen.findByTestId('alert-resolve-modal')).toBeTruthy();
    fireEvent.click(screen.getByTestId('alert-resolve-submit'));
    expect(await screen.findByTestId('alert-resolve-error')).toBeTruthy();
    expect(analyticsApi.resolveAlertIncident).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('alert-resolve-note'), { target: { value: 'Checked backup job; next run scheduled.' } });
    fireEvent.click(screen.getByTestId('alert-resolve-submit'));
    await waitFor(() => expect(analyticsApi.resolveAlertIncident).toHaveBeenCalledWith('inc-1', 'Checked backup job; next run scheduled.'));
    expectText(await screen.findByTestId('audit-ops-notice'), /resolved/i);

    // Detail modal shows masked incident details.
    fireEvent.click(screen.getByTestId('alert-detail-open-inc-2'));
    expect(await screen.findByTestId('alert-detail-modal')).toBeTruthy();
    expectText(screen.getByTestId('alert-detail-modal'), /Outbox backlog/);
    expectText(screen.getByTestId('alert-detail-body'), /"pending": 120/);
  });

  it('denies the whole centre when none of the audit/ops/threshold/alert permissions are present', () => {
    renderAudit({ ...admin, permissions: ['analytics.read'] });
    expect(screen.getByTestId('audit-ops-permission-notice')).toBeTruthy();
    expect(analyticsApi.listAuditLogs).not.toHaveBeenCalled();
  });
});

describe('SecurityCenterView overview (P35 summary)', () => {
  it('renders the security summary with 2FA coverage, alert/backup/delivery KPIs and navigates to audit & operations', async () => {
    const onNavigate = vi.fn();
    render(
      <InternalLanguageProvider userKey={admin.username}>
        <SecurityCenterView user={admin} onNavigate={onNavigate} initialTab="overview" />
      </InternalLanguageProvider>
    );
    expect(await screen.findByTestId('security-panel-overview')).toBeTruthy();
    expect(await screen.findByTestId('security-overview-body')).toBeTruthy();
    await waitFor(() => expectText(screen.getByTestId('summary-internal-mfa-coverage'), '85.7%'));
    expectText(screen.getByTestId('summary-internal-total'), '8');
    expectText(screen.getByTestId('summary-sessions-internal'), '4');
    expectText(screen.getByTestId('summary-login-failed'), '2');
    expectText(screen.getByTestId('summary-alerts-open'), '2');
    expectText(screen.getByTestId('summary-alerts-open'), /Critical 1/);
    expectText(screen.getByTestId('summary-maintenance-active'), 'MAINTENANCE');
    expectText(screen.getByTestId('summary-backup-age'), /3\.8/);
    expectText(screen.getByTestId('summary-delivery-backlog'), '2');
    expectText(screen.getByTestId('summary-notes'), /Coverage percent is N\/A/);
    expectText(screen.getByTestId('summary-generated-at'), /05:00 UTC/);
    expect(analyticsApi.getSecuritySummary).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('security-open-audit-ops'));
    expect(onNavigate).toHaveBeenCalledWith('audit-ops');
  });

  it('shows explicit N/A for backup age and coverage when the server reports none', async () => {
    vi.mocked(analyticsApi.getSecuritySummary).mockResolvedValue({
      ...securitySummary,
      accounts: { ...securitySummary.accounts, internalMfaCoveragePercent: null },
      backups: { lastCompletedAt: null, lastCompletedType: null, ageHours: null, ageAlertThresholdHours: 26, ageBreach: null, failedLast7d: 0 },
    } as never);
    render(
      <InternalLanguageProvider userKey={admin.username}>
        <SecurityCenterView user={admin} initialTab="overview" />
      </InternalLanguageProvider>
    );
    await screen.findByTestId('security-overview-body');
    await waitFor(() => expectText(screen.getByTestId('summary-internal-mfa-coverage'), 'N/A'));
    expectText(screen.getByTestId('summary-backup-age'), 'N/A');
    expectText(screen.getByTestId('summary-backup-age'), /No completed backup yet/);
  });

  it('shows an error state with retry when the summary request fails', async () => {
    vi.mocked(analyticsApi.getSecuritySummary).mockRejectedValueOnce(new AuthApiError(503, 'service_unavailable', 'Try again later.'));
    render(
      <InternalLanguageProvider userKey={admin.username}>
        <SecurityCenterView user={admin} initialTab="overview" />
      </InternalLanguageProvider>
    );
    expect(await screen.findByTestId('security-overview-error')).toBeTruthy();
    vi.mocked(analyticsApi.getSecuritySummary).mockResolvedValue(securitySummary as never);
    fireEvent.click(screen.getByTestId('security-overview-error-retry'));
    await waitFor(() => expect(screen.getByTestId('security-overview-body')).toBeTruthy());
  });
});
