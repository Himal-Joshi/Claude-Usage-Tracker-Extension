import React from 'react';
import { createRoot } from 'react-dom/client';
import ContentApp from './ContentApp';
import SidebarApp from './SidebarApp';
import HeaderStatsApp from './HeaderStatsApp';
import { isContextValid, dedupeByAncestor } from '../utils/chromeHelpers';
import {
  USER_MESSAGE_SELECTOR_STRING,
  ALL_MESSAGE_SELECTORS,
} from '../utils/domConstants';
import {
  RECORD_DEBOUNCE_MS,
  RECENT_INPUT_THRESHOLD_MS,
  detectModel,
} from '../utils/constants';
import {
  findSidebar,
  findRecentsHeader,
  getCleanChatTitle,
  findChatTitleElement,
  findChatBoxContainer,
  findChatScrollContainer,
  isOutsideConversation,
  collectChatMessages,
} from '../utils/domFinders';
import './index.css';

// ---------------------------------------------------------------------------
// Injectors
// ---------------------------------------------------------------------------

function isNewChatPage(): boolean {
  const pathname = window.location.pathname;
  return pathname === '/' || pathname === '/new' || pathname.startsWith('/new/');
}

function positionAppRoot(rootElement: HTMLElement, chatBox: HTMLElement): void {
  const placeBelow = isNewChatPage();
  const desiredClass = placeBelow
    ? 'w-full pointer-events-auto mt-2'
    : 'w-full pointer-events-auto mb-2';

  if (rootElement.className !== desiredClass) {
    rootElement.className = desiredClass;
  }

  // Show below the prompt box only on new chat; keep above it inside active chats.
  if (placeBelow) {
    if (chatBox.nextElementSibling !== rootElement) {
      chatBox.insertAdjacentElement('afterend', rootElement);
    }
  } else if (rootElement.nextElementSibling !== chatBox) {
    chatBox.insertAdjacentElement('beforebegin', rootElement);
  }
}

function injectApp() {
  const chatBox = findChatBoxContainer();
  if (!chatBox || !chatBox.parentElement) {
    const orphaned = document.getElementById('claude-usage-tracker-root');
    if (orphaned) orphaned.remove();
    return;
  }

  const existingRoot = document.getElementById('claude-usage-tracker-root');
  if (existingRoot) {
    if (existingRoot === chatBox || existingRoot.contains(chatBox)) {
      return;
    }
    positionAppRoot(existingRoot, chatBox);
    return;
  }

  const rootElement = document.createElement('div');
  rootElement.id = 'claude-usage-tracker-root';
  positionAppRoot(rootElement, chatBox);

  const root = createRoot(rootElement);
  root.render(<ContentApp />);
}

function injectSidebar() {
  if (document.getElementById('claude-usage-tracker-sidebar-root')) return;

  const sidebar = findSidebar();
  if (!sidebar) return;

  const rootElement = document.createElement('div');
  rootElement.id = 'claude-usage-tracker-sidebar-root';
  rootElement.className = 'w-full px-1.5 mt-2';

  const recentsHeader = findRecentsHeader(sidebar);
  if (recentsHeader) {
    let target = recentsHeader;
    while (target.parentElement && target.parentElement !== sidebar) {
      target = target.parentElement;
    }
    sidebar.insertBefore(rootElement, target);
  } else {
    sidebar.appendChild(rootElement);
  }

  const root = createRoot(rootElement);
  root.render(<SidebarApp />);
}

