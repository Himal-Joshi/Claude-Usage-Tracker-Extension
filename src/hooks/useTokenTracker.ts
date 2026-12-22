import { useState, useEffect, useRef } from 'react';
import { StorageManager } from '../storage';
import { detectModel } from '../utils/constants';
import {
  ESTIMATED_OUTPUT_RATIO,
  TRUNCATE_CHAR_LIMIT,
  API_TEXT_LIMIT,
  API_DEBOUNCE_MS,
  PATHNAME_POLL_MS,
  PRO_CONTEXT_LIMIT,
  FREE_CONTEXT_LIMIT,
} from '../utils/constants';
import { isContextValid, dedupeByAncestor } from '../utils/chromeHelpers';
import { collectChatMessages } from '../utils/domFinders';
import { ALL_MESSAGE_SELECTORS, USER_MESSAGE_SELECTOR_STRING } from '../utils/domConstants';
import type { DailyStats } from '../types';

/** Minimum throttle interval between token recalculations (ms). */
const THROTTLE_INTERVAL_MS = 1000;

/** Shared cache TTL so multiple hook instances & DOM mutations don't hammer the API. */
const CONVERSATION_CACHE_TTL_MS = 10_000;

interface ConversationApiMessage {
  text?: string;
  content?: Array<{ type?: string; text?: string }>;
  sender?: string;
  created_at?: string;
}

interface ConversationApiResponse {
  chat_messages?: ConversationApiMessage[];
}

interface CachedConversationEntry {
  conversation: ConversationApiResponse;
  fetchedAt: number;
}

const conversationCache = new Map<string, CachedConversationEntry>();
const inFlightConversations = new Map<string, Promise<ConversationApiResponse>>();

/** Extracts plain text from either `msg.text` or structured `msg.content[]` text blocks. */
function extractApiMessageText(msg: ConversationApiMessage): string {
  if (typeof msg.text === 'string' && msg.text.length > 0) {
    return msg.text;
  }
  if (Array.isArray(msg.content)) {
    return msg.content
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text as string)
      .join('\n');
  }
  return '';
}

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

/**
 * Tracks estimated token usage for the current chat session.
 * Combines local BPE estimation with optional Anthropic API exact counts.
 *
 * @returns Token counts, exactness flag, context limit, truncation status, and today's total.
 */
