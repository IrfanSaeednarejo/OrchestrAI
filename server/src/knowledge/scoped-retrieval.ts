// src/knowledge/scoped-retrieval.ts
import { retrieveKnowledge, KnowledgeHit } from './retrieval.js';
import { gradeAbstention } from './abstention.js';
import { MIN_SIMILARITY } from '../tools/queries/knowledge.tools.js';
import { getKnowledgeScope } from './specialist-scope.js';
import { config } from '../shared/config.js';
import { ToolResult } from '../tools/types.js';
import type { SpecialistId } from '../tools/permissions.js';

export type ScopedSearchInput = { query: string; topK?: number };

export type ScopedSearchResult = ToolResult<KnowledgeHit[]> & {
  abstained?: boolean;
  abstentionReason?: string;
};

export async function searchKnowledgeForSpecialist(
  specialist: SpecialistId,
  input: ScopedSearchInput
): Promise<ScopedSearchResult> {
  const scope = getKnowledgeScope(specialist);

  // Short-circuit before calling retrieveKnowledge or embedQuery
  if (scope === null) {
    return {
      success: false,
      error: {
        code: 'NO_KNOWLEDGE_ACCESS',
        message: `Specialist '${specialist}' has no RAG permission per the locked RAG Permission Matrix.`,
      },
    };
  }

  const result = await retrieveKnowledge({
    query: input.query,
    domains: [scope.domain],
    topics: [...scope.topics],
    topK: input.topK ?? 3,
    minSimilarity: MIN_SIMILARITY,
    hybridEnabled: config.retrieval.hybridEnabled,
  });

  // --- Abstention gate ---

  // Bypass: gate is disabled
  if (!config.abstention.enabled) {
    return result;
  }

  // Bypass: retrieval failed — do not gate on errors, let caller handle
  if (!result.success) {
    return result;
  }

  // Pre-filter case: no chunks retrieved (all filtered by minSimilarity or no results)
  if (result.data.length === 0) {
    return {
      success: true,
      data: [],
      abstained: true,
      abstentionReason: 'NO_RETRIEVAL_HITS',
    };
  }

  // Pre-filter case: top chunk is below the abstention threshold (e.g. 0.60)
  // Note: minSimilarity=0.60 is already applied by retrieveKnowledge, so this
  // guards any future case where abstention.threshold differs from MIN_SIMILARITY.
  const topSimilarity = result.data[0]?.similarity ?? 0;
  if (topSimilarity < config.abstention.threshold) {
    return {
      success: true,
      data: [],
      abstained: true,
      abstentionReason: 'BELOW_PRE_FILTER_THRESHOLD',
    };
  }

  // LLM gate: grade whether passages are sufficient to answer the query
  const gradeResult = await gradeAbstention(input.query, result.data);

  if (gradeResult.passed) {
    return {
      success: true,
      data: result.data,
      abstained: false,
      abstentionReason: gradeResult.reason,
    };
  }

  return {
    success: true,
    data: [],
    abstained: true,
    abstentionReason: gradeResult.reason,
  };
}
