import { prisma } from '../db/prisma';
import { parseTelegramExport } from './telegramParser';
import { buildExamplePairs, type ExamplePair } from './pairing';
import { hashValue, redactText, type RedactionFinding, type RedactLevel } from './redaction';
import type { ParsedMessage } from './types';

/** Content signature of an example pair, normalized so trivial whitespace/case variants collapse. */
export function exampleContentKey(userMessage: string, ownerReply: string): string {
  const norm = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();
  return hashValue(`${norm(userMessage)}\n${norm(ownerReply)}`);
}

/**
 * Drop duplicate example pairs by normalized content, keeping the first
 * occurrence. Boilerplate replies ("Здравствуйте, чем помочь?") otherwise repeat
 * across many chats and dominate retrieval. Pure — DB-independent and testable.
 */
export function dedupeExamplePairs(pairs: ExamplePair[]): ExamplePair[] {
  const seen = new Set<string>();
  const unique: ExamplePair[] = [];
  for (const pair of pairs) {
    const key = exampleContentKey(pair.userMessage, pair.ownerReply);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(pair);
  }
  return unique;
}

export interface ImportOptions {
  inputPath: string;
  ownerAliases: string[];
  redactLevel: RedactLevel;
  limit?: number;
  since?: Date;
  chatFilter?: string;
  excludeChat?: string;
}

export interface AnalyzedMessage {
  parsed: ParsedMessage;
  textRedacted: string;
  findings: RedactionFinding[];
}

export interface AnalyzedChat {
  externalId: string | null;
  title: string | null;
  type: string | null;
  source: string;
  messages: AnalyzedMessage[];
  pairs: ExamplePair[];
}

export interface ImportStats {
  chats: number;
  messages: number;
  ownerMessages: number;
  contactMessages: number;
  pairs: number;
  keepPairs: number;
  needsReviewPairs: number;
  droppedMessages: number;
  redactionFindings: number;
  findingsByType: Record<string, number>;
  tagCounts: Record<string, number>;
  sampleGoodPairs: ExamplePair[];
}

export interface ImportAnalysis {
  source: string;
  inputPath: string;
  redactLevel: RedactLevel;
  chats: AnalyzedChat[];
  stats: ImportStats;
}

function matchesChat(title: string | null, filter: string): boolean {
  return Boolean(title && title.toLowerCase().includes(filter.toLowerCase()));
}

/**
 * Pure analysis pass: parse the export, redact every message, build training
 * pairs, and compute report stats. Touches neither the database nor the network,
 * so it powers both `--dry-run` and `--commit`.
 */
export function analyzeImport(options: ImportOptions): ImportAnalysis {
  const parsed = parseTelegramExport(options.inputPath, options.ownerAliases);

  let chats = parsed.chats;
  if (options.chatFilter) chats = chats.filter((chat) => matchesChat(chat.title, options.chatFilter!));
  if (options.excludeChat) chats = chats.filter((chat) => !matchesChat(chat.title, options.excludeChat!));

  const stats: ImportStats = {
    chats: 0,
    messages: 0,
    ownerMessages: 0,
    contactMessages: 0,
    pairs: 0,
    keepPairs: 0,
    needsReviewPairs: 0,
    droppedMessages: 0,
    redactionFindings: 0,
    findingsByType: {},
    tagCounts: {},
    sampleGoodPairs: [],
  };

  const analyzedChats: AnalyzedChat[] = [];
  let processedMessages = 0;

  for (const chat of chats) {
    let chatMessages = chat.messages;

    if (options.since) {
      const since = options.since;
      const filtered = chatMessages.filter((message) => !message.date || message.date >= since);
      stats.droppedMessages += chatMessages.length - filtered.length;
      chatMessages = filtered;
    }

    if (options.limit !== undefined) {
      const remaining = Math.max(0, options.limit - processedMessages);
      if (chatMessages.length > remaining) {
        stats.droppedMessages += chatMessages.length - remaining;
        chatMessages = chatMessages.slice(0, remaining);
      }
    }
    processedMessages += chatMessages.length;

    const analyzedMessages: AnalyzedMessage[] = chatMessages.map((parsedMessage) => {
      const redacted = redactText(parsedMessage.text, options.redactLevel);
      for (const finding of redacted.findings) {
        stats.findingsByType[finding.type] = (stats.findingsByType[finding.type] ?? 0) + 1;
      }
      stats.redactionFindings += redacted.findings.length;
      if (parsedMessage.direction === 'owner') stats.ownerMessages += 1;
      if (parsedMessage.direction === 'contact') stats.contactMessages += 1;
      return { parsed: parsedMessage, textRedacted: redacted.text, findings: redacted.findings };
    });

    const pairs = buildExamplePairs(chatMessages, {
      sourceChatId: chat.externalId,
      redactLevel: options.redactLevel,
    });

    // Findings are counted from the per-message pass only; pair findings derive
    // from the same source text and would otherwise be double-counted. (Commit
    // still de-dupes both sets by hash before persisting.)
    for (const pair of pairs) {
      for (const tag of pair.tags) stats.tagCounts[tag] = (stats.tagCounts[tag] ?? 0) + 1;
    }

    stats.chats += 1;
    stats.messages += analyzedMessages.length;
    stats.pairs += pairs.length;
    stats.keepPairs += pairs.filter((pair) => pair.action === 'keep').length;
    stats.needsReviewPairs += pairs.filter((pair) => pair.action === 'needs_review').length;

    analyzedChats.push({
      externalId: chat.externalId,
      title: chat.title,
      type: chat.type,
      source: chat.source,
      messages: analyzedMessages,
      pairs,
    });
  }

  stats.sampleGoodPairs = analyzedChats
    .flatMap((chat) => chat.pairs)
    .filter((pair) => pair.action === 'keep')
    .sort((a, b) => b.qualityScore - a.qualityScore)
    .slice(0, 5);

  return {
    source: parsed.source,
    inputPath: options.inputPath,
    redactLevel: options.redactLevel,
    chats: analyzedChats,
    stats,
  };
}

