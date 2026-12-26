import type { ClaudePlan, ContextBreakdown, ContextWindowInfo } from '../types';

export const BASELINE_CONTEXT_LIMIT = 200_000;
export const EXTENDED_500K_LIMIT = 500_000;
export const EXTENDED_1M_LIMIT = 1_000_000;
export const CLAUDE_5_MAX_OUTPUT_TOKENS = 128_000;

export interface ParsedModelInfo {
  family: 'opus' | 'sonnet' | 'haiku' | 'fable';
  major: number;
  minor: number;
  label: string;
}

export interface ConversationContentBlock {
  type?: string;
  text?: string;
  thinking?: string;
  name?: string;
  input?: unknown;
  content?: unknown;
}

export interface ConversationAttachment {
  extracted_content?: string;
  file_name?: string;
  file_type?: string;
}

export interface ConversationFile {
  file_name?: string;
  file_kind?: string;
  extracted_content?: string;
}

export interface ConversationMessageInput {
  text?: string;
  content?: ConversationContentBlock[];
  attachments?: ConversationAttachment[];
  files?: ConversationFile[];
  sender?: string;
  created_at?: string;
}

export interface ContextCharCounts {
  messages: number;
  thinking: number;
  tools: number;
  attachments: number;
}

export interface ExtractedConversationContext {
  text: string;
  turnsCount: number;
  charCounts: ContextCharCounts;
  hasUntrackedMedia: boolean;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/**
 * Parses a Claude API model identifier (e.g. `claude-opus-5-6`) or UI label
 * (e.g. `Opus 5.6`, `Claude 3.5 Sonnet`) into family and numeric version parts.
 */
export function parseModelVersion(rawModel?: string | null): ParsedModelInfo | null {
  if (!rawModel) return null;
  const normalized = rawModel.toLowerCase().trim();
  if (!normalized) return null;

  // Format: "claude-opus-5-6", "opus 5.6", "fable-5-1", "sonnet 4.6"
  const familyFirst = normalized.match(/\b(opus|sonnet|haiku|fable)[\s_-]+(\d{1,2})(?:[._-](\d{1,2}))?(?!\d)/);
  if (familyFirst) {
    const family = familyFirst[1] as ParsedModelInfo['family'];
    const major = parseInt(familyFirst[2], 10);
    const minor = familyFirst[3] !== undefined ? parseInt(familyFirst[3], 10) : 0;
    const version = familyFirst[3] !== undefined ? `${major}.${minor}` : `${major}`;
    return { family, major, minor, label: `${capitalize(family)} ${version}` };
  }

  // Format: "claude 3.5 sonnet", "claude-3-7-sonnet-20250219"
  const versionFirst = normalized.match(/\b(\d{1,2})(?:[._-](\d{1,2}))?[\s_-]+(opus|sonnet|haiku|fable)\b/);
  if (versionFirst) {
    const family = versionFirst[3] as ParsedModelInfo['family'];
    const major = parseInt(versionFirst[1], 10);
    const minor = versionFirst[2] !== undefined ? parseInt(versionFirst[2], 10) : 0;
    const version = versionFirst[2] !== undefined ? `${major}.${minor}` : `${major}`;
    return { family, major, minor, label: `${capitalize(family)} ${version}` };
  }

  return null;
}

/**
 * Resolves the active chat context window limit based on manual override,
 * subscription plan, and model version per Anthropic's published docs.
 */
export function resolveContextWindow(params: {
  rawModel?: string | null;
  plan?: ClaudePlan;
  overrideLimit?: number;
}): Omit<ContextWindowInfo, 'percentage' | 'remaining' | 'breakdown'> {
  const { rawModel, plan = 'Free', overrideLimit } = params;
  const parsed = parseModelVersion(rawModel);
  const maxOutputTokens = parsed && parsed.major >= 5 ? CLAUDE_5_MAX_OUTPUT_TOKENS : undefined;
  const isCoworkCappedCandidate = !!(
    parsed &&
    parsed.family === 'sonnet' &&
    parsed.major === 5 &&
    (parsed.minor === 5 || parsed.minor === 6)
  );

  if (overrideLimit && Number.isFinite(overrideLimit) && overrideLimit > 0) {
    return {
      limit: Math.round(overrideLimit),
      source: 'manual',
      modelLabel: parsed?.label || 'Custom',
      maxOutputTokens,
      isCoworkCappedCandidate: false,
    };
  }

  if (plan === 'Free' || !parsed) {
    return {
      limit: BASELINE_CONTEXT_LIMIT,
      source: 'default',
      modelLabel: parsed?.label || 'Claude',
      maxOutputTokens,
      isCoworkCappedCandidate: false,
    };
  }

  if (parsed.major >= 5) {
    if (parsed.family === 'fable') {
      return {
        limit: parsed.minor >= 1 ? EXTENDED_1M_LIMIT : EXTENDED_500K_LIMIT,
        source: 'model',
        modelLabel: parsed.label,
        maxOutputTokens,
        isCoworkCappedCandidate: false,
      };
    }

    if (parsed.family === 'opus' || parsed.family === 'sonnet') {
      return {
        limit: EXTENDED_1M_LIMIT,
        source: 'model',
        modelLabel: parsed.label,
        maxOutputTokens,
        isCoworkCappedCandidate,
      };
    }

    if (parsed.family === 'haiku') {
      const has1M = parsed.major > 5 || parsed.minor >= 5;
      return {
        limit: has1M ? EXTENDED_1M_LIMIT : BASELINE_CONTEXT_LIMIT,
        source: 'model',
        modelLabel: parsed.label,
        maxOutputTokens,
        isCoworkCappedCandidate: false,
      };
    }
  }

  if (parsed.major === 4) {
    if (parsed.family === 'opus' && parsed.minor >= 6 && parsed.minor <= 8) {
      return {
        limit: EXTENDED_500K_LIMIT,
        source: 'model',
        modelLabel: parsed.label,
        maxOutputTokens: undefined,
        isCoworkCappedCandidate: false,
      };
    }

    if (parsed.family === 'sonnet' && parsed.minor === 6 && (plan === 'Team' || plan === 'Enterprise')) {
      return {
        limit: EXTENDED_500K_LIMIT,
        source: 'model',
        modelLabel: parsed.label,
        maxOutputTokens: undefined,
        isCoworkCappedCandidate: false,
      };
    }
  }

  return {
    limit: BASELINE_CONTEXT_LIMIT,
    source: 'model',
    modelLabel: parsed.label,
    maxOutputTokens,
    isCoworkCappedCandidate: false,
  };
}

function extractToolResultContent(content: unknown): { text: string; hasMedia: boolean } {
  if (typeof content === 'string') {
    return { text: content, hasMedia: false };
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    let hasMedia = false;
    for (const item of content) {
      if (item && typeof item === 'object') {
        const record = item as { type?: string; text?: string };
        if (record.type === 'text' && typeof record.text === 'string') {
          parts.push(record.text);
        } else if (record.type === 'image' || record.type === 'document') {
          hasMedia = true;
        } else {
          try {
            parts.push(JSON.stringify(item));
          } catch {
            // Ignore unserializable tool payload
          }
        }
      }
    }
    return { text: parts.join('\n'), hasMedia };
  }
  if (content !== undefined && content !== null) {
    try {
      return { text: JSON.stringify(content), hasMedia: false };
    } catch {
      return { text: '', hasMedia: false };
    }
  }
  return { text: '', hasMedia: false };
}

/**
 * Extracts text across messages, thinking blocks, tool calls/results, and
 * attachment extracted text from `claude.ai` conversation API messages.
 */
export function extractConversationContext(chatMessages: ConversationMessageInput[]): ExtractedConversationContext {
  const messageParts: string[] = [];
  const thinkingParts: string[] = [];
  const toolParts: string[] = [];
  const attachmentParts: string[] = [];
  let hasUntrackedMedia = false;
  let turnsCount = 0;

  for (const msg of chatMessages) {
    if (msg.sender === 'human') {
      turnsCount += 1;
    }

    let extractedMessageText = false;
    if (Array.isArray(msg.content) && msg.content.length > 0) {
      for (const block of msg.content) {
        if (!block || typeof block !== 'object') continue;
        if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
          messageParts.push(block.text);
          extractedMessageText = true;
        } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.length > 0) {
          thinkingParts.push(block.thinking);
        } else if (block.type === 'tool_use') {
          const name = typeof block.name === 'string' ? block.name : 'tool';
          let inputStr = '';
          if (block.input !== undefined) {
            try {
              inputStr = JSON.stringify(block.input);
            } catch {
              inputStr = '';
            }
          }
          toolParts.push(inputStr ? `${name}: ${inputStr}` : name);
        } else if (block.type === 'tool_result') {
          const result = extractToolResultContent(block.content);
          if (result.text.length > 0) {
            toolParts.push(result.text);
          }
          if (result.hasMedia) {
            hasUntrackedMedia = true;
          }
        } else if (block.type === 'image' || block.type === 'document') {
          hasUntrackedMedia = true;
        }
      }
    }