export function useTokenTracker(options: { recordStats?: boolean } = {}) {
  const { recordStats = true } = options;
  const [tokens, setTokens] = useState({ input: 0, output: 0, total: 0 });
  const [isExact, setIsExact] = useState(false);
  const [isTruncated, setIsTruncated] = useState(false);
  const [contextLimit, setContextLimit] = useState(PRO_CONTEXT_LIMIT);
  const [todayTotal, setTodayTotal] = useState(0);
  const requestIdRef = useRef(0);

  const [currentChatId, setCurrentChatId] = useState(window.location.pathname);
  const isInitialRef = useRef(true);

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
        lastTurnsCountRef.current = 0;
        lastInputTokensRef.current = 0;
        lastOutputTokensRef.current = 0;
        lastTotalTokensRef.current = 0;
      }
    }, PATHNAME_POLL_MS);
    return () => clearInterval(interval);
  }, [currentChatId]);

  // Track today's total from storage
  useEffect(() => {
    const fetchTodayTotal = async () => {
      if (!isContextValid()) return;
      try {
        const today = new Date().toISOString().split('T')[0];
        const data = await chrome.storage.local.get('stats');
        const stats = (data.stats as Record<string, DailyStats>) || {};
        if (stats[today]) {
          setTodayTotal((stats[today].inputTokens || 0) + (stats[today].outputTokens || 0));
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
          setTodayTotal((newStats[today].inputTokens || 0) + (newStats[today].outputTokens || 0));
        }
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
      const isInputFocused =
        document.activeElement?.getAttribute('contenteditable') === 'true' ||
        document.activeElement?.tagName === 'TEXTAREA';

      if (isInitialRef.current) {
        lastTurnsCountRef.current = turnsCount;
        lastInputTokensRef.current = Math.floor(tokenCount * (1 - ESTIMATED_OUTPUT_RATIO));
        lastOutputTokensRef.current = Math.ceil(tokenCount * ESTIMATED_OUTPUT_RATIO);
        lastTotalTokensRef.current = tokenCount;
        isInitialRef.current = false;
        return;
      }

      if (turnsCount > lastTurnsCountRef.current) {
        const inputDelta = Math.max(0, tokenCount - lastTotalTokensRef.current);
        StorageManager.updateDailyStats(today, window.location.pathname, inputDelta, 0).catch(() => {});
        lastTurnsCountRef.current = turnsCount;
        lastInputTokensRef.current = tokenCount;
        lastOutputTokensRef.current = 0;
        lastTotalTokensRef.current = tokenCount;
      } else if (turnsCount === lastTurnsCountRef.current && lastInputTokensRef.current > 0 && !isInputFocused) {
        const currentOutput = Math.max(0, tokenCount - lastInputTokensRef.current);
        const outputDelta = currentOutput - lastOutputTokensRef.current;
        if (outputDelta !== 0) {
          StorageManager.updateDailyStats(today, window.location.pathname, 0, outputDelta).catch(() => {});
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

      if (conversationId) {
        try {
          const conversation = await fetchConversationCached(conversationId);
          const chatMessages = [...(conversation.chat_messages || [])];
          chatMessages.sort((a, b) => {
            const t1 = a.created_at ? new Date(a.created_at).getTime() : 0;
            const t2 = b.created_at ? new Date(b.created_at).getTime() : 0;
            return t1 - t2;
          });

          const apiText = chatMessages.map(extractApiMessageText).filter(Boolean).join('\n');
          const apiUserMessagesCount = chatMessages.filter((msg) => msg.sender === 'human').length;

          const domMessages = collectChatMessages();
          let supplementedText = apiText;
          let supplementedTurnsCount = apiUserMessagesCount;

          if (!apiText && domMessages.length > 0) {
            supplementedText = domMessages.map(msg => msg.plainText).join('\n');
            supplementedTurnsCount = Math.max(
              apiUserMessagesCount,
              domMessages.filter(msg => msg.role === 'user').length,
            );
          } else if (domMessages.length > chatMessages.length) {
            const unsavedDomMessages = domMessages.slice(chatMessages.length);
            const unsavedText = unsavedDomMessages.map(msg => msg.plainText).join('\n');
            supplementedText += '\n' + unsavedText;
            supplementedTurnsCount += unsavedDomMessages.filter(msg => msg.role === 'user').length;
          }

          const inputElement = document.querySelector('div[contenteditable="true"]');
          const inputText = inputElement?.textContent || '';
          if (inputText.trim().length > 0) {
            supplementedText += '\n' + inputText;
          }

          text = supplementedText;
          turnsCount = supplementedTurnsCount;
          usedApi = true;
        } catch (err) {
          console.warn('[Claude Usage Tracker] fetch_conversation failed, falling back to DOM:', (err as Error)?.message || err);
        }
      }

      if (!usedApi) {
        text = gatherConversationText();
        turnsCount = countDedupedUserMessages();
      }

      chrome.runtime.sendMessage({ action: 'get_public_settings' }, (response) => {
        if (!isContextValid()) return;
        if (chrome.runtime.lastError || !response || !response.success) return;

        const { hasApiKey, claudePlan } = response;
        setContextLimit(claudePlan === 'Pro' || claudePlan === 'Team' ? PRO_CONTEXT_LIMIT : FREE_CONTEXT_LIMIT);

        let textToEstimate = text;
        if (textToEstimate.length > TRUNCATE_CHAR_LIMIT) {
          textToEstimate = textToEstimate.substring(0, TRUNCATE_CHAR_LIMIT);
          setIsTruncated(true);
        } else {
          setIsTruncated(false);
        }

        requestIdRef.current += 1;
        const currentReqId = requestIdRef.current;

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

        if (hasApiKey) {
          clearTimeout(apiDebounceTimer);
          apiDebounceTimer = setTimeout(() => {
            const detected = detectModel();
            chrome.runtime.sendMessage(
              { action: 'count_tokens', text: text.substring(0, API_TEXT_LIMIT), model: detected },
              (exactResponse) => {
                if (exactResponse?.success && typeof exactResponse.tokens === 'number' && currentReqId === requestIdRef.current) {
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
      observer.disconnect();
      document.removeEventListener('input', handleInteraction, true);
      document.removeEventListener('keyup', handleInteraction, true);
      clearTimeout(debounceTimer);
      clearTimeout(apiDebounceTimer);
    };
  }, [recordStats]);

  return { tokens, isExact, contextLimit, isTruncated, todayTotal };
}

// ---------------------------------------------------------------------------
// Private helpers
// ---------------------------------------------------------------------------

/**
 * Gathers all visible conversation text from the DOM, combining message
 * elements with the current input box content.
 */
function gatherConversationText(): string {
  const inputElement = document.querySelector('div[contenteditable="true"]');
  const inputText = inputElement?.textContent || '';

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
    const messagesText = messageElements.map(el => el.textContent).join('\n');
    return messagesText + '\n' + inputText;
  }

  return containerText;
}

/** Counts deduplicated user messages in the current chat. */
function countDedupedUserMessages(): number {
  const rawUserMessages = Array.from(document.querySelectorAll(USER_MESSAGE_SELECTOR_STRING));
  return dedupeByAncestor(rawUserMessages).length;
}
