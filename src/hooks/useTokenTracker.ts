import { useState, useEffect, useRef } from 'react';
import { StorageManager } from '../storage';
import {
  detectModel,
  detectModelLabel,
  ESTIMATED_OUTPUT_RATIO,
  TRUNCATE_CHAR_LIMIT,
  API_TEXT_LIMIT,
  API_DEBOUNCE_MS,
  PATHNAME_POLL_MS,
} from '../utils/constants';
import {
  BASELINE_CONTEXT_LIMIT,
  extractConversationContext,
  resolveContextWindow,
  distributeTokenBreakdown,
} from '../utils/contextWindow';
import type { ContextCharCounts, ConversationMessageInput } from '../utils/contextWindow';
import { isContextValid, dedupeByAncestor } from '../utils/chromeHelpers';
import { collectChatMessages, isExtensionElement } from '../utils/domFinders';
import { ALL_MESSAGE_SELECTORS, USER_MESSAGE_SELECTOR_STRING } from '../utils/domConstants';
import type { ClaudePlan, ContextWindowInfo, DailyStats } from '../types';

/** Minimum throttle interval between token recalculations (ms). */
const THROTTLE_INTERVAL_MS = 1000;

/** Shared cache TTL so multiple hook instances & DOM mutations don't hammer the API. */
const CONVERSATION_CACHE_TTL_MS = 10_000;

interface ConversationApiResponse {
  model?: string;
  chat_messages?: ConversationMessageInput[];
}

interface CachedConversationEntry {
  conversation: ConversationApiResponse;
  fetchedAt: number;
}

const conversationCache = new Map<string, CachedConversationEntry>();
const inFlightConversations = new Map<string, Promise<ConversationApiResponse>>();

const EMPTY_CHAR_COUNTS: ContextCharCounts = {
  messages: 0,
  thinking: 0,
  tools: 0,
  attachments: 0,
};

const DEFAULT_RESOLVED_WINDOW: Omit<ContextWindowInfo, 'percentage' | 'remaining' | 'breakdown'> = {
  limit: BASELINE_CONTEXT_LIMIT,
  source: 'default',
  modelLabel: 'Claude',
  maxOutputTokens: undefined,
  isCoworkCappedCandidate: false,
};

/** Fetches a conversation with module-level caching and in-flight request deduplication. */
function fetchConversationCached(conversationId: string): Promise<ConversationApiResponse> {
  const cached = conversationCache.get(conversationId);
  if (cached && Date.now() - cached.fetchedAt < CONVERSATION_CACHE_TTL_MS) {
    return Promise.resolve(cached.conversation);
  }

  const existingPromise = inFlightConversations.get(conversationId);
  if (existingPromise) {
    return existingPromise;
  }

  const promise = new Promise<ConversationApiResponse>((resolve, reject) => {
    chrome.runtime.sendMessage({ action: 'fetch_conversation', conversationId }, (response) => {
      inFlightConversations.delete(conversationId);

      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }

      if (response && response.success && response.conversation) {
        const conversation = response.conversation as ConversationApiResponse;
        conversationCache.set(conversationId, { conversation, fetchedAt: Date.now() });
        resolve(conversation);
      } else {
        reject(new Error(response?.error || 'Failed to fetch conversation from API'));
      }
    });
  });

  inFlightConversations.set(conversationId, promise);
  return promise;
}

const getConversationId = (): string | null => {
  const match = window.location.pathname.match(/\/chat\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/i);
  return match ? match[1] : null;
};

function getActiveInputText(): string {
  const candidates = Array.from(document.querySelectorAll('div[contenteditable="true"]'));
  const inputElement = candidates.find((el) => !isExtensionElement(el));
  return inputElement?.textContent || '';
}

/**
 * Tracks estimated token usage and context window capacity for the current chat session.
 * Combines local BPE estimation with optional Anthropic API exact counts.
 *
 * @returns Token counts, exactness flag, context window metadata, truncation status, and today's total.
 */
