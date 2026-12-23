// ─── Custom Chart Renderer (sharp-based, no node-canvas) ──────────────────
// Replaces QuickChart entirely. Builds charts as hand-crafted SVG strings,
// then rasterizes to PNG via sharp (libvips). Chosen over node-canvas
// specifically because sharp ships true prebuilt binaries for Railway's
// Linux x64 target — no Cairo/Pango, no Dockerfile, no native compilation
// risk. Verified end-to-end before adoption (see KKG handoff doc — past
// canvas dependency issues on Railway were a known recurring pain point).
//
// FONT SETUP — REQUIRED: Railway containers ship with zero fonts installed
// by default, which causes all SVG <text> to render as empty tofu boxes
// (confirmed in production). Fixed by bundling DejaVu Sans (Bitstream Vera
// license — freely redistributable) directly in the repo and pointing
// librsvg/fontconfig at it via FONTCONFIG_PATH, set BEFORE sharp is first
// required anywhere in the process. This must stay in sync with the actual
// font files living in modules/fonts/ — do not remove that directory.

const path = require('path');
const fs   = require('fs');

// Must be set before sharp's first require triggers libvips/fontconfig
// initialization. Safe to set even if chart.js is required multiple times.
process.env.FONTCONFIG_PATH = path.join(__dirname, 'fonts');

const sharp = require('sharp');

// The PrimalGame logo used in every card header. Read once, not per card.
// A missing or broken file is logged once and the card is drawn without it.
const ICON_PATH = path.join(__dirname, 'assets', 'icon.png');
let iconFileCache;
let iconWarned = false;
function iconFile() {
  if (iconFileCache === undefined) {
    try { iconFileCache = fs.readFileSync(ICON_PATH); }
    catch (err) { iconFileCache = null; iconLoadFailed(err); }
  }
  return iconFileCache;
}
function iconLoadFailed(err) {
  if (iconWarned) return;
  iconWarned = true;
  console.error(`[chart] Card logo not drawn (${ICON_PATH}): ${err.message}`);
}

const WIDTH = 1200;
const HEIGHT = 600;
const PADDING = { top: 50, right: 40, bottom: 50, left: 60 };
const PLOT_W = WIDTH - PADDING.left - PADDING.right;
const PLOT_H = HEIGHT - PADDING.top - PADDING.bottom;

const PALETTE = ['#5865F2', '#57F287', '#FEE75C', '#EB459E', '#ED4245', '#9B59B6'];

// Canonical map colors — used across all chart and pie commands
const MAP_COLORS = {
  'Jungle':      '#2EA84A',   // darker green
  'Primal Park': '#C45FD4',   // purple pink
  'Canyon':      '#F07830',   // orange
  'Cavern':      '#4A8FE8',   // blue
};

function hexToRgb(hex) {
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Catmull-Rom to cubic Bezier conversion for smooth curves through all points
function smoothPath(points, maxY = Infinity, minY = -Infinity) {
  if (points.length < 2) return '';
  if (points.length === 2) {
    return `M ${points[0].x} ${points[0].y} L ${points[1].x} ${points[1].y}`;
  }
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i === 0 ? i : i - 1];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2 < points.length ? i + 2 : i + 1];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = Math.min(maxY, Math.max(minY, p1.y + (p2.y - p0.y) / 6));
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = Math.min(maxY, Math.max(minY, p2.y - (p3.y - p1.y) / 6));
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
  }
  return d;
}

/**
 * Build a multi-series line chart as a PNG buffer.
 * @param labels  array of x-axis labels
 * @param series  array of { label, data, color? }
 * @param title   chart title (top-left, bold)
 * @param overlayOpts  optional full-bleed overlay opts
 * @returns Promise<Buffer> PNG image buffer
 */
async function buildLineChartImage(labels, series, title, overlayOpts = null) {
  const isOverlay     = overlayOpts !== null;
  const isMulti       = series.length > 1;
  const topPadding    = isOverlay ? 90 : (isMulti ? (title ? 90 : 60) : 50);
  const bottomPadding = isOverlay ? 52 : 50;
  const padding = { top: topPadding, right: 44, bottom: bottomPadding, left: 64 };
  const plotH = HEIGHT - padding.top - bottomPadding;
  const plotW = WIDTH - padding.left - padding.right;

  const allValues = series.flatMap(s => s.data);
  const rawMax = Math.max(1, ...allValues);
  const yMax = Math.ceil(rawMax / 10) * 10 || 10;

  function xFor(i) {
    return padding.left + (labels.length > 1 ? (i / (labels.length - 1)) * plotW : plotW / 2);
  }
  function yFor(v) {
    return padding.top + plotH - (v / yMax) * plotH;
  }

  // ── Subtle atmospheric background gradient ────────────────────────────────
  // Single diagonal linear gradient — near-black to slightly cooler near-black.
  // Gives the chart depth without competing with the data colors.
  // The per-map ambientColors param is intentionally ignored here; map identity
  // comes from the line/fill colors, not the background.
  const ambientDefs  = `
    <linearGradient id="atmGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%"   stop-color="#111420" stop-opacity="1"/>
      <stop offset="100%" stop-color="#0a0b0d" stop-opacity="1"/>
    </linearGradient>`;
  const ambientRects = `<rect width="${WIDTH}" height="${HEIGHT}" fill="url(#atmGrad)"/>`;

  // ── Gridlines ─────────────────────────────────────────────────────────────
  const gridStep = yMax / 5;
  let gridlinesSvg = '';
  const baselineY = padding.top + plotH;
  gridlinesSvg += `<line x1="${padding.left}" y1="${baselineY.toFixed(2)}" x2="${WIDTH - padding.right}" y2="${baselineY.toFixed(2)}" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>`;
  for (let v = gridStep; v <= yMax; v += gridStep) {
    const y = yFor(v);
    gridlinesSvg += `<line x1="${padding.left}" y1="${y.toFixed(2)}" x2="${WIDTH - padding.right}" y2="${y.toFixed(2)}" stroke="rgba(255,255,255,0.04)" stroke-width="1" stroke-dasharray="4,5"/>`;
    gridlinesSvg += `<text x="${padding.left - 10}" y="${(y + 4).toFixed(2)}" fill="#3e4250" font-size="12" font-family="DejaVu Sans" text-anchor="end">${Math.round(v)}</text>`;
  }

  // ── X-axis labels ─────────────────────────────────────────────────────────
  const maxLabels = 14;
  const labelStep = Math.max(1, Math.ceil(labels.length / maxLabels));
  const xLabelY   = isOverlay ? HEIGHT - 50 : HEIGHT - 15;
  let xLabelsSvg = '';
  labels.forEach((label, i) => {
    if (i % labelStep !== 0 && i !== labels.length - 1) return;
    xLabelsSvg += `<text x="${xFor(i).toFixed(2)}" y="${xLabelY}" fill="#3e4250" font-size="12" font-family="DejaVu Sans" text-anchor="middle">${escapeXml(label)}</text>`;
  });

  // ── Series: fills + lines ─────────────────────────────────────────────────
  let defsSvg  = '';
  let fillsSvg = '';
  let linesSvg = '';

  series.forEach((s, idx) => {
    const color    = s.color || PALETTE[idx % PALETTE.length];
    const rgb      = hexToRgb(color);
    const gradId   = `grad${idx}`;
    const topAlpha = isMulti ? 0.16 : 0.40;

    defsSvg += `
      <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%"   stop-color="rgb(${rgb.r},${rgb.g},${rgb.b})" stop-opacity="${topAlpha}"/>
        <stop offset="60%"  stop-color="rgb(${rgb.r},${rgb.g},${rgb.b})" stop-opacity="${(topAlpha * 0.25).toFixed(3)}"/>
        <stop offset="100%" stop-color="rgb(${rgb.r},${rgb.g},${rgb.b})" stop-opacity="0"/>
      </linearGradient>`;

    const points   = s.data.map((v, i) => ({ x: xFor(i), y: yFor(v) }));
    const linePath = smoothPath(points, padding.top + plotH, padding.top);
    const fillPath = `${linePath} L ${xFor(s.data.length - 1).toFixed(2)} ${(padding.top + plotH).toFixed(2)} L ${xFor(0).toFixed(2)} ${(padding.top + plotH).toFixed(2)} Z`;

    fillsSvg += `<path d="${fillPath}" fill="url(#${gradId})"/>`;
    linesSvg += `<path d="${linePath}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`;
  });

  // ── Legend ────────────────────────────────────────────────────────────────
  let legendSvg = '';
  if (isMulti && !isOverlay) {
    let legendX = padding.left;
    const legendY = title ? 56 : 24;
    series.forEach((s, idx) => {
      const color     = s.color || PALETTE[idx % PALETTE.length];
      const labelText = escapeXml(s.label);
      legendSvg += `
        <line x1="${legendX}" y1="${legendY - 4}" x2="${legendX + 18}" y2="${legendY - 4}" stroke="${color}" stroke-width="2" stroke-linecap="round"/>
        <text x="${legendX + 26}" y="${legendY}" fill="#8b8fa8" font-size="13" font-family="DejaVu Sans">${labelText}</text>`;
      legendX += 26 + labelText.length * 7.2 + 20;
    });
  } else if (isMulti && isOverlay) {
    let legendX = padding.left;
    const legendY = 68;
    series.forEach((s, idx) => {
      const color     = s.color || PALETTE[idx % PALETTE.length];
      const labelText = escapeXml(s.label);
      legendSvg += `
        <line x1="${legendX}" y1="${legendY - 3}" x2="${legendX + 16}" y2="${legendY - 3}" stroke="${color}" stroke-width="2" stroke-linecap="round"/>
        <text x="${legendX + 23}" y="${legendY}" fill="#6b6e7a" font-size="12" font-family="DejaVu Sans">${labelText}</text>`;
      legendX += 23 + labelText.length * 6.8 + 18;
    });
  }

  const titleSvg = (!isOverlay && title)
    ? `<text x="30" y="32" fill="#e8e9eb" font-size="18" font-weight="bold" font-family="DejaVu Sans">${escapeXml(title)}</text>`
    : '';

  // ── Floating overlay ──────────────────────────────────────────────────────
  let overlaySvg = '';
  if (isOverlay) {
    const o           = overlayOpts;
    const accentColor = o.accentColor ?? '#5865F2';
    overlaySvg += `<rect width="${WIDTH}" height="3" fill="${accentColor}" opacity="0.9"/>`;
    if (o.title) {
      overlaySvg += `<text x="${padding.left}" y="32" fill="#e8e9eb" font-size="22" font-weight="bold" font-family="DejaVu Sans">${escapeXml(o.title)}</text>`;
    }
    if (o.subtitle) {
      overlaySvg += `<text x="${padding.left}" y="52" fill="#4a4e5a" font-size="13" font-family="DejaVu Sans">${escapeXml(o.subtitle)}</text>`;
    }
    const PILL_W   = 158;
    const PILL_H   = 58;
    const PILL_GAP = 8;
    const pills    = (o.stats ?? []).slice(0, 3);
    const totalPW  = pills.length * PILL_W + Math.max(0, pills.length - 1) * PILL_GAP;
    pills.forEach((s, i) => {
      const px  = WIDTH - padding.right - totalPW + i * (PILL_W + PILL_GAP);
      const py  = 14;
      const col = s.color || '#5865F2';
      overlaySvg += `
        <rect x="${px}" y="${py}" width="${PILL_W}" height="${PILL_H}" rx="6"
              fill="#0d0e10" fill-opacity="0.82" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
        <circle cx="${px + 14}" cy="${py + 18}" r="3.5" fill="${col}"/>
        <text x="${px + 25}" y="${py + 22}" fill="#6b6e7a" font-size="9.5"
              font-family="DejaVu Sans" letter-spacing="1.5">${escapeXml(s.label.toUpperCase())}</text>
        <text x="${px + 12}" y="${py + 47}" fill="#e8e9eb" font-size="19" font-weight="bold"
              font-family="DejaVu Sans">${escapeXml(String(s.value))}</text>`;
    });
    // Footer strip — frosted dark band full-width, sits over chart fills
    const FOOTER_STRIP_H = 36;
    const FOOTER_STRIP_Y = HEIGHT - FOOTER_STRIP_H;
    const footerTextY    = FOOTER_STRIP_Y + 23;
    overlaySvg += `<rect x="0" y="${FOOTER_STRIP_Y}" width="${WIDTH}" height="${FOOTER_STRIP_H}" fill="#080a0c" fill-opacity="0.78"/>`;
    overlaySvg += `<line x1="0" y1="${FOOTER_STRIP_Y}" x2="${WIDTH}" y2="${FOOTER_STRIP_Y}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>`;
    if (o.lookback) {
      overlaySvg += `<text x="${padding.left}" y="${footerTextY}" fill="#4a4e5a" font-size="12" font-family="DejaVu Sans">Lookback: ${escapeXml(o.lookback)} — UTC</text>`;
    }
    // PrimalGame badge — blurple pill + white text
    overlaySvg += `
      <circle cx="${WIDTH - padding.right - 84}" cy="${FOOTER_STRIP_Y + 18}" r="4" fill="#5865F2"/>
      <text x="${WIDTH - padding.right - 75}" y="${footerTextY}" fill="#72767d" font-size="12" font-family="DejaVu Sans">PrimalGame</text>`;
  }

  const CORNER_R = 14;
  const svg = `
<svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    ${ambientDefs}
    ${defsSvg}
  </defs>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="#0a0b0d"/>
  ${ambientRects}
  ${gridlinesSvg}
  ${fillsSvg}
  ${linesSvg}
  ${xLabelsSvg}
  ${titleSvg}
  ${legendSvg}
  ${overlaySvg}
</svg>`;

  if (isOverlay) {
    const flat = await sharp(Buffer.from(svg)).png().toBuffer();
    const maskBuffer = await sharp(Buffer.from(`
<svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${WIDTH}" height="${HEIGHT}" rx="${CORNER_R}" ry="${CORNER_R}" fill="white"/>
</svg>`)).png().toBuffer();
    return sharp(flat).composite([{ input: maskBuffer, blend: 'dest-in' }]).png().toBuffer();
  }

  return sharp(Buffer.from(svg)).png().toBuffer();
}


// Bucket round_logs rows into per-day counts per map.
// Unchanged from the QuickChart-era version — schema-compatible.
function bucketRoundsByMap(rows, startDate, endDate, bucketMs = 24 * 60 * 60 * 1000) {
  const startMs = startDate.getTime();
  const endMs = endDate.getTime();
  const numBuckets = Math.max(1, Math.ceil((endMs - startMs) / bucketMs));

  const perMap = new Map();

  for (const row of rows) {
    if (!row.map) continue;
    const ts = new Date(row.played_at).getTime();
    if (ts < startMs || ts >= endMs) continue;
    const idx = Math.min(numBuckets - 1, Math.floor((ts - startMs) / bucketMs));
    if (!perMap.has(row.map)) perMap.set(row.map, new Array(numBuckets).fill(0));
    perMap.get(row.map)[idx]++;
  }

  const labels = [];
  for (let i = 0; i < numBuckets; i++) {
    const bucketStart = new Date(startMs + i * bucketMs);
    if (bucketMs >= 24 * 60 * 60 * 1000) {
      labels.push(`${bucketStart.getMonth() + 1}/${bucketStart.getDate()}`);
    } else {
      labels.push(bucketStart.toLocaleTimeString('en-US', { hour: 'numeric' }));
    }
  }

  const series = [...perMap.entries()].map(([map, data]) => ({ label: map, data }));
  return { labels, series };
}

/**
 * Build a dual-axis composite chart: grey bars (left axis, e.g. total
 * rounds played) in the background, one or more smoothed gradient lines
 * (right axis, e.g. map popularity) drawn on top. Matches Statbot's
 * Members/Messages chart pattern (bars = raw volume, lines = derived/
 * smoothed metrics). Supports multiple lines sharing the right axis.
 *
 * @param labels     array of x-axis labels
 * @param barData    array of numbers for the background bar chart (left axis)
 * @param barLabel   legend label for the bar series
 * @param lineSeries array of { label, data, color? } — one or more lines,
 *                   all sharing the right axis. Colors default to PALETTE.
 * @param title      chart title
 * @returns Promise<Buffer> PNG image buffer
 */