function injectHeaderStats() {
  if (!window.location.pathname.includes('/chat/')) {
    const wrapper = document.getElementById('claude-usage-tracker-title-wrapper');
    if (wrapper) {
      const children = Array.from(wrapper.childNodes);
      for (const child of children) {
        if (child.nodeType === Node.ELEMENT_NODE) {
          const el = child as HTMLElement;
          if (el.id !== 'claude-usage-tracker-header-root') {
            wrapper.parentNode?.insertBefore(el, wrapper);
          }
        }
      }
      wrapper.remove();
    }
    const existingRoot = document.getElementById('claude-usage-tracker-header-root');
    if (existingRoot) {
      existingRoot.remove();
    }
    return;
  }

  const titleEl = findChatTitleElement();
  if (!titleEl) return;

  const existingRoot = document.getElementById('claude-usage-tracker-header-root');
  let wrapper = document.getElementById('claude-usage-tracker-title-wrapper');

  if (wrapper) {
    if (titleEl.parentNode === wrapper) {
      if (existingRoot && existingRoot.parentNode === wrapper) {
        // Keep padding updated to align stats text with title text
        const wrapperRect = wrapper.getBoundingClientRect();
        const titleRect = titleEl.getBoundingClientRect();
        const computedStyle = window.getComputedStyle(titleEl);
        const paddingLeft = parseFloat(computedStyle.paddingLeft) || 0;
        const borderLeft = parseFloat(computedStyle.borderLeftWidth) || 0;
        const textLeft = titleRect.left + paddingLeft + borderLeft;
        const leftOffset = Math.max(0, textLeft - wrapperRect.left);
        existingRoot.style.paddingLeft = `${leftOffset}px`;
        return;
      }
    } else {
      const children = Array.from(wrapper.childNodes);
      for (const child of children) {
        if (child.nodeType === Node.ELEMENT_NODE) {
          const el = child as HTMLElement;
          if (el.id !== 'claude-usage-tracker-header-root') {
            wrapper.parentNode?.insertBefore(el, wrapper);
          }
        }
      }
      wrapper.remove();
      wrapper = null;
      if (existingRoot) existingRoot.remove();
    }
  }

  if (!wrapper) {
    wrapper = document.createElement('div');
    wrapper.id = 'claude-usage-tracker-title-wrapper';
    wrapper.className = 'flex flex-col items-start min-w-0';
    titleEl.parentNode?.insertBefore(wrapper, titleEl);
    wrapper.appendChild(titleEl);
  }

  const rootElement = document.createElement('div');
  rootElement.id = 'claude-usage-tracker-header-root';
  rootElement.className = 'w-full pointer-events-auto';

  const wrapperRect = wrapper.getBoundingClientRect();
  const titleRect = titleEl.getBoundingClientRect();
  const computedStyle = window.getComputedStyle(titleEl);
  const paddingLeft = parseFloat(computedStyle.paddingLeft) || 0;
  const borderLeft = parseFloat(computedStyle.borderLeftWidth) || 0;
  const textLeft = titleRect.left + paddingLeft + borderLeft;
  const leftOffset = Math.max(0, textLeft - wrapperRect.left);
  rootElement.style.paddingLeft = `${leftOffset}px`;

  wrapper.appendChild(rootElement);

  const root = createRoot(rootElement);
  root.render(<HeaderStatsApp />);
}

// ---------------------------------------------------------------------------
// Message Context Extraction (combined selectors + virtual-scroll expansion)
// ---------------------------------------------------------------------------

const SCROLL_EXPAND_STEP_PX = 400;
const SCROLL_EXPAND_DELAY_MS = 60;
const SCROLL_EXPAND_MAX_PASSES = 50;

/** Scroll through the chat container so virtualized/off-screen messages render in the DOM. */
async function expandVirtualizedMessages(): Promise<void> {
  const container = findChatScrollContainer();
  if (!container) return;

  const savedScrollTop = container.scrollTop;
  const countMessages = () =>
    dedupeByAncestor(
      Array.from(document.querySelectorAll(ALL_MESSAGE_SELECTORS)).filter(
        (el) => !isOutsideConversation(el),
      ),
    ).length;

  let lastCount = -1;
  for (let pass = 0; pass < SCROLL_EXPAND_MAX_PASSES; pass++) {
    container.scrollTop = container.scrollHeight;
    await new Promise((resolve) => setTimeout(resolve, SCROLL_EXPAND_DELAY_MS));

    const count = countMessages();
    if (count === lastCount && pass > 2) break;
    lastCount = count;
  }

  const step = Math.max(container.clientHeight * 0.8, SCROLL_EXPAND_STEP_PX);
  for (let pos = 0; pos <= container.scrollHeight; pos += step) {
    container.scrollTop = pos;
    await new Promise((resolve) => setTimeout(resolve, SCROLL_EXPAND_DELAY_MS));
  }

  container.scrollTop = savedScrollTop;
}