export interface CommitResult {
  importedChats: number;
  importedMessages: number;
  conversationExamples: number;
  redactionFindings: number;
}

/** Persist an analysis to the database. Embeddings are added later via reindex. */
export async function commitImport(analysis: ImportAnalysis): Promise<CommitResult> {
  const result: CommitResult = {
    importedChats: 0,
    importedMessages: 0,
    conversationExamples: 0,
    redactionFindings: 0,
  };

  const dedupedFindings = new Map<string, RedactionFinding>();
  // Dedup example pairs across the whole import (not just within one chat), so
  // the same boilerplate exchange appearing in many chats is stored once.
  const seenExampleKeys = new Set<string>();

  for (const chat of analysis.chats) {
    const createdChat = await prisma.importedChat.create({
      data: {
        source: chat.source,
        externalId: chat.externalId,
        title: chat.title,
        type: chat.type,
        messageCount: chat.messages.length,
      },
    });
    result.importedChats += 1;

    if (chat.messages.length > 0) {
      await prisma.importedMessage.createMany({
        data: chat.messages.map((message) => ({
          chatId: createdChat.id,
          externalId: message.parsed.externalId,
          direction: message.parsed.direction,
          senderName: message.parsed.senderName,
          text: message.parsed.text,
          textRedacted: message.textRedacted,
          date: message.parsed.date,
        })),
      });
      result.importedMessages += chat.messages.length;
    }

    const uniquePairs = chat.pairs.filter((pair) => {
      const key = exampleContentKey(pair.userMessage, pair.ownerReply);
      if (seenExampleKeys.has(key)) return false;
      seenExampleKeys.add(key);
      return true;
    });

    if (uniquePairs.length > 0) {
      await prisma.conversationExample.createMany({
        data: uniquePairs.map((pair) => ({
          sourceChatId: pair.sourceChatId,
          userMessage: pair.userMessage,
          ownerReply: pair.ownerReply,
          userIntent: pair.userIntent,
          dealStage: pair.dealStage,
          qualityScore: pair.qualityScore,
          safetyScore: pair.safetyScore,
          tags: pair.tags as string[],
          action: pair.action,
          embedding: [],
        })),
      });
      result.conversationExamples += uniquePairs.length;
    }

    for (const message of chat.messages) {
      for (const finding of message.findings) {
        dedupedFindings.set(`${finding.type}:${finding.valueHash}`, finding);
      }
    }
    for (const pair of chat.pairs) {
      for (const finding of pair.findings) {
        dedupedFindings.set(`${finding.type}:${finding.valueHash}`, finding);
      }
    }
  }

  const findings = [...dedupedFindings.values()];
  if (findings.length > 0) {
    await prisma.redactionFinding.createMany({
      data: findings.map((finding) => ({
        sourceType: 'import',
        sourceId: analysis.inputPath,
        findingType: finding.type,
        valueHash: finding.valueHash,
        action: 'redacted',
      })),
    });
    result.redactionFindings = findings.length;
  }

  return result;
}
