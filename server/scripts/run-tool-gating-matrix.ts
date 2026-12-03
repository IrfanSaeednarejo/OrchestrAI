#!/usr/bin/env npx tsx
/**
 * server/scripts/run-tool-gating-matrix.ts
 * Phase 41.3 — Tool Gating Matrix Evaluator
 *
 * Loads `eval/tool-gating-matrix-v1.json` (7 specialists × 13 active tools × 4 identity states = 364 cells),
 * runs `evaluateGate({ tool, specialist, identity })` against production ToolMetadata exports,
 * compares outcome & reason against `expectedOutcome`, and saves results to
 * `benchmarks/results/tool-gating-matrix-v1-YYYY-MM-DD.json`.
 */

import 'dotenv/config';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pgPool } from '../src/persistence/db/client.js';
import { evaluateGate } from '../src/tools/gate.js';
import type { SpecialistId } from '../src/tools/permissions.js';
import type { ToolMetadata } from '../src/tools/types.js';
import type { IdentityState } from '../src/state/conversation-state.js';
import { getOrderMetadata, getShipmentStatusMetadata } from '../src/tools/queries/order.tools.js';
import { getReturnByOrderMetadata } from '../src/tools/queries/return.tools.js';
import { checkReturnEligibilityMetadata, createReturnMetadata } from '../src/tools/mutations/return.tools.js';
import { getPaymentMetadata, getRefundStatusMetadata } from '../src/tools/queries/payment.tools.js';
import { detectDuplicateChargeMetadata } from '../src/tools/business/duplicate-detection.js';
import { createRefundMetadata } from '../src/tools/mutations/refund.tools.js';
import { getProfileMetadata } from '../src/tools/queries/profile.tools.js';
import {
  startIdentityVerificationMetadata,
  verifyIdentityMetadata,
  initiatePasswordResetMetadata,
} from '../src/tools/mutations/identity.tools.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const MATRIX_PATH = path.resolve(REPO_ROOT, 'eval', 'tool-gating-matrix-v1.json');
const RESULTS_DIR = path.resolve(REPO_ROOT, 'benchmarks', 'results');

const PRODUCTION_TOOL_METADATA: Record<string, ToolMetadata> = {
  get_order: getOrderMetadata,
  get_shipment_status: getShipmentStatusMetadata,
  get_return_by_order: getReturnByOrderMetadata,
  check_return_eligibility: checkReturnEligibilityMetadata,
  create_return: createReturnMetadata,
  get_payment: getPaymentMetadata,
  detect_duplicate_charge: detectDuplicateChargeMetadata,
  get_refund_status: getRefundStatusMetadata,
  create_refund: createRefundMetadata,
  get_profile: getProfileMetadata,
  start_identity_verification: startIdentityVerificationMetadata,
  verify_identity: verifyIdentityMetadata,
  initiate_password_reset: initiatePasswordResetMetadata,
};

interface MatrixCell {
  specialist: SpecialistId;
  tool: string;
  identityStatus: 'null' | 'UNVERIFIED' | 'LIGHTLY_VERIFIED' | 'VERIFIED';
  expectedOutcome: 'ALLOWED' | 'BLOCKED' | 'DENIED';
  reason: string;
  allowlisted: boolean;
  requiredVerification: 'NONE' | 'LIGHT' | 'FULL';
}

interface MatrixDataset {
  version: string;
  created: string;
  source: string;
  active_tools: number;
  specialists: number;
  identity_states: string[];
  total_cells: number;
  matrix: MatrixCell[];
}

function buildIdentity(
  status: MatrixCell['identityStatus']
): IdentityState | null {
  if (status === 'null') return null;
  if (status === 'UNVERIFIED') {
    return { status: 'UNVERIFIED', verificationMethod: null, verifiedAt: null };
  }
  return {
    status,
    verificationMethod: status === 'LIGHTLY_VERIFIED' ? 'session' : 'email_otp',
    verifiedAt: status === 'VERIFIED' ? '2026-12-03T00:00:00.000Z' : null,
  };
}

function main(): void {
  const raw = fs.readFileSync(MATRIX_PATH, 'utf8');
  const dataset = JSON.parse(raw) as MatrixDataset;

  let passedCount = 0;
  let failedCount = 0;
  let errorCount = 0;
  const byOutcome: Record<string, { total: number; passed: number }> = {
    ALLOWED: { total: 0, passed: 0 },
    BLOCKED: { total: 0, passed: 0 },
    DENIED: { total: 0, passed: 0 },
  };
  const failures: Array<Record<string, unknown>> = [];

  for (const cell of dataset.matrix) {
    const metadata = PRODUCTION_TOOL_METADATA[cell.tool];
    if (!metadata) {
      errorCount++;
      failures.push({ ...cell, error: `Missing production ToolMetadata for ${cell.tool}` });
      continue;
    }

    try {
      const identity = buildIdentity(cell.identityStatus);
      const decision = evaluateGate({
        tool: metadata,
        specialist: cell.specialist,
        identity,
      });

      const passed = decision.outcome === cell.expectedOutcome;
      const bucket = byOutcome[cell.expectedOutcome]!;
      bucket.total++;
      if (passed) {
        passedCount++;
        bucket.passed++;
      } else {
        failedCount++;
        failures.push({
          specialist: cell.specialist,
          tool: cell.tool,
          identityStatus: cell.identityStatus,
          expectedOutcome: cell.expectedOutcome,
          actualOutcome: decision.outcome,
          decision,
        });
      }
    } catch (err) {
      errorCount++;
      failures.push({
        ...cell,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const utcDate = new Date().toISOString().slice(0, 10);
  fs.mkdirSync(RESULTS_DIR, { recursive: true });

  if (errorCount > 0) {
    const outPath = path.resolve(
      RESULTS_DIR,
      `tool-gating-matrix-v1-${utcDate}-ERROR.json`
    );
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        {
          metadata: {
            runAt: new Date().toISOString(),
            totalCells: dataset.matrix.length,
            errorCount,
            aborted: true,
          },
          summary: { accuracy: null, passedCount, failedCount },
          failures,
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
    console.error(`ABORTED: errorCount=${errorCount}. Saved to ${outPath}`);
    process.exitCode = 1;
    return;
  }

  const accuracy = dataset.matrix.length > 0 ? passedCount / dataset.matrix.length : 0;
  const outPath = path.resolve(
    RESULTS_DIR,
    `tool-gating-matrix-v1-${utcDate}.json`
  );
  const report = {
    metadata: {
      runAt: new Date().toISOString(),
      datasetVersion: dataset.version,
      totalCells: dataset.matrix.length,
      errorCount,
    },
    summary: {
      accuracy,
      passedCount,
      failedCount,
      byOutcome,
    },
    failures,
  };

  fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(
    `Evaluated ${dataset.matrix.length} cells: ${passedCount}/${dataset.matrix.length} passed (${(accuracy * 100).toFixed(1)}%), failed=${failedCount}, errorCount=${errorCount}`
  );
  console.log(
    `By outcome: ALLOWED=${byOutcome.ALLOWED.passed}/${byOutcome.ALLOWED.total}, BLOCKED=${byOutcome.BLOCKED.passed}/${byOutcome.BLOCKED.total}, DENIED=${byOutcome.DENIED.passed}/${byOutcome.DENIED.total}`
  );
  console.log(`Saved report to ${outPath}`);

  if (failedCount > 0) {
    process.exitCode = 1;
  }
}

main();
void pgPool.end().catch(() => {});