async function buildChatContext() {
  await expandVirtualizedMessages();

  const title = getCleanChatTitle() || 'Claude Chat';
  const allMessages = collectChatMessages();
  const turns = allMessages.filter((msg) => msg.role === 'user').length;
  
  // 6. Build the formatted Markdown
  const dateStr = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  
  let firstAsk = '';
  if (allMessages.length > 0 && allMessages[0].role === 'user') {
    const firstLines = allMessages[0].plainText.split('\n').filter(l => l.trim().length > 0);
    firstAsk = firstLines.slice(0, 3).join(' ').substring(0, 150);
    if (allMessages[0].plainText.length > 150) firstAsk += '...';
  }

  let lastAssistant = '';
  for (let i = allMessages.length - 1; i >= 0; i--) {
    if (allMessages[i].role === 'claude') {
      const lastLines = allMessages[i].plainText.split('\n').filter(l => l.trim().length > 0);
      lastAssistant = lastLines.slice(0, 3).join(' ').substring(0, 150);
      if (allMessages[i].plainText.length > 150) lastAssistant += '...';
      break;
    }
  }

  let markdown = `# Conversation handoff from Claude (claude.ai)\n\n`;
  markdown += `**Title:** ${title}  ·  **Started:** ${dateStr}  ·  **Turns:** ${turns}\n\n`;
  markdown += `## Briefing\n\n`;
  markdown += `You are continuing a working session that began in Claude. Read the briefing, the artefacts, and the recent turns below. Pick up where the previous assistant left off — don't re-introduce yourself, match the user's working style.\n\n`;
  
  if (firstAsk) {
    markdown += `**Original ask:**\n> ${firstAsk}\n\n`;
  }
  
  if (lastAssistant) {
    markdown += `**Where the previous assistant left off:**\n> ${lastAssistant}\n\n`;
  }
  
  markdown += `---\n\n## Conversation (${turns} turns)\n\n`;

  let plainText = `Title: ${title}\nTurns: ${turns}\n\n`;

  allMessages.forEach((msg) => {
    const speaker = msg.role === 'user' ? 'User' : 'Assistant';
    markdown += `**${speaker}:**\n${msg.markdown}\n\n`;
    plainText += `${speaker}:\n${msg.plainText}\n\n`;
  });

  const cleanMarkdown = markdown.trim().replace(/\n{3,}/g, '\n\n');
  const cleanPlainText = plainText.trim().replace(/\n{3,}/g, '\n\n');

  return { title, turns, markdown: cleanMarkdown, plainText: cleanPlainText, model: detectModel() };
}

function getActiveChatMeta() {
  const docTitle = getCleanChatTitle();
  const titleElText = docTitle && docTitle !== 'Claude' ? '' : findChatTitleElement()?.textContent?.trim();
  const title = docTitle && docTitle !== 'Claude' ? docTitle : (titleElText || 'Claude Chat');
  return {
    title,
    turns: getUserMessageCount(),
    url: window.location.href,
    model: detectModel(),
  };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!isContextValid()) return false;

  if (message.action === 'get_chat_meta') {
    sendResponse({ success: true, ...getActiveChatMeta() });
    return false;
  }

  if (message.action === 'get_chat_context') {
    buildChatContext()
      .then((data) => {
        sendResponse({ success: true, ...data });
      })
      .catch((e: unknown) => {
        sendResponse({ success: false, error: (e as Error).message });
      });
    return true; // keep channel open for async response
  }
  
  return false;
});

// ---------------------------------------------------------------------------
// Input Tracking (Message Sent)
// ---------------------------------------------------------------------------

