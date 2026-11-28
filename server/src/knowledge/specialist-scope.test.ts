// src/knowledge/specialist-scope.test.ts
import { describe, it, expect } from 'vitest';
import { getKnowledgeScope, SPECIALIST_KNOWLEDGE_SCOPE, SpecialistName } from './specialist-scope.js';
import type { SpecialistId } from '../tools/permissions.js';

describe('specialist-scope', () => {
  describe('getKnowledgeScope — one assertion per specialist', () => {
    it('order_tracking -> { domain: orders, topics: [shipping, cancellations] }', () => {
      expect(getKnowledgeScope('order_tracking')).toEqual({
        domain: 'orders',
        topics: ['shipping', 'cancellations'],
      });
    });

    it('returns -> { domain: orders, topics: [returns, exchanges] }', () => {
      expect(getKnowledgeScope('returns')).toEqual({
        domain: 'orders',
        topics: ['returns', 'exchanges'],
      });
    });

    it('payment -> { domain: payments, topics: [payments, methods] }', () => {
      expect(getKnowledgeScope('payment')).toEqual({
        domain: 'payments',
        topics: ['payments', 'methods'],
      });
    });

    it('refund -> { domain: payments, topics: [refunds, disputes] }', () => {
      expect(getKnowledgeScope('refund')).toEqual({
        domain: 'payments',
        topics: ['refunds', 'disputes'],
      });
    });

    it('account_access -> { domain: account, topics: [account_security, privacy, data_deletion, notifications] }', () => {
      expect(getKnowledgeScope('account_access')).toEqual({
        domain: 'account',
        topics: ['account_security', 'privacy', 'data_deletion', 'notifications'],
      });
    });

    it('profile -> null (no RAG access)', () => {
      expect(getKnowledgeScope('profile')).toBeNull();
    });

    it('general_assistant -> null (no RAG access)', () => {
      expect(getKnowledgeScope('general_assistant')).toBeNull();
    });
  });

  describe('corpus topic coverage', () => {
    it('covers all 12 corpus topics without overlap across specialists', () => {
      const assignedTopics = Object.values(SPECIALIST_KNOWLEDGE_SCOPE)
        .filter((s): s is NonNullable<typeof s> => s !== null)
        .flatMap((s) => s.topics.map((t) => `${s.domain}/${t}`));

      expect(new Set(assignedTopics).size).toBe(12);
      expect(assignedTopics).toHaveLength(12);
    });
  });

  describe('runtime completeness guard', () => {
    it('SPECIALIST_KNOWLEDGE_SCOPE covers exactly 6 specialist entries', () => {
      // This test guards against someone changing the type to Partial<Record<...>>
      // later and silently losing the compile-time guarantee for all 6 specialists.
      const allSpecialists: SpecialistId[] = [
        'order_tracking',
        'returns',
        'payment',
        'refund',
        'account_access',
        'profile',
        'general_assistant',
      ];

      // Verify all 7 exist with own-property entries in the record
      for (const name of allSpecialists) {
        expect(Object.prototype.hasOwnProperty.call(SPECIALIST_KNOWLEDGE_SCOPE, name)).toBe(true);
      }
      expect(Object.keys(SPECIALIST_KNOWLEDGE_SCOPE)).toHaveLength(7);
    });

    it('SpecialistName type alias is strictly interchangeable with SpecialistId', () => {
      const aliasCheck: SpecialistName = 'order_tracking';
      const canonicalCheck: SpecialistId = aliasCheck;
      expect(canonicalCheck).toBe('order_tracking');
    });
  });
});
