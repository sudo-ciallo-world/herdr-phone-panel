import { Marked } from './vendor/marked.js';
import DOMPurify from './vendor/purify.js';

const escapeHtml = text => String(text).replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const markdown = new Marked({
  gfm: true,
  renderer: {
    // History must not load remote media or interpret HTML from an Agent message.
    html: token => escapeHtml(token.text),
    image: token => escapeHtml(token.text || '[image]'),
  },
});
const tags = ['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del',
  'blockquote', 'ul', 'ol', 'li', 'pre', 'code', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'input'];

export function historyMarkdownSource(raw, presentation) {
  const plain = raw.replace(/\x1b\[[0-9;]*m/g, '');
  const heading = /^(USER|ASSISTANT)\n/.exec(plain);
  const role = presentation?.role ?? heading?.[1].toLowerCase();
  const continued = presentation?.continued ?? !heading;
  return {
    role, continued,
    text: !continued && heading ? plain.slice(heading[0].length) : plain,
    prefix: presentation?.prefix ?? '',
  };
}

export function renderHistoryRecord(raw, presentation, doc = document) {
  const source = historyMarkdownSource(raw, presentation);
  if (!['user', 'assistant'].includes(source.role)) return null;
  const fragment = doc.createDocumentFragment();
  if (!source.continued) {
    const label = doc.createElement('span');
    label.className = `history-role history-role-${source.role}`;
    label.textContent = `${source.role === 'assistant' ? 'ASSISTANT' : 'USER'}\n`;
    fragment.appendChild(label);
  }
  const body = doc.createElement('div');
  body.className = source.role === 'assistant' ? 'history-markdown' : 'history-user-text';
  if (source.role === 'user') body.textContent = source.text;
  else {
    body.appendChild(DOMPurify.sanitize(markdown.parse(source.prefix + source.text), {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS: tags,
      ALLOWED_ATTR: ['href', 'title', 'align', 'start', 'type', 'checked', 'disabled'],
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
    }));
    for (const link of body.querySelectorAll('a')) {
      const href = link.getAttribute('href') ?? '';
      if (!/^(?:https?:|mailto:|#)/i.test(href)) link.removeAttribute('href');
      else {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
    }
    for (const input of body.querySelectorAll('input')) {
      if (input.type !== 'checkbox') input.remove();
      else input.disabled = true;
    }
    for (const table of body.querySelectorAll('table')) {
      const scroll = doc.createElement('div');
      scroll.className = 'history-table-scroll';
      scroll.tabIndex = 0;
      scroll.setAttribute('role', 'region');
      scroll.setAttribute('aria-label', '表格');
      table.replaceWith(scroll);
      scroll.appendChild(table);
    }
  }
  fragment.appendChild(body);
  return fragment;
}
