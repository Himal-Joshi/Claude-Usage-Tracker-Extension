import React from 'react';
import { useTokenTracker } from '../hooks/useTokenTracker';
import { detectModel, RATES, TOKENS_PER_MILLION } from '../utils/constants';

const DISCLAIMER_TEXT = '⚠ Estimate excludes: uploaded files, project knowledge, system prompts, and prompt cache. Actual usage may be higher.';

/** Inline stats display injected below the chat title in the header area. */
const HeaderStatsApp: React.FC = () => {
  const { tokens, isExact } = useTokenTracker({ recordStats: false });

  const model = detectModel();
  const rates = RATES[model] || RATES.sonnet;
  const costDollars = (tokens.input * rates.input + tokens.output * rates.output) / TOKENS_PER_MILLION;

  return (
    <div className="flex items-center gap-1.5 text-[11px] font-sans text-zinc-400 select-none mt-0.5 tabular-nums">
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
