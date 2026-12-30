import { useState, useEffect } from 'react';
import { StorageManager } from '../storage';
import { calculateUsageStats, PLAN_DEFAULTS } from '../utils/usageUtils';
import { isContextValid } from '../utils/chromeHelpers';
import { STATS_REFRESH_INTERVAL_MS } from '../utils/constants';
import type { UsageStats } from '../types';

/** Default usage stats displayed before data is loaded. */
const DEFAULT_STATS: UsageStats = {
  sessionCount: 0,
  sessionLimit: PLAN_DEFAULTS.Free.session,
  sessionPercentage: 0,
  weeklyCount: 0,
  weeklyLimit: PLAN_DEFAULTS.Free.weekly,
  weeklyPercentage: 0,
  messagesLeft: PLAN_DEFAULTS.Free.session,
  resetTime: 'Not set',
};

/**
 * Tracks session and weekly message usage stats, refreshing automatically
 * on storage changes and at regular intervals for the reset countdown.
 *
 * @returns Current usage stats and a `recordMessage` function to log sends.
 */
export function useMessageTracker() {
  const [stats, setStats] = useState<UsageStats>(DEFAULT_STATS);

  const updateStats = async () => {
    if (!isContextValid()) return;

    chrome.runtime.sendMessage({ action: 'fetch_usage' }, async (response) => {
      if (!isContextValid()) return;

      if (chrome.runtime.lastError) {
        console.warn('[Claude Usage Tracker] fetch_usage runtime error:', chrome.runtime.lastError.message);
      }

      const usage = response?.success ? response.usage : null;
      const hasApiUsageData = !!(usage && (usage.five_hour || usage.seven_day));

      if (hasApiUsageData) {
        let sessionPercentage = 0;
        let resetTime = 'Not set';
        let weeklyPercentage = 0;

        if (usage.five_hour) {
          const rawUtil = usage.five_hour.utilization || 0;
          sessionPercentage = rawUtil <= 1 ? Math.round(rawUtil * 100) : Math.round(rawUtil);

          if (usage.five_hour.resets_at) {
            const rawReset = usage.five_hour.resets_at;
            const resetMs =
              typeof rawReset === 'number'
                ? rawReset < 1e12 ? rawReset * 1000 : rawReset
                : new Date(rawReset).getTime();
            const remaining = resetMs - Date.now();
            if (remaining > 0) {
              const hours = Math.floor(remaining / (60 * 60 * 1000));
              const mins = Math.floor((remaining % (60 * 60 * 1000)) / (60 * 1000));
              resetTime = hours > 0 ? `${hours}h ${mins}m` : `${mins}m`;
            }
          }
        }

        if (usage.seven_day) {
          const rawWk = usage.seven_day.utilization || 0;
          weeklyPercentage = rawWk <= 1 ? Math.round(rawWk * 100) : Math.round(rawWk);
        }

        setStats((prev) => ({
          ...prev,
          sessionPercentage,
          resetTime,
          weeklyPercentage,
          messagesLeft: Math.max(0, Math.round(45 * (1 - sessionPercentage / 100))),
          isEstimated: false,
        }));
      } else {
        if (response && !response.success) {
          console.warn('[Claude Usage Tracker] fetch_usage failed:', response.error);
        }
        // Fallback to local calculation (also used on Free plans where five_hour/seven_day are null)
        try {
          const state = await StorageManager.getState();
          const messageTimes = await StorageManager.getMessageTimes();
          const currentStats = calculateUsageStats(messageTimes, state.settings);
          setStats({ ...currentStats, isEstimated: true });
        } catch (e: unknown) {
          const message = (e as Error).message || '';
          if (message.includes('context invalidated') || message.includes('Extension context invalidated')) {
            return;
          }
          console.warn('[Claude Usage Tracker] local usage fallback failed:', message);
        }
      }
    });
  };

  useEffect(() => {
    updateStats();

    const interval = setInterval(() => {
      if (isContextValid()) updateStats();
    }, STATS_REFRESH_INTERVAL_MS);

    const listener = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (!isContextValid()) return;
      if (areaName === 'local' && (changes.messageTimes || changes.settings)) {
        updateStats();
      }
    };

    if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
      chrome.storage.onChanged.addListener(listener);
    }

    return () => {
      clearInterval(interval);
      if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
        try { chrome.storage.onChanged.removeListener(listener); } catch { /* context invalidated */ }
      }
    };
  }, []);

  const recordMessage = async () => {
    if (!isContextValid()) return;
    await StorageManager.addMessageTime(Date.now());
    await updateStats();
  };

  return { stats, recordMessage };
}
