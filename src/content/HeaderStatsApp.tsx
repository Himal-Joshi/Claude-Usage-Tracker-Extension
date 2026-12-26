import React from 'react';
import { useTokenTracker } from '../hooks/useTokenTracker';
import { detectModel, RATES, TOKENS_PER_MILLION, MIN_PROGRESS_BAR_PERCENT } from '../utils/constants';
import { getUsageBarColor } from '../utils/domConstants';
import {
  formatTokenCount,
  formatTokenLimit,
  buildContextTooltip,
} from '../utils/contextWindow';

const DISCLAIMER_TEXT = '⚠ Estimate excludes: uploaded files, project knowledge, system prompts, and prompt cache. Actual usage may be higher.';

/** Inline stats display injected below the chat title in the header area. */
const HeaderStatsApp: React.FC = () => {
  const { tokens, isExact, isTruncated, contextWindow } = useTokenTracker({ recordStats: false });

  const model = detectModel();
  const rates = RATES[model] || RATES.sonnet;
  const costDollars = (tokens.input * rates.input + tokens.output * rates.output) / TOKENS_PER_MILLION;

  const contextBarColor = getUsageBarColor(contextWindow.percentage);
  const contextTextColor =
    contextWindow.percentage > 90
      ? 'text-red-400'
      : contextWindow.percentage > 75
        ? 'text-amber-300'
        : 'text-orange-300';
  const contextTooltip = buildContextTooltip(tokens.total, contextWindow, { isExact, isTruncated });

  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-sans text-zinc-400 select-none mt-0.5 tabular-nums">
      <span
        className="flex items-center gap-1 cursor-help"
        title={isExact
          ? `Exact token count retrieved using API key.\n\n${DISCLAIMER_TEXT}`
          : `Estimated token count calculated using local GPT-tokenizer.\n\n${DISCLAIMER_TEXT}`}
      >
        <span>Length{isExact ? '' : '*'}:</span>
        <span className="font-semibold text-orange-300">{tokens.total.toLocaleString()}</span>
        <span>tokens</span>
      </span>

      <span className="text-white/15">•</span>

      <span
        className="flex items-center gap-1.5 cursor-help"
        title={contextTooltip}
      >
        <span>Context:</span>
        <span className={`font-semibold whitespace-nowrap ${contextTextColor}`}>
          {formatTokenCount(tokens.total)} / {formatTokenLimit(contextWindow.limit)} ({contextWindow.percentage}%)
        </span>
        <span className="inline-block w-12 h-1 bg-white/[0.08] rounded-full overflow-hidden">
          <span
            className={`block h-full rounded-full transition-all duration-700 ease-out ${contextBarColor}`}
            style={{ width: `${Math.max(Math.min(contextWindow.percentage, 100), MIN_PROGRESS_BAR_PERCENT)}%` }}
          />
        </span>
      </span>

      <span className="text-white/15">•</span>

      <span
        className="flex items-center gap-1 cursor-help"
        title={`Estimated cost based on detected model ${model} ($${rates.input}/M input, $${rates.output}/M output).`}
      >
        <span>Cost:</span>
        <span className="font-semibold text-orange-300">${costDollars.toFixed(4)}</span>
      </span>
    </div>
  );
};

export default HeaderStatsApp;
