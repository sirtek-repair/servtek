// Fuzzy-match free text (typed or dictated) against the drink menu.
// Returns the closest drinks plus which words in the text matched, so a tap can
// replace just the misheard words: "two marguerites no salt" -> "two Margarita no salt".
// Works in the browser (window.DrinkMatch) and in Node (for tests).
(function (root) {
  const NUMBER_WORDS = new Set(['a', 'an', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'x']);

  function norm(word) {
    let w = String(word).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, '').trim();
    if (w.length > 3 && w.endsWith('es') && !w.endsWith('ses')) w = w.slice(0, -1);
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    return w;
  }
  const normPhrase = s => String(s).split(/\s+/).map(norm).filter(Boolean).join(' ');

  function lev(a, b) {
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (!m) return n; if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, j) => j), cur = new Array(n + 1);
    for (let i = 1; i <= m; i++) {
      cur[0] = i;
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      [prev, cur] = [cur, prev];
    }
    return prev[n];
  }
  const sim = (a, b) => { const L = Math.max(a.length, b.length); return L ? 1 - lev(a, b) / L : 0; };

  // drinks: [{name, aliases}] ; returns [{name, score, start, end}] best first (end exclusive, word indexes)
  function match(text, drinks, { limit = 3, threshold = 0.62 } = {}) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    const normWords = words.map(norm);
    if (!normWords.some(Boolean)) return [];
    const best = new Map();
    for (const d of drinks) {
      const phrases = [d.name, ...(d.aliases || [])].map(normPhrase).filter(Boolean);
      for (const p of phrases) {
        const pLen = p.split(' ').length;
        for (let len = Math.max(1, pLen - 1); len <= pLen + 1; len++) {
          for (let i = 0; i + len <= words.length; i++) {
            const slice = normWords.slice(i, i + len);
            if (!slice[0] || NUMBER_WORDS.has(slice[0]) && len > 1 && pLen < len) continue;
            const window = slice.filter(Boolean).join(' ');
            if (!window) continue;
            let score = sim(window, p);
            if (len !== pLen) score -= 0.05; // prefer windows the same size as the drink name
            const prevBest = best.get(d.name);
            if (!prevBest || score > prevBest.score) best.set(d.name, { name: d.name, score, start: i, end: i + len, phrases });
          }
        }
      }
    }
    // Widen a match by a neighbouring word when that still fits the drink about as well,
    // so "gin in tonic" is replaced whole instead of leaving a stray "gin".
    for (const m of best.values()) {
      const fit = (a, b) => Math.max(...m.phrases.map(p => sim(normWords.slice(a, b).filter(Boolean).join(' '), p)));
      if (m.start > 0 && !NUMBER_WORDS.has(normWords[m.start - 1]) && fit(m.start - 1, m.end) >= m.score - 0.1) m.start--;
      if (m.end < words.length && fit(m.start, m.end + 1) >= m.score - 0.1) m.end++;
      delete m.phrases;
    }
    const ok = [...best.values()].filter(m => m.score >= threshold);
    // A drink whose words sit inside a longer good match comes after it: "diet coke" → Diet Coke before Coke,
    // "ginger beer" → Ginger Beer before Draft Beer, "gin in tonic" → Gin and Tonic before Tonic.
    for (const m of ok) m.inside = ok.some(o => o !== m && o.score >= 0.7 && o.start <= m.start && o.end >= m.end && o.end - o.start > m.end - m.start);
    ok.sort((a, b) => a.inside - b.inside || b.score - a.score || a.name.localeCompare(b.name));
    for (const m of ok) delete m.inside;
    return ok.slice(0, limit);
  }

  // Replace the matched words in text with the drink name.
  function apply(text, m) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    if (!words.length) return m.name;
    return [...words.slice(0, m.start), m.name, ...words.slice(m.end)].join(' ');
  }

  // True if the text already contains the drink name exactly where matched.
  function isExact(text, m) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    return words.slice(m.start, m.end).join(' ').toLowerCase() === m.name.toLowerCase();
  }

  const api = { match, apply, isExact, norm };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.DrinkMatch = api;
})(typeof window !== 'undefined' ? window : globalThis);
