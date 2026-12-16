export const HISTORY_WINDOW_PAGES = 6;

export function createHistoryWindow() {
  return { pages: [], newer: [], forwardCursor: null, nextCursor: null, complete: false };
}

export function addHistoryPage(window, page, direction = 'up') {
  if (direction === 'down') {
    if (window.newer.length) window.newer.pop();
    else window.forwardCursor = page.history.newerCursor ?? null;
    window.pages.push(page);
    if (window.pages.length > HISTORY_WINDOW_PAGES) {
      const removed = window.pages.shift();
      window.nextCursor = removed.history.cursor;
      window.complete = false;
    }
  } else {
    if (!window.pages.length) window.forwardCursor = page.history.newerCursor ?? null;
    window.pages.unshift(page);
    window.nextCursor = page.history.nextCursor;
    window.complete = !page.history.hasMore;
    if (window.pages.length > HISTORY_WINDOW_PAGES) {
      window.newer.push(window.pages.pop().history.cursor);
    }
  }
}