async function buildDualAxisChartImage(labels, barData, barLabel, lineSeries, title, overlayOpts = null) {
  const isOverlay     = overlayOpts !== null;
  const bottomPadding = isOverlay ? 52 : 50;
  const padding = { top: 90, right: 64, bottom: bottomPadding, left: 64 };
  const plotW = WIDTH - padding.left - padding.right;
  const plotH = HEIGHT - padding.top - bottomPadding;

  const leftMax = Math.ceil(Math.max(1, ...barData) / 10) * 10 || 10;
  const allLineValues = lineSeries.flatMap(s => s.data);
  const lineMax = Math.max(1, ...allLineValues);
  const rightMax = Math.ceil(lineMax / 10) * 10 || 10;

  function xFor(i) {
    return padding.left + (labels.length > 1 ? (i / (labels.length - 1)) * plotW : plotW / 2);
  }
  function yForLeft(v)  { return padding.top + plotH - (v / leftMax)  * plotH; }
  function yForRight(v) { return padding.top + plotH - (v / rightMax) * plotH; }

  // ── Subtle atmospheric background gradient ────────────────────────────────
  const ambientDefs2  = `
    <linearGradient id="atmGrad2" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%"   stop-color="#111420" stop-opacity="1"/>
      <stop offset="100%" stop-color="#0a0b0d" stop-opacity="1"/>
    </linearGradient>`;
  const ambientRects2 = `<rect width="${WIDTH}" height="${HEIGHT}" fill="url(#atmGrad2)"/>`;

  // ── Background bars ───────────────────────────────────────────────────────
  const barWidth = (plotW / labels.length) * 0.6;
  let barsSvg = '';
  barData.forEach((v, i) => {
    const x = xFor(i) - barWidth / 2;
    const y = yForLeft(v);
    const h = (padding.top + plotH) - y;
    barsSvg += `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barWidth.toFixed(2)}" height="${h.toFixed(2)}" fill="rgba(255,255,255,0.08)" rx="2"/>`;
  });

  // ── Foreground lines ──────────────────────────────────────────────────────
  const isMultiLine = lineSeries.length > 1;
  let defsSvg  = '';
  let fillsSvg = '';
  let linesSvg = '';

  lineSeries.forEach((s, idx) => {
    const color    = s.color || PALETTE[idx % PALETTE.length];
    const rgb      = hexToRgb(color);
    const gradId   = `dualGrad${idx}`;
    const topAlpha = isMultiLine ? 0.16 : 0.40;

    defsSvg += `
      <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%"   stop-color="rgb(${rgb.r},${rgb.g},${rgb.b})" stop-opacity="${topAlpha}"/>
        <stop offset="60%"  stop-color="rgb(${rgb.r},${rgb.g},${rgb.b})" stop-opacity="${(topAlpha * 0.25).toFixed(3)}"/>
        <stop offset="100%" stop-color="rgb(${rgb.r},${rgb.g},${rgb.b})" stop-opacity="0"/>
      </linearGradient>`;

    const points   = s.data.map((v, i) => ({ x: xFor(i), y: yForRight(v) }));
    const linePath = smoothPath(points, padding.top + plotH, padding.top);
    const fillPath = `${linePath} L ${xFor(s.data.length - 1).toFixed(2)} ${(padding.top + plotH).toFixed(2)} L ${xFor(0).toFixed(2)} ${(padding.top + plotH).toFixed(2)} Z`;
    fillsSvg += `<path d="${fillPath}" fill="url(#${gradId})"/>`;
    linesSvg += `<path d="${linePath}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`;
  });

  // ── Gridlines ─────────────────────────────────────────────────────────────
  const gridStep  = rightMax / 5;
  const dualBaseY = padding.top + plotH;
  let gridSvg = '';
  gridSvg += `<line x1="${padding.left}" y1="${dualBaseY.toFixed(2)}" x2="${WIDTH - padding.right}" y2="${dualBaseY.toFixed(2)}" stroke="rgba(255,255,255,0.08)" stroke-width="1"/>`;
  for (let v = gridStep; v <= rightMax; v += gridStep) {
    const y = yForRight(v);
    gridSvg += `<line x1="${padding.left}" y1="${y.toFixed(2)}" x2="${WIDTH - padding.right}" y2="${y.toFixed(2)}" stroke="rgba(255,255,255,0.04)" stroke-width="1" stroke-dasharray="4,5"/>`;
  }

  // ── Axis labels ───────────────────────────────────────────────────────────
  const leftStep = leftMax / 5;
  let leftAxisSvg = '';
  for (let v = 0; v <= leftMax; v += leftStep) {
    const y = yForLeft(v);
    leftAxisSvg += `<text x="${padding.left - 10}" y="${(y + 4).toFixed(2)}" fill="#3e4250" font-size="12" font-family="DejaVu Sans" text-anchor="end">${Math.round(v)}</text>`;
  }
  let rightAxisSvg = '';
  for (let v = 0; v <= rightMax; v += gridStep) {
    const y = yForRight(v);
    rightAxisSvg += `<text x="${WIDTH - padding.right + 8}" y="${(y + 4).toFixed(2)}" fill="#3e4250" font-size="11" font-family="DejaVu Sans" text-anchor="start">${Math.round(v)}</text>`;
  }

  const maxLabels = 14;
  const labelStep = Math.max(1, Math.ceil(labels.length / maxLabels));
  const xLabelY2  = isOverlay ? HEIGHT - 50 : HEIGHT - 15;
  let xLabelsSvg = '';
  labels.forEach((label, i) => {
    if (i % labelStep !== 0 && i !== labels.length - 1) return;
    xLabelsSvg += `<text x="${xFor(i).toFixed(2)}" y="${xLabelY2}" fill="#3e4250" font-size="12" font-family="DejaVu Sans" text-anchor="middle">${escapeXml(label)}</text>`;
  });

  // ── Legend ────────────────────────────────────────────────────────────────
  const legendY      = isOverlay ? 68 : (title ? 56 : 24);
  const barLabelText = escapeXml(barLabel);
  const legendStartX = isOverlay ? padding.left : 48;
  let legendX = legendStartX + barLabelText.length * 6.8 + 22;
  const dotCX = isOverlay ? padding.left - 14 : 35;
  let legendSvg = `
    <circle cx="${dotCX}" cy="${legendY - 5}" r="3.5" fill="rgba(255,255,255,0.18)"/>
    <text x="${legendStartX}" y="${legendY}" fill="${isOverlay ? '#6b6e7a' : '#8b8fa8'}" font-size="${isOverlay ? '12' : '13'}" font-family="DejaVu Sans">${barLabelText}</text>`;

  lineSeries.forEach((s, idx) => {
    const color     = s.color || PALETTE[idx % PALETTE.length];
    const labelText = escapeXml(s.label);
    legendSvg += `
      <line x1="${legendX}" y1="${legendY - 3}" x2="${legendX + 16}" y2="${legendY - 3}" stroke="${color}" stroke-width="2" stroke-linecap="round"/>
      <text x="${legendX + 22}" y="${legendY}" fill="${isOverlay ? '#6b6e7a' : '#8b8fa8'}" font-size="${isOverlay ? '12' : '13'}" font-family="DejaVu Sans">${labelText}</text>`;
    legendX += 22 + labelText.length * 6.8 + 18;
  });

  const titleSvg = (!isOverlay && title)
    ? `<text x="30" y="32" fill="#e8e9eb" font-size="18" font-weight="bold" font-family="DejaVu Sans">${escapeXml(title)}</text>`
    : '';

  // ── Overlay ───────────────────────────────────────────────────────────────
  let overlaySvg2 = '';
  if (isOverlay) {
    const o           = overlayOpts;
    const accentColor = o.accentColor ?? '#5865F2';
    overlaySvg2 += `<rect width="${WIDTH}" height="3" fill="${accentColor}" opacity="0.9"/>`;
    if (o.title) {
      overlaySvg2 += `<text x="${padding.left}" y="32" fill="#e8e9eb" font-size="22" font-weight="bold" font-family="DejaVu Sans">${escapeXml(o.title)}</text>`;
    }
    if (o.subtitle) {
      overlaySvg2 += `<text x="${padding.left}" y="52" fill="#4a4e5a" font-size="13" font-family="DejaVu Sans">${escapeXml(o.subtitle)}</text>`;
    }
    const PILL_W   = 158;
    const PILL_H   = 58;
    const PILL_GAP = 8;
    const pills    = (o.stats ?? []).slice(0, 3);
    const totalPW  = pills.length * PILL_W + Math.max(0, pills.length - 1) * PILL_GAP;
    pills.forEach((s, i) => {
      const px  = WIDTH - padding.right - totalPW + i * (PILL_W + PILL_GAP);
      const py  = 14;
      const col = s.color || '#5865F2';
      overlaySvg2 += `
        <rect x="${px}" y="${py}" width="${PILL_W}" height="${PILL_H}" rx="6"
              fill="#0d0e10" fill-opacity="0.82" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
        <circle cx="${px + 14}" cy="${py + 18}" r="3.5" fill="${col}"/>
        <text x="${px + 25}" y="${py + 22}" fill="#6b6e7a" font-size="9.5"
              font-family="DejaVu Sans" letter-spacing="1.5">${escapeXml(s.label.toUpperCase())}</text>
        <text x="${px + 12}" y="${py + 47}" fill="#e8e9eb" font-size="19" font-weight="bold"
              font-family="DejaVu Sans">${escapeXml(String(s.value))}</text>`;
    });
    const FOOTER_STRIP_H2 = 36;
    const FOOTER_STRIP_Y2 = HEIGHT - FOOTER_STRIP_H2;
    const footerTextY2    = FOOTER_STRIP_Y2 + 23;
    overlaySvg2 += `<rect x="0" y="${FOOTER_STRIP_Y2}" width="${WIDTH}" height="${FOOTER_STRIP_H2}" fill="#080a0c" fill-opacity="0.78"/>`;
    overlaySvg2 += `<line x1="0" y1="${FOOTER_STRIP_Y2}" x2="${WIDTH}" y2="${FOOTER_STRIP_Y2}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>`;
    if (o.lookback) {
      overlaySvg2 += `<text x="${padding.left}" y="${footerTextY2}" fill="#4a4e5a" font-size="12" font-family="DejaVu Sans">Lookback: ${escapeXml(o.lookback)} — UTC</text>`;
    }
    overlaySvg2 += `
      <circle cx="${WIDTH - padding.right - 84}" cy="${FOOTER_STRIP_Y2 + 18}" r="4" fill="#5865F2"/>
      <text x="${WIDTH - padding.right - 75}" y="${footerTextY2}" fill="#72767d" font-size="12" font-family="DejaVu Sans">PrimalGame</text>`;
  }

  const CORNER_R2 = 14;
  const svg = `
<svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    ${ambientDefs2}
    ${defsSvg}
  </defs>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="#0a0b0d"/>
  ${ambientRects2}
  ${gridSvg}
  ${barsSvg}
  ${fillsSvg}
  ${linesSvg}
  ${leftAxisSvg}
  ${rightAxisSvg}
  ${xLabelsSvg}
  ${titleSvg}
  ${legendSvg}
  ${overlaySvg2}
</svg>`;

  if (isOverlay) {
    const flat = await sharp(Buffer.from(svg)).png().toBuffer();
    const maskBuffer = await sharp(Buffer.from(`
<svg width="${WIDTH}" height="${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${WIDTH}" height="${HEIGHT}" rx="${CORNER_R2}" ry="${CORNER_R2}" fill="white"/>
</svg>`)).png().toBuffer();
    return sharp(flat).composite([{ input: maskBuffer, blend: 'dest-in' }]).png().toBuffer();
  }

  return sharp(Buffer.from(svg)).png().toBuffer();
}


/**
 * Wrap a chart PNG buffer in a Statbot-style branded card.
 *
 * Card anatomy  (top → bottom):
 *   Header  90px — game icon + title/subtitle + stat callout boxes
 *   Chart  auto  — chartBuffer composited here (typically 600px)
 *   Footer  40px — lookback period (left)  +  PrimalGame branding (right)
 *
 * Icon loaded from modules/assets/icon.png — text-only header if missing.
 *
 * @param {Buffer} chartBuffer  PNG from buildLineChartImage / buildDualAxisChartImage
 * @param {object} opts
 *   title    {string}  bold header title
 *   subtitle {string}  smaller subheading  e.g. "Primal Pursuit · Maps"
 *   stats    {Array}   up to 3 × { label, value, color? } callout boxes
 *   lookback {string}  footer left text  e.g. "Past 14 Days"
 * @returns {Promise<Buffer>} RGBA PNG with rounded corners
 */
async function buildChartCard(chartBuffer, {
  title    = '',
  subtitle = '',
  stats    = [],
  lookback = '',
} = {}) {
  const CARD_W   = 1200;
  const HEADER_H = 90;
  const FOOTER_H = 40;
  const CORNER_R = 14;
  const ICON_SZ  = 64;
  const ICON_X   = 14;
  const ICON_Y   = 13;

  const { height: CHART_H } = await sharp(chartBuffer).metadata();
  const CARD_H   = HEADER_H + CHART_H + FOOTER_H;
  const FOOTER_Y = HEADER_H + CHART_H;

  // ── Icon: load → resize → round corners ─────────────────────────────────
  let iconBuffer = null;
  try {
    const raw = await sharp(iconFile())
      .resize(ICON_SZ, ICON_SZ, { fit: 'cover' })
      .png()
      .toBuffer();
    const iconMask = await sharp(Buffer.from(
      `<svg width="${ICON_SZ}" height="${ICON_SZ}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${ICON_SZ}" height="${ICON_SZ}" rx="10" fill="white"/></svg>`
    )).png().toBuffer();
    iconBuffer = await sharp(raw)
      .composite([{ input: iconMask, blend: 'dest-in' }])
      .png()
      .toBuffer();
  } catch (err) { iconLoadFailed(err); } // card is drawn without the logo

  // ── Stat callout boxes (right side of header) ────────────────────────────
  const BOX_W   = 160;
  const BOX_H   = 62;
  const BOX_GAP = 10;
  const BOX_Y   = Math.round((HEADER_H - BOX_H) / 2);
  const capped  = stats.slice(0, 3);
  const totalBW = capped.length * BOX_W + Math.max(0, capped.length - 1) * BOX_GAP;
  let statBoxesSvg = '';
  capped.forEach((s, i) => {
    const bx  = CARD_W - 14 - totalBW + i * (BOX_W + BOX_GAP);
    const col = s.color || '#5865F2';
    statBoxesSvg += `
      <rect x="${bx}" y="${BOX_Y}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#111214"/>
      <circle cx="${bx + 16}" cy="${BOX_Y + 20}" r="4.5" fill="${col}"/>
      <text x="${bx + 28}" y="${BOX_Y + 24}"
            fill="#b5b9bf" font-size="13" font-family="DejaVu Sans">${escapeXml(s.label)}</text>
      <text x="${bx + 14}" y="${BOX_Y + 50}"
            fill="#e8e9eb" font-size="20" font-weight="bold"
            font-family="DejaVu Sans">${escapeXml(String(s.value))}</text>`;
  });

  // ── Header text ──────────────────────────────────────────────────────────
  const textX      = iconBuffer ? ICON_X + ICON_SZ + 14 : 20;
  const titleEl    = title
    ? `<text x="${textX}" y="42" fill="#e8e9eb" font-size="20" font-weight="bold"
             font-family="DejaVu Sans">${escapeXml(title)}</text>`
    : '';
  const subtitleEl = subtitle
    ? `<text x="${textX}" y="63" fill="#b5b9bf" font-size="14"
             font-family="DejaVu Sans">${escapeXml(subtitle)}</text>`
    : '';

  // ── Footer ───────────────────────────────────────────────────────────────
  const ftY        = FOOTER_Y + 26;
  const footerLeft = lookback
    ? `<text x="20" y="${ftY}" fill="#72767d" font-size="13"
             font-family="DejaVu Sans">Lookback: ${escapeXml(lookback)} — UTC</text>`
    : '';
  const footerRight = `
    <circle cx="${CARD_W - 98}" cy="${FOOTER_Y + 20}" r="5" fill="#5865F2"/>
    <text x="${CARD_W - 88}" y="${ftY}" fill="#72767d" font-size="13"
          font-family="DejaVu Sans">PrimalGame</text>`;

  // ── Card SVG skeleton ────────────────────────────────────────────────────
  const cardSvg = `
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${HEADER_H}" fill="#232428"/>
  <rect y="${HEADER_H}" width="${CARD_W}" height="${CHART_H}" fill="#2b2d31"/>
  <rect y="${FOOTER_Y}" width="${CARD_W}" height="${FOOTER_H}" fill="#1e1f22"/>
  <line x1="0" y1="${HEADER_H}" x2="${CARD_W}" y2="${HEADER_H}"
        stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  <line x1="0" y1="${FOOTER_Y}" x2="${CARD_W}" y2="${FOOTER_Y}"
        stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  ${statBoxesSvg}
  ${titleEl}
  ${subtitleEl}
  ${footerLeft}
  ${footerRight}
</svg>`;

  // ── Composite skeleton + chart + icon ────────────────────────────────────
  const composites = [{ input: chartBuffer, top: HEADER_H, left: 0 }];
  if (iconBuffer) composites.push({ input: iconBuffer, top: ICON_Y, left: ICON_X });

  const flat = await sharp(Buffer.from(cardSvg))
    .composite(composites)
    .png()
    .toBuffer();

  // ── Rounded corners via dest-in mask ─────────────────────────────────────
  const maskBuffer = await sharp(Buffer.from(`
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${CARD_H}" rx="${CORNER_R}" ry="${CORNER_R}" fill="white"/>
</svg>`)).png().toBuffer();

  return sharp(flat)
    .composite([{ input: maskBuffer, blend: 'dest-in' }])
    .png()
    .toBuffer();
}

/**
 * Render a branded data panel card (no chart — pure stats grid).
 *
 * Same header/footer structure as buildChartCard. The body is a
 * grid of dark rounded panels, auto-sized to content.
 *
 * @param {object} opts
 *   title    {string}   header title (item name)
 *   subtitle {string}   header subtitle (category · server)
 *   stats    {Array}    up to 3 × { label, value, color? } — header callout boxes
 *   lookback {string}   footer left text
 *   panels   {Array}    body panels × { title, lines: string[], color?: hex }
 *                       color adds a left accent bar (e.g. green=won, red=lost)
 *   note     {string}   optional muted note below panels (significance, caveats)
 * @returns {Promise<Buffer>} RGBA PNG with rounded corners
 */
