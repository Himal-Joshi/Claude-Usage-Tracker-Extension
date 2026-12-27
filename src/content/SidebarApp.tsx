import React, { useState, useEffect, useRef } from 'react';
import { Settings } from 'lucide-react';
import { useMessageTracker } from '../hooks/useMessageTracker';
import { isContextValid } from '../utils/chromeHelpers';
import { getUsageBarColor } from '../utils/domConstants';
import { COLLAPSED_SIDEBAR_THRESHOLD_PX, MIN_PROGRESS_BAR_PERCENT } from '../utils/constants';

/** Sidebar usage widget injected into Claude's navigation panel. */
const SidebarApp: React.FC = () => {
  const { stats } = useMessageTracker();
  const containerRef = useRef<HTMLDivElement>(null);
  const [isCollapsed, setIsCollapsed] = useState(false);

  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setIsCollapsed(entry.contentRect.width < COLLAPSED_SIDEBAR_THRESHOLD_PX);
      }
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  const handleOpenSettings = () => {
    if (!isContextValid()) return;
    chrome.runtime.sendMessage({ action: 'open_options' }, () => {
      void chrome.runtime.lastError;
    });
  };

  const sessionBarColor = getUsageBarColor(stats.sessionPercentage);
  const weeklyBarColor = getUsageBarColor(stats.weeklyPercentage);

  return (
    <div
      ref={containerRef}
      className={`flex flex-col rounded-xl border border-white/[0.08] font-sans select-none mb-2 transition-all duration-300 ${
        isCollapsed ? 'gap-2 py-2.5 px-1 text-[10px] items-center' : 'gap-2.5 py-2.5 px-3 text-[11.5px]'
      }`}
      style={{
        background: 'rgba(255, 255, 255, 0.03)',
      }}
    >
      {isCollapsed ? (
        <>
          <div className="flex flex-col items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-orange-400 shadow-[0_0_6px_rgba(251,146,60,0.55)]"></span>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); e.preventDefault(); handleOpenSettings(); }}
              className="text-zinc-500 hover:text-orange-300 transition-colors cursor-pointer"
              title="Open Settings"
            >
              <Settings size={13} />
            </button>
          </div>

          <div
            className="flex flex-col items-center w-full gap-0.5 px-1 cursor-help"
            title={
              stats.isEstimated
                ? `Session estimate: ${stats.sessionCount}/${stats.sessionLimit} msgs`
                : `Session: ${stats.sessionPercentage}%`
            }
          >
            <span className="text-zinc-500 font-semibold text-[8px] uppercase tracking-wider">Ses</span>
            <span className="font-mono font-semibold text-orange-300 text-[10px] tabular-nums">{stats.sessionPercentage}%</span>
            <div className="w-full h-1 bg-white/[0.06] rounded-full overflow-hidden mt-0.5">
              <div
                className={`h-full rounded-full transition-all duration-700 ease-out ${sessionBarColor}`}
                style={{ width: `${Math.max(stats.sessionPercentage, MIN_PROGRESS_BAR_PERCENT)}%` }}
              />
            </div>
          </div>

          <div
            className="flex flex-col items-center w-full gap-0.5 px-1 cursor-help"
            title={
              stats.isEstimated
                ? `Weekly estimate: ${stats.weeklyCount}/${stats.weeklyLimit} msgs`
                : `Weekly: ${stats.weeklyPercentage}%`
            }
          >
            <span className="text-zinc-500 font-semibold text-[8px] uppercase tracking-wider">Wk</span>
            <span className="font-mono font-semibold text-orange-300 text-[10px] tabular-nums">{stats.weeklyPercentage}%</span>
            <div className="w-full h-1 bg-white/[0.06] rounded-full overflow-hidden mt-0.5">
              <div
                className={`h-full rounded-full transition-all duration-700 ease-out ${weeklyBarColor}`}
                style={{ width: `${Math.max(stats.weeklyPercentage, MIN_PROGRESS_BAR_PERCENT)}%` }}
              />
            </div>
          </div>
        </>
      ) : (
        <>
          {/* Header */}
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-semibold text-[10px] tracking-widest uppercase text-zinc-400">
              <span className="w-1.5 h-1.5 rounded-full bg-orange-400 shadow-[0_0_6px_rgba(251,146,60,0.55)]"></span>
              Usage
              {stats.isEstimated && (
                <span
                  className="ml-0.5 px-1.5 py-0.2 rounded text-[8.5px] font-medium tracking-normal normal-case bg-white/[0.06] text-zinc-400 border border-white/[0.06]"
                  title="Claude's /usage API returns null on Free plans. Showing local message-count estimate."
                >
                  Est.
                </span>
              )}
            </span>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); e.preventDefault(); handleOpenSettings(); }}
              className="p-0.5 rounded hover:bg-white/[0.07] text-zinc-500 hover:text-orange-300 transition-colors cursor-pointer"
              title="Open Settings"
            >
              <Settings size={13} />
            </button>
          </div>

          {/* Session (5h) */}
          <div
            className="flex flex-col gap-1 cursor-help"
            title={
              stats.isEstimated
                ? `Estimated from local message count: ${stats.sessionCount}/${stats.sessionLimit} messages (adjust limit in Settings)`
                : undefined
            }
          >
            <div className="flex items-center justify-between">
              <span className="text-zinc-400 font-medium">Session (5h)</span>
              <span className="font-mono font-semibold text-orange-300 text-[11px] tabular-nums">
                {stats.sessionPercentage}%
              </span>
            </div>
            <div className="w-full h-1.5 bg-white/[0.07] rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-700 ease-out ${sessionBarColor}`}
                style={{
                  width: `${Math.max(stats.sessionPercentage, MIN_PROGRESS_BAR_PERCENT)}%`,
                  boxShadow: stats.sessionPercentage > 0 ? '0 0 8px rgba(251,146,60,0.28)' : 'none',
                }}
              />
            </div>
          </div>

          {/* Weekly */}
          <div
            className="flex flex-col gap-1 cursor-help"
            title={
              stats.isEstimated
                ? `Estimated from local message count: ${stats.weeklyCount}/${stats.weeklyLimit} messages (adjust limit in Settings)`
                : undefined
            }
          >
            <div className="flex items-center justify-between">
              <span className="text-zinc-400 font-medium">Weekly</span>
              <span className="font-mono font-semibold text-orange-300 text-[11px] tabular-nums">
                {stats.weeklyPercentage}%
              </span>
            </div>
            <div className="w-full h-1.5 bg-white/[0.07] rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-700 ease-out ${weeklyBarColor}`}
                style={{
                  width: `${Math.max(stats.weeklyPercentage, MIN_PROGRESS_BAR_PERCENT)}%`,
                  boxShadow: stats.weeklyPercentage > 0 ? '0 0 8px rgba(251,146,60,0.28)' : 'none',
                }}
              />
            </div>
          </div>

          {/* Reset row */}
          {stats.resetTime !== 'Not set' && (
            <div className="flex items-center justify-between pt-1 border-t border-white/[0.06] text-[10.5px] text-zinc-500">
              <span>Resets in</span>
              <span className="font-mono text-zinc-300 tabular-nums">{stats.resetTime}</span>
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default SidebarApp;
