import React, { useState } from 'react';
import { Settings, Download, Sparkles } from 'lucide-react';
import { useTokenTracker } from '../hooks/useTokenTracker';
import { useMessageTracker } from '../hooks/useMessageTracker';
import { Exporter } from '../export';
import PromptOptimizerModal from '../components/PromptOptimizerModal';
import { isContextValid, dedupeByAncestor } from '../utils/chromeHelpers';
import { collectChatMessages } from '../utils/domFinders';
import { USER_MESSAGE_SELECTOR_STRING, getUsageBarColor } from '../utils/domConstants';
import { MIN_TOKENS_PER_TURN, MIN_PROGRESS_BAR_PERCENT } from '../utils/constants';
import {
  formatTokenCount,
  formatTokenLimit,
  buildContextTooltip,
} from '../utils/contextWindow';

const DISCLAIMER_TEXT = '⚠ Estimate excludes: uploaded files, project knowledge, system prompts, and prompt cache. Actual usage may be higher.';

/** Main content widget injected cleanly above the Claude chat input box. */
const ContentApp: React.FC = () => {
  const { tokens, isExact, isTruncated, todayTotal, contextWindow } = useTokenTracker();
  const { stats } = useMessageTracker();
  const [isOptimizerOpen, setIsOptimizerOpen] = useState(false);

  const handleExport = () => {
    const collected = collectChatMessages();
    const messages =
      collected.length > 0
        ? collected.map((msg, idx) => ({
            id: String(idx + 1),
            role: msg.role,
            content: msg.markdown || msg.plainText,
            tokens: 0,
            timestamp: Date.now(),
          }))
        : [
            {
              id: '1',
              role: 'user' as const,
              content: document.querySelector('main')?.textContent || document.body.textContent || '',
              tokens: tokens.total,
              timestamp: Date.now(),
            },
          ];

    Exporter.exportMarkdown({
      id: Date.now().toString(),
      url: window.location.href,
      title: document.title || 'Claude Chat',
      messages,
      totalInputTokens: tokens.input,
      totalOutputTokens: tokens.output,
      lastUpdated: Date.now(),
    });
  };

  const handleOpenSettings = () => {
    if (!isContextValid()) return;
    chrome.runtime.sendMessage({ action: 'open_options' }, () => {
      void chrome.runtime.lastError;
    });
  };

  const rawUserMessages = Array.from(document.querySelectorAll(USER_MESSAGE_SELECTOR_STRING));
  const turnsCount = dedupeByAncestor(rawUserMessages).length;
  const avgTurnTokens = Math.max(MIN_TOKENS_PER_TURN, turnsCount > 0 ? tokens.total / turnsCount : MIN_TOKENS_PER_TURN);
  const remainingTokens = contextWindow.remaining;
  const chatMessagesLeft = Math.floor(remainingTokens / Math.max(1, avgTurnTokens));

  const contextPercentage = contextWindow.percentage;
  const sessionBarColor = getUsageBarColor(stats.sessionPercentage);
  const contextBarColor = getUsageBarColor(contextPercentage);
  const contextTextColor =
    contextPercentage > 90
      ? 'text-red-400'
      : contextPercentage > 75
        ? 'text-amber-300'
        : 'text-orange-300';
  const contextTooltip = buildContextTooltip(tokens.total, contextWindow, { isExact, isTruncated });
  const contextBadge = contextWindow.source === 'manual' ? `${contextWindow.modelLabel} · Manual` : contextWindow.modelLabel;

  return (
    <>
      <div
        className="flex flex-col gap-1.5 w-full rounded-xl border border-white/[0.08] px-3 py-1.5 text-zinc-300 text-[11px] font-sans transition-all select-none shadow-sm tabular-nums"
        style={{
          background: 'rgba(28, 27, 25, 0.92)',
          backdropFilter: 'blur(10px)',
        }}
      >
        {/* Top Row: Session, Today, Actions, Capacity & Reset */}
        <div className="flex items-center justify-between gap-2 w-full">
          {/* Left Side: Session & Today */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className="flex items-center gap-2 cursor-help"
              title={
                stats.isEstimated
                  ? `Estimated from local message count: ${stats.sessionCount}/${stats.sessionLimit} messages (Claude /usage API unavailable on this plan)\n\n${DISCLAIMER_TEXT}`
                  : `Rolling 5-hour session rate limit\n\n${DISCLAIMER_TEXT}`
              }
            >
              <span className="font-semibold text-[9.5px] uppercase tracking-wider text-zinc-400">
                Session
              </span>
              <span className="font-mono text-[11px] text-orange-300 font-semibold whitespace-nowrap">
                {stats.sessionPercentage}%
              </span>
              <div className="w-24 sm:w-36 h-1.5 bg-white/[0.07] rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-700 ease-out ${sessionBarColor}`}
                  style={{
                    width: `${Math.max(Math.min(stats.sessionPercentage, 100), MIN_PROGRESS_BAR_PERCENT)}%`,
                    boxShadow: stats.sessionPercentage > 0 ? '0 0 6px rgba(251,146,60,0.3)' : 'none',
                  }}
                />
              </div>
            </div>

            <span className="text-white/15">|</span>

            <div className="flex items-center gap-1 cursor-help" title={`Tokens tracked today (input + output)\n\n${DISCLAIMER_TEXT}`}>
              <span className="font-semibold text-[9.5px] uppercase tracking-wider text-zinc-400">Today</span>
              <span className="font-mono text-[11px] text-orange-300 font-medium whitespace-nowrap">
                {todayTotal.toLocaleString()}
              </span>
            </div>
          </div>

          {/* Center: Actions */}
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); e.preventDefault(); setIsOptimizerOpen(true); }}
              className="p-1.5 hover:bg-orange-500/15 rounded-lg transition-colors text-zinc-400 hover:text-orange-300 cursor-pointer"
              title="Optimize Prompt"
              aria-label="Optimize Prompt"
            >
              <Sparkles size={13} />
            </button>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); e.preventDefault(); handleExport(); }}
              className="p-1.5 hover:bg-orange-500/15 rounded-lg transition-colors text-zinc-400 hover:text-orange-300 cursor-pointer"
              title="Export Markdown"
              aria-label="Export Markdown"
            >
              <Download size={13} />
            </button>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); e.preventDefault(); handleOpenSettings(); }}
              className="p-1.5 hover:bg-orange-500/15 rounded-lg transition-colors text-zinc-400 hover:text-orange-300 cursor-pointer"
              title="Settings"
              aria-label="Settings"
            >
              <Settings size={13} />
            </button>
          </div>

          {/* Right Side: Chat Capacity & Reset Timer */}
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="flex items-center gap-1 cursor-help" title={`Remaining estimated messages before reaching ${formatTokenLimit(contextWindow.limit)} context limit`}>
              <span className="text-zinc-400 font-medium">Left</span>
              <span className="font-mono text-zinc-100 font-semibold">{chatMessagesLeft}</span>
            </div>

            <span className="text-white/15">|</span>

            <div className="flex items-center gap-1 cursor-help" title="Time until session usage resets">
              <span className="text-zinc-400 font-medium">Reset</span>
              <span className="font-mono text-zinc-100">{stats.resetTime}</span>
            </div>
          </div>
        </div>

        {/* Bottom Row: Active Chat Context Window */}
        <div
          className="flex items-center gap-2 pt-1.5 border-t border-white/[0.06] cursor-help"
          title={contextTooltip}
        >
          <span className="font-semibold text-[9.5px] uppercase tracking-wider text-zinc-400 shrink-0">
            Context
          </span>
          <span className={`font-mono text-[11px] font-semibold whitespace-nowrap shrink-0 ${contextTextColor}`}>
            {contextPercentage}%
          </span>
          <div className="flex-1 min-w-[60px] h-1.5 bg-white/[0.07] rounded-full overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-700 ease-out ${contextBarColor}`}
              style={{
                width: `${Math.max(Math.min(contextPercentage, 100), MIN_PROGRESS_BAR_PERCENT)}%`,
                boxShadow:
                  contextPercentage > 90
                    ? '0 0 6px rgba(239,68,68,0.4)'
                    : contextPercentage > 75
                      ? '0 0 6px rgba(245,158,11,0.35)'
                      : contextPercentage > 0
                        ? '0 0 6px rgba(251,146,60,0.28)'
                        : 'none',
              }}
            />
          </div>
          <span className="font-mono text-[10.5px] text-zinc-200 whitespace-nowrap shrink-0">
            {formatTokenCount(tokens.total)}{isExact ? '' : '*'} / {formatTokenLimit(contextWindow.limit)}
          </span>
          <span className="px-1.5 py-0.5 rounded text-[9px] font-medium bg-white/[0.05] border border-white/[0.06] text-zinc-400 whitespace-nowrap shrink-0">
            {contextBadge}
          </span>
        </div>
      </div>
      {isOptimizerOpen && <PromptOptimizerModal onClose={() => setIsOptimizerOpen(false)} />}
    </>
  );
};

export default ContentApp;