async function buildStatCard({
  title    = '',
  subtitle = '',
  stats    = [],
  lookback = '',
  panels   = [],
  note     = '',
} = {}) {
  const CARD_W        = 900;
  const HEADER_H      = 90;
  const FOOTER_H      = 40;
  const CORNER_R      = 14;
  const ICON_SZ       = 48;
  const ICON_X        = 14;
  const ICON_Y        = 21;
  const BODY_PAD      = 32;
  const PANEL_GAP     = 16;
  const PANELS_PER_ROW = 2;

  // Panel height auto-sizes to tallest content in any panel
  const maxLines = panels.length > 0 ? Math.max(...panels.map(p => p.lines.length)) : 1;
  const PANEL_H  = 48 + maxLines * 30;        // 1-line=78px, 2=108px, 3=138px
  const PANEL_W  = Math.floor(
    (CARD_W - 2 * BODY_PAD - (PANELS_PER_ROW - 1) * PANEL_GAP) / PANELS_PER_ROW
  );                                           // ≈ 373px

  const numRows       = Math.ceil(panels.length / PANELS_PER_ROW);
  const panelsBlockH  = numRows * PANEL_H + Math.max(0, numRows - 1) * PANEL_GAP;
  const noteBlockH    = note ? PANEL_GAP + Math.max(1, Math.ceil(note.length / Math.floor((CARD_W - 2 * BODY_PAD) / 7.2))) * 20 : 0;
  const BODY_H        = BODY_PAD + panelsBlockH + noteBlockH + BODY_PAD;

  const CARD_H   = HEADER_H + BODY_H + FOOTER_H;
  const FOOTER_Y = HEADER_H + BODY_H;

  // ── Icon ─────────────────────────────────────────────────────────────
  let iconBuffer = null;
  try {
    const raw = await sharp(iconFile())
      .resize(ICON_SZ, ICON_SZ, { fit: 'cover' })
      .png()
      .toBuffer();
    const iconMask = await sharp(Buffer.from(
      `<svg width="${ICON_SZ}" height="${ICON_SZ}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${ICON_SZ}" height="${ICON_SZ}" rx="10" fill="white"/></svg>`
    )).png().toBuffer();
    iconBuffer = await sharp(raw)
      .composite([{ input: iconMask, blend: 'dest-in' }])
      .png()
      .toBuffer();
  } catch (err) { iconLoadFailed(err); } // card is drawn without the logo

  // ── Header stat boxes ────────────────────────────────────────────────
  const BOX_W   = 160;
  const BOX_H   = 62;
  const BOX_GAP = 10;
  const BOX_Y   = Math.round((HEADER_H - BOX_H) / 2);
  const capped  = stats.slice(0, 3);
  const totalBW = capped.length * BOX_W + Math.max(0, capped.length - 1) * BOX_GAP;
  let statBoxesSvg = '';
  capped.forEach((s, i) => {
    const bx  = CARD_W - 14 - totalBW + i * (BOX_W + BOX_GAP);
    const col = s.color || '#5865F2';
    statBoxesSvg += `
      <rect x="${bx}" y="${BOX_Y}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#111214"/>
      <circle cx="${bx + 16}" cy="${BOX_Y + 20}" r="4.5" fill="${col}"/>
      <text x="${bx + 28}" y="${BOX_Y + 24}"
            fill="#b5b9bf" font-size="13" font-family="DejaVu Sans">${escapeXml(s.label)}</text>
      <text x="${bx + 14}" y="${BOX_Y + 55}"
            fill="${col}" font-size="28" font-weight="bold"
            font-family="DejaVu Sans">${escapeXml(String(s.value))}</text>`;
  });

  // ── Header text ──────────────────────────────────────────────────────
  const textX      = iconBuffer ? ICON_X + ICON_SZ + 14 : 20;
  const titleEl    = title
    ? `<text x="${textX}" y="42" fill="#e8e9eb" font-size="20" font-weight="bold"
             font-family="DejaVu Sans">${escapeXml(title)}</text>`
    : '';
  const subtitleEl = subtitle
    ? `<text x="${textX}" y="63" fill="#b5b9bf" font-size="14"
             font-family="DejaVu Sans">${escapeXml(subtitle)}</text>`
    : '';

  // ── Body panels ──────────────────────────────────────────────────────
  const bodyStartY = HEADER_H + BODY_PAD;
  let panelsSvg    = '';

  panels.forEach((panel, i) => {
    const row        = Math.floor(i / PANELS_PER_ROW);
    const col        = i % PANELS_PER_ROW;
    const isOrphan   = panels.length % PANELS_PER_ROW !== 0 && i === panels.length - 1;
    const panelWidth = isOrphan ? CARD_W - 2 * BODY_PAD : PANEL_W;
    const px         = BODY_PAD + col * (PANEL_W + PANEL_GAP);
    const py         = bodyStartY + row * (PANEL_H + PANEL_GAP);
    const accent     = panel.color || null;

    panelsSvg += `<rect x="${px}" y="${py}" width="${panelWidth}" height="${PANEL_H}" rx="8" fill="#2b2d31" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>`;

    if (accent) {
      panelsSvg += `<rect x="${px}" y="${py}" width="6" height="${PANEL_H}" rx="2" fill="${accent}"/>`;
    }

    const textStartX = px + (accent ? 20 : 16);

    const panelIcon = null;

    panelsSvg += `
      <text x="${textStartX}" y="${py + 26}"
            fill="#e8e9eb" font-size="18" font-weight="bold" font-family="DejaVu Sans">${escapeXml(panel.title)}</text>`;

    if (panel.subtitle) {
      panelsSvg += `
        <text x="${textStartX + 8 + panel.title.length * 10.5}" y="${py + 26}"
              fill="#72767d" font-size="13" font-family="DejaVu Sans">${escapeXml(panel.subtitle)}</text>`;
    }

    if (panelIcon) {
      panelsSvg += `
        <text x="${px + panelWidth - 16}" y="${py + 26}"
              fill="#72767d" font-size="14" font-family="DejaVu Sans"
              text-anchor="end">${escapeXml(panelIcon)}</text>`;
    }

    const isHero = panel.lines.length === 1 && !panel.lines[0].includes(': ');
    if (isHero) {
      // Center hero content in the space BELOW the title (title takes ~32px)
      const TITLE_H = 32;
      const availH  = PANEL_H - TITLE_H;
      const centerY = py + TITLE_H + Math.floor(availH / 2);

      const heroMatch = panel.lines[0].match(/^(.+?)\s+\((\d+.+?)\)$/);
      if (heroMatch) {
        const heroName  = heroMatch[1];
        const heroCount = `(${heroMatch[2]})`;
        panelsSvg += `
          <text x="${textStartX}" y="${centerY + 4}"
                fill="#e8e9eb" font-size="22" font-weight="bold"
                font-family="DejaVu Sans">${escapeXml(heroName)}</text>
          <text x="${textStartX}" y="${centerY + 22}"
                fill="#72767d" font-size="13"
                font-family="DejaVu Sans">${escapeXml(heroCount)}</text>`;
      } else {
        panelsSvg += `
          <text x="${textStartX}" y="${centerY + 8}"
                fill="#e8e9eb" font-size="22" font-weight="bold"
                font-family="DejaVu Sans">${escapeXml(panel.lines[0])}</text>`;
      }
    } else {
      panel.lines.forEach((line, li) => {
        const rowY = py + 38 + li * 30;
        const rowH = 26;
        panelsSvg += `<rect x="${px + 8}" y="${rowY}" width="${panelWidth - 16}" height="${rowH}" rx="5" fill="#111214"/>`;
        if (line.includes(': ')) {
          const colonIdx = line.indexOf(': ');
          const key      = line.slice(0, colonIdx);
          const val      = line.slice(colonIdx + 2);
          panelsSvg += `
            <text x="${textStartX + 4}" y="${rowY + 18}"
                  fill="#9b9ea4" font-size="13" font-family="DejaVu Sans">${escapeXml(key)}</text>
            <text x="${px + panelWidth - 16}" y="${rowY + 18}"
                  fill="#e8e9eb" font-size="15" font-weight="bold" font-family="DejaVu Sans"
                  text-anchor="end">${escapeXml(val)}</text>`;
        } else {
          panelsSvg += `
            <text x="${textStartX + 4}" y="${rowY + 18}"
                  fill="#e8e9eb" font-size="15" font-family="DejaVu Sans">${escapeXml(line)}</text>`;
        }
      });
    }
  });

  // ── Note line (word-wrapped) ───────────────────────────────────────────
  let noteSvg = '';
  if (note) {
    const avgCharW   = 7.2;
    const maxChars   = Math.floor((CARD_W - 2 * BODY_PAD) / avgCharW);
    const words      = note.split(' ');
    const noteLines  = [];
    let   current    = '';
    for (const word of words) {
      const test = current ? `${current} ${word}` : word;
      if (test.length <= maxChars) { current = test; }
      else { if (current) noteLines.push(current); current = word; }
    }
    if (current) noteLines.push(current);

    noteLines.forEach((line, i) => {
      noteSvg += `
        <text x="${BODY_PAD}" y="${bodyStartY + panelsBlockH + PANEL_GAP + 16 + i * 20}"
              fill="#72767d" font-size="13" font-family="DejaVu Sans">${escapeXml(line)}</text>`;
    });
  }

  // ── Footer ────────────────────────────────────────────────────────────
  const ftY        = FOOTER_Y + 26;
  const footerLeft = lookback
    ? `<text x="20" y="${ftY}" fill="#72767d" font-size="13"
             font-family="DejaVu Sans">Lookback: ${escapeXml(lookback)} — UTC</text>`
    : '';
  const footerRight = `
    <rect x="${CARD_W - 118}" y="${FOOTER_Y + 10}" width="28" height="20" rx="5" fill="#5865F2"/>
    <text x="${CARD_W - 104}" y="${FOOTER_Y + 24}" fill="white" font-size="11" font-weight="bold"
          font-family="DejaVu Sans" text-anchor="middle">PG</text>
    <text x="${CARD_W - 84}" y="${ftY}" fill="#72767d" font-size="13"
          font-family="DejaVu Sans">PrimalGame</text>`;

  // ── Card SVG ──────────────────────────────────────────────────────────
  const cardSvg = `
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${HEADER_H}" fill="#1e2024"/>
  <rect y="${HEADER_H}" width="${CARD_W}" height="${BODY_H}" fill="#15171a"/>
  <rect y="${FOOTER_Y}" width="${CARD_W}" height="${FOOTER_H}" fill="#0e0f11"/>
  <line x1="0" y1="${HEADER_H}" x2="${CARD_W}" y2="${HEADER_H}"
        stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  <line x1="0" y1="${FOOTER_Y}" x2="${CARD_W}" y2="${FOOTER_Y}"
        stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  ${statBoxesSvg}
  ${titleEl}
  ${subtitleEl}
  ${panelsSvg}
  ${noteSvg}
  ${footerLeft}
  ${footerRight}
</svg>`;

  // ── Composite + rounded corners ───────────────────────────────────────
  const composites = [];
  if (iconBuffer) composites.push({ input: iconBuffer, top: ICON_Y, left: ICON_X });

  const flat = composites.length > 0
    ? await sharp(Buffer.from(cardSvg)).composite(composites).png().toBuffer()
    : await sharp(Buffer.from(cardSvg)).png().toBuffer();

  const maskBuffer = await sharp(Buffer.from(`
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${CARD_H}" rx="${CORNER_R}" ry="${CORNER_R}" fill="white"/>
</svg>`)).png().toBuffer();

  return sharp(flat)
    .composite([{ input: maskBuffer, blend: 'dest-in' }])
    .png()
    .toBuffer();
}