    if (!extractedMessageText && typeof msg.text === 'string' && msg.text.length > 0) {
      messageParts.push(msg.text);
    }

    if (Array.isArray(msg.attachments)) {
      for (const att of msg.attachments) {
        if (typeof att?.extracted_content === 'string' && att.extracted_content.length > 0) {
          attachmentParts.push(att.extracted_content);
        } else if (att) {
          hasUntrackedMedia = true;
        }
      }
    }

    if (Array.isArray(msg.files)) {
      for (const file of msg.files) {
        if (typeof file?.extracted_content === 'string' && file.extracted_content.length > 0) {
          attachmentParts.push(file.extracted_content);
        } else if (file) {
          hasUntrackedMedia = true;
        }
      }
    }
  }

  const messagesText = messageParts.join('\n');
  const thinkingText = thinkingParts.join('\n');
  const toolsText = toolParts.join('\n');
  const attachmentsText = attachmentParts.join('\n');

  const combinedText = [messagesText, thinkingText, toolsText, attachmentsText]
    .filter((section) => section.length > 0)
    .join('\n');

  return {
    text: combinedText,
    turnsCount,
    charCounts: {
      messages: messagesText.length,
      thinking: thinkingText.length,
      tools: toolsText.length,
      attachments: attachmentsText.length,
    },
    hasUntrackedMedia,
  };
}

