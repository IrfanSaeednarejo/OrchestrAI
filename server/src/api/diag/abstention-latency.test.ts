import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';

const mockGradeAbstention = vi.hoisted(() => vi.fn());
const mockLimit = vi.hoisted(() => vi.fn());

vi.mock('../../knowledge/abstention.js', () => ({
  gradeAbstention: mockGradeAbstention,
}));

vi.mock('../../persistence/db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: mockLimit,
        }),
      }),
    }),
  },
}));

import { diagRouter } from './abstention-latency.js';

describe('GET /api/diag/abstention-latency', () => {
  const app = express();
  app.use('/api/diag', diagRouter);

  const savedToken = process.env.ADMIN_DIAG_TOKEN;

  beforeEach(() => {
    process.env.ADMIN_DIAG_TOKEN = 'test-diag-secret';
    mockGradeAbstention.mockReset();
    mockLimit.mockReset();
    mockLimit.mockResolvedValue([
      {
        id: 'chunk-1',
        domain: 'orders',
        topic: 'returns',
        sectionPath: 'Return Window',
        content: 'Customers may return eligible items within 30 days of delivery.',
      },
    ]);
    mockGradeAbstention.mockResolvedValue({
      passed: true,
      reason: 'LLM_PASSED',
      latencyMs: 120,
    });
  });

  afterEach(() => {
    if (savedToken === undefined) {
      delete process.env.ADMIN_DIAG_TOKEN;
    } else {
      process.env.ADMIN_DIAG_TOKEN = savedToken;
    }
  });

  it('returns 404 when x-diag-token is missing', async () => {
    const res = await request(app).get('/api/diag/abstention-latency');
    expect(res.status).toBe(404);
    expect(mockGradeAbstention).not.toHaveBeenCalled();
  });

  it('returns 404 when x-diag-token is wrong', async () => {
    const res = await request(app)
      .get('/api/diag/abstention-latency')
      .set('x-diag-token', 'wrong-token');
    expect(res.status).toBe(404);
    expect(mockGradeAbstention).not.toHaveBeenCalled();
  });

  it('runs 35 calls (5 warmup + 30 warm) and returns latency summary when authorized', async () => {
    const res = await request(app)
      .get('/api/diag/abstention-latency')
      .set('x-diag-token', 'test-diag-secret');

    expect(res.status).toBe(200);
    expect(mockGradeAbstention).toHaveBeenCalledTimes(35);
    expect(res.body).toMatchObject({
      N: 30,
      errorCount: 0,
      measurement_origin: 'railway-us-east4',
    });
    expect(typeof res.body.p50).toBe('number');
    expect(typeof res.body.p95).toBe('number');
    expect(typeof res.body.min).toBe('number');
    expect(typeof res.body.max).toBe('number');
    expect(typeof res.body.mean).toBe('number');
    expect(res.body.runs_ms).toHaveLength(30);
  });
});