// ── Donut chart helpers ───────────────────────────────────────────────────────
function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = (angleDeg - 90) * Math.PI / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function donutSegmentPath(cx, cy, outerR, innerR, startDeg, endDeg) {
  const o1   = polarToCartesian(cx, cy, outerR, startDeg);
  const o2   = polarToCartesian(cx, cy, outerR, endDeg);
  const i1   = polarToCartesian(cx, cy, innerR, endDeg);
  const i2   = polarToCartesian(cx, cy, innerR, startDeg);
  const large = (endDeg - startDeg) > 180 ? 1 : 0;
  return [
    `M ${o1.x.toFixed(2)} ${o1.y.toFixed(2)}`,
    `A ${outerR} ${outerR} 0 ${large} 1 ${o2.x.toFixed(2)} ${o2.y.toFixed(2)}`,
    `L ${i1.x.toFixed(2)} ${i1.y.toFixed(2)}`,
    `A ${innerR} ${innerR} 0 ${large} 0 ${i2.x.toFixed(2)} ${i2.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

/**
 * Branded donut chart card.
 * Left panel: ranked list. Right panel: donut + legend.
 *
 * @param {object} opts
 *   title       {string}  header title
 *   subtitle    {string}  header subtitle
 *   stats       {Array}   up to 3 × { label, value, color? } callout boxes
 *   lookback    {string}  footer left text
 *   segments    {Array}   [{ label, value, color? }] sorted descending
 *   centerLabel {string}  text in donut hole — use \n to split two lines
 * @returns {Promise<Buffer>} RGBA PNG with rounded corners
 */
async function buildPieCard({
  title       = '',
  subtitle    = '',
  stats       = [],
  lookback    = '',
  segments    = [],
  centerLabel = '',
} = {}) {
  const CARD_W   = 1200;
  const HEADER_H = 90;
  const FOOTER_H = 40;
  const BODY_H   = 400;
  const CORNER_R = 14;
  const ICON_SZ  = 48;
  const ICON_X   = 14;
  const ICON_Y   = 21;
  const CARD_H   = HEADER_H + BODY_H + FOOTER_H;
  const FOOTER_Y = HEADER_H + BODY_H;

  const LIST_PAD = 24;
  const LIST_W   = 350;
  const ROW_H    = 30;
  const ROW_GAP  = 5;

  const OUTER_R   = 155;
  const INNER_R   = 93;
  const DIVIDER_X = LIST_PAD + LIST_W + 12;          // 386
  const CX        = DIVIDER_X + 12 + 20 + OUTER_R;  // 573
  const CY        = HEADER_H + Math.floor(BODY_H / 2); // 290
  const LEGEND_X  = CX + OUTER_R + 28;               // 756

  // ── Icon ─────────────────────────────────────────────────────────────
  let iconBuffer = null;
  try {
    const raw = await sharp(iconFile())
      .resize(ICON_SZ, ICON_SZ, { fit: 'cover' }).png().toBuffer();
    const iconMask = await sharp(Buffer.from(
      `<svg width="${ICON_SZ}" height="${ICON_SZ}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${ICON_SZ}" height="${ICON_SZ}" rx="10" fill="white"/></svg>`
    )).png().toBuffer();
    iconBuffer = await sharp(raw)
      .composite([{ input: iconMask, blend: 'dest-in' }]).png().toBuffer();
  } catch (err) { iconLoadFailed(err); } // card is drawn without the logo

  // ── Header stat boxes ────────────────────────────────────────────────
  const BOX_W   = 160;
  const BOX_H   = 62;
  const BOX_GAP = 10;
  const BOX_Y   = Math.round((HEADER_H - BOX_H) / 2);
  const capped  = stats.slice(0, 3);
  const totalBW = capped.length * BOX_W + Math.max(0, capped.length - 1) * BOX_GAP;
  let statBoxesSvg = '';
  capped.forEach((s, i) => {
    const bx  = CARD_W - 14 - totalBW + i * (BOX_W + BOX_GAP);
    const col = s.color || '#5865F2';
    statBoxesSvg += `
      <rect x="${bx}" y="${BOX_Y}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#111214"/>
      <circle cx="${bx + 16}" cy="${BOX_Y + 20}" r="4.5" fill="${col}"/>
      <text x="${bx + 28}" y="${BOX_Y + 24}" fill="#b5b9bf" font-size="13" font-family="DejaVu Sans">${escapeXml(s.label)}</text>
      <text x="${bx + 14}" y="${BOX_Y + 55}" fill="${col}" font-size="28" font-weight="bold" font-family="DejaVu Sans">${escapeXml(String(s.value))}</text>`;
  });

  // ── Header text ──────────────────────────────────────────────────────
  const textX      = iconBuffer ? ICON_X + ICON_SZ + 14 : 20;
  const titleEl    = title    ? `<text x="${textX}" y="42" fill="#e8e9eb" font-size="20" font-weight="bold" font-family="DejaVu Sans">${escapeXml(title)}</text>`    : '';
  const subtitleEl = subtitle ? `<text x="${textX}" y="63" fill="#b5b9bf" font-size="14" font-family="DejaVu Sans">${escapeXml(subtitle)}</text>` : '';

  // ── Assign colours + compute total ───────────────────────────────────
  const total = segments.reduce((s, r) => s + r.value, 0) || 1;
  const segs  = segments.map((s, i) => ({ ...s, color: s.color || PALETTE[i % PALETTE.length] }));

  // ── Donut segments ────────────────────────────────────────────────────
  let donutSvg  = '';
  const GAP_DEG = segs.length > 1 ? 2 : 0;
  let currentDeg = 0;
  segs.forEach(s => {
    const spanDeg = (s.value / total) * 360;
    if (spanDeg <= GAP_DEG) { currentDeg += spanDeg; return; }
    const startDeg = currentDeg + GAP_DEG / 2;
    const endDeg   = currentDeg + spanDeg - GAP_DEG / 2;
    donutSvg += `<path d="${donutSegmentPath(CX, CY, OUTER_R, INNER_R, startDeg, endDeg)}" fill="${s.color}"/>`;
    currentDeg += spanDeg;
  });

  // Center label
  if (centerLabel) {
    const parts = centerLabel.includes('\n') ? centerLabel.split('\n') : [centerLabel, ''];
    donutSvg += `
      <text x="${CX}" y="${CY - 6}" fill="#e8e9eb" font-size="24" font-weight="bold"
            font-family="DejaVu Sans" text-anchor="middle">${escapeXml(parts[0])}</text>`;
    if (parts[1]) {
      donutSvg += `
        <text x="${CX}" y="${CY + 18}" fill="#72767d" font-size="14"
              font-family="DejaVu Sans" text-anchor="middle">${escapeXml(parts[1])}</text>`;
    }
  }

  // ── Legend ────────────────────────────────────────────────────────────
  const legendItems  = segs.slice(0, 10);
  const legendStartY = CY - Math.floor((legendItems.length * 24) / 2);
  let legendSvg = '';
  legendItems.forEach((s, i) => {
    const pct       = ((s.value / total) * 100).toFixed(1);
    const ly        = legendStartY + i * 24;
    const labelText = escapeXml(s.label.length > 18 ? s.label.slice(0, 17) + '…' : s.label);
    legendSvg += `
      <circle cx="${LEGEND_X + 6}" cy="${ly + 6}" r="5" fill="${s.color}"/>
      <text x="${LEGEND_X + 18}" y="${ly + 11}" fill="#b5b9bf" font-size="13"
            font-family="DejaVu Sans">${labelText}  ${pct}%</text>`;
  });

  // ── Ranked list ───────────────────────────────────────────────────────
  const visibleRows  = Math.min(segs.length, 10);
  const listStartY   = HEADER_H + Math.floor((BODY_H - visibleRows * (ROW_H + ROW_GAP)) / 2);
  let listSvg = '';
  segs.slice(0, 10).forEach((s, i) => {
    const pct   = ((s.value / total) * 100).toFixed(1);
    const rowY  = listStartY + i * (ROW_H + ROW_GAP);
    const label = escapeXml(s.label.length > 20 ? s.label.slice(0, 19) + '…' : s.label);
    listSvg += `
      <rect x="${LIST_PAD}" y="${rowY}" width="${LIST_W}" height="${ROW_H}" rx="5"
            fill="#2b2d31" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
      <text x="${LIST_PAD + 22}" y="${rowY + 20}" fill="${s.color}" font-size="14" font-weight="bold"
            font-family="DejaVu Sans" text-anchor="middle">${i + 1}</text>
      <text x="${LIST_PAD + 38}" y="${rowY + 20}" fill="#e8e9eb" font-size="14"
            font-family="DejaVu Sans">${label}</text>
      <text x="${LIST_PAD + LIST_W - 8}" y="${rowY + 20}" fill="#72767d" font-size="13"
            font-family="DejaVu Sans" text-anchor="end">${pct}%</text>`;
  });

  // Divider
  const dividerSvg = `<line x1="${DIVIDER_X}" y1="${HEADER_H + 20}" x2="${DIVIDER_X}" y2="${FOOTER_Y - 20}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>`;

  // ── Footer ────────────────────────────────────────────────────────────
  const ftY        = FOOTER_Y + 26;
  const footerLeft = lookback
    ? `<text x="20" y="${ftY}" fill="#72767d" font-size="13" font-family="DejaVu Sans">Lookback: ${escapeXml(lookback)} — UTC</text>`
    : '';
  const footerRight = `
    <rect x="${CARD_W - 118}" y="${FOOTER_Y + 10}" width="28" height="20" rx="5" fill="#5865F2"/>
    <text x="${CARD_W - 104}" y="${FOOTER_Y + 24}" fill="white" font-size="11" font-weight="bold"
          font-family="DejaVu Sans" text-anchor="middle">PG</text>
    <text x="${CARD_W - 84}" y="${ftY}" fill="#72767d" font-size="13"
          font-family="DejaVu Sans">PrimalGame</text>`;

  // ── Card SVG ──────────────────────────────────────────────────────────
  const cardSvg = `
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${HEADER_H}" fill="#1e2024"/>
  <rect y="${HEADER_H}" width="${CARD_W}" height="${BODY_H}" fill="#15171a"/>
  <rect y="${FOOTER_Y}" width="${CARD_W}" height="${FOOTER_H}" fill="#0e0f11"/>
  <line x1="0" y1="${HEADER_H}" x2="${CARD_W}" y2="${HEADER_H}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  <line x1="0" y1="${FOOTER_Y}" x2="${CARD_W}" y2="${FOOTER_Y}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  ${statBoxesSvg}
  ${titleEl}
  ${subtitleEl}
  ${listSvg}
  ${dividerSvg}
  ${donutSvg}
  ${legendSvg}
  ${footerLeft}
  ${footerRight}
</svg>`;

  // ── Composite + rounded corners ───────────────────────────────────────
  const composites = [];
  if (iconBuffer) composites.push({ input: iconBuffer, top: ICON_Y, left: ICON_X });

  const flat = composites.length > 0
    ? await sharp(Buffer.from(cardSvg)).composite(composites).png().toBuffer()
    : await sharp(Buffer.from(cardSvg)).png().toBuffer();

  const maskBuffer = await sharp(Buffer.from(`
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${CARD_H}" rx="${CORNER_R}" ry="${CORNER_R}" fill="white"/>
</svg>`)).png().toBuffer();

  return sharp(flat)
    .composite([{ input: maskBuffer, blend: 'dest-in' }])
    .png()
    .toBuffer();
}

/**
 * Ranked tier list card — 10 items with rank badges, bars, and counts.
 *
 * @param {object} opts
 *   title       {string}  header title
 *   subtitle    {string}  header subtitle
 *   stats       {Array}   up to 3 × { label, value, color? } callout boxes
 *   lookback    {string}  footer left text
 *   items       {Array}   [{ name, count }] sorted descending, max 10
 *   accentColor {string}  bar fill color (default #5865F2)
 * @returns {Promise<Buffer>} RGBA PNG with rounded corners
 */
async function buildTierListCard({
  title       = '',
  subtitle    = '',
  stats       = [],
  lookback    = '',
  items       = [],
  accentColor = '#5865F2',
  category    = null,
  unit        = '×',
} = {}) {
  const CARD_W   = 900;
  const HEADER_H = 90;
  const FOOTER_H = 40;
  const CORNER_R = 14;
  const ICON_SZ  = 48;
  const ICON_X   = 14;
  const ICON_Y   = 21;
  const PAD      = 16;
  const P_GAP    = 10;

  const INNER_W  = CARD_W - 2 * PAD;
  const W1       = Math.floor(INNER_W * 0.36);
  const W2       = Math.floor(INNER_W * 0.33);
  const W3       = INNER_W - W1 - W2 - 2 * P_GAP;
  const H1       = 265;
  const H2       = 225;
  const H3       = 205;

  const PODIUM_BOTTOM = HEADER_H + PAD + H1;
  const X2 = PAD;
  const X1 = X2 + W2 + P_GAP;
  const X3 = X1 + W1 + P_GAP;
  const Y1 = HEADER_H + PAD;
  const Y2 = PODIUM_BOTTOM - H2;
  const Y3 = PODIUM_BOTTOM - H3;

  const capped      = items.slice(0, 10);
  const podiumItems = capped.slice(0, 3);
  const listItems   = capped.slice(3);
  const maxCount    = capped.length > 0 ? capped[0].count : 1;

  const ROW_H        = 32;
  const ROW_GAP      = 4;
  const LIST_START_Y = PODIUM_BOTTOM + 14;
  const LIST_H       = listItems.length > 0
    ? listItems.length * (ROW_H + ROW_GAP) - ROW_GAP
    : 0;
  const FOOTER_Y = LIST_START_Y + LIST_H + (listItems.length > 0 ? 14 : 0);
  const CARD_H   = FOOTER_Y + FOOTER_H;

  const MEDALS = [
    { color: '#FFD700', label: '1' },
    { color: '#C0C0C0', label: '2' },
    { color: '#CD7F32', label: '3' },
  ];
  const PODIUM_CFGS = [
    { x: X1, y: Y1, w: W1, h: H1, medal: MEDALS[0], bg: '#161820' },
    { x: X2, y: Y2, w: W2, h: H2, medal: MEDALS[1], bg: '#111214' },
    { x: X3, y: Y3, w: W3, h: H3, medal: MEDALS[2], bg: '#111214' },
  ];

  // ── Icon ──────────────────────────────────────────────────────────────
  let iconBuffer = null;
  try {
    const raw = await sharp(iconFile())
      .resize(ICON_SZ, ICON_SZ, { fit: 'cover' }).png().toBuffer();
    const mask = await sharp(Buffer.from(
      `<svg width="${ICON_SZ}" height="${ICON_SZ}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${ICON_SZ}" height="${ICON_SZ}" rx="10" fill="white"/></svg>`
    )).png().toBuffer();
    iconBuffer = await sharp(raw).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
  } catch (err) { iconLoadFailed(err); } // card is drawn without the logo

  // ── Header stat boxes — only non-total stats ──────────────────────────
  const BOX_W = 160, BOX_H = 62, BOX_GAP = 10;
  const BOX_Y = Math.round((HEADER_H - BOX_H) / 2);
  const filteredStats = stats.filter(s => s.label !== 'MVP Rounds' && s.label !== 'Total Pickups' && s.label !== 'Total');
  const cappedS = filteredStats.slice(0, 2);
  const totalBW = cappedS.length * BOX_W + Math.max(0, cappedS.length - 1) * BOX_GAP;
  let statBoxesSvg = '';
  cappedS.forEach((s, i) => {
    const bx  = CARD_W - 14 - totalBW + i * (BOX_W + BOX_GAP);
    const col = s.color || '#5865F2';
    statBoxesSvg += `
      <rect x="${bx}" y="${BOX_Y}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#111214"/>
      <circle cx="${bx + 16}" cy="${BOX_Y + 20}" r="4.5" fill="${col}"/>
      <text x="${bx + 28}" y="${BOX_Y + 24}" fill="#b5b9bf" font-size="13" font-family="DejaVu Sans">${escapeXml(s.label)}</text>
      <text x="${bx + 14}" y="${BOX_Y + 55}" fill="${col}" font-size="28" font-weight="bold" font-family="DejaVu Sans">${escapeXml(String(s.value))}</text>`;
  });

  // ── Header text ───────────────────────────────────────────────────────
  const textX      = iconBuffer ? ICON_X + ICON_SZ + 14 : 20;
  const titleEl    = title    ? `<text x="${textX}" y="42" fill="#e8e9eb" font-size="20" font-weight="bold" font-family="DejaVu Sans">${escapeXml(title)}</text>` : '';
  const subtitleEl = subtitle ? `<text x="${textX}" y="63" fill="#b5b9bf" font-size="14" font-family="DejaVu Sans">${escapeXml(subtitle)}</text>` : '';

  // ── Podium panels ─────────────────────────────────────────────────────
  const composites = [];
  if (iconBuffer) composites.push({ input: iconBuffer, top: ICON_Y, left: ICON_X });

  let podiumSvg = '';
  for (let i = 0; i < Math.min(podiumItems.length, 3); i++) {
    const item    = podiumItems[i];
    const cfg     = PODIUM_CFGS[i];
    const medal   = cfg.medal;

    // image area: top 55% of panel below rank label
    const RANK_H  = 32;
    const NAME_H  = 48;
    const imgX    = cfg.x + 12;
    const imgY    = cfg.y + RANK_H;
    const imgW    = cfg.w - 24;
    const imgH    = Math.floor((cfg.h - RANK_H - NAME_H) * 0.92);
    const nameY   = cfg.y + cfg.h - 28;
    const countY  = cfg.y + cfg.h - 10;
    const nameStr = item.name.length > 18 ? item.name.slice(0, 17) + '…' : item.name;

    // watermark rank number
    const wmarkX  = cfg.x + cfg.w - 14;
    const wmarkY  = cfg.y + cfg.h - 8;

    podiumSvg += `
      <rect x="${cfg.x}" y="${cfg.y}" width="${cfg.w}" height="${cfg.h}" rx="8"
            fill="${cfg.bg}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>

      <!-- watermark rank -->
      <text x="${wmarkX}" y="${wmarkY}"
            fill="${medal.color}" font-size="72" font-weight="bold"
            font-family="DejaVu Sans" text-anchor="end"
            opacity="0.06">${medal.label}</text>

      <!-- rank label -->
      <text x="${cfg.x + 14}" y="${cfg.y + 22}"
            fill="${medal.color}" font-size="12" font-weight="bold"
            font-family="DejaVu Sans">#${medal.label}</text>

      <!-- image area -->
      <rect x="${imgX}" y="${imgY}" width="${imgW}" height="${imgH}" rx="6"
            fill="rgba(255,255,255,0.02)"
            stroke="rgba(255,255,255,0.06)" stroke-width="1" stroke-dasharray="5 4"/>
      <text x="${imgX + imgW / 2}" y="${imgY + imgH / 2 - 4}"
            fill="rgba(255,255,255,0.08)" font-size="11"
            font-family="DejaVu Sans" text-anchor="middle">Image</text>
      <text x="${imgX + imgW / 2}" y="${imgY + imgH / 2 + 12}"
            fill="rgba(255,255,255,0.04)" font-size="10"
            font-family="DejaVu Sans" text-anchor="middle">Coming Soon</text>

      <!-- name + count -->
      <line x1="${cfg.x + 10}" y1="${nameY - 12}"
            x2="${cfg.x + cfg.w - 10}" y2="${nameY - 12}"
            stroke="rgba(255,255,255,0.05)" stroke-width="1"/>
      <text x="${cfg.x + cfg.w / 2}" y="${nameY}"
            fill="#e8e9eb" font-size="15" font-weight="bold"
            font-family="DejaVu Sans" text-anchor="middle">${escapeXml(nameStr)}</text>
      <text x="${cfg.x + cfg.w / 2}" y="${countY}"
            fill="${medal.color}" font-size="12"
            font-family="DejaVu Sans" text-anchor="middle">${escapeXml(String(item.count))}${escapeXml(unit)}</text>`;

    if (category) {
      const imgPath = path.join(__dirname, 'assets', 'items', category, `${item.name}.png`);
      try {
        const raw = await sharp(imgPath)
          .resize(imgW - 4, imgH - 4, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
          .png().toBuffer();
        composites.push({ input: raw, top: imgY + 2, left: imgX + 2 });
      } catch (_) {}
    }
  }

  // ── List rows (4–10) ──────────────────────────────────────────────────
  let listSvg = '';
  if (listItems.length > 0) {
    listSvg += `<line x1="${PAD}" y1="${LIST_START_Y - 7}" x2="${CARD_W - PAD}" y2="${LIST_START_Y - 7}"
                      stroke="rgba(255,255,255,0.05)" stroke-width="1"/>`;
  }

  listItems.forEach((item, i) => {
    const rank     = i + 4;
    const rowY     = LIST_START_Y + i * (ROW_H + ROW_GAP);
    const fillW    = Math.round((item.count / maxCount) * (CARD_W - 2 * PAD));
    const opacity  = (0.03 + (item.count / maxCount) * 0.10).toFixed(3);
    const nameSafe = item.name.length > 32 ? item.name.slice(0, 31) + '…' : item.name;

    listSvg += `
      <rect x="${PAD}" y="${rowY}" width="${CARD_W - 2 * PAD}" height="${ROW_H}" rx="5"
            fill="rgba(255,255,255,0.03)" stroke="rgba(255,255,255,0.05)" stroke-width="1"/>
      <rect x="${PAD}" y="${rowY}" width="${fillW}" height="${ROW_H}" rx="5"
            fill="${accentColor}" opacity="${opacity}"/>
      <text x="${PAD + 16}" y="${rowY + 21}"
            fill="#4a4d5e" font-size="11" font-family="DejaVu Sans"
            text-anchor="middle">${rank}</text>
      <text x="${PAD + 30}" y="${rowY + 21}"
            fill="#c8cad0" font-size="13" font-family="DejaVu Sans">${escapeXml(nameSafe)}</text>
      <text x="${CARD_W - PAD - 8}" y="${rowY + 21}"
            fill="#6b6e7a" font-size="12" font-family="DejaVu Sans"
            text-anchor="end">${escapeXml(String(item.count))}${escapeXml(unit)}</text>`;
  });

  // ── Footer ────────────────────────────────────────────────────────────
  const ftY         = FOOTER_Y + 26;
  const footerLeft  = lookback
    ? `<text x="20" y="${ftY}" fill="#72767d" font-size="13" font-family="DejaVu Sans">Lookback: ${escapeXml(lookback)} — UTC</text>`
    : '';
  const footerRight = `
    <rect x="${CARD_W - 118}" y="${FOOTER_Y + 10}" width="28" height="20" rx="5" fill="#5865F2"/>
    <text x="${CARD_W - 104}" y="${FOOTER_Y + 24}" fill="white" font-size="11" font-weight="bold"
          font-family="DejaVu Sans" text-anchor="middle">PG</text>
    <text x="${CARD_W - 84}" y="${ftY}" fill="#72767d" font-size="13"
          font-family="DejaVu Sans">PrimalGame</text>`;

  // ── Card SVG ──────────────────────────────────────────────────────────
  const cardSvg = `
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${HEADER_H}" fill="#1e2024"/>
  <rect y="${HEADER_H}" width="${CARD_W}" height="${CARD_H - HEADER_H - FOOTER_H}" fill="#15171a"/>
  <rect y="${FOOTER_Y}" width="${CARD_W}" height="${FOOTER_H}" fill="#0e0f11"/>
  <line x1="0" y1="${HEADER_H}" x2="${CARD_W}" y2="${HEADER_H}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  <line x1="0" y1="${FOOTER_Y}" x2="${CARD_W}" y2="${FOOTER_Y}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  ${statBoxesSvg}
  ${titleEl}
  ${subtitleEl}
  ${podiumSvg}
  ${listSvg}
  ${footerLeft}
  ${footerRight}
</svg>`;

  const flat = composites.length > 0
    ? await sharp(Buffer.from(cardSvg)).composite(composites).png().toBuffer()
    : await sharp(Buffer.from(cardSvg)).png().toBuffer();

  const maskBuffer = await sharp(Buffer.from(`
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${CARD_H}" rx="${CORNER_R}" ry="${CORNER_R}" fill="white"/>
</svg>`)).png().toBuffer();

  return sharp(flat).composite([{ input: maskBuffer, blend: 'dest-in' }]).png().toBuffer();
}

/**
 * Single wide dashboard showing win rates for all four maps in a 2×2 grid.
 * Replaces the four separate stat cards in the win-rate channel.
 *
 * @param {object} opts
 *   title    {string}  header title
 *   subtitle {string}  header subtitle
 *   stats    {Array}   up to 3 × { label, value, color? } callout boxes
 *   lookback {string}  footer left text
 *   maps     {Array}   [{ name, rounds, dinoWins, survivorWins }]
 * @returns {Promise<Buffer>} RGBA PNG with rounded corners
 */
async function buildWinRateDashboard({
  title    = 'Win Rate by Map',
  subtitle = '',
  stats    = [],
  lookback = '',
  maps     = [],
} = {}) {
  const CARD_W   = 1200;
  const HEADER_H = 90;
  const FOOTER_H = 40;
  const BODY_H   = 520;
  const CORNER_R = 14;
  const ICON_SZ  = 48;
  const ICON_X   = 14;
  const ICON_Y   = 21;
  const BODY_PAD = 24;
  const MAP_GAP  = 16;

  const CARD_H   = HEADER_H + BODY_H + FOOTER_H;
  const FOOTER_Y = HEADER_H + BODY_H;
  const PANEL_W  = Math.floor((CARD_W - 2 * BODY_PAD - MAP_GAP) / 2);
  const PANEL_H  = Math.floor((BODY_H - 2 * BODY_PAD - MAP_GAP) / 2);

  const POSITIONS = [
    { x: BODY_PAD,                  y: HEADER_H + BODY_PAD                  },
    { x: BODY_PAD + PANEL_W + MAP_GAP, y: HEADER_H + BODY_PAD               },
    { x: BODY_PAD,                  y: HEADER_H + BODY_PAD + PANEL_H + MAP_GAP },
    { x: BODY_PAD + PANEL_W + MAP_GAP, y: HEADER_H + BODY_PAD + PANEL_H + MAP_GAP },
  ];

  // ── Icon ──────────────────────────────────────────────────────────────
  let iconBuffer = null;
  try {
    const raw = await sharp(iconFile())
      .resize(ICON_SZ, ICON_SZ, { fit: 'cover' }).png().toBuffer();
    const iconMask = await sharp(Buffer.from(
      `<svg width="${ICON_SZ}" height="${ICON_SZ}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${ICON_SZ}" height="${ICON_SZ}" rx="10" fill="white"/></svg>`
    )).png().toBuffer();
    iconBuffer = await sharp(raw).composite([{ input: iconMask, blend: 'dest-in' }]).png().toBuffer();
  } catch (err) { iconLoadFailed(err); } // card is drawn without the logo

  // ── Header stat boxes ─────────────────────────────────────────────────
  const BOX_W   = 160;
  const BOX_H   = 62;
  const BOX_GAP = 10;
  const BOX_Y   = Math.round((HEADER_H - BOX_H) / 2);
  const cappedS = stats.slice(0, 3);
  const totalBW = cappedS.length * BOX_W + Math.max(0, cappedS.length - 1) * BOX_GAP;
  let statBoxesSvg = '';
  cappedS.forEach((s, i) => {
    const bx  = CARD_W - 14 - totalBW + i * (BOX_W + BOX_GAP);
    const col = s.color || '#5865F2';
    statBoxesSvg += `
      <rect x="${bx}" y="${BOX_Y}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#111214"/>
      <circle cx="${bx + 16}" cy="${BOX_Y + 20}" r="4.5" fill="${col}"/>
      <text x="${bx + 28}" y="${BOX_Y + 24}" fill="#b5b9bf" font-size="13" font-family="DejaVu Sans">${escapeXml(s.label)}</text>
      <text x="${bx + 14}" y="${BOX_Y + 55}" fill="${col}" font-size="28" font-weight="bold" font-family="DejaVu Sans">${escapeXml(String(s.value))}</text>`;
  });

  // ── Header text ───────────────────────────────────────────────────────
  const textX      = iconBuffer ? ICON_X + ICON_SZ + 14 : 20;
  const titleEl    = title    ? `<text x="${textX}" y="42" fill="#e8e9eb" font-size="20" font-weight="bold" font-family="DejaVu Sans">${escapeXml(title)}</text>` : '';
  const subtitleEl = subtitle ? `<text x="${textX}" y="63" fill="#b5b9bf" font-size="14" font-family="DejaVu Sans">${escapeXml(subtitle)}</text>` : '';

  // ── Map panels ────────────────────────────────────────────────────────
  let panelsSvg = '';
  const BAR_H   = 18;
  const BAR_PAD = 20;
  const BAR_W   = PANEL_W - BAR_PAD * 2;
  const BAR_Y   = PANEL_H - 44;
  const HALF_W  = Math.floor(PANEL_W / 2);

  maps.slice(0, 4).forEach((map, i) => {
    const { x: px, y: py } = POSITIONS[i];
    const mapColor      = MAP_COLORS[map.name] ?? '#5865F2';
    const total         = map.rounds || 1;
    const dinoWinPct    = Math.round((map.dinoWins / total) * 100);
    const survivorWinPct = 100 - dinoWinPct;
    const dinoBarW      = Math.round((map.dinoWins / total) * BAR_W);
    const survivorBarW  = BAR_W - dinoBarW;

    panelsSvg += `
      <rect x="${px}" y="${py}" width="${PANEL_W}" height="${PANEL_H}"
            rx="8" fill="#111214" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
      <rect x="${px}" y="${py}" width="6" height="${PANEL_H}" rx="2" fill="${mapColor}"/>

      <text x="${px + 22}" y="${py + 30}"
            fill="${mapColor}" font-size="20" font-weight="bold"
            font-family="DejaVu Sans">${escapeXml(map.name)}</text>
      <text x="${px + 22}" y="${py + 50}"
            fill="#72767d" font-size="13"
            font-family="DejaVu Sans">${map.rounds.toLocaleString()} rounds</text>
      <line x1="${px + 16}" y1="${py + 62}" x2="${px + PANEL_W - 16}" y2="${py + 62}"
            stroke="rgba(255,255,255,0.07)" stroke-width="1"/>

      <text x="${px + 22}" y="${py + 84}"
            fill="#9b9ea4" font-size="13" font-family="DejaVu Sans">Dino Win</text>
      <text x="${px + HALF_W + 8}" y="${py + 84}"
            fill="#9b9ea4" font-size="13" font-family="DejaVu Sans">Survivor Win</text>

      <text x="${px + 22}" y="${py + 148}"
            fill="#ED4245" font-size="56" font-weight="bold"
            font-family="DejaVu Sans">${dinoWinPct}%</text>
      <text x="${px + HALF_W + 8}" y="${py + 148}"
            fill="#57F287" font-size="56" font-weight="bold"
            font-family="DejaVu Sans">${survivorWinPct}%</text>

      <rect x="${px + BAR_PAD}" y="${py + BAR_Y}" width="${BAR_W}" height="${BAR_H}"
            rx="5" fill="rgba(255,255,255,0.06)"/>
      <rect x="${px + BAR_PAD}" y="${py + BAR_Y}" width="${dinoBarW}" height="${BAR_H}"
            rx="5" fill="#ED4245" opacity="0.8"/>
      <rect x="${px + BAR_PAD + dinoBarW}" y="${py + BAR_Y}" width="${survivorBarW}" height="${BAR_H}"
            rx="5" fill="#57F287" opacity="0.8"/>`;
  });

  // ── Footer ────────────────────────────────────────────────────────────
  const ftY        = FOOTER_Y + 26;
  const footerLeft = lookback
    ? `<text x="20" y="${ftY}" fill="#72767d" font-size="13" font-family="DejaVu Sans">Lookback: ${escapeXml(lookback)} — UTC</text>`
    : '';
  const footerRight = `
    <rect x="${CARD_W - 118}" y="${FOOTER_Y + 10}" width="28" height="20" rx="5" fill="#5865F2"/>
    <text x="${CARD_W - 104}" y="${FOOTER_Y + 24}" fill="white" font-size="11" font-weight="bold"
          font-family="DejaVu Sans" text-anchor="middle">PG</text>
    <text x="${CARD_W - 84}" y="${ftY}" fill="#72767d" font-size="13"
          font-family="DejaVu Sans">PrimalGame</text>`;

  // ── Card SVG ──────────────────────────────────────────────────────────
  const cardSvg = `
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${HEADER_H}" fill="#1e2024"/>
  <rect y="${HEADER_H}" width="${CARD_W}" height="${BODY_H}" fill="#15171a"/>
  <rect y="${FOOTER_Y}" width="${CARD_W}" height="${FOOTER_H}" fill="#0e0f11"/>
  <line x1="0" y1="${HEADER_H}" x2="${CARD_W}" y2="${HEADER_H}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  <line x1="0" y1="${FOOTER_Y}" x2="${CARD_W}" y2="${FOOTER_Y}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  ${statBoxesSvg}
  ${titleEl}
  ${subtitleEl}
  ${panelsSvg}
  ${footerLeft}
  ${footerRight}
</svg>`;

  // ── Composite + rounded corners ───────────────────────────────────────
  const composites = [];
  if (iconBuffer) composites.push({ input: iconBuffer, top: ICON_Y, left: ICON_X });

  const flat = composites.length > 0
    ? await sharp(Buffer.from(cardSvg)).composite(composites).png().toBuffer()
    : await sharp(Buffer.from(cardSvg)).png().toBuffer();

  const maskBuffer = await sharp(Buffer.from(`
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${CARD_H}" rx="${CORNER_R}" ry="${CORNER_R}" fill="white"/>
</svg>`)).png().toBuffer();

  return sharp(flat).composite([{ input: maskBuffer, blend: 'dest-in' }]).png().toBuffer();
}

/**
 * Win rate card — item image left, stats right.
 * Large survivor/dino split bar as visual centerpiece, level brackets below.
 */
async function buildWinRateCard({
  itemName      = '',
  category      = '',
  lookback      = '',
  rounds        = 0,
  survivorWins  = 0,
  dinoWins      = 0,
  bestMap       = null,
  coItem        = null,
  baseline      = null,
  levelBrackets = [],
  itemImagePath = null,
} = {}) {
  const CARD_W   = 1100;
  const CARD_H   = 500;
  const FOOTER_H = 40;
  const FOOTER_Y = CARD_H - FOOTER_H;
  const CORNER_R = 14;
  const LEFT_W   = 300;
  const RIGHT_X  = LEFT_W;
  const RP       = 28; // right padding
  const RCX      = RIGHT_X + RP;
  const RCR      = CARD_W - RP;
  const RCW      = RCR - RCX;

  const isDinoCard  = category === 'dino';
  const survivorPct = rounds > 0 ? Math.round((survivorWins / rounds) * 100) : 0;
  const dinoPct     = 100 - survivorPct;
  const catLabel    = category === 'vehicle' ? 'VEHICLE' : isDinoCard ? 'DINOSAUR' : 'WEAPON';
  const catColor    = category === 'vehicle' ? '#5865F2' : isDinoCard ? '#F07830' : '#ED4245';
  const coLabel     = category === 'vehicle' ? 'TOP CO-GUN' : isDinoCard ? 'TOP CO-DINO' : 'TOP CO-CAR';

  // ── Left panel ─────────────────────────────────────────────────────────
  const PH_W = 200, PH_H = 200;
  const PH_X = Math.floor((LEFT_W - PH_W) / 2);
  const PH_Y = 140; // centered between header line (115) and category pill (358)

  let leftContent = '';
  let imgComposite = null;

  if (itemImagePath) {
    try {
      const raw = await sharp(itemImagePath)
        .resize(PH_W, PH_H, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png().toBuffer();
      imgComposite = { input: raw, top: PH_Y, left: PH_X };
    } catch (_) { itemImagePath = null; }
  }

  if (!itemImagePath) {
    leftContent += `
      <rect x="${PH_X}" y="${PH_Y}" width="${PH_W}" height="${PH_H}" rx="8"
            fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1" stroke-dasharray="6 4"/>
      <text x="${Math.floor(LEFT_W / 2)}" y="${PH_Y + PH_H / 2}"
            fill="rgba(255,255,255,0.12)" font-size="12" font-family="DejaVu Sans"
            text-anchor="middle">Item Image</text>
      <text x="${Math.floor(LEFT_W / 2)}" y="${PH_Y + PH_H / 2 + 18}"
            fill="rgba(255,255,255,0.07)" font-size="11" font-family="DejaVu Sans"
            text-anchor="middle">Coming Soon</text>`;
  }

  // category tag + round count on left panel (name removed — shown in right header)
  leftContent += `
    <line x1="20" y1="115" x2="${LEFT_W - 20}" y2="115" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
    <rect x="${Math.floor((LEFT_W - 110) / 2)}" y="358" width="110" height="24" rx="5"
          fill="${catColor}" opacity="0.12"/>
    <text x="${Math.floor(LEFT_W / 2)}" y="375"
          fill="${catColor}" font-size="11" font-weight="bold" font-family="DejaVu Sans"
          letter-spacing="1" text-anchor="middle">${escapeXml(isDinoCard ? 'DINOSAUR' : catLabel)}</text>
    <text x="${Math.floor(LEFT_W / 2)}" y="398"
          fill="#4a4d5e" font-size="11" font-family="DejaVu Sans"
          text-anchor="middle">${escapeXml(rounds.toLocaleString())} rounds</text>`;

  // ── Split bar ─────────────────────────────────────────────────────────
  const BAR_Y  = 208;
  const BAR_H  = 14;
  const sBarW  = Math.round((survivorPct / 100) * RCW);
  const dBarW  = RCW - sBarW;

  // ── Info row ──────────────────────────────────────────────────────────
  const INFO_LABEL_Y = 252;
  const INFO_VAL_Y   = 278;
  const INFO_SUB_Y   = 294;
  const COL_W        = Math.floor(RCW / 3);

  const bestMapStr = bestMap ? bestMap.name : '—';
  const bestMapLow = bestMap && bestMap.rounds < 20 ? ' ⚠' : '';
  const bestMapSub = bestMap ? `${bestMap.survivorWinPct}% surv · ${bestMap.rounds}r${bestMapLow}` : '';
  const coItemStr  = coItem  ? (coItem.name.length > 13 ? coItem.name.slice(0, 12) + '…' : coItem.name) : '—';
  const coItemSub  = coItem  ? `${coItem.count}x MVP rounds` : '';
  const baseStr    = baseline ? `${Math.round(baseline.rate * 100)}%` : '—';
  const baseSub    = baseline ? `${baseline.rounds.toLocaleString()} rounds` : 'not enough data';

  // ── Level brackets ────────────────────────────────────────────────────
  const BR_Y       = 318;
  const BR_H       = 22;
  const BR_GAP     = 5;
  const BR_BAR_W   = Math.floor(RCW * 0.42);
  const BR_LABEL_W = 52;
  const BR_BAR_X   = RCX + BR_LABEL_W;

  const BR_LABEL_COL = 58; // fixed label column width for alignment
  const BR_BAR_X2    = RCX + BR_LABEL_COL;
  const BR_BAR_W2    = Math.floor(RCW * 0.42);
  const BR_ROW_H     = 18;
  const BR_ROW_GAP   = 3;

  let bracketsSvg = '';
  if (levelBrackets.length > 0) {
    bracketsSvg += `
      <line x1="${RCX}" y1="${BR_Y - 10}" x2="${RCR}" y2="${BR_Y - 10}"
            stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
      <text x="${RCX}" y="${BR_Y + 3}"
            fill="#4a4d5e" font-size="10" font-family="DejaVu Sans"
            letter-spacing="1">LEVEL BRACKETS</text>`;

    levelBrackets.forEach((br, i) => {
      const rowY     = BR_Y + 14 + i * (BR_ROW_H + BR_ROW_GAP);
      const fill     = Math.round((br.survivorPct / 100) * BR_BAR_W2);
      const pctColor = br.survivorPct >= 55 ? '#57F287' : br.survivorPct <= 45 ? '#ED4245' : '#FEE75C';
      const lowSample = br.total < 20 ? ' ⚠' : '';

      bracketsSvg += `
        <text x="${RCX}" y="${rowY + 13}"
              fill="#8b8fa8" font-size="11" font-family="DejaVu Sans">${escapeXml(br.label)}</text>
        <rect x="${BR_BAR_X2}" y="${rowY + 4}" width="${BR_BAR_W2}" height="7" rx="3"
              fill="rgba(255,255,255,0.06)"/>
        <rect x="${BR_BAR_X2}" y="${rowY + 4}" width="${fill}" height="7" rx="3"
              fill="${pctColor}" opacity="0.75"/>
        <text x="${BR_BAR_X2 + BR_BAR_W2 + 10}" y="${rowY + 13}"
              fill="${pctColor}" font-size="12" font-weight="bold"
              font-family="DejaVu Sans">${br.survivorPct}%</text>
        <text x="${RCR}" y="${rowY + 13}"
              fill="#4a4d5e" font-size="10" font-family="DejaVu Sans"
              text-anchor="end">${br.total}r${lowSample}</text>`;
    });
  }

  // ── Footer ────────────────────────────────────────────────────────────
  const ftY = FOOTER_Y + 26;
  const footerLeft = lookback
    ? `<text x="${RCX}" y="${ftY}" fill="#72767d" font-size="13" font-family="DejaVu Sans">Lookback: ${escapeXml(lookback)} — UTC</text>`
    : '';
  const footerRight = `
    <rect x="${CARD_W - 118}" y="${FOOTER_Y + 10}" width="28" height="20" rx="5" fill="#5865F2"/>
    <text x="${CARD_W - 104}" y="${FOOTER_Y + 24}" fill="white" font-size="11" font-weight="bold"
          font-family="DejaVu Sans" text-anchor="middle">PG</text>
    <text x="${CARD_W - 84}" y="${ftY}" fill="#72767d" font-size="13"
          font-family="DejaVu Sans">PrimalGame</text>`;

  // ── SVG ───────────────────────────────────────────────────────────────
  const cardSvg = `
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${LEFT_W}" height="${FOOTER_Y}" fill="#111214"/>
  <line x1="${LEFT_W}" y1="0" x2="${LEFT_W}" y2="${FOOTER_Y}"
        stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
  <rect x="${RIGHT_X}" width="${RCW + RP * 2}" height="${FOOTER_Y}" fill="#15171a"/>
  <rect y="${FOOTER_Y}" width="${CARD_W}" height="${FOOTER_H}" fill="#0e0f11"/>
  <line x1="0" y1="${FOOTER_Y}" x2="${CARD_W}" y2="${FOOTER_Y}"
        stroke="rgba(255,255,255,0.07)" stroke-width="1"/>

  ${leftContent}

  <!-- Header -->
  <text x="${RCX}" y="30" fill="#4a4d5e" font-size="10" font-family="DejaVu Sans"
        letter-spacing="1">${escapeXml(isDinoCard ? 'DINOSAUR WIN RATE' : catLabel + ' WIN RATE')}</text>
  <text x="${RCX}" y="64" fill="#e8e9eb" font-size="26" font-weight="bold"
        font-family="DejaVu Sans">${escapeXml(itemName)}</text>
  <text x="${RCX}" y="86" fill="#72767d" font-size="13"
        font-family="DejaVu Sans">${escapeXml(rounds.toLocaleString())} rounds · ${escapeXml(lookback)}</text>
  <line x1="${RCX}" y1="98" x2="${RCR}" y2="98"
        stroke="rgba(255,255,255,0.07)" stroke-width="1"/>

  <!-- Big win rate numbers -->
  <text x="${RCX}" y="148" fill="${isDinoCard ? '#ED4245' : '#57F287'}" font-size="10" font-family="DejaVu Sans"
        letter-spacing="1">${isDinoCard ? 'DINO WIN' : 'SURVIVOR WIN'}</text>
  <text x="${RCX}" y="198" fill="${isDinoCard ? '#ED4245' : '#57F287'}" font-size="52" font-weight="bold"
        font-family="DejaVu Sans">${isDinoCard ? dinoPct : survivorPct}%</text>

  <text x="${RCR}" y="148" fill="${isDinoCard ? '#57F287' : '#ED4245'}" font-size="10" font-family="DejaVu Sans"
        letter-spacing="1" text-anchor="end">${isDinoCard ? 'SURVIVOR WIN' : 'DINO WIN'}</text>
  <text x="${RCR}" y="198" fill="${isDinoCard ? '#57F287' : '#ED4245'}" font-size="52" font-weight="bold"
        font-family="DejaVu Sans" text-anchor="end">${isDinoCard ? survivorPct : dinoPct}%</text>

  <!-- Split bar -->
  <rect x="${RCX}" y="${BAR_Y}" width="${RCW}" height="${BAR_H}" rx="6"
        fill="rgba(255,255,255,0.06)"/>
  ${isDinoCard
    ? (dBarW > 0 ? `<rect x="${RCX}" y="${BAR_Y}" width="${dBarW}" height="${BAR_H}" rx="6" fill="#ED4245" opacity="0.8"/>` : '') +
      (sBarW > 0 ? `<rect x="${RCX + dBarW}" y="${BAR_Y}" width="${sBarW}" height="${BAR_H}" rx="6" fill="#57F287" opacity="0.8"/>` : '')
    : (sBarW > 0 ? `<rect x="${RCX}" y="${BAR_Y}" width="${sBarW}" height="${BAR_H}" rx="6" fill="#57F287" opacity="0.8"/>` : '') +
      (dBarW > 0 ? `<rect x="${RCX + sBarW}" y="${BAR_Y}" width="${dBarW}" height="${BAR_H}" rx="6" fill="#ED4245" opacity="0.8"/>` : '')}

  <!-- Info row -->
  <line x1="${RCX}" y1="${INFO_LABEL_Y - 12}" x2="${RCR}" y2="${INFO_LABEL_Y - 12}"
        stroke="rgba(255,255,255,0.06)" stroke-width="1"/>

  <text x="${RCX}" y="${INFO_LABEL_Y}" fill="#4a4d5e" font-size="10"
        font-family="DejaVu Sans" letter-spacing="1">BEST MAP</text>
  <text x="${RCX}" y="${INFO_VAL_Y}" fill="#e8e9eb" font-size="18" font-weight="bold"
        font-family="DejaVu Sans">${escapeXml(bestMapStr)}</text>
  <text x="${RCX}" y="${INFO_SUB_Y}" fill="#72767d" font-size="11"
        font-family="DejaVu Sans">${escapeXml(bestMapSub)}</text>

  <line x1="${RCX + COL_W - 14}" y1="${INFO_LABEL_Y - 6}" x2="${RCX + COL_W - 14}" y2="${INFO_SUB_Y}"
        stroke="rgba(255,255,255,0.06)" stroke-width="1"/>

  <text x="${RCX + COL_W}" y="${INFO_LABEL_Y}" fill="#4a4d5e" font-size="10"
        font-family="DejaVu Sans" letter-spacing="1">${escapeXml(coLabel)}</text>
  <text x="${RCX + COL_W}" y="${INFO_VAL_Y}" fill="#e8e9eb" font-size="18" font-weight="bold"
        font-family="DejaVu Sans">${escapeXml(coItemStr)}</text>
  <text x="${RCX + COL_W}" y="${INFO_SUB_Y}" fill="#72767d" font-size="11"
        font-family="DejaVu Sans">${escapeXml(coItemSub)}</text>

  <line x1="${RCX + COL_W * 2 - 14}" y1="${INFO_LABEL_Y - 6}" x2="${RCX + COL_W * 2 - 14}" y2="${INFO_SUB_Y}"
        stroke="rgba(255,255,255,0.06)" stroke-width="1"/>

  <text x="${RCX + COL_W * 2}" y="${INFO_LABEL_Y}" fill="#4a4d5e" font-size="10"
        font-family="DejaVu Sans" letter-spacing="1">ALL-TIME BASELINE</text>
  <text x="${RCX + COL_W * 2}" y="${INFO_VAL_Y}" fill="#e8e9eb" font-size="18" font-weight="bold"
        font-family="DejaVu Sans">${escapeXml(baseStr)}</text>
  <text x="${RCX + COL_W * 2}" y="${INFO_SUB_Y}" fill="#72767d" font-size="11"
        font-family="DejaVu Sans">${escapeXml(baseSub)}</text>

  ${bracketsSvg}
  ${footerLeft}
  ${footerRight}
</svg>`;

  const composites = [];
  if (imgComposite) composites.push(imgComposite);

  const flat = composites.length > 0
    ? await sharp(Buffer.from(cardSvg)).composite(composites).png().toBuffer()
    : await sharp(Buffer.from(cardSvg)).png().toBuffer();

  const maskBuffer = await sharp(Buffer.from(`
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${CARD_H}" rx="${CORNER_R}" ry="${CORNER_R}" fill="white"/>
</svg>`)).png().toBuffer();

  return sharp(flat).composite([{ input: maskBuffer, blend: 'dest-in' }]).png().toBuffer();
}

/**
 * Dedicated balance report card — 1200px wide.
 * Section 1: Win rate hero (large dino/survivor split + bar + delta)
 * Section 2: Two-column KPI (top MVP weapon + vehicle)
 * Section 3: Map rankings (all 4 maps, proportional bars + round count + survivor %)
 * Section 4: Item adoption mini bars (all 5 items)
 */
async function buildBalanceReportCard({
  title       = 'Weekly Balance Report',
  subtitle    = '',
  lookback    = '',
  totalRounds = 0,
  dinoWins    = 0,
  survivorWins= 0,
  winDelta    = null,   // number or null — signed pts change vs last week
  topWeapon   = null,   // { name, count }
  topVehicle  = null,   // { name, count }
  maps        = [],     // [{ name, rounds, survivorWins }] sorted by rounds desc
  adoption    = [],     // [{ label, pct }] sorted by pct desc
} = {}) {
  const CARD_W   = 1200;
  const HEADER_H = 90;
  const FOOTER_H = 40;
  const CORNER_R = 14;
  const ICON_SZ  = 48;
  const ICON_X   = 14;
  const ICON_Y   = 21;
  const PAD      = 28;

  // ── Section heights ──────────────────────────────────────────────────
  const SEC1_H = 160; // win rate hero
  const SEC2_H = 90;  // KPI row
  const SEC3_H = 30 + maps.length * 38 + 16; // map rankings
  const SEC4_H = 24 + adoption.length * 30 + 16; // item adoption
  const BODY_H  = 16 + SEC1_H + 1 + SEC2_H + 1 + SEC3_H + 1 + SEC4_H + 16;
  const CARD_H  = HEADER_H + BODY_H + FOOTER_H;
  const FOOTER_Y= HEADER_H + BODY_H;

  const SEC1_Y  = HEADER_H + 16;
  const SEC2_Y  = SEC1_Y + SEC1_H + 1;
  const SEC3_Y  = SEC2_Y + SEC2_H + 1;
  const SEC4_Y  = SEC3_Y + SEC3_H + 1;

  const total       = totalRounds || 1;
  const dinoPct     = Math.round((dinoWins / total) * 100);
  const survivorPct = 100 - dinoPct;
  const sBarW       = Math.round((survivorPct / 100) * (CARD_W - PAD * 2));
  const dBarW       = (CARD_W - PAD * 2) - sBarW;

  // ── Icon ──────────────────────────────────────────────────────────────
  let iconBuffer = null;
  try {
    const raw = await sharp(iconFile())
      .resize(ICON_SZ, ICON_SZ, { fit: 'cover' }).png().toBuffer();
    const mask = await sharp(Buffer.from(
      `<svg width="${ICON_SZ}" height="${ICON_SZ}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${ICON_SZ}" height="${ICON_SZ}" rx="10" fill="white"/></svg>`
    )).png().toBuffer();
    iconBuffer = await sharp(raw).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
  } catch (err) { iconLoadFailed(err); } // card is drawn without the logo

  const composites = [];
  if (iconBuffer) composites.push({ input: iconBuffer, top: ICON_Y, left: ICON_X });

  // ── Header ────────────────────────────────────────────────────────────
  const textX      = iconBuffer ? ICON_X + ICON_SZ + 14 : 20;
  const titleEl    = `<text x="${textX}" y="42" fill="#e8e9eb" font-size="20" font-weight="bold" font-family="DejaVu Sans">${escapeXml(title)}</text>`;
  const subtitleEl = subtitle ? `<text x="${textX}" y="63" fill="#b5b9bf" font-size="14" font-family="DejaVu Sans">${escapeXml(subtitle)}</text>` : '';

  // Header stat boxes — rounds + lookback
  const BOX_W = 180, BOX_H = 62, BOX_GAP = 10, BOX_Y = Math.round((HEADER_H - BOX_H) / 2);
  const bx1 = CARD_W - 14 - BOX_W * 2 - BOX_GAP;
  const bx2 = CARD_W - 14 - BOX_W;
  const headerBoxes = `
    <rect x="${bx1}" y="${BOX_Y}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#111214"/>
    <circle cx="${bx1 + 16}" cy="${BOX_Y + 20}" r="4.5" fill="#5865F2"/>
    <text x="${bx1 + 28}" y="${BOX_Y + 24}" fill="#b5b9bf" font-size="13" font-family="DejaVu Sans">Total Rounds</text>
    <text x="${bx1 + 14}" y="${BOX_Y + 55}" fill="#5865F2" font-size="28" font-weight="bold" font-family="DejaVu Sans">${escapeXml(totalRounds.toLocaleString())}</text>
    <rect x="${bx2}" y="${BOX_Y}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#111214"/>
    <circle cx="${bx2 + 16}" cy="${BOX_Y + 20}" r="4.5" fill="#72767d"/>
    <text x="${bx2 + 28}" y="${BOX_Y + 24}" fill="#b5b9bf" font-size="13" font-family="DejaVu Sans">Lookback</text>
    <text x="${bx2 + 14}" y="${BOX_Y + 55}" fill="#b5b9bf" font-size="16" font-family="DejaVu Sans">${escapeXml(lookback)}</text>`;

  // ── Section 1 — Win rate hero ─────────────────────────────────────────
  const LABEL_Y  = SEC1_Y + 20;
  const NUM_Y    = SEC1_Y + 82;
  const BAR_Y    = SEC1_Y + 98;
  const DELTA_Y  = SEC1_Y + 128;
  const HALF_X   = Math.floor(CARD_W / 2);

  const deltaColor = winDelta === null ? '#72767d'
    : Math.abs(winDelta) < 3 ? '#72767d'
    : winDelta > 0 ? '#ED4245'  // dino going up = bad for survivors
    : '#57F287';
  const deltaStr = winDelta === null ? 'No prior week data'
    : winDelta === 0 ? 'Steady vs last week'
    : `${winDelta > 0 ? '+' : ''}${winDelta} pts vs last week`;

  const sec1 = `
    <text x="${PAD}" y="${LABEL_Y}" fill="#ED4245" font-size="11" font-weight="bold"
          font-family="DejaVu Sans" letter-spacing="1">DINO WIN</text>
    <text x="${PAD}" y="${NUM_Y}" fill="#ED4245" font-size="64" font-weight="bold"
          font-family="DejaVu Sans">${dinoPct}%</text>

    <text x="${CARD_W - PAD}" y="${LABEL_Y}" fill="#57F287" font-size="11" font-weight="bold"
          font-family="DejaVu Sans" letter-spacing="1" text-anchor="end">SURVIVOR WIN</text>
    <text x="${CARD_W - PAD}" y="${NUM_Y}" fill="#57F287" font-size="64" font-weight="bold"
          font-family="DejaVu Sans" text-anchor="end">${survivorPct}%</text>

    <rect x="${PAD}" y="${BAR_Y}" width="${CARD_W - PAD * 2}" height="14" rx="6"
          fill="rgba(255,255,255,0.06)"/>
    ${dBarW > 0 ? `<rect x="${PAD}" y="${BAR_Y}" width="${dBarW}" height="14" rx="6" fill="#ED4245" opacity="0.8"/>` : ''}
    ${sBarW > 0 ? `<rect x="${PAD + dBarW}" y="${BAR_Y}" width="${sBarW}" height="14" rx="6" fill="#57F287" opacity="0.8"/>` : ''}

    <text x="${HALF_X}" y="${DELTA_Y}" fill="${deltaColor}" font-size="13"
          font-family="DejaVu Sans" text-anchor="middle">${escapeXml(deltaStr)}</text>`;

  // ── Section 2 — KPI row ───────────────────────────────────────────────
  const KPI_W  = Math.floor((CARD_W - PAD * 2 - 10) / 2);
  const KPI1_X = PAD;
  const KPI2_X = PAD + KPI_W + 10;
  const KPI_MID= SEC2_Y + Math.floor(SEC2_H / 2);

  const sec2 = `
    <rect x="${KPI1_X}" y="${SEC2_Y + 8}" width="${KPI_W}" height="${SEC2_H - 16}" rx="7"
          fill="#111214" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
    <text x="${KPI1_X + 16}" y="${SEC2_Y + 28}" fill="#4a4d5e" font-size="10"
          font-family="DejaVu Sans" letter-spacing="1">TOP MVP WEAPON</text>
    <text x="${KPI1_X + 16}" y="${SEC2_Y + 56}" fill="#e8e9eb" font-size="22" font-weight="bold"
          font-family="DejaVu Sans">${escapeXml(topWeapon?.name ?? '—')}</text>
    <text x="${KPI1_X + 16}" y="${SEC2_Y + 74}" fill="#72767d" font-size="12"
          font-family="DejaVu Sans">${topWeapon ? `${topWeapon.count}× MVP rounds` : 'No data'}</text>

    <rect x="${KPI2_X}" y="${SEC2_Y + 8}" width="${KPI_W}" height="${SEC2_H - 16}" rx="7"
          fill="#111214" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>
    <text x="${KPI2_X + 16}" y="${SEC2_Y + 28}" fill="#4a4d5e" font-size="10"
          font-family="DejaVu Sans" letter-spacing="1">TOP MVP VEHICLE</text>
    <text x="${KPI2_X + 16}" y="${SEC2_Y + 56}" fill="#e8e9eb" font-size="22" font-weight="bold"
          font-family="DejaVu Sans">${escapeXml(topVehicle?.name ?? '—')}</text>
    <text x="${KPI2_X + 16}" y="${SEC2_Y + 74}" fill="#72767d" font-size="12"
          font-family="DejaVu Sans">${topVehicle ? `${topVehicle.count}× MVP rounds` : 'No data'}</text>`;

  // ── Section 3 — Map rankings ──────────────────────────────────────────
  const MAP_BAR_MAX = Math.floor((CARD_W - PAD * 2) * 0.45);
  const MAP_BAR_X   = PAD + 130;
  const MAP_PCT_X   = MAP_BAR_X + MAP_BAR_MAX + 12;
  const MAP_SURV_X  = MAP_PCT_X + 52;
  const maxMapRounds = maps.length > 0 ? maps[0].rounds : 1;

  let sec3 = `
    <text x="${PAD}" y="${SEC3_Y + 18}" fill="#4a4d5e" font-size="10"
          font-family="DejaVu Sans" letter-spacing="1">MAP POPULARITY</text>
    <text x="${MAP_BAR_X + MAP_BAR_MAX / 2}" y="${SEC3_Y + 18}" fill="#4a4d5e" font-size="10"
          font-family="DejaVu Sans" text-anchor="middle" letter-spacing="1">ROUNDS</text>
    <text x="${MAP_SURV_X}" y="${SEC3_Y + 18}" fill="#4a4d5e" font-size="10"
          font-family="DejaVu Sans" letter-spacing="1">SURV WIN</text>`;

  maps.forEach((map, i) => {
    const rowY      = SEC3_Y + 28 + i * 38;
    const mapColor  = MAP_COLORS[map.name] ?? '#5865F2';
    const barW      = Math.round((map.rounds / maxMapRounds) * MAP_BAR_MAX);
    const sWinPct   = map.rounds > 0 ? Math.round((map.survivorWins / map.rounds) * 100) : 0;
    const sColor    = sWinPct >= 55 ? '#57F287' : sWinPct <= 45 ? '#ED4245' : '#FEE75C';
    const roundPct  = Math.round((map.rounds / totalRounds) * 100);

    sec3 += `
      <rect x="${PAD}" y="${rowY}" width="120" height="30" rx="5"
            fill="${mapColor}" opacity="0.08"/>
      <rect x="${PAD}" y="${rowY}" width="4" height="30" rx="2" fill="${mapColor}"/>
      <text x="${PAD + 12}" y="${rowY + 20}" fill="${mapColor}" font-size="14" font-weight="bold"
            font-family="DejaVu Sans">${escapeXml(map.name)}</text>

      <rect x="${MAP_BAR_X}" y="${rowY + 8}" width="${MAP_BAR_MAX}" height="14" rx="4"
            fill="rgba(255,255,255,0.05)"/>
      <rect x="${MAP_BAR_X}" y="${rowY + 8}" width="${barW}" height="14" rx="4"
            fill="${mapColor}" opacity="0.6"/>
      <text x="${MAP_PCT_X}" y="${rowY + 20}" fill="#8b8fa8" font-size="13"
            font-family="DejaVu Sans">${map.rounds.toLocaleString()}</text>
      <text x="${MAP_SURV_X}" y="${rowY + 20}" fill="${sColor}" font-size="13" font-weight="bold"
            font-family="DejaVu Sans">${sWinPct}%</text>`;
  });

  // ── Section 4 — Item adoption ─────────────────────────────────────────
  const AD_BAR_X   = PAD + 110;
  const AD_BAR_MAX = Math.floor((CARD_W - PAD * 2) * 0.55);
  const AD_PCT_X   = AD_BAR_X + AD_BAR_MAX + 12;
  const maxAdoption= adoption.length > 0 ? adoption[0].pct : 1;

  let sec4 = `
    <text x="${PAD}" y="${SEC4_Y + 18}" fill="#4a4d5e" font-size="10"
          font-family="DejaVu Sans" letter-spacing="1">ITEM ADOPTION</text>`;

  adoption.forEach((item, i) => {
    const rowY = SEC4_Y + 24 + i * 30;
    const barW = Math.round((item.pct / Math.max(maxAdoption, 1)) * AD_BAR_MAX);

    sec4 += `
      <text x="${PAD}" y="${rowY + 16}" fill="#8b8fa8" font-size="12"
            font-family="DejaVu Sans">${escapeXml(item.label)}</text>
      <rect x="${AD_BAR_X}" y="${rowY + 5}" width="${AD_BAR_MAX}" height="10" rx="3"
            fill="rgba(255,255,255,0.05)"/>
      <rect x="${AD_BAR_X}" y="${rowY + 5}" width="${barW}" height="10" rx="3"
            fill="#5865F2" opacity="0.7"/>
      <text x="${AD_PCT_X}" y="${rowY + 16}" fill="#b5b9bf" font-size="12" font-weight="bold"
            font-family="DejaVu Sans">${item.pct}%</text>`;
  });

  // ── Footer ────────────────────────────────────────────────────────────
  const ftY = FOOTER_Y + 26;
  const footerLeft = lookback
    ? `<text x="20" y="${ftY}" fill="#72767d" font-size="13" font-family="DejaVu Sans">Lookback: ${escapeXml(lookback)} — UTC</text>`
    : '';
  const footerRight = `
    <rect x="${CARD_W - 118}" y="${FOOTER_Y + 10}" width="28" height="20" rx="5" fill="#5865F2"/>
    <text x="${CARD_W - 104}" y="${FOOTER_Y + 24}" fill="white" font-size="11" font-weight="bold"
          font-family="DejaVu Sans" text-anchor="middle">PG</text>
    <text x="${CARD_W - 84}" y="${ftY}" fill="#72767d" font-size="13"
          font-family="DejaVu Sans">PrimalGame</text>`;

  // ── Section dividers ──────────────────────────────────────────────────
  const dividers = [SEC2_Y, SEC3_Y, SEC4_Y].map(y =>
    `<line x1="${PAD}" y1="${y}" x2="${CARD_W - PAD}" y2="${y}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>`
  ).join('');

  // ── Card SVG ──────────────────────────────────────────────────────────
  const cardSvg = `
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${HEADER_H}" fill="#1e2024"/>
  <rect y="${HEADER_H}" width="${CARD_W}" height="${BODY_H}" fill="#15171a"/>
  <rect y="${FOOTER_Y}" width="${CARD_W}" height="${FOOTER_H}" fill="#0e0f11"/>
  <line x1="0" y1="${HEADER_H}" x2="${CARD_W}" y2="${HEADER_H}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  <line x1="0" y1="${FOOTER_Y}" x2="${CARD_W}" y2="${FOOTER_Y}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  ${headerBoxes}
  ${titleEl}
  ${subtitleEl}
  ${dividers}
  ${sec1}
  ${sec2}
  ${sec3}
  ${sec4}
  ${footerLeft}
  ${footerRight}
</svg>`;

  const flat = composites.length > 0
    ? await sharp(Buffer.from(cardSvg)).composite(composites).png().toBuffer()
    : await sharp(Buffer.from(cardSvg)).png().toBuffer();

  const maskBuffer = await sharp(Buffer.from(`
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${CARD_H}" rx="${CORNER_R}" ry="${CORNER_R}" fill="white"/>
</svg>`)).png().toBuffer();

  return sharp(flat).composite([{ input: maskBuffer, blend: 'dest-in' }]).png().toBuffer();
}

/**
 * Game stats overview card — 1200px wide.
 * Hero: large dino/survivor split with bar.
 * Body: 2×2 map grid with win rates + round counts, game mode breakdown.
 */
async function buildGameStatsOverviewCard({
  title       = '',
  subtitle    = '',
  lookback    = '',
  totalRounds = 0,
  dinoWins    = 0,
  survivorWins= 0,
  maps        = [],   // [{ name, dinoWins, survivorWins, total }]
  modes       = [],   // [{ name, dinoWins, survivorWins, total }]
} = {}) {
  const CARD_W   = 1200;
  const HEADER_H = 90;
  const FOOTER_H = 40;
  const CORNER_R = 14;
  const ICON_SZ  = 48;
  const ICON_X   = 14;
  const ICON_Y   = 21;
  const PAD      = 24;

  const total       = totalRounds || 1;
  const dinoPct     = Math.round((dinoWins / total) * 100);
  const survivorPct = 100 - dinoPct;
  const dBarW       = Math.round((dinoPct / 100) * (CARD_W - PAD * 2));
  const sBarW       = (CARD_W - PAD * 2) - dBarW;

  // ── Section heights ───────────────────────────────────────────────────
  const HERO_H  = 140;
  const MAP_H   = 200;
  const MODE_H  = 60 + modes.length * 36;
  const BODY_H  = 16 + HERO_H + 16 + MAP_H + 16 + MODE_H + 16;
  const CARD_H  = HEADER_H + BODY_H + FOOTER_H;
  const FOOTER_Y = HEADER_H + BODY_H;

  const HERO_Y  = HEADER_H + 16;
  const MAP_Y   = HERO_Y + HERO_H + 16;
  const MODE_Y  = MAP_Y + MAP_H + 16;

  // ── Icon ──────────────────────────────────────────────────────────────
  let iconBuffer = null;
  try {
    const raw = await sharp(iconFile())
      .resize(ICON_SZ, ICON_SZ, { fit: 'cover' }).png().toBuffer();
    const mask = await sharp(Buffer.from(
      `<svg width="${ICON_SZ}" height="${ICON_SZ}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${ICON_SZ}" height="${ICON_SZ}" rx="10" fill="white"/></svg>`
    )).png().toBuffer();
    iconBuffer = await sharp(raw).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
  } catch (err) { iconLoadFailed(err); } // card is drawn without the logo

  const composites = [];
  if (iconBuffer) composites.push({ input: iconBuffer, top: ICON_Y, left: ICON_X });

  // ── Header ────────────────────────────────────────────────────────────
  const textX   = iconBuffer ? ICON_X + ICON_SZ + 14 : 20;
  const titleEl = `<text x="${textX}" y="42" fill="#e8e9eb" font-size="20" font-weight="bold" font-family="DejaVu Sans">${escapeXml(title)}</text>`;
  const subEl   = subtitle ? `<text x="${textX}" y="63" fill="#b5b9bf" font-size="14" font-family="DejaVu Sans">${escapeXml(subtitle)}</text>` : '';

  const BOX_W = 180, BOX_H = 62, BOX_GAP = 10, BOX_Y = Math.round((HEADER_H - BOX_H) / 2);
  const bx1 = CARD_W - 14 - BOX_W * 2 - BOX_GAP;
  const bx2 = CARD_W - 14 - BOX_W;
  const headerBoxes = `
    <rect x="${bx1}" y="${BOX_Y}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#111214"/>
    <circle cx="${bx1 + 16}" cy="${BOX_Y + 20}" r="4.5" fill="#5865F2"/>
    <text x="${bx1 + 28}" y="${BOX_Y + 24}" fill="#b5b9bf" font-size="13" font-family="DejaVu Sans">Total Rounds</text>
    <text x="${bx1 + 14}" y="${BOX_Y + 55}" fill="#5865F2" font-size="28" font-weight="bold" font-family="DejaVu Sans">${escapeXml(totalRounds.toLocaleString())}</text>
    <rect x="${bx2}" y="${BOX_Y}" width="${BOX_W}" height="${BOX_H}" rx="6" fill="#111214"/>
    <circle cx="${bx2 + 16}" cy="${BOX_Y + 20}" r="4.5" fill="#72767d"/>
    <text x="${bx2 + 28}" y="${BOX_Y + 24}" fill="#b5b9bf" font-size="13" font-family="DejaVu Sans">Lookback</text>
    <text x="${bx2 + 14}" y="${BOX_Y + 55}" fill="#b5b9bf" font-size="16" font-family="DejaVu Sans">${escapeXml(lookback)}</text>`;

  // ── Hero section ──────────────────────────────────────────────────────
  const BAR_Y = HERO_Y + 90;
  const hero = `
    <text x="${PAD}" y="${HERO_Y + 18}" fill="#ED4245" font-size="11" font-weight="bold"
          font-family="DejaVu Sans" letter-spacing="1">DINO WIN</text>
    <text x="${PAD}" y="${HERO_Y + 78}" fill="#ED4245" font-size="60" font-weight="bold"
          font-family="DejaVu Sans">${dinoPct}%</text>

    <text x="${CARD_W - PAD}" y="${HERO_Y + 18}" fill="#57F287" font-size="11" font-weight="bold"
          font-family="DejaVu Sans" letter-spacing="1" text-anchor="end">SURVIVOR WIN</text>
    <text x="${CARD_W - PAD}" y="${HERO_Y + 78}" fill="#57F287" font-size="60" font-weight="bold"
          font-family="DejaVu Sans" text-anchor="end">${survivorPct}%</text>

    <rect x="${PAD}" y="${BAR_Y}" width="${CARD_W - PAD * 2}" height="12" rx="6"
          fill="rgba(255,255,255,0.06)"/>
    ${dBarW > 0 ? `<rect x="${PAD}" y="${BAR_Y}" width="${dBarW}" height="12" rx="6" fill="#ED4245" opacity="0.8"/>` : ''}
    ${sBarW > 0 ? `<rect x="${PAD + dBarW}" y="${BAR_Y}" width="${sBarW}" height="12" rx="6" fill="#57F287" opacity="0.8"/>` : ''}`;

  // ── Map grid (2×2) ────────────────────────────────────────────────────
  const MAP_PANEL_W = Math.floor((CARD_W - PAD * 2 - 16) / 4);
  let mapSvg = `
    <text x="${PAD}" y="${MAP_Y - 6}" fill="#4a4d5e" font-size="10"
          font-family="DejaVu Sans" letter-spacing="1">PER MAP</text>`;

  maps.slice(0, 4).forEach((map, i) => {
    const mx       = PAD + i * (MAP_PANEL_W + Math.floor(16 / 3));
    const my       = MAP_Y + 8;
    const mapColor = MAP_COLORS[map.name] ?? '#5865F2';
    const mTotal   = map.total || 1;
    const mDinoPct = Math.round((map.dinoWins / mTotal) * 100);
    const mSurvPct = 100 - mDinoPct;
    const mDBarW   = Math.round((mDinoPct / 100) * (MAP_PANEL_W - 16));
    const mSBarW   = (MAP_PANEL_W - 16) - mDBarW;
    const lowSample = map.total < 20 ? ' ⚠' : '';

    mapSvg += `
      <rect x="${mx}" y="${my}" width="${MAP_PANEL_W}" height="${MAP_H - 16}"
            rx="8" fill="#111214" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
      <rect x="${mx}" y="${my}" width="4" height="${MAP_H - 16}" rx="2" fill="${mapColor}"/>

      <text x="${mx + 14}" y="${my + 24}" fill="${mapColor}" font-size="13" font-weight="bold"
            font-family="DejaVu Sans">${escapeXml(map.name)}</text>
      <text x="${mx + 14}" y="${my + 40}" fill="#4a4d5e" font-size="11"
            font-family="DejaVu Sans">${map.total.toLocaleString()}r${lowSample}</text>

      <text x="${mx + 14}" y="${my + 80}" fill="#ED4245" font-size="32" font-weight="bold"
            font-family="DejaVu Sans">${mDinoPct}%</text>
      <text x="${mx + 14}" y="${my + 100}" fill="#4a4d5e" font-size="10"
            font-family="DejaVu Sans" letter-spacing="1">DINO WIN</text>

      <text x="${mx + MAP_PANEL_W - 8}" y="${my + 80}" fill="#57F287" font-size="32" font-weight="bold"
            font-family="DejaVu Sans" text-anchor="end">${mSurvPct}%</text>
      <text x="${mx + MAP_PANEL_W - 8}" y="${my + 100}" fill="#4a4d5e" font-size="10"
            font-family="DejaVu Sans" text-anchor="end" letter-spacing="1">SURV WIN</text>

      <rect x="${mx + 8}" y="${my + 112}" width="${MAP_PANEL_W - 16}" height="8" rx="4"
            fill="rgba(255,255,255,0.06)"/>
      ${mDBarW > 0 ? `<rect x="${mx + 8}" y="${my + 112}" width="${mDBarW}" height="8" rx="4" fill="#ED4245" opacity="0.7"/>` : ''}
      ${mSBarW > 0 ? `<rect x="${mx + 8 + mDBarW}" y="${my + 112}" width="${mSBarW}" height="8" rx="4" fill="#57F287" opacity="0.7"/>` : ''}`;
  });

  // ── Game mode breakdown ───────────────────────────────────────────────
  let modeSvg = `
    <text x="${PAD}" y="${MODE_Y - 6}" fill="#4a4d5e" font-size="10"
          font-family="DejaVu Sans" letter-spacing="1">BY GAME MODE</text>`;

  const MODE_W = Math.floor((CARD_W - PAD * 2 - 16) / Math.max(modes.length, 1));
  modes.forEach((mode, i) => {
    const mx      = PAD + i * (MODE_W + Math.floor(16 / Math.max(modes.length - 1, 1)));
    const mTotal  = mode.total || 1;
    const mDPct   = Math.round((mode.dinoWins / mTotal) * 100);
    const mSPct   = 100 - mDPct;
    const mDBarW  = Math.round((mDPct / 100) * (MODE_W - 16));
    const mSBarW  = (MODE_W - 16) - mDBarW;
    const lowSample = mode.total < 20 ? ' ⚠' : '';

    modeSvg += `
      <rect x="${mx}" y="${MODE_Y + 8}" width="${MODE_W}" height="${MODE_H - 16}"
            rx="8" fill="#111214" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
      <text x="${mx + 14}" y="${MODE_Y + 30}" fill="#e8e9eb" font-size="14" font-weight="bold"
            font-family="DejaVu Sans">${escapeXml(mode.name)}</text>
      <text x="${mx + 14}" y="${MODE_Y + 47}" fill="#4a4d5e" font-size="11"
            font-family="DejaVu Sans">${mode.total.toLocaleString()}r${lowSample}</text>
      <text x="${mx + MODE_W / 2 - 20}" y="${MODE_Y + 30}" fill="#ED4245" font-size="14" font-weight="bold"
            font-family="DejaVu Sans" text-anchor="end">Dino ${mDPct}%</text>
      <text x="${mx + MODE_W / 2 + 20}" y="${MODE_Y + 30}" fill="#57F287" font-size="14" font-weight="bold"
            font-family="DejaVu Sans">Surv ${mSPct}%</text>
      <rect x="${mx + 8}" y="${MODE_Y + 52}" width="${MODE_W - 16}" height="8" rx="4"
            fill="rgba(255,255,255,0.06)"/>
      ${mDBarW > 0 ? `<rect x="${mx + 8}" y="${MODE_Y + 52}" width="${mDBarW}" height="8" rx="4" fill="#ED4245" opacity="0.7"/>` : ''}
      ${mSBarW > 0 ? `<rect x="${mx + 8 + mDBarW}" y="${MODE_Y + 52}" width="${mSBarW}" height="8" rx="4" fill="#57F287" opacity="0.7"/>` : ''}`;
  });

  // ── Footer ────────────────────────────────────────────────────────────
  const ftY = FOOTER_Y + 26;
  const footerLeft = lookback
    ? `<text x="20" y="${ftY}" fill="#72767d" font-size="13" font-family="DejaVu Sans">Lookback: ${escapeXml(lookback)} — UTC</text>`
    : '';
  const footerRight = `
    <rect x="${CARD_W - 118}" y="${FOOTER_Y + 10}" width="28" height="20" rx="5" fill="#5865F2"/>
    <text x="${CARD_W - 104}" y="${FOOTER_Y + 24}" fill="white" font-size="11" font-weight="bold"
          font-family="DejaVu Sans" text-anchor="middle">PG</text>
    <text x="${CARD_W - 84}" y="${ftY}" fill="#72767d" font-size="13"
          font-family="DejaVu Sans">PrimalGame</text>`;

  const dividers = [MAP_Y - 8, MODE_Y - 8].map(y =>
    `<line x1="${PAD}" y1="${y}" x2="${CARD_W - PAD}" y2="${y}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>`
  ).join('');

  const cardSvg = `
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${HEADER_H}" fill="#1e2024"/>
  <rect y="${HEADER_H}" width="${CARD_W}" height="${BODY_H}" fill="#15171a"/>
  <rect y="${FOOTER_Y}" width="${CARD_W}" height="${FOOTER_H}" fill="#0e0f11"/>
  <line x1="0" y1="${HEADER_H}" x2="${CARD_W}" y2="${HEADER_H}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  <line x1="0" y1="${FOOTER_Y}" x2="${CARD_W}" y2="${FOOTER_Y}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  ${headerBoxes}
  ${titleEl}
  ${subEl}
  ${dividers}
  ${hero}
  ${mapSvg}
  ${modeSvg}
  ${footerLeft}
  ${footerRight}
</svg>`;

  const flat = composites.length > 0
    ? await sharp(Buffer.from(cardSvg)).composite(composites).png().toBuffer()
    : await sharp(Buffer.from(cardSvg)).png().toBuffer();

  const maskBuffer = await sharp(Buffer.from(`
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${CARD_H}" rx="${CORNER_R}" ry="${CORNER_R}" fill="white"/>
</svg>`)).png().toBuffer();

  return sharp(flat).composite([{ input: maskBuffer, blend: 'dest-in' }]).png().toBuffer();
}

// ─── buildWinRateCardV2 ───────────────────────────────────────────────────────
// Experimental redesign v2.1 — improvements:
//   1. Full-width top accent stripe (vs 4px left stripe)
//   2. Desaturated bar fills, full saturation numbers
//   3. Elevated info zone background for depth separation
//   4. Stronger cell borders for surface elevation
//   5. Bracket bars use displayPct for fill (not raw survivorPct)
//   6. Three-tier type hierarchy: bold numbers / regular labels / muted sub
async function buildWinRateCardV2({
  itemName      = '',
  category      = '',
  lookback      = '',
  rounds        = 0,
  survivorWins  = 0,
  dinoWins      = 0,
  bestMap       = null,
  coItem        = null,
  baseline      = null,
  levelBrackets = [],
  gameModeData  = null,
} = {}) {
  const CARD_W   = 1200;
  const FOOTER_H = 40;
  const CORNER_R = 14;
  const PAD      = 36;

  const isDinoCard  = category === 'dino';
  const survivorPct = rounds > 0 ? Math.round((survivorWins / rounds) * 100) : 0;
  const dinoPct     = 100 - survivorPct;
  const leftPct     = isDinoCard ? dinoPct    : survivorPct;
  const rightPct    = isDinoCard ? survivorPct : dinoPct;
  const leftLabel   = isDinoCard ? 'DINO WIN'      : 'SURVIVOR WIN';
  const rightLabel  = isDinoCard ? 'SURVIVOR WIN'  : 'DINO WIN';
  const leftColor   = isDinoCard ? '#ED4245'       : '#57F287';
  const rightColor  = isDinoCard ? '#57F287'       : '#ED4245';
  const catLabel    = category === 'vehicle' ? 'VEHICLE' : isDinoCard ? 'DINOSAUR' : 'WEAPON';
  const catColor    = category === 'vehicle' ? '#5865F2' : isDinoCard ? '#F5863A'  : '#ED4245';
  const coLabel     = category === 'vehicle' ? 'TOP CO-GUN' : isDinoCard ? 'TOP CO-DINO' : 'TOP CO-CAR';

  const dominantPct   = Math.max(leftPct, rightPct);
  const dominantColor = leftPct > rightPct ? leftColor : rightColor;
  const tintOpacity   = dominantPct >= 58 ? 0.06 : dominantPct >= 52 ? 0.035 : 0.015;

  // ── Load icon first so TEXT_X can reference it ────────────────────────────
  const ICON_SZ = 28;
  let iconCircleBuffer = null;
  try {
    const iconRaw = await sharp(iconFile())
      .resize(ICON_SZ, ICON_SZ, { fit: 'cover' })
      .png()
      .toBuffer();
    const iconMask = await sharp(Buffer.from(
      `<svg width="${ICON_SZ}" height="${ICON_SZ}" xmlns="http://www.w3.org/2000/svg">
        <circle cx="${ICON_SZ / 2}" cy="${ICON_SZ / 2}" r="${ICON_SZ / 2}" fill="white"/>
      </svg>`
    )).png().toBuffer();
    iconCircleBuffer = await sharp(iconRaw)
      .composite([{ input: iconMask, blend: 'dest-in' }])
      .png()
      .toBuffer();
  } catch (err) { iconLoadFailed(err); } // card is drawn without the logo

  const HEADER_H  = 100;
  const HERO_H    = 140;
  const INFO_H    = 100;
  const BRACKET_H  = levelBrackets.length > 0 ? 28 + levelBrackets.length * 28 : 0;
  const PLATFORM_H = 28 + 3 * 28;
  const ABILITY_H  = isDinoCard ? 28 + 3 * 28 : 0;
  const BODY_H     = HEADER_H + HERO_H + INFO_H + BRACKET_H + (BRACKET_H > 0 ? 16 : 0) + PLATFORM_H + 24 + ABILITY_H + (isDinoCard ? 32 : 0);
  const CARD_H     = BODY_H + FOOTER_H + 24;

  const HERO_Y    = HEADER_H;
  const INFO_Y    = HEADER_H + HERO_H;
  const BRACKET_Y = INFO_Y + INFO_H + 32;
  const FOOTER_Y  = CARD_H - FOOTER_H;

  const ACCENT_H  = 3;
  const TEXT_X    = iconCircleBuffer ? PAD + ICON_SZ + 12 : PAD;
  const header = `
    <rect x="0" y="0" width="${CARD_W}" height="${ACCENT_H}" fill="${catColor}" opacity="0.9"/>
    <text x="${TEXT_X}" y="${ACCENT_H + 24}" fill="${catColor}" font-size="10"
          font-family="DejaVu Sans" letter-spacing="2">${escapeXml(catLabel + ' WIN RATE')}</text>
    <text x="${TEXT_X}" y="${ACCENT_H + 62}" fill="#e8e9eb" font-size="36" font-weight="bold"
          font-family="DejaVu Sans">${escapeXml(itemName)}</text>
    <text x="${TEXT_X}" y="${ACCENT_H + 84}" fill="#5a5e6e" font-size="13"
          font-family="DejaVu Sans">${escapeXml(rounds.toLocaleString())} rounds · ${escapeXml(lookback)}</text>
    <line x1="0" y1="${HEADER_H}" x2="${CARD_W}" y2="${HEADER_H}"
          stroke="rgba(255,255,255,0.05)" stroke-width="1"/>`;

  const BAR_Y    = HERO_Y + 80;
  const BAR_H    = 20;
  const BAR_X    = PAD;
  const BAR_W    = CARD_W - PAD * 2;
  const sBarW    = Math.round((survivorPct / 100) * BAR_W);
  const dBarW    = BAR_W - sBarW;
  const leftBarW  = isDinoCard ? dBarW : sBarW;
  const rightBarW = isDinoCard ? sBarW : dBarW;

  const leftBarColor  = isDinoCard ? '#c43336' : '#3db866';
  const rightBarColor = isDinoCard ? '#3db866' : '#c43336';

  // Inline round counts — only shown if segment wide enough to contain label
  const leftRounds    = isDinoCard ? dinoWins     : survivorWins;
  const rightRounds   = isDinoCard ? survivorWins : dinoWins;
  const MIN_LABEL_W   = 90;
  const leftBarLabel  = leftBarW  >= MIN_LABEL_W ? `${leftRounds.toLocaleString()}r`  : '';
  const rightBarLabel = rightBarW >= MIN_LABEL_W ? `${rightRounds.toLocaleString()}r` : '';
  const leftLabelX    = BAR_X + leftBarW / 2;
  const rightLabelX   = BAR_X + leftBarW + rightBarW / 2;

  const hero = `
    <rect x="0" y="${HERO_Y}" width="${CARD_W}" height="${HERO_H}"
          fill="${dominantColor}" opacity="${tintOpacity}"/>
    <text x="${PAD}" y="${HERO_Y + 20}" fill="${leftColor}" font-size="10"
          font-family="DejaVu Sans" letter-spacing="2">${escapeXml(leftLabel)}</text>
    <text x="${PAD}" y="${HERO_Y + 72}" fill="${leftColor}" font-size="64" font-weight="bold"
          font-family="DejaVu Sans">${leftPct}%</text>
    <text x="${CARD_W - PAD}" y="${HERO_Y + 20}" fill="${rightColor}" font-size="10"
          font-family="DejaVu Sans" letter-spacing="2" text-anchor="end">${escapeXml(rightLabel)}</text>
    <text x="${CARD_W - PAD}" y="${HERO_Y + 72}" fill="${rightColor}" font-size="64" font-weight="bold"
          font-family="DejaVu Sans" text-anchor="end">${rightPct}%</text>
    <rect x="${BAR_X}" y="${BAR_Y}" width="${BAR_W}" height="${BAR_H}" rx="8"
          fill="rgba(255,255,255,0.05)"/>
    ${leftBarW  > 0 ? `<rect x="${BAR_X}" y="${BAR_Y}" width="${Math.max(0, leftBarW - 1)}" height="${BAR_H}" rx="8" fill="${leftBarColor}" opacity="0.9"/>` : ''}
    ${rightBarW > 0 ? `<rect x="${BAR_X + leftBarW + 1}" y="${BAR_Y}" width="${Math.max(0, rightBarW - 1)}" height="${BAR_H}" rx="8" fill="${rightBarColor}" opacity="0.9"/>` : ''}
    ${leftBarLabel  ? `<text x="${leftLabelX.toFixed(0)}"  y="${BAR_Y + 14}" fill="rgba(255,255,255,0.75)" font-size="11" font-family="DejaVu Sans" text-anchor="middle">${escapeXml(leftBarLabel)}</text>`  : ''}
    ${rightBarLabel ? `<text x="${rightLabelX.toFixed(0)}" y="${BAR_Y + 14}" fill="rgba(255,255,255,0.75)" font-size="11" font-family="DejaVu Sans" text-anchor="middle">${escapeXml(rightBarLabel)}</text>` : ''}`;

  const CELL_COUNT = 4;
  const CELL_GAP   = 12;
  const CELL_W     = Math.floor((CARD_W - PAD * 2 - CELL_GAP * (CELL_COUNT - 1)) / CELL_COUNT);
  const CELL_H     = INFO_H - 16;
  const CELL_Y     = INFO_Y + 8;

  // Improvement 3: elevated info zone background for depth separation
  const infoZoneBg = `<rect x="0" y="${INFO_Y}" width="${CARD_W}" height="${INFO_H}" fill="#1a1d21"/>`;

  const coItemStr  = coItem  ? (coItem.name.length > 14 ? coItem.name.slice(0, 13) + '…' : coItem.name) : '—';
  const coItemSub  = coItem  ? `${coItem.count}× MVP rounds` : '';
  const bestMapStr = bestMap ? bestMap.name : '—';
  const bestMapSub = bestMap ? `${bestMap.survivorWinPct}% ${isDinoCard ? 'dino' : 'surv'} · ${bestMap.rounds}r${bestMap.rounds < 20 ? ' ⚠' : ''}` : '';
  const baseStr    = baseline ? `${Math.round(baseline.rate * 100)}%` : '—';
  const baseSub    = baseline ? `${baseline.rounds.toLocaleString()}r all-time` : 'not enough data';

  const infoItems = [
    { label: 'BEST MAP',          value: bestMapStr, sub: bestMapSub },
    { label: coLabel,             value: coItemStr,  sub: coItemSub  },
    { label: 'ALL-TIME BASELINE', value: baseStr,    sub: baseSub    },
    gameModeData
      ? (() => {
          const nPct = gameModeData.normal.rounds > 0
            ? Math.round((gameModeData.normal.wins / gameModeData.normal.rounds) * 100) : null;
          const dPct = gameModeData.dt.rounds > 0
            ? Math.round((gameModeData.dt.wins / gameModeData.dt.rounds) * 100) : null;
          const value = nPct !== null ? `${nPct}%` : (dPct !== null ? `${dPct}%` : '—');
          const modeLabel = isDinoCard ? 'surv' : 'surv';
          const sub   = [
            nPct !== null ? `Normal ${nPct}% surv (${gameModeData.normal.rounds}r)` : null,
            dPct !== null ? `DT ${dPct}% surv (${gameModeData.dt.rounds}r)` : null,
          ].filter(Boolean).join(' · ');
          return { label: 'GAME MODE', value, sub };
        })()
      : { label: 'GAME MODE', value: 'PENDING', sub: '', pending: true },
  ];

  let infoCells = infoZoneBg;
  infoItems.forEach((item, i) => {
    const cx        = PAD + i * (CELL_W + CELL_GAP);
    const valueColor = item.pending ? '#3d4050' : '#e8e9eb';
    const valueFontSize = item.pending ? '14' : '20';
    infoCells += `
      <rect x="${cx}" y="${CELL_Y}" width="${CELL_W}" height="${CELL_H}" rx="8"
            fill="#21252b" stroke="rgba(255,255,255,0.10)" stroke-width="1"/>
      <text x="${cx + 14}" y="${CELL_Y + 20}" fill="#7e8294" font-size="10"
            font-family="DejaVu Sans" letter-spacing="1.5">${escapeXml(item.label)}</text>
      <text x="${cx + 14}" y="${CELL_Y + 54}" fill="${valueColor}" font-size="${valueFontSize}" font-weight="bold"
            font-family="DejaVu Sans">${escapeXml(item.value)}</text>
      ${item.sub ? `<text x="${cx + 14}" y="${CELL_Y + 74}" fill="#5a5e6e" font-size="11"
            font-family="DejaVu Sans">${escapeXml(item.sub)}</text>` : ''}`;
  });

  let bracketsSvg = '';
  if (levelBrackets.length > 0) {
    const BR_BAR_X = PAD + 80;
    const BR_BAR_W = Math.floor((CARD_W - PAD * 2 - 80 - 80) * 0.65);
    const BR_PCT_X = BR_BAR_X + BR_BAR_W + 14;

    bracketsSvg += `
      <line x1="${PAD}" y1="${BRACKET_Y - 8}" x2="${CARD_W - PAD}" y2="${BRACKET_Y - 8}"
            stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
      <text x="${PAD}" y="${BRACKET_Y + 14}" fill="#6b6e7a" font-size="9"
            font-family="DejaVu Sans" letter-spacing="2">AVG LOBBY LEVEL</text>`;

    levelBrackets.forEach((br, i) => {
      const rowY       = BRACKET_Y + 24 + i * 28;
      const pct        = br.survivorPct;
      const displayPct = isDinoCard ? (100 - pct) : pct;
      // Improvement 5: bar fill uses displayPct so bar length matches displayed number
      const fill       = Math.round((displayPct / 100) * BR_BAR_W);
      const displayColor = displayPct > 65  ? '#ED4245'
                         : displayPct >= 40 ? '#57F287'
                         : '#FEE75C';
      const barFillColor = displayPct > 65  ? '#c43336'
                         : displayPct >= 40 ? '#3db866'
                         : '#c4a42a';
      const lowSample = br.total < 20 ? ' ⚠' : '';

      // Improvement 6: three-tier hierarchy — bold number, regular label, muted sub
      bracketsSvg += `
        <text x="${PAD}" y="${rowY + 13}" fill="#6b6e7a" font-size="12"
              font-family="DejaVu Sans">${escapeXml(br.label)}</text>
        <rect x="${BR_BAR_X}" y="${rowY + 3}" width="${BR_BAR_W}" height="12" rx="4"
              fill="rgba(255,255,255,0.05)"/>
        <rect x="${BR_BAR_X}" y="${rowY + 3}" width="${fill}" height="12" rx="4"
              fill="${barFillColor}" opacity="0.85"/>
        <text x="${BR_PCT_X}" y="${rowY + 14}" fill="${displayColor}" font-size="14" font-weight="bold"
              font-family="DejaVu Sans">${displayPct}%</text>
        <text x="${CARD_W - PAD}" y="${rowY + 14}" fill="#4a4d5e" font-size="11"
              font-family="DejaVu Sans" text-anchor="end">${br.total}r${lowSample}</text>`;
    });
  }

  // Platform section — placeholder rows until KKG adds platform to payload
  const PLATFORM_Y = BRACKET_Y + BRACKET_H + 32;
  const PL_BAR_X   = PAD + 80;
  const PL_BAR_W   = Math.floor((CARD_W - PAD * 2 - 80 - 80) * 0.65);
  const PL_PCT_X   = PL_BAR_X + PL_BAR_W + 14;
  const platforms  = ['PC', 'Mobile', 'Console'];

  let platformSvg = `
    <line x1="${PAD}" y1="${PLATFORM_Y - 8}" x2="${CARD_W - PAD}" y2="${PLATFORM_Y - 8}"
          stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
    <text x="${PAD}" y="${PLATFORM_Y + 14}" fill="#6b6e7a" font-size="9"
          font-family="DejaVu Sans" letter-spacing="2">PLATFORM BREAKDOWN</text>`;

  const platformColors = ['#7289da', '#57F287', '#FAA61A']; // PC=blurple, Mobile=green, Console=gold

  platforms.forEach((platform, i) => {
    const rowY    = PLATFORM_Y + 24 + i * 28;
    const dotColor = platformColors[i];
    platformSvg += `
      <circle cx="${PAD + 5}" cy="${rowY + 8}" r="4" fill="${dotColor}" opacity="0.8"/>
      <text x="${PAD + 16}" y="${rowY + 13}" fill="#8b8fa8" font-size="12"
            font-family="DejaVu Sans">${escapeXml(platform)}</text>
      <rect x="${PL_BAR_X}" y="${rowY + 3}" width="${PL_BAR_W}" height="12" rx="4"
            fill="rgba(255,255,255,0.05)"/>
      <text x="${PL_PCT_X}" y="${rowY + 14}" fill="#4a4d5e" font-size="13"
            font-family="DejaVu Sans">—</text>
      <text x="${CARD_W - PAD}" y="${rowY + 14}" fill="#3d4050" font-size="11"
            font-family="DejaVu Sans" text-anchor="end">no data yet</text>`;
  });

  // Ability section — dino cards only, placeholder until KKG adds ABILITY_4 to payload
  let abilitySvg = '';
  if (isDinoCard) {
    const ABILITY_Y  = PLATFORM_Y + PLATFORM_H + 32;
    const AB_BAR_X   = PAD + 80;
    const AB_BAR_W   = Math.floor((CARD_W - PAD * 2 - 80 - 80) * 0.65);
    const AB_PCT_X   = AB_BAR_X + AB_BAR_W + 14;
    const abPlatforms = ['PC', 'Mobile', 'Console'];
    const abColors    = ['#7289da', '#57F287', '#FAA61A'];

    abilitySvg = `
      <line x1="${PAD}" y1="${ABILITY_Y - 8}" x2="${CARD_W - PAD}" y2="${ABILITY_Y - 8}"
            stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
      <text x="${PAD}" y="${ABILITY_Y + 14}" fill="#6b6e7a" font-size="9"
            font-family="DejaVu Sans" letter-spacing="2">ABILITY_4 SUCCESS RATE · BY PLATFORM</text>`;

    abPlatforms.forEach((platform, i) => {
      const rowY = ABILITY_Y + 24 + i * 28;
      abilitySvg += `
        <circle cx="${PAD + 5}" cy="${rowY + 8}" r="4" fill="${abColors[i]}" opacity="0.8"/>
        <text x="${PAD + 16}" y="${rowY + 13}" fill="#8b8fa8" font-size="12"
              font-family="DejaVu Sans">${escapeXml(platform)}</text>
        <rect x="${AB_BAR_X}" y="${rowY + 3}" width="${AB_BAR_W}" height="12" rx="4"
              fill="rgba(255,255,255,0.05)"/>
        <text x="${AB_PCT_X}" y="${rowY + 14}" fill="#4a4d5e" font-size="13"
              font-family="DejaVu Sans">—</text>
        <text x="${CARD_W - PAD}" y="${rowY + 14}" fill="#3d4050" font-size="11"
              font-family="DejaVu Sans" text-anchor="end">no data yet</text>`;
    });
  }

  const ftY = FOOTER_Y + 26;
  const footer = `
    <rect y="${FOOTER_Y}" width="${CARD_W}" height="${FOOTER_H}" fill="#0e0f11"/>
    <line x1="0" y1="${FOOTER_Y}" x2="${CARD_W}" y2="${FOOTER_Y}"
          stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
    <text x="${PAD}" y="${ftY}" fill="#72767d" font-size="13"
          font-family="DejaVu Sans">All times UTC</text>
    <text x="${CARD_W - 94}" y="${ftY}" fill="#72767d" font-size="13"
          font-family="DejaVu Sans" text-anchor="end">PrimalGame</text>`;

  // Bracket zone bg — matches body to separate from elevated info zone
  const bracketZoneBg = `
    <rect x="0" y="${INFO_Y + INFO_H}" width="${CARD_W}" height="${BRACKET_H + 64}" fill="#15171a"/>
    <rect x="0" y="${INFO_Y + INFO_H + BRACKET_H + 64}" width="${CARD_W}" height="${PLATFORM_H + (isDinoCard ? ABILITY_H + 72 : 40)}" fill="#161819"/>`;

  const cardSvg = `
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${CARD_H}" fill="#15171a"/>
  ${header}
  ${hero}
  ${bracketZoneBg}
  ${infoCells}
  ${bracketsSvg}
  ${platformSvg}
  ${abilitySvg}
  ${footer}
</svg>`;

  const flat = await sharp(Buffer.from(cardSvg)).png().toBuffer();
  const maskBuffer = await sharp(Buffer.from(`
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${CARD_H}" rx="${CORNER_R}" ry="${CORNER_R}" fill="white"/>
</svg>`)).png().toBuffer();

  return sharp(flat).composite([{ input: maskBuffer, blend: 'dest-in' }]).png().toBuffer();
}

// ─── buildMapChartCardV2 ─────────────────────────────────────────────────────
// Now a pass-through. The actual full-bleed card is rendered inside
// buildLineChartImage / buildDualAxisChartImage when called with overlayOpts.
// mapchart.js calls those directly and passes the result here — we return it.
async function buildMapChartCardV2(chartBuffer, _opts = {}) {
  return chartBuffer;
}

function xmlEscape(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ─── buildPlayerStatsCard ─────────────────────────────────────────────────────
async function buildPlayerStatsCard({
  robloxUsername = '',
  robloxId       = '',
  lookback       = '',
  totalRounds    = 0,
  totalDuration  = 0, // seconds
  avgDuration    = 0, // seconds
  roleBreakdown  = [], // [{ name, count }]
  platformBreakdown = [], // [{ name, count }]
  avgRespawns    = 0,
} = {}) {
  const CARD_W    = 700;
  const PAD       = 24;
  const HEADER_H  = 90;
  const FOOTER_H  = 46;

  const HERO_H     = 110;
  const ROLE_H     = roleBreakdown.length > 0 ? 30 + roleBreakdown.length * 30 : 0;
  const PLATFORM_H = platformBreakdown.length > 0 ? 30 + platformBreakdown.length * 30 : 0;
  const BODY_H     = 16 + HERO_H + (ROLE_H > 0 ? 16 + ROLE_H : 0) + (PLATFORM_H > 0 ? 16 + PLATFORM_H : 0) + 16;
  const CARD_H     = HEADER_H + BODY_H + FOOTER_H;

  const HERO_Y     = HEADER_H + 16;
  const ROLE_Y     = HERO_Y + HERO_H + 16;
  const PLATFORM_Y = ROLE_Y + ROLE_H + (ROLE_H > 0 ? 16 : 0);
  const FOOTER_Y   = HEADER_H + BODY_H;

  function fmtDuration(sec) {
    if (!sec || sec <= 0) return '—';
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  const headerBoxes = `
    <rect x="${CARD_W - 220}" y="16" width="196" height="58" rx="8" fill="#1a1d21" stroke="rgba(255,255,255,0.06)"/>
    <text x="${CARD_W - 202}" y="38" fill="#72767d" font-size="10" font-family="DejaVu Sans" letter-spacing="1">TOTAL ROUNDS</text>
    <text x="${CARD_W - 202}" y="62" fill="#5865F2" font-size="22" font-weight="bold" font-family="DejaVu Sans">${totalRounds.toLocaleString()}</text>`;

  const titleEl = `<text x="${PAD}" y="40" fill="#ffffff" font-size="24" font-weight="bold" font-family="DejaVu Sans">${xmlEscape(robloxUsername || 'Unknown Player')}</text>`;
  const subEl   = `<text x="${PAD}" y="62" fill="#72767d" font-size="13" font-family="DejaVu Sans">Roblox ID: ${xmlEscape(robloxId)} · ${xmlEscape(lookback)}</text>`;

  const heroCellW = Math.floor((CARD_W - PAD * 2 - 16) / 2);
  const hero = `
    <rect x="${PAD}" y="${HERO_Y}" width="${heroCellW}" height="${HERO_H}" rx="8" fill="#1a1d21" stroke="rgba(255,255,255,0.06)"/>
    <text x="${PAD + 16}" y="${HERO_Y + 26}" fill="#6b6e7a" font-size="10" font-family="DejaVu Sans" letter-spacing="1">TOTAL PLAYTIME</text>
    <text x="${PAD + 16}" y="${HERO_Y + 60}" fill="#57F287" font-size="32" font-weight="bold" font-family="DejaVu Sans">${fmtDuration(totalDuration)}</text>
    <text x="${PAD + 16}" y="${HERO_Y + 86}" fill="#4a4d5e" font-size="12" font-family="DejaVu Sans">avg ${fmtDuration(avgDuration)} / round</text>

    <rect x="${PAD + heroCellW + 16}" y="${HERO_Y}" width="${heroCellW}" height="${HERO_H}" rx="8" fill="#1a1d21" stroke="rgba(255,255,255,0.06)"/>
    <text x="${PAD + heroCellW + 32}" y="${HERO_Y + 26}" fill="#6b6e7a" font-size="10" font-family="DejaVu Sans" letter-spacing="1">AVG RESPAWNS</text>
    <text x="${PAD + heroCellW + 32}" y="${HERO_Y + 60}" fill="#FAA61A" font-size="32" font-weight="bold" font-family="DejaVu Sans">${avgRespawns ? avgRespawns.toFixed(1) : '—'}</text>
    <text x="${PAD + heroCellW + 32}" y="${HERO_Y + 86}" fill="#4a4d5e" font-size="12" font-family="DejaVu Sans">per round</text>`;

  let roleSvg = '';
  if (roleBreakdown.length > 0) {
    const totalRoleCount = roleBreakdown.reduce((s, r) => s + r.count, 0) || 1;
    const barX   = PAD + 100;
    const barMax = Math.floor((CARD_W - PAD * 2) * 0.55);
    const pctX   = barX + barMax + 12;

    roleSvg += `<text x="${PAD}" y="${ROLE_Y - 6}" fill="#4a4d5e" font-size="10" font-family="DejaVu Sans" letter-spacing="1">ROLE BREAKDOWN</text>`;
    roleBreakdown.forEach((r, i) => {
      const rowY  = ROLE_Y + 20 + i * 30;
      const pct   = Math.round((r.count / totalRoleCount) * 100);
      const barW  = Math.round((pct / 100) * barMax);
      const color = r.name.toLowerCase() === 'dino' ? '#ED4245' : '#57F287';
      roleSvg += `
        <text x="${PAD}" y="${rowY + 16}" fill="#8b8fa8" font-size="12" font-family="DejaVu Sans">${xmlEscape(r.name)}</text>
        <rect x="${barX}" y="${rowY + 5}" width="${barMax}" height="10" rx="3" fill="rgba(255,255,255,0.05)"/>
        <rect x="${barX}" y="${rowY + 5}" width="${barW}" height="10" rx="3" fill="${color}" opacity="0.75"/>
        <text x="${pctX}" y="${rowY + 16}" fill="#b5b9bf" font-size="12" font-weight="bold" font-family="DejaVu Sans">${pct}%</text>`;
    });
  }

  let platformSvg = '';
  if (platformBreakdown.length > 0) {
    const totalPlatCount = platformBreakdown.reduce((s, p) => s + p.count, 0) || 1;
    const barX   = PAD + 100;
    const barMax = Math.floor((CARD_W - PAD * 2) * 0.55);
    const pctX   = barX + barMax + 12;

    platformSvg += `<text x="${PAD}" y="${PLATFORM_Y - 6}" fill="#4a4d5e" font-size="10" font-family="DejaVu Sans" letter-spacing="1">PLATFORM USAGE</text>`;
    platformBreakdown.forEach((p, i) => {
      const rowY = PLATFORM_Y + 20 + i * 30;
      const pct  = Math.round((p.count / totalPlatCount) * 100);
      const barW = Math.round((pct / 100) * barMax);
      platformSvg += `
        <text x="${PAD}" y="${rowY + 16}" fill="#8b8fa8" font-size="12" font-family="DejaVu Sans">${xmlEscape(p.name)}</text>
        <rect x="${barX}" y="${rowY + 5}" width="${barMax}" height="10" rx="3" fill="rgba(255,255,255,0.05)"/>
        <rect x="${barX}" y="${rowY + 5}" width="${barW}" height="10" rx="3" fill="#5865F2" opacity="0.7"/>
        <text x="${pctX}" y="${rowY + 16}" fill="#b5b9bf" font-size="12" font-weight="bold" font-family="DejaVu Sans">${pct}%</text>`;
    });
  }

  const ftY = FOOTER_Y + 26;
  const footerLeft = `<text x="20" y="${ftY}" fill="#72767d" font-size="13" font-family="DejaVu Sans">Lookback: ${xmlEscape(lookback)} — UTC</text>`;
  const footerRight = `
    <rect x="${CARD_W - 118}" y="${FOOTER_Y + 10}" width="28" height="20" rx="5" fill="#5865F2"/>
    <text x="${CARD_W - 104}" y="${FOOTER_Y + 24}" fill="white" font-size="11" font-weight="bold" font-family="DejaVu Sans" text-anchor="middle">PG</text>
    <text x="${CARD_W - 84}" y="${ftY}" fill="#72767d" font-size="13" font-family="DejaVu Sans">PrimalGame</text>`;

  const cardSvg = `
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${HEADER_H}" fill="#1e2024"/>
  <rect y="${HEADER_H}" width="${CARD_W}" height="${BODY_H}" fill="#15171a"/>
  <rect y="${FOOTER_Y}" width="${CARD_W}" height="${FOOTER_H}" fill="#0e0f11"/>
  <line x1="0" y1="${HEADER_H}" x2="${CARD_W}" y2="${HEADER_H}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  <line x1="0" y1="${FOOTER_Y}" x2="${CARD_W}" y2="${FOOTER_Y}" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>
  ${headerBoxes}
  ${titleEl}
  ${subEl}
  ${hero}
  ${roleSvg}
  ${platformSvg}
  ${footerLeft}
  ${footerRight}
</svg>`;

  const flat = await sharp(Buffer.from(cardSvg)).png().toBuffer();
  const maskBuffer = await sharp(Buffer.from(`
<svg width="${CARD_W}" height="${CARD_H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${CARD_W}" height="${CARD_H}" rx="${CORNER_R}" ry="${CORNER_R}" fill="white"/>
</svg>`)).png().toBuffer();

  return sharp(flat).composite([{ input: maskBuffer, blend: 'dest-in' }]).png().toBuffer();
}

module.exports = { buildLineChartImage, buildDualAxisChartImage, buildChartCard, buildStatCard, buildPieCard, buildTierListCard, buildWinRateDashboard, buildWinRateCard, buildWinRateCardV2, buildMapChartCardV2, buildBalanceReportCard, buildGameStatsOverviewCard, buildPlayerStatsCard, bucketRoundsByMap, PALETTE, MAP_COLORS };module.exports._internal = { iconFile, ICON_PATH };
