// src/knowledge/specialist-scope.ts
//
// Locked mapping from the RAG Permission Matrix (decisions-and-principles.md),
// expanded per OD-39 to cover all 12 corpus topics across the 5 RAG-enabled
// specialists while keeping profile and general_assistant at null.

import type { KnowledgeDomain } from '../persistence/repositories/knowledge.repository.js';
import type { SpecialistId } from '../tools/permissions.js';

// Canonical identifier is SpecialistId; SpecialistName retained as a compatibility alias.
export type SpecialistName = SpecialistId;

export type KnowledgeScope = { domain: KnowledgeDomain; topics: readonly string[] } | null;

// Record (not Partial<Record>) — omitting any specialist is a compile error.
const SPECIALIST_KNOWLEDGE_SCOPE: Record<SpecialistId, KnowledgeScope> = {
  order_tracking:    { domain: 'orders',   topics: ['shipping', 'cancellations'] },
  returns:           { domain: 'orders',   topics: ['returns', 'exchanges'] },
  payment:           { domain: 'payments', topics: ['payments', 'methods'] },
  refund:            { domain: 'payments', topics: ['refunds', 'disputes'] },
  account_access:    { domain: 'account',  topics: ['account_security', 'privacy', 'data_deletion', 'notifications'] },
  profile:           null,
  general_assistant: null,
};

export { SPECIALIST_KNOWLEDGE_SCOPE };

export function getKnowledgeScope(specialist: SpecialistId): KnowledgeScope {
  return SPECIALIST_KNOWLEDGE_SCOPE[specialist];
}