export function useTokenTracker(options: { recordStats?: boolean } = {}) {
  const { recordStats = true } = options;
  const [tokens, setTokens] = useState({ input: 0, output: 0, total: 0 });
  const [isExact, setIsExact] = useState(false);
  const [isTruncated, setIsTruncated] = useState(false);
  const [resolvedWindow, setResolvedWindow] = useState(DEFAULT_RESOLVED_WINDOW);
  const [charCounts, setCharCounts] = useState<ContextCharCounts>(EMPTY_CHAR_COUNTS);
  const [hasUntrackedMedia, setHasUntrackedMedia] = useState(false);
  const [todayTotal, setTodayTotal] = useState(0);

  const requestIdRef = useRef(0);
  const lastEstimatedTextRef = useRef<string | null>(null);
  const lastCountedKeyRef = useRef<string | null>(null);
  const calculateTokensRef = useRef<(() => void) | null>(null);

  const [currentChatId, setCurrentChatId] = useState(window.location.pathname);
  const isInitialRef = useRef(true);
  const lastRecordedChatRef = useRef<string | null>(null);

  const lastTurnsCountRef = useRef(0);
  const lastInputTokensRef = useRef(0);
  const lastOutputTokensRef = useRef(0);
  const lastTotalTokensRef = useRef(0);

  // Detect chat navigation changes via polling
  useEffect(() => {
    const interval = setInterval(() => {
      const pathname = window.location.pathname;
      if (pathname !== currentChatId) {
        setCurrentChatId(pathname);
        isInitialRef.current = true;
        lastRecordedChatRef.current = null;
        lastTurnsCountRef.current = 0;
        lastInputTokensRef.current = 0;
        lastOutputTokensRef.current = 0;
        lastTotalTokensRef.current = 0;
        lastEstimatedTextRef.current = null;
        lastCountedKeyRef.current = null;
      }
    }, PATHNAME_POLL_MS);
    return () => clearInterval(interval);
  }, [currentChatId]);

  // Track today's total and refresh context limit when settings change
  useEffect(() => {
    const sumClamped = (entry: DailyStats) =>
      Math.max(0, entry.inputTokens || 0) + Math.max(0, entry.outputTokens || 0);

    const fetchTodayTotal = async () => {
      if (!isContextValid()) return;
      try {
        const today = new Date().toISOString().split('T')[0];
        const data = await chrome.storage.local.get('stats');
        const stats = (data.stats as Record<string, DailyStats>) || {};
        const todayStats = stats[today];
        if (todayStats) {
          const safeInput = Math.max(0, todayStats.inputTokens || 0);
          const safeOutput = Math.max(0, todayStats.outputTokens || 0);
          setTodayTotal(safeInput + safeOutput);

          // Auto-heal previously corrupted negative values in storage
          if (todayStats.inputTokens < 0 || todayStats.outputTokens < 0) {
            stats[today] = { ...todayStats, inputTokens: safeInput, outputTokens: safeOutput };
            chrome.storage.local.set({ stats }).catch(() => {});
          }
        }
      } catch {
        // Storage unavailable
      }
    };
    fetchTodayTotal();

    const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (!isContextValid()) return;
      if (areaName === 'local' && changes.stats) {
        const today = new Date().toISOString().split('T')[0];
        const newStats = (changes.stats.newValue as Record<string, DailyStats>) || {};
        if (newStats[today]) {
          setTodayTotal(sumClamped(newStats[today]));
        }
      }
      if (areaName === 'local' && changes.settings) {
        calculateTokensRef.current?.();
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(listener);
    }

    return () => {
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        try { chrome.storage.onChanged.removeListener(listener); } catch { /* context invalidated */ }
      }
    };
  }, [recordStats]);

  // Main token calculation effect
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout>;
    let apiDebounceTimer: ReturnType<typeof setTimeout>;
    let lastExecuted = 0;

    const recordDailyUsage = (tokenCount: number, turnsCount: number) => {
      if (!recordStats) return;
      const today = new Date().toISOString().split('T')[0];
      const pathname = window.location.pathname;
      const isInputFocused =
        document.activeElement?.getAttribute('contenteditable') === 'true' ||
        document.activeElement?.tagName === 'TEXTAREA';

      if (isInitialRef.current || lastRecordedChatRef.current !== pathname) {
        lastRecordedChatRef.current = pathname;
        lastTurnsCountRef.current = turnsCount;
        lastInputTokensRef.current = tokenCount;
        lastOutputTokensRef.current = 0;
        lastTotalTokensRef.current = tokenCount;
        isInitialRef.current = false;
        return;
      }

      if (turnsCount > lastTurnsCountRef.current) {
        const inputDelta = Math.max(0, tokenCount - lastTotalTokensRef.current);
        if (inputDelta > 0) {
          StorageManager.updateDailyStats(today, pathname, inputDelta, 0).catch(() => {});
        }
        lastTurnsCountRef.current = turnsCount;
        lastInputTokensRef.current = tokenCount;
        lastOutputTokensRef.current = 0;
        lastTotalTokensRef.current = tokenCount;
      } else if (turnsCount === lastTurnsCountRef.current && !isInputFocused) {
        const currentOutput = Math.max(0, tokenCount - lastInputTokensRef.current);
        const outputDelta = currentOutput - lastOutputTokensRef.current;
        if (outputDelta > 0) {
          StorageManager.updateDailyStats(today, pathname, 0, outputDelta).catch(() => {});
          lastOutputTokensRef.current = currentOutput;
          lastTotalTokensRef.current = tokenCount;
        }
      }
    };

    const calculateTokens = async () => {
      if (!isContextValid()) return;

      const conversationId = getConversationId();
      let text = '';
      let turnsCount = 0;
      let usedApi = false;
      let rawModel: string | null = null;
      let nextCharCounts: ContextCharCounts = EMPTY_CHAR_COUNTS;
      let nextHasUntrackedMedia = false;

      if (conversationId) {
        try {
          const conversation = await fetchConversationCached(conversationId);
          rawModel = typeof conversation.model === 'string' ? conversation.model : null;

          const chatMessages = [...(conversation.chat_messages || [])];
          chatMessages.sort((a, b) => {
            const t1 = a.created_at ? new Date(a.created_at).getTime() : 0;
            const t2 = b.created_at ? new Date(b.created_at).getTime() : 0;
            return t1 - t2;
          });

          const extracted = extractConversationContext(chatMessages);
          const domMessages = collectChatMessages();

          let supplementedText = extracted.text;
          let supplementedTurnsCount = extracted.turnsCount;
          let messageExtraChars = 0;

          if (!extracted.text && domMessages.length > 0) {
            const domText = domMessages.map((msg) => msg.plainText).join('\n');
            supplementedText = domText;
            messageExtraChars += domText.length;
            supplementedTurnsCount = Math.max(
              extracted.turnsCount,
              domMessages.filter((msg) => msg.role === 'user').length,
            );
          } else if (domMessages.length > chatMessages.length) {
            const unsavedDomMessages = domMessages.slice(chatMessages.length);
            const unsavedText = unsavedDomMessages.map((msg) => msg.plainText).join('\n');
            supplementedText = supplementedText ? `${supplementedText}\n${unsavedText}` : unsavedText;
            messageExtraChars += unsavedText.length;
            supplementedTurnsCount += unsavedDomMessages.filter((msg) => msg.role === 'user').length;
          }

          const inputText = getActiveInputText();
          if (inputText.trim().length > 0) {
            supplementedText = supplementedText ? `${supplementedText}\n${inputText}` : inputText;
            messageExtraChars += inputText.length;
          }

          text = supplementedText;
          turnsCount = supplementedTurnsCount;
          nextCharCounts = {
            messages: extracted.charCounts.messages + messageExtraChars,
            thinking: extracted.charCounts.thinking,
            tools: extracted.charCounts.tools,
            attachments: extracted.charCounts.attachments,
          };
          nextHasUntrackedMedia = extracted.hasUntrackedMedia;
          usedApi = true;
        } catch (err) {
          console.warn('[Claude Usage Tracker] fetch_conversation failed, falling back to DOM:', (err as Error)?.message || err);
        }
      }

      if (!usedApi) {
        text = gatherConversationText();
        turnsCount = countDedupedUserMessages();
        nextCharCounts = {
          messages: text.length,
          thinking: 0,
          tools: 0,
          attachments: 0,
        };
      }

      if (!rawModel) {
        rawModel = detectModelLabel();
      }

      chrome.runtime.sendMessage({ action: 'get_public_settings' }, (response) => {
        if (!isContextValid()) return;
        if (chrome.runtime.lastError || !response || !response.success) return;

        const { hasApiKey, claudePlan, contextWindowLimit } = response as {
          hasApiKey: boolean;
          claudePlan: ClaudePlan;
          contextWindowLimit?: number;
        };

        const nextWindow = resolveContextWindow({
          rawModel,
          plan: claudePlan,
          overrideLimit: contextWindowLimit,
        });
        setResolvedWindow(nextWindow);
        setCharCounts(nextCharCounts);
        setHasUntrackedMedia(nextHasUntrackedMedia);

        let textToEstimate = text;
        if (textToEstimate.length > TRUNCATE_CHAR_LIMIT) {
          textToEstimate = textToEstimate.substring(0, TRUNCATE_CHAR_LIMIT);
          setIsTruncated(true);
        } else {
          setIsTruncated(false);
        }

        const hasNewEstimateText = textToEstimate !== lastEstimatedTextRef.current;
        if (hasNewEstimateText) {
          lastEstimatedTextRef.current = textToEstimate;
          requestIdRef.current += 1;
        }
        const currentReqId = requestIdRef.current;

        if (hasNewEstimateText) {
          chrome.runtime.sendMessage(
            { action: 'estimate_tokens', text: textToEstimate, requestId: currentReqId },
            (estimateResponse) => {
              if (estimateResponse?.success && currentReqId === requestIdRef.current) {
                setTokens({
                  input: Math.floor(estimateResponse.tokenCount * (1 - ESTIMATED_OUTPUT_RATIO)),
                  output: Math.ceil(estimateResponse.tokenCount * ESTIMATED_OUTPUT_RATIO),
                  total: estimateResponse.tokenCount,
                });
                setIsExact(false);
                recordDailyUsage(estimateResponse.tokenCount, turnsCount);
              }
            },
          );
        }

        if (hasApiKey) {
          const textForApi = text.substring(0, API_TEXT_LIMIT);
          clearTimeout(apiDebounceTimer);
          apiDebounceTimer = setTimeout(() => {
            const detected = detectModel();
            const countKey = `${detected}:${textForApi}`;
            if (countKey === lastCountedKeyRef.current) return;

            chrome.runtime.sendMessage(
              { action: 'count_tokens', text: textForApi, model: detected },
              (exactResponse) => {
                if (exactResponse?.success && typeof exactResponse.tokens === 'number' && currentReqId === requestIdRef.current) {
                  lastCountedKeyRef.current = countKey;
                  const exactTotal = exactResponse.tokens;
                  setTokens({
                    input: Math.floor(exactTotal * (1 - ESTIMATED_OUTPUT_RATIO)),
                    output: Math.ceil(exactTotal * ESTIMATED_OUTPUT_RATIO),
                    total: exactTotal,
                  });
                  setIsExact(true);
                  recordDailyUsage(exactTotal, turnsCount);
                }
              },
            );
          }, API_DEBOUNCE_MS);
        }
      });
    };

    calculateTokensRef.current = calculateTokens;
    calculateTokens();

    const handleInteraction = () => {
      const now = Date.now();
      clearTimeout(debounceTimer);

      if (now - lastExecuted >= THROTTLE_INTERVAL_MS) {
        lastExecuted = now;
        calculateTokens();
      } else {
        debounceTimer = setTimeout(() => {
          lastExecuted = Date.now();
          calculateTokens();
        }, 500);
      }
    };

    const observer = new MutationObserver(handleInteraction);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });

    document.addEventListener('input', handleInteraction, true);
    document.addEventListener('keyup', handleInteraction, true);

    return () => {
      calculateTokensRef.current = null;
      observer.disconnect();
      document.removeEventListener('input', handleInteraction, true);
      document.removeEventListener('keyup', handleInteraction, true);
      clearTimeout(debounceTimer);
      clearTimeout(apiDebounceTimer);
    };
  }, [recordStats]);

  const contextLimit = resolvedWindow.limit;
  const remaining = Math.max(0, contextLimit - tokens.total);
  const percentage = contextLimit > 0 ? Math.round((tokens.total / contextLimit) * 100) : 0;
  const breakdown = distributeTokenBreakdown(tokens.total, charCounts, hasUntrackedMedia);

  const contextWindow: ContextWindowInfo = {
    ...resolvedWindow,
    percentage,
    remaining,
    breakdown,
  };

  return { tokens, isExact, contextLimit, contextWindow, isTruncated, todayTotal };
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

/**
 * Gathers all visible conversation text from the DOM, combining message
 * elements with the current input box content.
 */
function gatherConversationText(): string {
  const inputText = getActiveInputText();

  const isNewChatUrl = window.location.pathname === '/' || window.location.pathname === '/new';
  const chatContainer = document.querySelector('.flex-1.overflow-hidden') || document.body;
  const containerText = chatContainer.textContent || '';
  const hasEmptyStateBoilerplate = containerText.includes('to get started') || containerText.includes("Claude's choice");

  if (isNewChatUrl || hasEmptyStateBoilerplate) {
    return inputText;
  }

  const rawElements = Array.from(document.querySelectorAll(ALL_MESSAGE_SELECTORS));
  const messageElements = dedupeByAncestor(rawElements);

  if (messageElements.length > 0) {
    const messagesText = messageElements.map((el) => el.textContent).join('\n');
    return messagesText + '\n' + inputText;
  }

  return containerText;
}

/** Counts deduplicated user messages in the current chat. */
function countDedupedUserMessages(): number {
  const rawUserMessages = Array.from(document.querySelectorAll(USER_MESSAGE_SELECTOR_STRING));
  return dedupeByAncestor(rawUserMessages).length;
}
