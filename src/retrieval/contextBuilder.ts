import { env } from '../config/env';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { searchSimilarExamples } from '../style-memory/conversationExampleService';
import { searchRelevantStyle } from '../style-memory/styleMemoryService';
import { embedText } from '../style-memory/embeddings';
import { hygieneStyleContext } from './contextHygiene';

export interface StyleContext {
  examples: Array<{ userMessage: string; ownerReply: string }>;
  styleChunks: Array<{ title: string | null; content: string }>;
  playbookExcerpt: string;
}

export const EMPTY_STYLE_CONTEXT: StyleContext = { examples: [], styleChunks: [], playbookExcerpt: '' };

export function isStyleContextEmpty(context: StyleContext): boolean {
  return (
    context.examples.length === 0 && context.styleChunks.length === 0 && context.playbookExcerpt.length === 0
  );
}

async function loadPlaybookExcerpt(maxChars = 1200): Promise<string> {
  const chunks = (await prisma.styleChunk.findMany({
    where: { type: 'playbook' },
    orderBy: { score: 'desc' },
    take: 2,
  })) as Array<{ content: string }>;
  return chunks
    .map((chunk: { content: string }) => chunk.content)
    .join('\n\n')
    .slice(0, maxChars);
}

/**
 * Assemble the RAG context for a single reply: similar past pairs, style chunks
 * and a playbook excerpt. Returns an empty context when style memory is disabled
 * or any lookup fails, so the live agent never breaks because of it.
 */
export async function buildStyleContext(input: {
  query: string;
  intent: string | null;
  tags?: string[];
}): Promise<StyleContext> {
  if (!env.STYLE_MEMORY_ENABLED) {
    logger.debug({ styleMemory: { enabled: false } }, 'style_memory_disabled');
    return EMPTY_STYLE_CONTEXT;
  }

  const query = input.query?.trim() ?? '';
  if (!query) return EMPTY_STYLE_CONTEXT;

  try {
    // Embed the query ONCE and share the vector across both retrieval passes —
    // otherwise each reply embeds the same text twice (one API call per pass).
    const queryEmbedding = await embedText(query);

    const [rawExamples, rawStyleChunks, playbookExcerpt] = await Promise.all([
      searchSimilarExamples(query, input.intent, env.STYLE_MEMORY_TOP_K, queryEmbedding),
      searchRelevantStyle(query, input.tags ?? [], env.STYLE_MEMORY_TOP_K, queryEmbedding),
      loadPlaybookExcerpt(),
    ]);

    const topScore = rawExamples.length ? Number((rawExamples[0].score ?? 0).toFixed(3)) : 0;

    // Redact (defense in depth) + dedup before anything reaches the prompt.
    const { examples, styleChunks } = hygieneStyleContext(
      rawExamples.map((example) => ({ userMessage: example.userMessage, ownerReply: example.ownerReply })),
      rawStyleChunks.map((chunk) => ({ title: chunk.title, content: chunk.content })),
      env.STYLE_MEMORY_REDACT_RETRIEVED,
    );

    // Secret-free observability: only counts / scores / booleans — never message
    // text, intents, names, tokens, phones, emails, payment links or prompts.
    logger.info(
      {
        styleMemory: {
          enabled: true,
          examplesFound: rawExamples.length,
          examplesInjected: examples.length,
          topScore,
          styleChunksFound: rawStyleChunks.length,
          styleChunksInjected: styleChunks.length,
          playbookChars: playbookExcerpt.length,
        },
      },
      'style_memory_context',
    );

    return { examples, styleChunks, playbookExcerpt };
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : error }, 'buildStyleContext failed');
    return EMPTY_STYLE_CONTEXT;
  }
}
