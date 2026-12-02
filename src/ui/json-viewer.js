/**
 * Lightweight HTML-safe JSON syntax highlighter and text search highlighter.
 */

export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function highlightSearchInEscaped(escapedText, searchTerm) {
  if (!searchTerm) return escapedText;
  const escapedTerm = escapeHtml(searchTerm).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escapedTerm) return escapedText;
  const re = new RegExp(`(${escapedTerm})`, 'gi');
  return escapedText.replace(re, '<mark class="search-hl">$1</mark>');
}

/**
 * Render formatted JSON with syntax highlighting and optional search term.
 * @param {string} formattedJson
 * @param {string} searchTerm
 * @returns {string} HTML string
 */
export function highlightJsonHtml(formattedJson, searchTerm = '') {
  const tokenRe = /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g;
  let lastIdx = 0;
  const out = [];

  for (const match of formattedJson.matchAll(tokenRe)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) {
      out.push(highlightSearchInEscaped(escapeHtml(formattedJson.slice(lastIdx, idx)), searchTerm));
    }
    const token = match[0];
    let cls = 'json-num';
    if (token.startsWith('"')) {
      cls = token.endsWith(':') ? 'json-key' : 'json-str';
    } else if (token === 'true' || token === 'false') {
      cls = 'json-bool';
    } else if (token === 'null') {
      cls = 'json-null';
    }
    const inner = highlightSearchInEscaped(escapeHtml(token), searchTerm);
    out.push(`<span class="${cls}">${inner}</span>`);
    lastIdx = idx + token.length;
  }

  if (lastIdx < formattedJson.length) {
    out.push(highlightSearchInEscaped(escapeHtml(formattedJson.slice(lastIdx)), searchTerm));
  }

  return out.join('');
}

/**
 * Render plain text safely with optional search highlights.
 * @param {string} text
 * @param {string} searchTerm
 * @returns {string}
 */
export function highlightPlainHtml(text, searchTerm = '') {
  return highlightSearchInEscaped(escapeHtml(text), searchTerm);
}
