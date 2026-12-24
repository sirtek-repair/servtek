// Small charts for the manager report, drawn by ServTek itself (no chart library, nothing downloaded).
// Horizontal bars are HTML so labels stay readable on phones; trend lines are SVG drawn at the box's real width.
(function () {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const mss = s => (s == null ? '—' : `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`);

  // rows: [{ label, sub, value, text, bad }]; opts: { max, target, targetLabel, fmt }
  function bars(rows, opts = {}) {
    if (!rows.length) return '<p class="note">not enough data yet.</p>';
    const max = Math.max(opts.max || 0, opts.target || 0, ...rows.map(r => r.value || 0)) || 1;
    const fmt = opts.fmt || (v => v);
    const tgt = opts.target ? `<span class="ch-target" style="left:${(opts.target / max) * 100}%" title="${esc(opts.targetLabel || 'target')}"></span>` : '';
    return `<div class="ch-bars">${rows.map(r => `<div class="ch-row" title="${esc(`${r.label}${r.sub ? ' · ' + r.sub : ''}: ${r.text ?? fmt(r.value)}`)}">
        <div class="ch-label"><b>${esc(r.label)}</b>${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</div>
        <div class="ch-track">${tgt}<span class="ch-bar ${r.bad ? 'bad' : ''}" style="width:${Math.max(1.5, ((r.value || 0) / max) * 100)}%"></span></div>
        <div class="ch-val">${esc(r.text ?? fmt(r.value))}</div>
      </div>`).join('')}</div>${opts.target ? `<p class="ch-key"><span class="ch-key-line"></span>${esc(opts.targetLabel || 'target')}</p>` : ''}`;
  }

  // A trend line in a box: points [{ x, y }] (y may be null); opts: { min, max, target, targetLabel, fmt, height }
  function line(box, points, opts = {}) {
    const W = Math.max(260, box.clientWidth || 600), H = opts.height || 170, L = 44, R = 12, T = 14, B = 26;
    const ys = points.map(p => p.y).filter(v => v != null);
    if (!ys.length) { box.innerHTML = '<p class="note">not enough data yet.</p>'; return; }
    const lo = opts.min ?? 0, raw = Math.max(opts.max ?? 0, opts.target ?? 0, ...ys) * (opts.max ? 1 : 1.15) || 1;
    const hi = opts.step ? Math.max(2, Math.ceil(raw / (2 * opts.step))) * 2 * opts.step : raw; // whole steps (e.g. minutes) so the axis reads 0:00 / 3:00 / 6:00
    const fmt = opts.fmt || (v => v);
    const x = i => L + (points.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (points.length - 1));
    const y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const grid = [0, 0.5, 1].map(f => { const v = lo + f * (hi - lo); return `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="ch-grid"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" class="ch-axis">${esc(fmt(v))}</text>`; }).join('');
    const tgt = opts.target != null ? `<line x1="${L}" x2="${W - R}" y1="${y(opts.target)}" y2="${y(opts.target)}" class="ch-tline"/>` : '';
    const segs = []; let cur = [];
    points.forEach((p, i) => { if (p.y == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(`${x(i)},${y(p.y)}`); });
    if (cur.length) segs.push(cur);
    // x labels: first and last always, others only where they don't touch a neighbour (widths estimated from length)
    const xLabels = () => {
      const lab = points.map((p, i) => { const w = String(p.x).length * 6.2 + 10; return { t: p.x, w, c: Math.min(Math.max(x(i), L + w / 2), W - R - w / 2) }; });
      const keep = [lab[0]], last = lab[lab.length - 1];
      for (const l of lab.slice(1, -1)) { const prev = keep[keep.length - 1]; if (l.c - l.w / 2 >= prev.c + prev.w / 2 && l.c + l.w / 2 <= last.c - last.w / 2) keep.push(l); }
      if (lab.length > 1) keep.push(last);
      return keep.map(l => `<text x="${l.c}" y="${H - 8}" text-anchor="middle" class="ch-axis">${esc(l.t)}</text>`).join('');
    };
    box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(opts.label || 'trend')}">${grid}${tgt}
      ${segs.map(s => `<polyline points="${s.join(' ')}" class="ch-line"/>`).join('')}
      ${points.map((p, i) => (p.y == null ? '' : `<g><circle cx="${x(i)}" cy="${y(p.y)}" r="${opts.target != null && p.bad ? 5 : 4}" class="ch-dot ${p.bad ? 'bad' : ''}"/><circle cx="${x(i)}" cy="${y(p.y)}" r="14" fill="transparent"><title>${esc(`${p.x}: ${fmt(p.y)}${p.n != null ? ` · ${p.n} requests` : ''}`)}</title></circle></g>`)).join('')}
      ${xLabels()}
    </svg>${opts.target != null ? `<p class="ch-key"><span class="ch-key-line"></span>${esc(opts.targetLabel || 'target')}</p>` : ''}`;
  }

  window.ServTekCharts = { bars, line, mss };
})();
