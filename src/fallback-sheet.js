// Printable paper fallback sheet with the same fields as a request: time, section, side, item.
// Generated from the live config so the section→side legend always matches.
const cfg = require('./config');
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

module.exports = function fallbackSheet(req, res) {
  const c = cfg.getConfig();
  const legend = c.sections.map(s => `<li><b>${esc(s.label)}</b> (${esc(s.seats || '')}) → ${esc(c.sides[s.side].label)}</li>`).join('');
  const rows = Array.from({ length: 22 }, () => '<tr><td></td><td></td><td></td><td></td><td></td><td></td></tr>').join('');
  res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>ServTek paper fallback</title>
<style>
  @page { size: letter portrait; margin: 12mm; }
  body { font: 13px Arial, sans-serif; color: #000; background: #fff; margin: 0; }
  h1 { font-size: 20px; margin: 0 0 4px; } p { margin: 2px 0 8px; }
  ul { columns: 2; margin: 0 0 10px; padding-left: 18px; }
  table { width: 100%; border-collapse: collapse; } th, td { border: 1px solid #000; height: 26px; padding: 2px 6px; text-align: left; }
  th { background: #eee; } .print { margin: 10px 0; padding: 10px 16px; font-size: 16px; }
  @media print { .print { display: none; } }
</style></head><body>
<button class="print" onclick="window.print()">Print</button>
<h1>ServTek — paper fallback</h1>
<p>Use only if ServTek is down. One line per request. Payment stays in Toast. Night: ____________</p>
<ul>${legend}</ul>
<table><thead><tr><th style="width:12%">Time</th><th style="width:18%">Section</th><th style="width:16%">Side</th><th>Item</th><th style="width:12%">Done (time)</th><th style="width:10%">Initials</th></tr></thead>
<tbody>${rows}</tbody></table>
</body></html>`);
};
