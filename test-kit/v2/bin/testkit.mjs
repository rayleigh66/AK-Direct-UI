#!/usr/bin/env node
/**
 * AOKING Direct V1.0 · Test Kit v2 CLI.
 *
 *   node test-kit/v2/bin/testkit.mjs --env-file <0600 env file> --preview
 *   node test-kit/v2/bin/testkit.mjs --env-file <env> --install [--base-only] [--batch TK2-...]
 *   node test-kit/v2/bin/testkit.mjs --env-file <env> --status [--json]
 *   node test-kit/v2/bin/testkit.mjs --env-file <env> --verify
 *   node test-kit/v2/bin/testkit.mjs --env-file <env> --retire
 *   node test-kit/v2/bin/testkit.mjs --env-file <env> --uninstall
 *
 * Safety: production targets, protected real/UAT/QA projects and unowned stacks
 * are refused for writes. No password/secret is ever printed; credentials are
 * written only to 0600 files under test-kit/v2/.state.
 */
import { evaluateGuards, loadTarget, parseArgs, KitError } from '../lib/core.mjs';
import { createReporter, installKit } from '../lib/install.mjs';
import { previewKit, retireKit, statusKit, uninstallKit, verifyKit } from '../lib/lifecycle.mjs';

const USAGE = `AOKING Direct V1.0 · Test Kit v2 (synthetic data only)

Usage:
  node test-kit/v2/bin/testkit.mjs --env-file <stack env, 0600> --preview
  node test-kit/v2/bin/testkit.mjs --env-file <env> --install [--base-only] [--batch TK2-YYYYMMDD-XXXXXX]
  node test-kit/v2/bin/testkit.mjs --env-file <env> --status [--json]
  node test-kit/v2/bin/testkit.mjs --env-file <env> --verify
  node test-kit/v2/bin/testkit.mjs --env-file <env> --retire
  node test-kit/v2/bin/testkit.mjs --env-file <env> --uninstall

Options:
  --env-file <path>      0600 env file of the isolated target stack (required)
  --allow-project <name> Confirm ownership of an external QA/RC project (never protected real/UAT stacks)
  --base-only            Install accounts + catalogue + pricing only (no business transactions; for physical uninstall drills)
  --json                 Machine-readable output for --status (no secrets)
  --help                 Show this help

Guards:
  * NODE_ENV=production, env NODE_ENV/API_NODE_ENV=production and the protected
    projects/ports (8087/8088/18889/55489/55490/55491, QA stack) always refuse writes.
  * Test Kit stack = project akdv1-testkit-* with TESTKIT_INSTANCE; external QA/RC
    projects require explicit --allow-project <project>.
  * --uninstall removes kit rows only when there are no business transactions;
    otherwise it refuses and asks for --retire (safe deactivation/archive).

Exit codes: 0 ok · 1 error/failed verification · 2 usage · 3 guard blocked · 4 uninstall refused (use --retire)
`;

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    console.error('\n' + USAGE);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }
  const report = createReporter({ json: args.json });
  try {
    const target = await loadTarget(args.envFile, { allowProject: args.allowProject });
    const write = ['install', 'uninstall', 'retire'].includes(args.mode);
    const guards = evaluateGuards(target, { write, processEnv: process.env, allowProject: args.allowProject });
    switch (args.mode) {
      case 'preview': {
        const result = await previewKit(target, guards, args, report);
        if (args.json) console.log(JSON.stringify({ guards, scope: result.scope }, null, 2));
        return;
      }
      case 'status': {
        await statusKit(target, guards, args, report);
        return;
      }
      case 'install': {
        if (args.json) args.json = false;
        const state = await installKit(target, guards, args, report);
        if (state?.status === 'installed') return;
        process.exitCode = 1;
        return;
      }
      case 'verify': {
        const result = await verifyKit(target, guards, args, report);
        if (args.json) console.log(JSON.stringify(result, null, 2));
        if (!result.ok) process.exitCode = 1;
        return;
      }
      case 'retire': {
        await retireKit(target, guards, args, report);
        return;
      }
      case 'uninstall': {
        const result = await uninstallKit(target, guards, args, report);
        if (result?.refused) process.exitCode = 4;
        return;
      }
      default:
        console.error(USAGE);
        process.exit(2);
    }
  } catch (error) {
    if (error instanceof KitError) {
      report.fail(error.message);
      process.exit(error.exitCode || 1);
    }
    report.fail(error?.message || String(error));
    if (process.env.TESTKIT_DEBUG === '1' && error?.stack) console.error(error.stack);
    process.exit(1);
  }
}

main();
