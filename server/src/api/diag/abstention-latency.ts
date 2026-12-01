/**
 * server/src/api/diag/abstention-latency.ts
 *
 * Phase 40-C.1: Temporary Railway Diagnostic Route for Abstention Gate Latency.
 * Measures warm steady-state latency of `gradeAbstention` on real corpus chunks
 * directly from the deployed container (Railway us-east4 -> Gemini).
 *
 * Security:
 * - Header-gated: x-diag-token === process.env.ADMIN_DIAG_TOKEN
 * - Returns 404 (not 401) on missing, empty, or incorrect token
 *
 * Temporary: delete this file and its app.ts mount immediately after Gate 2 measurement.
 */

import { Router, Request, Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { db } from '../../persistence/db/client.js';
import { knowledgeChunks, type KnowledgeDomain } from '../../persistence/db/schema.js';
import type { KnowledgeHit } from '../../knowledge/retrieval.js';
import { gradeAbstention } from '../../knowledge/abstention.js';

export const diagRouter = Router();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

diagRouter.get('/abstention-latency', async (req: Request, res: Response) => {
  const token = req.headers['x-diag-token'];
  const adminDiagToken = process.env.ADMIN_DIAG_TOKEN;

  // Header gate: return 404 (not 401) on missing or wrong token
  if (!adminDiagToken || !token || token !== adminDiagToken) {
    res.status(404).json({ error: 'Not Found' });
    return;
  }

  try {
    const query =
      typeof req.query.query === 'string' && req.query.query.length > 0
        ? req.query.query
        : 'How many days do I have to return an item after delivery?';
    const domain = (
      typeof req.query.domain === 'string' && req.query.domain.length > 0
        ? req.query.domain
        : 'orders'
    ) as KnowledgeDomain;
    const topic =
      typeof req.query.topic === 'string' && req.query.topic.length > 0
        ? req.query.topic
        : 'returns';
    const delayMs =
      typeof req.query.delayMs === 'string' && !Number.isNaN(Number(req.query.delayMs))
        ? Math.max(0, Math.min(10000, Number(req.query.delayMs)))
        : 0;

    // Fetch 3 real active corpus chunks once (no embedding API call needed)
    const rows = await db
      .select({
        id: knowledgeChunks.id,
        domain: knowledgeChunks.domain,
        topic: knowledgeChunks.topic,
        sectionPath: knowledgeChunks.sectionPath,
        content: knowledgeChunks.content,
      })
      .from(knowledgeChunks)
      .where(
        and(
          eq(knowledgeChunks.domain, domain),
          eq(knowledgeChunks.topic, topic),
          eq(knowledgeChunks.status, 'active')
        )
      )
      .limit(3);

    if (rows.length === 0) {
      res.status(500).json({
        error: 'No active corpus chunks found for diagnostic query',
        domain,
        topic,
      });
      return;
    }

    const hits: KnowledgeHit[] = rows.map((r, idx) => ({
      id: r.id,
      domain: r.domain,
      documentType: 'policy',
      topic: r.topic,
      sectionPath: r.sectionPath ?? undefined,
      version: '1.0.0',
      content: r.content,
      similarity: 0.78 - idx * 0.02,
      relevanceScore: 0.78 - idx * 0.02,
    }));

    const warmupCount = 5;
    const warmTarget = 30;
    const totalRuns = warmupCount + warmTarget;
    const allDurations: number[] = [];
    const warmReasons: string[] = [];

    for (let i = 0; i < totalRuns; i++) {
      if (i > 0 && delayMs > 0) {
        await sleep(delayMs);
      }
      const start = performance.now();
      const result = await gradeAbstention(query, hits);
      const duration = Number((performance.now() - start).toFixed(2));
      allDurations.push(duration);
      if (i >= warmupCount) {
        warmReasons.push(result.reason);
      }
    }

    const warmRuns = allDurations.slice(warmupCount);
    const sortedRuns = [...warmRuns].sort((a, b) => a - b);

    const min = sortedRuns[0] ?? 0;
    const max = sortedRuns[sortedRuns.length - 1] ?? 0;
    const sum = sortedRuns.reduce((acc, v) => acc + v, 0);
    const mean = Number((sum / sortedRuns.length).toFixed(2));
    const p50 = sortedRuns[Math.floor(sortedRuns.length * 0.5)] ?? 0;
    const p95 = sortedRuns[Math.floor(sortedRuns.length * 0.95)] ?? 0;
    const errorCount = warmReasons.filter(
      (r) => r === 'LLM_ERROR_FALLBACK' || r === 'LLM_ERROR_ABSTAIN'
    ).length;

    const region = process.env.RAILWAY_REGION || 'us-east4';

    res.json({
      p50,
      p95,
      min,
      max,
      mean,
      N: warmRuns.length,
      errorCount,
      runs_ms: sortedRuns,
      measurement_origin: `railway-${region}`,
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    res.status(500).json({ error: 'Abstention latency measurement failed', details: message });
  }
});