function getInputValue(): string {
  const candidates = Array.from(document.querySelectorAll('div[contenteditable="true"], textarea'));
  const inputElement = candidates.find(
    (el) =>
      !el.closest('#claude-usage-tracker-root') &&
      !el.closest('#claude-usage-tracker-sidebar-root') &&
      !el.closest('#claude-usage-tracker-header-root') &&
      !el.closest('#claude-usage-tracker-modal-root'),
  );
  if (!inputElement) return '';
  if (inputElement.tagName === 'TEXTAREA') {
    return (inputElement as HTMLTextAreaElement).value.trim();
  }
  return inputElement.textContent?.trim() || '';
}

function getUserMessageCount(): number {
  const raw = Array.from(document.querySelectorAll(USER_MESSAGE_SELECTOR_STRING));
  return dedupeByAncestor(raw).length;
}

let lastUserMessageCount = 0;
let lastPathname = window.location.pathname;
let lastInputTime = 0;
let lastInputValue = '';
let lastRecordedTime = 0;

function recordMessageSent() {
  if (!isContextValid()) return;
  const now = Date.now();
  if (now - lastRecordedTime > RECORD_DEBOUNCE_MS) {
    lastRecordedTime = now;
    chrome.runtime.sendMessage({ action: 'record_message_sent' });
  }
}

function checkMessageSending() {
  const currentPathname = window.location.pathname;
  const currentCount = getUserMessageCount();
  const currentInputValue = getInputValue();

  if (currentInputValue.trim().length > 0) {
    lastInputTime = Date.now();
    lastInputValue = currentInputValue;
  }

  if (currentPathname !== lastPathname) {
    const wasNewChat = lastPathname === '/' || lastPathname === '/new' || lastPathname.includes('/new');
    const hadRecentInput = Date.now() - lastInputTime < RECENT_INPUT_THRESHOLD_MS || lastInputValue.trim().length > 0;

    if (wasNewChat && hadRecentInput) {
      recordMessageSent();
    }

    lastInputTime = 0;
    lastInputValue = '';
    lastPathname = currentPathname;
    lastUserMessageCount = currentCount;
    return;
  }

  if (currentCount > lastUserMessageCount) {
    const hadRecentInput = Date.now() - lastInputTime < RECENT_INPUT_THRESHOLD_MS || lastInputValue.trim().length > 0;
    if (hadRecentInput) {
      recordMessageSent();
    }
    lastInputTime = 0;
    lastInputValue = '';
  }

  lastUserMessageCount = currentCount;
}

document.addEventListener(
  'keydown',
  (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      const target = e.target as HTMLElement;
      if (target.isContentEditable || target.tagName === 'TEXTAREA') {
        if (getInputValue().trim().length > 0) recordMessageSent();
      }
    }
  },
  true
);

document.addEventListener(
  'click',
  (e) => {
    const target = e.target as HTMLElement;
    const button = target.closest('button');
    if (button) {
      const label = (button.getAttribute('aria-label') || '').toLowerCase();
      const isExtension =
        button.closest('#claude-usage-tracker-root') ||
        button.closest('#claude-usage-tracker-sidebar-root') ||
        button.closest('#claude-usage-tracker-header-root') ||
        button.closest('#claude-usage-tracker-modal-root');
      const isSendButton =
        !isExtension &&
        (button.getAttribute('type') === 'submit' ||
          label.includes('send') ||
          label.includes('submit'));

      if (isSendButton && getInputValue().trim().length > 0) {
        recordMessageSent();
      }
    }
  },
  true
);

const observer = new MutationObserver(() => {
  injectApp();
  if (!document.getElementById('claude-usage-tracker-sidebar-root')) injectSidebar();
  if (!document.getElementById('claude-usage-tracker-header-root')) injectHeaderStats();
  checkMessageSending();
});

observer.observe(document.body, { childList: true, subtree: true, characterData: true });

const init = () => {
  lastUserMessageCount = getUserMessageCount();
  lastPathname = window.location.pathname;
  injectApp();
  injectSidebar();
  injectHeaderStats();
};

if (document.readyState === 'complete' || document.readyState === 'interactive') {
  init();
} else {
  document.addEventListener('DOMContentLoaded', init);
}
