import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { TOOL_NAMES, type ToolName } from './permissions.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_SRC_DIR = path.resolve(__dirname, '..');
const TOOLS_DIR = path.resolve(SERVER_SRC_DIR, 'tools');
const SPECIALISTS_DIR = path.resolve(SERVER_SRC_DIR, 'agents', 'specialists');

/**
 * Documented exceptions in TOOL_NAMES that are intentionally NOT invoked via gatedExecuteTool:
 * - search_knowledge (43a): Specialists call retrieveKnowledge / searchKnowledgeForSpecialist directly (RAG + Phase 40 abstention gate).
 * - update_profile (43b): Phase 26 redesigned profile updates via REST endpoints (/api/profile/update/*).
 * - get_return_status (43c): Superseded at runtime by get_return_by_order (returns.ts).
 */
const DOCUMENTED_NON_GATED_TOOLS = new Set<ToolName>([
  'search_knowledge',
  'update_profile',
  'get_return_status',
]);

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectTsFiles(fullPath));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(fullPath);
    }
  }
  return out;
}

describe('TOOL_NAMES vs gatedExecuteTool declaration-reality boundary (43d)', () => {
  it('ensures every active tool in TOOL_NAMES has at least one gatedExecuteTool call site in specialist code', () => {
    const toolFiles = collectTsFiles(TOOLS_DIR);
    const metadataSymbolToTool = new Map<string, ToolName>();

    for (const file of toolFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const metadataRegex =
        /export\s+const\s+(\w+Metadata)\s*:\s*ToolMetadata\s*=\s*\{[\s\S]*?name:\s*'([^']+)'/g;
      for (const match of content.matchAll(metadataRegex)) {
        const symbol = match[1];
        const toolName = match[2] as ToolName;
        if (symbol && toolName) {
          metadataSymbolToTool.set(symbol, toolName);
        }
      }
    }

    const specialistFiles = collectTsFiles(SPECIALISTS_DIR);
    const calledTools = new Set<ToolName>();

    for (const file of specialistFiles) {
      const content = fs.readFileSync(file, 'utf8');
      const gatedCallRegex = /gatedExecuteTool\s*\(\s*[^,]+,\s*(\w+Metadata)\s*,/g;
      for (const match of content.matchAll(gatedCallRegex)) {
        const symbol = match[1];
        if (symbol) {
          const toolName = metadataSymbolToTool.get(symbol);
          if (toolName) {
            calledTools.add(toolName);
          }
        }
      }
    }

    const uncalledActiveTools = TOOL_NAMES.filter(
      (name) => !DOCUMENTED_NON_GATED_TOOLS.has(name) && !calledTools.has(name)
    );
    expect(uncalledActiveTools).toEqual([]);

    const unexpectedGatedCalls = [...DOCUMENTED_NON_GATED_TOOLS].filter((name) =>
      calledTools.has(name)
    );
    expect(unexpectedGatedCalls).toEqual([]);
  });
});