/**
 * Splits a total token count proportionally across context categories using
 * character lengths, keeping the sum equal to `totalTokens`.
 */
export function distributeTokenBreakdown(
  totalTokens: number,
  charCounts: ContextCharCounts,
  hasUntrackedMedia: boolean,
): ContextBreakdown {
  const totalChars =
    charCounts.messages + charCounts.thinking + charCounts.tools + charCounts.attachments;

  if (totalTokens <= 0 || totalChars <= 0) {
    return {
      messages: Math.max(0, totalTokens),
      thinking: 0,
      tools: 0,
      attachments: 0,
      hasUntrackedMedia,
    };
  }

  const messages = Math.round((totalTokens * charCounts.messages) / totalChars);
  const thinking = Math.round((totalTokens * charCounts.thinking) / totalChars);
  const tools = Math.round((totalTokens * charCounts.tools) / totalChars);
  const attachments = Math.round((totalTokens * charCounts.attachments) / totalChars);

  const result: ContextBreakdown = {
    messages,
    thinking,
    tools,
    attachments,
    hasUntrackedMedia,
  };

  const diff = totalTokens - (messages + thinking + tools + attachments);
  if (diff !== 0) {
    const keys: Array<keyof ContextCharCounts> = ['messages', 'thinking', 'tools', 'attachments'];
    const largestKey = keys.reduce((best, key) => (charCounts[key] > charCounts[best] ? key : best), 'messages');
    result[largestKey] = Math.max(0, result[largestKey] + diff);
  }

  return result;
}

