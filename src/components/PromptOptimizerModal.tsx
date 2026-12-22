import React, { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { X, Loader2, Sparkles, AlertCircle, CheckCircle2, Copy, ArrowDownLeft } from 'lucide-react';
import { OPTIMIZATION_PROFILES, localOptimizePrompt } from '../utils/promptOptimizer';
import { CLAUDE_INPUT_SELECTOR } from '../utils/domConstants';
import { isExtensionElement } from '../utils/domFinders';
import { COPY_FEEDBACK_DURATION_MS } from '../utils/constants';

interface PromptOptimizerModalProps {
  onClose: () => void;
}

/** Finds Claude's prompt input element, ignoring inputs inside the extension's own UI. */
function findClaudePromptInput(): HTMLElement | null {
  const candidates = Array.from(document.querySelectorAll(CLAUDE_INPUT_SELECTOR));
  return (candidates.find((el) => !isExtensionElement(el)) as HTMLElement | undefined) || null;
}

/**
 * Modal for optimizing the current prompt using either local rule-based
 * profiles or the Anthropic API (when configured).
 * Rendered via a portal to `document.body` so it escapes Claude's form
 * stacking/containing context and always centers properly in the viewport.
 */
const PromptOptimizerModal: React.FC<PromptOptimizerModalProps> = ({ onClose }) => {
  const [rawPrompt, setRawPrompt] = useState('');
  const [optimizedPrompt, setOptimizedPrompt] = useState('');
  const [selectedProfile, setSelectedProfile] = useState('general');
  const [isOptimizing, setIsOptimizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasApiKey, setHasApiKey] = useState(false);
  const [useApi, setUseApi] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [isReplaced, setIsReplaced] = useState(false);

  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handleClose]);

  useEffect(() => {
    chrome.runtime.sendMessage({ action: 'get_public_settings' }, (response) => {
      if (chrome.runtime.lastError) return;
      if (response && response.success) {
        setHasApiKey(response.hasApiKey);
        setUseApi(response.hasApiKey);
      }
    });

    const inputElement = findClaudePromptInput();
    if (inputElement) {
      setRawPrompt((inputElement.textContent || '').trim());
    }
  }, []);

  const handleOptimize = async () => {
    if (!rawPrompt.trim()) {
      setError('Please enter a prompt first.');
      return;
    }

    setIsOptimizing(true);
    setError(null);

    const profile =
      OPTIMIZATION_PROFILES.find((p) => p.id === selectedProfile) || OPTIMIZATION_PROFILES[0];

    if (!useApi) {
      const optimized = localOptimizePrompt(rawPrompt, profile.id);
      setOptimizedPrompt(optimized);
      setIsOptimizing(false);
      return;
    }

    chrome.runtime.sendMessage(
      {
        action: 'optimize_prompt',
        systemPrompt: profile.systemPrompt,
        userPrompt: rawPrompt,
      },
      (response) => {
        setIsOptimizing(false);
        if (chrome.runtime.lastError) {
          setError(chrome.runtime.lastError.message || 'Failed to contact background service.');
          return;
        }
        if (response && response.success) {
          setOptimizedPrompt(response.optimizedText);
        } else {
          setError(response?.error || 'Failed to optimize prompt. Check your API key.');
        }
      },
    );
  };

  const handleCopy = async () => {
    if (!optimizedPrompt) return;
    try {
      await navigator.clipboard.writeText(optimizedPrompt);
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), COPY_FEEDBACK_DURATION_MS);
    } catch (err) {
      console.error('Failed to copy', err);
    }
  };

  const handleReplace = () => {
    if (!optimizedPrompt) return;
    const inputElement = findClaudePromptInput();

    if (inputElement) {
      inputElement.focus();
      const successful = document.execCommand('insertText', false, optimizedPrompt);
      if (!successful) {
        inputElement.textContent = optimizedPrompt;
      }

      setIsReplaced(true);
      setTimeout(() => {
        setIsReplaced(false);
        handleClose();
      }, 450);
    } else {
      setError('Could not locate Claude prompt box. Use Copy instead.');
    }
  };

  const modal = (
    <div
      id="claude-usage-tracker-modal-root"
      className="fixed inset-0 z-[99999] flex items-center justify-center p-4 font-sans text-zinc-100"
      style={{
        backgroundColor: 'rgba(0, 0, 0, 0.65)',
        backdropFilter: 'blur(6px)',
      }}
      onClick={handleClose}
      role="dialog"
      aria-modal="true"
      aria-label="Prompt Optimizer"
    >
      <div
        className="w-full max-w-[600px] rounded-2xl border border-white/[0.1] shadow-2xl overflow-hidden flex flex-col"
        style={{
          maxHeight: '85vh',
          background: 'linear-gradient(180deg, #21201e 0%, #191817 100%)',
          boxShadow: '0 24px 64px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255, 255, 255, 0.04)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.08] bg-white/[0.02]">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-lg bg-orange-500/15 border border-orange-400/25 flex items-center justify-center text-orange-400">
              <Sparkles size={14} />
            </div>
            <div>
              <h2 className="text-[13px] font-semibold tracking-wide text-zinc-100 leading-tight">
                Prompt Optimizer
              </h2>
              <p className="text-[11px] text-zinc-400 leading-tight">
                Refine before sending to Claude
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.08] rounded-lg transition-colors cursor-pointer"
            aria-label="Close Prompt Optimizer"
            title="Close (Esc)"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-4 cut-scrollbar">
          {/* Engine Selection */}
          <div className="flex flex-col gap-1.5">
            <label className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
              Engine
            </label>
            <div className="flex bg-black/25 rounded-lg p-1 border border-white/[0.06] gap-1">
              <button
                type="button"
                onClick={() => setUseApi(false)}
                className={`flex-1 py-1.5 px-3 text-xs font-medium rounded-md transition-all cursor-pointer ${
                  !useApi
                    ? 'bg-orange-500/20 text-orange-300 border border-orange-400/30 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
                }`}
              >
                Local (Rule-based)
              </button>
              <button
                type="button"
                onClick={() => setUseApi(true)}
                disabled={!hasApiKey}
                title={!hasApiKey ? 'Requires Anthropic API Key in Settings' : ''}
                className={`flex-1 py-1.5 px-3 text-xs font-medium rounded-md transition-all cursor-pointer ${
                  useApi
                    ? 'bg-orange-500/20 text-orange-300 border border-orange-400/30 shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200 border border-transparent disabled:opacity-40 disabled:cursor-not-allowed'
                }`}
              >
                API (AI Rewrite)
              </button>
            </div>
            {!hasApiKey && (
              <p className="text-[11px] text-zinc-500 flex items-center gap-1.5 mt-0.5">
                <AlertCircle size={11} className="shrink-0" />
                Add an Anthropic API key in Settings to unlock AI rewrite.
              </p>
            )}
          </div>

          {/* Profile Selection */}
          <div className="flex flex-col gap-1.5">
            <label className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
              Profile
            </label>
            <div className="grid grid-cols-2 gap-2">
              {OPTIMIZATION_PROFILES.map((profile) => {
                const isSelected = selectedProfile === profile.id;
                return (
                  <button
                    type="button"
                    key={profile.id}
                    onClick={() => setSelectedProfile(profile.id)}
                    className={`flex flex-col items-start px-3.5 py-2.5 rounded-xl border text-left transition-all cursor-pointer ${
                      isSelected
                        ? 'border-orange-400/50 bg-orange-500/12'
                        : 'border-white/[0.07] bg-white/[0.02] hover:bg-white/[0.04] hover:border-white/[0.15]'
                    }`}
                  >
                    <span
                      className={`text-xs font-semibold ${
                        isSelected ? 'text-orange-300' : 'text-zinc-200'
                      }`}
                    >
                      {profile.name}
                    </span>
                    <span className="text-[11px] text-zinc-400 mt-0.5 leading-snug line-clamp-2">
                      {profile.description}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Raw Prompt */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <label className="text-[10px] font-semibold text-zinc-400 uppercase tracking-wider">
                Your Prompt
              </label>
              <span className="text-[10px] font-mono text-zinc-500 tabular-nums">
                {rawPrompt.length.toLocaleString()} chars
              </span>
            </div>
            <textarea
              value={rawPrompt}
              onChange={(e) => setRawPrompt(e.target.value)}
              className="w-full h-24 bg-black/30 border border-white/[0.08] rounded-xl px-3.5 py-2.5 text-[13px] text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-orange-400/50 focus:ring-1 focus:ring-orange-400/30 resize-y cut-scrollbar"
              placeholder="Enter or paste your prompt here..."
            />
          </div>

          {/* Error Message */}
          {error && (
            <div className="bg-red-500/10 border border-red-500/25 text-red-300 px-3.5 py-2.5 rounded-xl text-xs flex items-start gap-2">
              <AlertCircle size={14} className="shrink-0 mt-0.5" />
              <p>{error}</p>
            </div>
          )}

          {/* Action Button */}
          <button
            type="button"
            onClick={handleOptimize}
            disabled={isOptimizing || !rawPrompt.trim()}
            className="w-full py-2.5 bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-semibold rounded-xl transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer shadow-sm"
          >
            {isOptimizing ? (
              <>
                <Loader2 size={14} className="animate-spin" />
                Optimizing...
              </>
            ) : (
              <>
                <Sparkles size={14} />
                Optimize Prompt
              </>
            )}
          </button>

          {/* Optimized Output */}
          {optimizedPrompt && (
            <div className="flex flex-col gap-2 pt-3 border-t border-white/[0.08]">
              <div className="flex items-center justify-between">
                <label className="text-[10px] font-semibold text-orange-300 uppercase tracking-wider flex items-center gap-1.5">
                  <Sparkles size={11} /> Optimized Result
                </label>
                <span className="text-[10px] font-mono text-zinc-500 tabular-nums">
                  {optimizedPrompt.length.toLocaleString()} chars
                </span>
              </div>
              <textarea
                readOnly
                value={optimizedPrompt}
                className="w-full h-36 bg-black/35 border border-orange-400/30 rounded-xl px-3.5 py-2.5 text-[13px] text-zinc-100 focus:outline-none resize-y cut-scrollbar"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="flex-1 py-2 bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.1] text-zinc-200 font-medium rounded-lg transition-colors flex items-center justify-center gap-1.5 text-xs cursor-pointer"
                >
                  {isCopied ? (
                    <>
                      <CheckCircle2 size={14} className="text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy size={13} />
                      Copy Text
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleReplace}
                  className="flex-1 py-2 bg-orange-500/20 hover:bg-orange-500/30 border border-orange-400/40 text-orange-200 font-medium rounded-lg transition-colors flex items-center justify-center gap-1.5 text-xs cursor-pointer"
                >
                  {isReplaced ? (
                    <>
                      <CheckCircle2 size={14} />
                      Replaced
                    </>
                  ) : (
                    <>
                      <ArrowDownLeft size={14} />
                      Replace in Chat
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return createPortal(modal, document.body);
};

export default PromptOptimizerModal;