/** Formats token counts concisely for UI readouts (e.g. `850`, `42.1k`, `1.2M`). */
export function formatTokenCount(tokens: number): string {
  const safe = Math.max(0, Math.round(tokens));
  if (safe >= 1_000_000) {
    const millions = safe / 1_000_000;
    return `${millions.toFixed(safe % 1_000_000 === 0 ? 0 : 2).replace(/\.?0+$/, '')}M`;
  }
  if (safe >= 1_000) {
    const thousands = safe / 1_000;
    const digits = safe >= 100_000 ? 0 : 1;
    return `${thousands.toFixed(digits).replace(/\.0$/, '')}k`;
  }
  return safe.toString();
}

/** Formats context window limits cleanly (e.g. `200K`, `500K`, `1M`). */
export function formatTokenLimit(limit: number): string {
  const safe = Math.max(0, Math.round(limit));
  if (safe >= 1_000_000 && safe % 1_000_000 === 0) {
    return `${safe / 1_000_000}M`;
  }
  if (safe >= 1_000 && safe % 1_000 === 0) {
    return `${safe / 1_000}K`;
  }
  return formatTokenCount(safe);
}

/** Builds a consistent multi-line hover tooltip describing context usage and caveats. */
export function buildContextTooltip(
  totalTokens: number,
  info: ContextWindowInfo,
  options: { isExact: boolean; isTruncated: boolean },
): string {
  const sourceLabel =
    info.source === 'manual'
      ? 'Manual override'
      : info.source === 'model'
        ? 'Auto from model'
        : 'Default baseline';

  const lines: string[] = [
    `Context: ${totalTokens.toLocaleString()} / ${info.limit.toLocaleString()} tokens (${info.percentage}%)`,
    `Remaining: ${info.remaining.toLocaleString()} tokens${options.isExact ? ' (API count)' : ' (local BPE est.)'}`,
    `Model: ${info.modelLabel} · ${sourceLabel}`,
  ];

  const breakdownRows: string[] = [];
  if (info.breakdown.messages > 0) {
    breakdownRows.push(`• Messages: ${info.breakdown.messages.toLocaleString()}`);
  }
  if (info.breakdown.thinking > 0) {
    breakdownRows.push(`• Thinking: ${info.breakdown.thinking.toLocaleString()}`);
  }
  if (info.breakdown.tools > 0) {
    breakdownRows.push(`• Tools: ${info.breakdown.tools.toLocaleString()}`);
  }
  if (info.breakdown.attachments > 0) {
    breakdownRows.push(`• Attachments: ${info.breakdown.attachments.toLocaleString()}`);
  }

  if (breakdownRows.length > 0) {
    lines.push('', 'Breakdown:', ...breakdownRows);
  }

  if (info.maxOutputTokens) {
    lines.push('', `Max output reserve: up to ${formatTokenLimit(info.maxOutputTokens)} tokens`);
  }

  if (info.isCoworkCappedCandidate && info.source === 'model') {
    lines.push('', 'Note: Sonnet 5.5/5.6 may cap at 500K when Chat + Cowork are combined (override in Settings).');
  }

  if (info.percentage > 90) {
    lines.push('', '⚠ Near context limit — recall may degrade (context rot) or older history may be compacted.');
  } else if (info.percentage > 75) {
    lines.push('', '⚠ High context usage — accuracy can degrade as chats grow (context rot).');
  }

  if (options.isTruncated) {
    lines.push('', '⚠ Chat exceeded the estimation cap; actual usage is higher.');
  }

  const mediaNote = info.breakdown.hasUntrackedMedia ? ', and unparsed images/files/PDFs' : '';
  lines.push('', `⚠ Estimate excludes: system prompt, prompt cache, tool definitions${mediaNote}.`);

  return lines.join('\n');
}
