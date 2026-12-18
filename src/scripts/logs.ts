// src/scripts/logs.ts
import { USD_TO_IDR, escapeHtml, formatTime, formatTimeNumeric, openDetailModal } from './utils';

export let rawChatLogs: any[] = [];
export let rawTrends: any[] = [];
let rawUsersLTM: any[] = [];
let chatLogPage = 1;
const CHAT_LOG_PAGE_SIZE = 50;
let explorerPage = 1;
let explorerPageSize = 25;
let explorerAccountFilter = 'REAL';
let totalEmployeeHeadcount = 0;
let cachedGroupedLogsRef: any[] | null = null;
let cachedGroupedSessions: any[] = [];
let currentExplorerPageSessions: any[] = [];
let explorerSearchTimer: ReturnType<typeof setTimeout> | null = null;
let nextLogCursor: string | null = null;
let isLoadingMoreLogs = false;
let activeLogSubtab = 'recent';
export let lastKPIs: any = null;

const INTENT_CONFIG: Record<string, { hex: string; bg: string; text: string; border: string; label: string }> = {
  KNOWLEDGE: {
    hex: '#0066cc',
    bg: 'bg-blue-50',
    text: 'text-blue-700',
    border: 'border-blue-200/80',
    label: 'KNOWLEDGE'
  },
  COACHING: {
    hex: '#38bdf8',
    bg: 'bg-sky-50',
    text: 'text-sky-700',
    border: 'border-sky-200/80',
    label: 'COACHING'
  },
  GREETING: {
    hex: '#ef4444',
    bg: 'bg-rose-50',
    text: 'text-rose-700',
    border: 'border-rose-200/80',
    label: 'GREETING'
  },
  OFF_SCOPE: {
    hex: '#fb7185',
    bg: 'bg-orange-50',
    text: 'text-orange-700',
    border: 'border-orange-200/80',
    label: 'OFF_SCOPE'
  },
  TOPIC_LIST: {
    hex: '#0d9488',
    bg: 'bg-teal-50',
    text: 'text-teal-700',
    border: 'border-teal-200/80',
    label: 'TOPIC_LIST'
  },
  AMBIGUOUS: {
    hex: '#10b981',
    bg: 'bg-emerald-50',
    text: 'text-emerald-700',
    border: 'border-emerald-200/80',
    label: 'AMBIGUOUS'
  },
  SECTION_DRILLDOWN: {
    hex: '#f59e0b',
    bg: 'bg-amber-50',
    text: 'text-amber-700',
    border: 'border-amber-200/80',
    label: 'SECTION_DRILLDOWN'
  },
};

export function getIntentBadge(intentName: string): string {
  const conf = INTENT_CONFIG[intentName] || {
    hex: '#64748b',
    bg: 'bg-gray-100',
    text: 'text-gray-700',
    border: 'border-gray-200',
    label: intentName || 'UNKNOWN'
  };
  return `
    <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold ${conf.bg} ${conf.text} border ${conf.border}">
      <span class="w-1.5 h-1.5 rounded-full shrink-0" style="background-color: ${conf.hex}"></span>
      <span>${conf.label}</span>
    </span>
  `;
}

interface GeoInfo {
  point: string;
  area: string;
  regional: string;
  pulau: string;
}

// Branch geo enrichment is now performed server-side by PostgreSQL/FastAPI.
const branchGeoMap = new Map<string, GeoInfo>();

function normGeoKey(s: string): string {
  return (s || '').toLowerCase().replace(/[\s_-]+/g, '');
}

export function inferPulauFromRegional(regional: string): string {
  const r = (regional || '').toLowerCase().trim();
  if (!r) return '';
  if (r.includes('jawa') || r.includes('java')) return 'Jawa';
  if (['sumatera', 'sumatra', 'sumbagsel', 'sumbagut', 'sumbagteng', 'aceh', 'lampung', 'riau', 'jambi', 'bengkulu'].some(k => r.includes(k))) return 'Sumatera';
  if (['sulawesi', 'sulsel', 'sulteng', 'sulut', 'sultra', 'gorontalo'].some(k => r.includes(k))) return 'Sulawesi';
  if (['kalimantan', 'borneo', 'kalbar', 'kalteng', 'kalsel', 'kaltim', 'kalut'].some(k => r.includes(k))) return 'Kalimantan';
  if (['bali', 'nusa', 'nusra', 'ntb', 'ntt', 'lombok'].some(k => r.includes(k))) return 'Bali & Nusa Tenggara';
  if (['maluku', 'papua'].some(k => r.includes(k))) return 'Maluku & Papua';
  return '';
}

export function parseSessionUser(sessionId: string, row?: any) {
  let id = 'dev';
  let parsedName = '';
  let parsedRole = '';
  let parsedLocation = '';

  if (!sessionId || sessionId === 'Unknown' || sessionId === 'dev_user_123') {
    parsedName = 'Admin / Dev';
    parsedRole = 'HQ Operator';
  } else {
    const parts = sessionId.split('_');
    if (parts.length <= 1) {
      id = sessionId;
      parsedName = sessionId;
      parsedRole = 'Employee';
    } else {
      id = parts[0];
      const roleMarkers = ['fo', 'ho', 'admin', 'bm', 'bp', 'am', 'rm', 'hmb', 'area', 'manager', 'staff', 'lead', 'business', 'officer'];

      let markerIdx = -1;
      for (let i = 1; i < parts.length; i++) {
        if (roleMarkers.includes(parts[i].toLowerCase())) {
          markerIdx = i;
          break;
        }
      }

      let roleTokens: string[] = [];
      let locationTokens: string[] = [];

      if (markerIdx > 1) {
        parsedName = parts.slice(1, markerIdx).map(s => s.charAt(0).toUpperCase() + s.slice(1)).join(' ');
        const remainder = parts.slice(markerIdx).filter(s => s.toLowerCase() !== 'n/a' && s.toLowerCase() !== 'na');

        const roleTerminalWords = ['manager', 'partner', 'officer', 'leader', 'staff', 'admin', 'coordinator', 'specialist', 'analyst', 'head', 'lead', 'trainee'];
        let terminalIdx = -1;
        for (let j = 0; j < remainder.length; j++) {
          if (roleTerminalWords.includes(remainder[j].toLowerCase())) {
            terminalIdx = j;
            break;
          }
        }

        if (terminalIdx !== -1) {
          roleTokens = remainder.slice(0, terminalIdx + 1);
          locationTokens = remainder.slice(terminalIdx + 1);
        } else {
          roleTokens = remainder.slice(0, 3);
          locationTokens = remainder.slice(3);
        }
      } else if (markerIdx === 1) {
        parsedName = parts.slice(1).filter(s => s.toLowerCase() !== 'na').map(s => s.charAt(0).toUpperCase() + s.slice(1)).join(' ') || `User #${id}`;
        roleTokens = ['Staff'];
      } else {
        parsedName = parts.slice(1).map(s => s.charAt(0).toUpperCase() + s.slice(1)).join(' ');
        roleTokens = ['Employee'];
      }

      parsedRole = roleTokens.map(s => {
        const lower = s.toLowerCase();
        if (['fo', 'ho', 'bm', 'bp', 'am', 'rm', 'hmb'].includes(lower)) return lower.toUpperCase();
        return s.charAt(0).toUpperCase() + s.slice(1);
      }).join(' ');

      parsedLocation = locationTokens.map(s => s.toUpperCase()).join(' ');
    }
  }

  const finalPoint = String(row?.point || parsedLocation || '').trim();
  const branchGeo = finalPoint ? branchGeoMap.get(normGeoKey(finalPoint)) : undefined;

  const finalName = String(row?.full_name || parsedName || `User #${id}`).trim();
  const finalRole = String(row?.position || parsedRole || 'Field Staff').trim();
  const finalArea = String(row?.area || branchGeo?.area || '').trim();
  const finalRegional = String(row?.regional || branchGeo?.regional || '').trim();
  let finalPulau = String(row?.pulau || branchGeo?.pulau || '').trim();
  if (!finalPulau && finalRegional) {
    finalPulau = inferPulauFromRegional(finalRegional);
  }
  const finalUsername = String(row?.username || '').trim();

  return {
    name: finalName,
    role: finalRole,
    location: finalPoint || branchGeo?.point || '',
    point: finalPoint || branchGeo?.point || '',
    area: finalArea,
    regional: finalRegional,
    pulau: finalPulau,
    username: finalUsername,
    id: id,
    raw: sessionId || '-',
  };
}

function displayModel(val: any) {
  if (!val) return 'Mimo v2.5';
  const parts = String(val).split('/');
  return parts[parts.length - 1];
}

function renderIntentDonut(intents: any[], container: HTMLElement) {
  if (!intents || intents.length === 0) {
    container.innerHTML = `<div class="text-gray-400 py-6 text-center text-xs">No intent data recorded.</div>`;
    return;
  }

  const total = intents.reduce((acc, cur) => acc + (cur.count || 0), 0) || 1;
  const sorted = [...intents].sort((a, b) => (b.count || 0) - (a.count || 0));

  const cx = 100;
  const cy = 100;
  const rOut = 92;
  const rIn = 58;

  let startAngle = -Math.PI / 2;
  let paths = '';
  let labels = '';

  sorted.forEach(item => {
    const count = item.count || 0;
    const fraction = count / total;
    const angle = fraction * 2 * Math.PI;
    const endAngle = startAngle + angle;

    const conf = INTENT_CONFIG[item.intent] || { hex: '#64748B' };
    const color = conf.hex;

    const x1 = cx + rOut * Math.cos(startAngle);
    const y1 = cy + rOut * Math.sin(startAngle);
    const x2 = cx + rOut * Math.cos(endAngle);
    const y2 = cy + rOut * Math.sin(endAngle);

    const x3 = cx + rIn * Math.cos(endAngle);
    const y3 = cy + rIn * Math.sin(endAngle);
    const x4 = cx + rIn * Math.cos(startAngle);
    const y4 = cy + rIn * Math.sin(startAngle);

    const largeArc = angle > Math.PI ? 1 : 0;

    const d = `
      M ${x1.toFixed(2)} ${y1.toFixed(2)}
      A ${rOut} ${rOut} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}
      L ${x3.toFixed(2)} ${y3.toFixed(2)}
      A ${rIn} ${rIn} 0 ${largeArc} 0 ${x4.toFixed(2)} ${y4.toFixed(2)}
      Z
    `;

    paths += `<path d="${d}" fill="${color}" stroke="${color}" stroke-width="0.5" class="transition-opacity duration-200 hover:opacity-85 cursor-pointer"><title>${item.intent}: ${count} (${(fraction * 100).toFixed(1)}%)</title></path>`;

    if (fraction >= 0.15) {
      const midAngle = startAngle + angle / 2;
      const rLabel = (rOut + rIn) / 2;
      const lx = cx + rLabel * Math.cos(midAngle);
      const ly = cy + rLabel * Math.sin(midAngle);
      const pctStr = (fraction * 100).toFixed(1) + '%';
      labels += `<text x="${lx.toFixed(2)}" y="${ly.toFixed(2)}" text-anchor="middle" dominant-baseline="central" fill="#FFFFFF" class="text-[10px] font-extrabold font-mono pointer-events-none drop-shadow-xs select-none">${pctStr}</text>`;
    }

    startAngle = endAngle;
  });

  const legendHtml = sorted.map(item => {
    const count = item.count || 0;
    const pct = ((count / total) * 100).toFixed(1);
    const conf = INTENT_CONFIG[item.intent] || { hex: '#64748B' };
    return `
      <div class="flex items-center justify-between gap-3 text-xs py-1.5 px-2 rounded-xl hover:bg-gray-100 transition-colors">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="w-3 h-3 rounded-xs shrink-0 shadow-2xs" style="background-color: ${conf.hex}"></span>
          <span class="font-bold text-gray-900 text-xs truncate">${item.intent}</span>
        </div>
        <div class="flex items-center gap-2 shrink-0 font-mono text-xs">
          <span class="font-extrabold text-gray-900 tabular-nums">${pct}%</span>
          <span class="text-gray-500 text-[11px] tabular-nums">(${count.toLocaleString('id-ID')})</span>
        </div>
      </div>
    `;
  }).join('');

  container.innerHTML = `
    <div class="flex flex-col sm:flex-row items-center justify-center gap-6 md:gap-8 w-full py-2">
      <div class="relative shrink-0 flex items-center justify-center">
        <svg viewBox="0 0 200 200" class="w-52 h-52 sm:w-56 sm:h-56 drop-shadow-xs">
          ${paths}
          <circle cx="100" cy="100" r="${rIn}" fill="#FFFFFF" />
          ${labels}
        </svg>
      </div>
      <div class="flex-1 w-full max-w-sm flex flex-col justify-center divide-y divide-gray-100">
        ${legendHtml}
      </div>
    </div>
  `;
}

interface TrendZoomConfig {
  name: string;
  minColWidth: number;
  gap: number;
  dateFormat: 'day-only' | 'short' | 'medium' | 'full';
}

const TREND_ZOOM_CONFIGS: TrendZoomConfig[] = [
  { name: 'Fit', minColWidth: 0, gap: 4, dateFormat: 'day-only' },
  { name: '1x', minColWidth: 32, gap: 6, dateFormat: 'short' },
  { name: '1.5x', minColWidth: 48, gap: 8, dateFormat: 'medium' },
  { name: '2x', minColWidth: 68, gap: 10, dateFormat: 'medium' },
  { name: '3x', minColWidth: 96, gap: 12, dateFormat: 'full' },
];
let currentTrendZoomIdx = 0;

function formatTrendDate(dateStr: string, mode: 'day-only' | 'short' | 'medium' | 'full'): string {
  if (!dateStr) return '';
  const parts = dateStr.split('-');
  if (parts.length < 3) return dateStr;
  const year = parseInt(parts[0], 10);
  const monthIdx = parseInt(parts[1], 10) - 1;
  const day = parseInt(parts[2], 10);

  const monthNamesShort = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const monthNamesLong = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const dayNamesShort = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

  const mShort = monthNamesShort[monthIdx] || parts[1];
  const mLong = monthNamesLong[monthIdx] || parts[1];
  const dStr = String(day).padStart(2, '0');

  if (mode === 'day-only') {
    return dStr;
  } else if (mode === 'short') {
    return `${dStr}/${String(monthIdx + 1).padStart(2, '0')}`;
  } else if (mode === 'medium') {
    return `${dStr} ${mShort}`;
  } else {
    const d = new Date(year, monthIdx, day);
    const dayName = isNaN(d.getTime()) ? '' : `${dayNamesShort[d.getDay()]}, `;
    return `${dayName}${dStr} ${mLong} ${year}`;
  }
}

export function renderDailyTrends() {
  const container = document.getElementById('trends-chart-container');
  const scrollArea = document.getElementById('trends-scroll-area');
  const zoomLevelLabel = document.getElementById('trends-zoom-level');
  const btnZoomIn = document.getElementById('btn-trends-zoom-in') as HTMLButtonElement | null;
  const btnZoomOut = document.getElementById('btn-trends-zoom-out') as HTMLButtonElement | null;
  const gridLines = document.getElementById('trends-grid-lines');

  if (!container) return;

  if (!rawTrends || rawTrends.length === 0) {
    container.innerHTML = `<div class="w-full text-gray-400 text-xs text-center self-center">No trend data available.</div>`;
    if (gridLines) gridLines.innerHTML = '';
    return;
  }

  const zoom = TREND_ZOOM_CONFIGS[currentTrendZoomIdx];
  if (zoomLevelLabel) zoomLevelLabel.innerText = zoom.name;
  if (btnZoomIn) btnZoomIn.disabled = currentTrendZoomIdx === TREND_ZOOM_CONFIGS.length - 1;
  if (btnZoomOut) btnZoomOut.disabled = currentTrendZoomIdx === 0;

  const maxQ = Math.max(...rawTrends.map((t: any) => Number(t.queries) || 0), 1);

  if (gridLines) {
    gridLines.innerHTML = `
      <div class="flex items-center justify-between border-b border-gray-200/60 w-full pb-0.5">
        <span class="text-[9px] text-gray-400 font-mono select-none">${maxQ.toLocaleString('id-ID')} req</span>
      </div>
      <div class="flex items-center justify-between border-b border-gray-200/40 w-full pb-0.5">
        <span class="text-[9px] text-gray-300 font-mono select-none">${Math.round(maxQ / 2).toLocaleString('id-ID')} req</span>
      </div>
      <div class="flex items-center justify-between border-b border-gray-200/60 w-full pb-0.5">
        <span class="text-[9px] text-gray-400 font-mono select-none">0</span>
      </div>
    `;
  }

  if (zoom.minColWidth === 0) {
    container.className = 'relative z-10 h-52 flex items-end gap-1 sm:gap-1.5 pt-8 pb-1 w-full';
    container.style.minWidth = '';
  } else {
    container.className = 'relative z-10 h-52 flex items-end pt-8 pb-1';
    container.style.gap = `${zoom.gap}px`;
    container.style.minWidth = 'max-content';
  }

  container.innerHTML = rawTrends.map((t: any) => {
    const q = Number(t.queries) || 0;
    const hPct = q === 0 ? 3 : Math.max(6, Math.round((q / maxQ) * 75));
    const dateFormatted = formatTrendDate(t.date, zoom.dateFormat);
    const fullDateFormatted = formatTrendDate(t.date, 'full');

    const colClass = zoom.minColWidth === 0
      ? 'flex-1 min-w-[12px] sm:min-w-[16px]'
      : 'shrink-0';
    const colWidthStyle = zoom.minColWidth > 0 ? `style="width: ${zoom.minColWidth}px"` : '';

    return `
      <div
        class="${colClass} flex flex-col items-center h-full justify-end group cursor-pointer relative select-none"
        ${colWidthStyle}
        title="${q.toLocaleString('id-ID')} requests (${fullDateFormatted})"
      >
        <!-- Bar wrapper with number above bar on hover -->
        <div class="relative w-full max-w-[28px] flex flex-col items-center justify-end" style="height: ${hPct}%">
          <!-- Plain number on hover without any chip -->
          <span class="absolute -top-5 left-1/2 -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity duration-150 pointer-events-none text-[10px] font-mono font-bold text-gray-700 whitespace-nowrap tabular-nums">
            ${q.toLocaleString('id-ID')}
          </span>

          <!-- Bar element: default dark, hover gray -->
          <div
            class="w-full h-full rounded-t-sm transition-colors duration-150 ${
              q > 0
                ? 'bg-gray-900 group-hover:bg-gray-400'
                : 'bg-gray-200 group-hover:bg-gray-300'
            }"
          ></div>
        </div>

        <!-- Date label -->
        <div class="h-6 flex items-center justify-center w-full mt-1.5 shrink-0">
          <span class="text-[9px] font-mono text-gray-400 group-hover:text-gray-900 group-hover:font-semibold whitespace-nowrap transition-colors select-none text-center">
            ${dateFormatted}
          </span>
        </div>
      </div>
    `;
  }).join('');

  if (currentTrendZoomIdx > 0 && scrollArea) {
    setTimeout(() => {
      scrollArea.scrollLeft = scrollArea.scrollWidth;
    }, 50);
  }
}

let _lastLogsFetchTime = 0;
let _lastLogsFetchKey = '';
let _isFetchingLogs = false;
let _logsLoadGeneration = 0;
let logDatePreset = 'all';
let logCustomDateFrom = '';
let logCustomDateTo = '';
let totalMatchingQueries = 0;
let filteredTotalLogs = 0;
let logCursorStack: (string | null)[] = [null];
let logSearchTimer: ReturnType<typeof setTimeout> | null = null;

let _sessionsGen = 0;
let sessionsDirty = true;
let totalSessionsCount = 0;

let _classificationGen = 0;
let classificationDirty = true;
let lastClassificationData: any = null;
let classSearchTimer: ReturnType<typeof setTimeout> | null = null;

let _kpiImpactGen = 0;
let kpiImpactDirty = true;
let impactMonth = 'ALL';
let impactRole = 'ALL';
let impactTopic = 'ALL';
let impactSearch = '';
let impactPage = 1;
const IMPACT_PAGE_SIZE = 25;
let impactTotalFiltered = 0;
let impactSearchTimer: ReturnType<typeof setTimeout> | null = null;

function formatWibDate(d: Date): string {
  const wib = new Date(d.getTime() + 7 * 60 * 60 * 1000);
  const y = wib.getUTCFullYear();
  const m = String(wib.getUTCMonth() + 1).padStart(2, '0');
  const day = String(wib.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getActiveDateRange(): { dateFrom: string; dateTo: string; label: string } {
  const now = new Date();
  const today = formatWibDate(now);

  if (logDatePreset === '7d') {
    const start = new Date(now.getTime() - 6 * 86_400_000);
    return { dateFrom: formatWibDate(start), dateTo: today, label: 'Last 7 Days' };
  }
  if (logDatePreset === '30d') {
    const start = new Date(now.getTime() - 29 * 86_400_000);
    return { dateFrom: formatWibDate(start), dateTo: today, label: 'Last 30 Days' };
  }
  if (logDatePreset === '90d') {
    const start = new Date(now.getTime() - 89 * 86_400_000);
    return { dateFrom: formatWibDate(start), dateTo: today, label: 'Last 90 Days' };
  }
  if (logDatePreset === 'month') {
    const wib = new Date(now.getTime() + 7 * 60 * 60 * 1000);
    const first = `${wib.getUTCFullYear()}-${String(wib.getUTCMonth() + 1).padStart(2, '0')}-01`;
    return { dateFrom: first, dateTo: today, label: 'This Month' };
  }
  if (logDatePreset === 'custom') {
    const label =
      logCustomDateFrom && logCustomDateTo
        ? `${logCustomDateFrom} – ${logCustomDateTo}`
        : logCustomDateFrom
          ? `From ${logCustomDateFrom}`
          : logCustomDateTo
            ? `Until ${logCustomDateTo}`
            : 'Custom Range';
    return { dateFrom: logCustomDateFrom, dateTo: logCustomDateTo, label };
  }
  return { dateFrom: '', dateTo: '', label: 'All Time' };
}

function getLogsFilterParams(): { search: string; intent: string } {
  const logSearchInput = document.getElementById('log-search-input') as HTMLInputElement | null;
  const logIntentFilter = document.getElementById('log-intent-filter') as HTMLSelectElement | null;
  return {
    search: (logSearchInput?.value || '').trim(),
    intent: logIntentFilter?.value || 'ALL',
  };
}

function buildLogsApiUrl(opts: { cursor?: string | null; refresh?: boolean } = {}): string {
  const { dateFrom, dateTo } = getActiveDateRange();
  const { search, intent } = getLogsFilterParams();
  const params = new URLSearchParams({ limit: String(CHAT_LOG_PAGE_SIZE) });
  if (dateFrom) params.set('date_from', dateFrom);
  if (dateTo) params.set('date_to', dateTo);
  if (intent && intent !== 'ALL') params.set('intent', intent);
  if (search) params.set('search', search);
  if (opts.cursor) params.set('cursor', opts.cursor);
  if (opts.refresh) params.set('refresh', '1');
  return `/api/logs?${params.toString()}`;
}

function setLogsLoadingState(includeOverview = false) {
  const chatLogsRows = document.getElementById('chat-logs-rows');
  const btnLogPrev = document.getElementById('btn-log-prev') as HTMLButtonElement | null;
  const btnLogNext = document.getElementById('btn-log-next') as HTMLButtonElement | null;
  if (chatLogsRows) {
    chatLogsRows.innerHTML = `<tr><td colspan="7" class="py-8 text-center text-gray-500">Loading data...</td></tr>`;
  }
  if (btnLogPrev) btnLogPrev.disabled = true;
  if (btnLogNext) btnLogNext.disabled = true;

  if (includeOverview) {
    const intentDonutContainer = document.getElementById('intent-donut-container');
    const trendsChartContainer = document.getElementById('trends-chart-container');
    if (intentDonutContainer) {
      intentDonutContainer.innerHTML = `<div class="text-gray-500 py-6 text-center text-xs">Loading data...</div>`;
    }
    if (trendsChartContainer) {
      trendsChartContainer.innerHTML = `<div class="w-full text-gray-500 text-xs text-center self-center">Loading data...</div>`;
    }
  }
}

function setSessionsLoadingState() {
  const sessionSummaryRows = document.getElementById('session-summary-rows');
  const btnPrev = document.getElementById('btn-explorer-prev') as HTMLButtonElement | null;
  const btnNext = document.getElementById('btn-explorer-next') as HTMLButtonElement | null;
  if (sessionSummaryRows) {
    sessionSummaryRows.innerHTML = `<tr><td colspan="5" class="py-8 text-center text-gray-500">Loading data...</td></tr>`;
  }
  if (btnPrev) btnPrev.disabled = true;
  if (btnNext) btnNext.disabled = true;
}

function setClassificationLoadingState() {
  const tableRows = document.getElementById('classification-table-rows');
  const geoIslandsContainer = document.getElementById('class-geo-islands-container');
  const geoPointsContainer = document.getElementById('class-geo-points-container');
  if (tableRows) {
    tableRows.innerHTML = `<tr><td colspan="7" class="py-8 text-center text-gray-500">Loading data...</td></tr>`;
  }
  if (geoIslandsContainer) {
    geoIslandsContainer.innerHTML = `<div class="text-center py-6 text-xs text-gray-500">Loading data...</div>`;
  }
  if (geoPointsContainer) {
    geoPointsContainer.innerHTML = `<div class="text-center py-6 text-xs text-gray-500">Loading data...</div>`;
  }
}

async function fetchLogsPage(pageNum: number, opts: { refresh?: boolean; includeOverview?: boolean } = {}) {
  const targetPage = Math.max(1, pageNum);
  const cursor = logCursorStack[targetPage - 1] ?? null;
  const { dateFrom, dateTo, label } = getActiveDateRange();
  const { search, intent } = getLogsFilterParams();
  const fetchKey = `${dateFrom}|${dateTo}|${intent}|${search}|p${targetPage}`;

  const logStatQueries = document.getElementById('log-stat-queries');
  const logStatLatency = document.getElementById('log-stat-latency');
  const logStatHitrate = document.getElementById('log-stat-hitrate');
  const logStatCost = document.getElementById('log-stat-cost');
  const logStatTokens = document.getElementById('log-stat-tokens');
  const intentDonutContainer = document.getElementById('intent-donut-container');
  const trendsChartTitle = document.getElementById('trends-chart-title');

  const gen = ++_logsLoadGeneration;
  _isFetchingLogs = true;

  try {
    if (trendsChartTitle) {
      const trendLabel = logDatePreset === 'all' ? 'Last 30 Days' : label;
      trendsChartTitle.innerText = `Daily Requests (${trendLabel})`;
    }
    setLogsLoadingState(Boolean(opts.includeOverview));

    const res = await fetch(buildLogsApiUrl({ cursor, refresh: opts.refresh }));
    if (gen !== _logsLoadGeneration) return;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (gen !== _logsLoadGeneration) return;

    const logs = Array.isArray(data.logs) ? data.logs : [];
    nextLogCursor = data.next_cursor || null;
    if (nextLogCursor) {
      logCursorStack[targetPage] = nextLogCursor;
    } else {
      logCursorStack.length = targetPage;
    }

    chatLogPage = targetPage;
    rawChatLogs = logs;

    if (targetPage === 1) {
      const kpis = data.kpis || {};
      const intents = data.intents || [];
      const trends = data.trends || [];
      const users = data.users || [];
      const hcByRole = data.adoption?.headcount_by_role || {};
      totalEmployeeHeadcount = Object.values(hcByRole).reduce(
        (sum: number, val: any) => sum + (Number(val) || 0),
        0
      );

      totalMatchingQueries = Number(kpis.total_queries ?? logs.length) || 0;
      filteredTotalLogs = Number(data.filtered_total ?? totalMatchingQueries) || 0;
      rawUsersLTM = users;
      lastKPIs = kpis;
      _lastLogsFetchTime = Date.now();
      _lastLogsFetchKey = fetchKey;

      if (logStatQueries) logStatQueries.innerText = totalMatchingQueries.toLocaleString('id-ID');
      const avgSec = ((kpis.avg_latency || 0) / 1000).toFixed(2);
      if (logStatLatency) logStatLatency.innerText = `${avgSec}s`;
      if (logStatHitrate) logStatHitrate.innerText = `${(kpis.hit_rate || 0).toFixed(1)}%`;
      const costIdr = Math.round((kpis.total_cost || 0) * USD_TO_IDR);
      if (logStatCost) logStatCost.innerText = `Rp ${costIdr.toLocaleString('id-ID')}`;
      if (logStatTokens) logStatTokens.innerText = `${((kpis.or_cached_tokens || 0) / 1_000_000).toFixed(1)}M cached tokens`;

      if (intentDonutContainer) renderIntentDonut(intents, intentDonutContainer);
      rawTrends = trends;
      renderDailyTrends();
      renderLTMTable();
    }

    renderChatLogsTable();
  } catch (err: any) {
    if (gen !== _logsLoadGeneration) return;
    console.error('Failed to load chat logs:', err);
    const chatLogsRows = document.getElementById('chat-logs-rows');
    if (chatLogsRows) {
      chatLogsRows.innerHTML = `<tr><td colspan="7" class="py-6 text-center text-rose-600 font-mono">Error loading data: ${escapeHtml(err.message)}</td></tr>`;
    }
  } finally {
    if (gen === _logsLoadGeneration) {
      _isFetchingLogs = false;
    }
  }
}

export async function loadChatLogs(force = false) {
  const { dateFrom, dateTo } = getActiveDateRange();
  const { search, intent } = getLogsFilterParams();
  const fetchKey = `${dateFrom}|${dateTo}|${intent}|${search}|p1`;

  if (
    !force &&
    fetchKey === _lastLogsFetchKey &&
    Date.now() - _lastLogsFetchTime < 30_000 &&
    rawChatLogs.length > 0
  ) {
    renderChatLogsTable();
    renderLTMTable();
    if (activeLogSubtab === 'explorer' && sessionsDirty) {
      void loadSessionsView(false);
    } else if (activeLogSubtab === 'classification' && classificationDirty) {
      void loadClassificationView(false);
    }
    return;
  }

  chatLogPage = 1;
  logCursorStack = [null];
  explorerPage = 1;
  sessionsDirty = true;
  classificationDirty = true;

  // Immediately show "Loading data..." across all affected sub-tabs on range/refresh change
  setSessionsLoadingState();
  setClassificationLoadingState();

  const tasks: Promise<any>[] = [fetchLogsPage(1, { refresh: force, includeOverview: true })];
  if (activeLogSubtab === 'explorer') {
    tasks.push(loadSessionsView(force));
  } else if (activeLogSubtab === 'classification') {
    tasks.push(loadClassificationView(force));
  } else if (activeLogSubtab === 'kpi-impact') {
    kpiImpactDirty = true;
    tasks.push(loadKpiImpactView(force));
  }
  await Promise.all(tasks);
}

export function renderChatLogsTable() {
  const chatLogsRows = document.getElementById('chat-logs-rows');
  const logPageIndicator = document.getElementById('log-page-indicator');
  const logCurrentPage = document.getElementById('log-current-page');
  const btnLogPrev = document.getElementById('btn-log-prev') as HTMLButtonElement | null;
  const btnLogNext = document.getElementById('btn-log-next') as HTMLButtonElement | null;

  if (!chatLogsRows) return;

  const pageRows = rawChatLogs;
  const totalRecords = Math.max(filteredTotalLogs, (chatLogPage - 1) * CHAT_LOG_PAGE_SIZE + pageRows.length);

  if (pageRows.length === 0) {
    chatLogsRows.innerHTML = `<tr><td colspan="7" class="py-6 text-center text-gray-400">No matching log records found.</td></tr>`;
    if (logPageIndicator) logPageIndicator.innerText = 'Showing 0 records';
    if (logCurrentPage) logCurrentPage.innerText = String(chatLogPage);
    if (btnLogPrev) btnLogPrev.disabled = chatLogPage <= 1;
    if (btnLogNext) btnLogNext.disabled = true;
    return;
  }

  const totalPages = Math.max(chatLogPage, Math.ceil(totalRecords / CHAT_LOG_PAGE_SIZE));
  const startIdx = (chatLogPage - 1) * CHAT_LOG_PAGE_SIZE;
  const endIdx = startIdx + pageRows.length;

  if (logCurrentPage) logCurrentPage.innerText = String(chatLogPage);
  if (btnLogPrev) btnLogPrev.disabled = chatLogPage <= 1;
  if (btnLogNext) btnLogNext.disabled = !nextLogCursor;
  if (logPageIndicator) {
    logPageIndicator.innerText = `Showing Page ${chatLogPage} of ${totalPages} (${startIdx + 1}–${endIdx} of ${totalRecords.toLocaleString('id-ID')} records)`;
  }

  chatLogsRows.innerHTML = pageRows.map((row, relativeIdx) => {
    const user = parseSessionUser(row.session_id, row);
    const costIdr = Math.round((row.cost || 0) * USD_TO_IDR);
    const latSec = ((row.latency_ms || 0) / 1000).toFixed(2);
    const geoParts = [user.point, user.area, user.regional].filter(Boolean);
    const geoSummary = geoParts.join(' • ');

    return `
      <tr data-log-index="${relativeIdx}" class="chat-log-row hover:bg-gray-50/80 transition-colors cursor-pointer group">
        <td class="py-3 px-4 font-mono text-gray-500 tabular-nums whitespace-nowrap text-xs">
          ${formatTimeNumeric(row.created_at)}
        </td>
        <td class="py-3 px-4">
          <div class="font-bold text-gray-900 truncate max-w-[190px]" title="${escapeHtml(row.session_id || '')}">${escapeHtml(user.name)}</div>
          <div class="mt-0.5 flex flex-wrap items-center gap-1">
            <span class="inline-block px-2 py-0.5 rounded-full bg-gray-100 text-gray-700 font-medium text-[10px] whitespace-nowrap truncate max-w-[180px]">
              ${escapeHtml(user.role)}
            </span>
          </div>
          ${geoSummary ? `<div class="mt-1 text-[10px] text-gray-500 truncate max-w-[190px]" title="${escapeHtml([user.point, user.area, user.regional, user.pulau].filter(Boolean).join(' • '))}">${escapeHtml(geoSummary)}</div>` : ''}
        </td>
        <td class="py-3 px-4 max-w-xs sm:max-w-md md:max-w-lg min-w-0">
          <div class="font-semibold text-gray-900 text-xs truncate" title="${escapeHtml(row.query || '-')}">${escapeHtml(row.query || '-')}</div>
          <div class="text-[11px] text-gray-500 mt-0.5 truncate font-sans" title="${escapeHtml(row.answer || '')}">
            ${escapeHtml(row.answer || '-')}
          </div>
        </td>
        <td class="py-3 px-4">
          ${getIntentBadge(row.intent)}
        </td>
        <td class="py-3 px-4">
          <div class="font-mono text-gray-900 font-semibold text-xs tabular-nums">${latSec}s</div>
          <span class="text-[10px] ${row.cache_hit || (row.or_cached_tokens > 0) ? 'text-emerald-600 font-semibold' : 'text-gray-400'}">
            ${row.cache_hit || (row.or_cached_tokens > 0) ? 'Cached' : 'Network'}
          </span>
        </td>
        <td class="py-3 px-4 text-gray-600 font-mono tabular-nums text-xs">${(row.tokens || 0).toLocaleString('id-ID')}</td>
        <td class="py-3 px-4 text-right text-gray-900 font-bold tabular-nums">Rp ${costIdr.toLocaleString('id-ID')}</td>
      </tr>
    `;
  }).join('');

  document.querySelectorAll('.chat-log-row').forEach(tr => {
    tr.addEventListener('click', () => {
      const idx = parseInt(tr.getAttribute('data-log-index') || '0', 10);
      const row = pageRows[idx];
      if (!row) return;

      const user = parseSessionUser(row.session_id, row);
      const contentHtml = `
        <div class="space-y-4">
          <div class="flex flex-wrap items-center gap-2 text-xs">
            ${getIntentBadge(row.intent)}
            <span class="px-3 py-1 rounded-full bg-gray-100 text-gray-700 font-medium">Model: ${displayModel(row.or_provider)}</span>
            <span class="px-3 py-1 rounded-full bg-gray-100 text-gray-700 font-medium">Latency: ${((row.latency_ms || 0)/1000).toFixed(2)}s</span>
            <span class="px-3 py-1 rounded-full bg-gray-100 text-gray-700 font-medium">Tokens: ${(row.tokens || 0).toLocaleString('id-ID')}</span>
            <span class="px-3 py-1 rounded-full bg-purple-50 text-purple-700 font-medium">Cost: Rp ${Math.round((row.cost || 0) * USD_TO_IDR).toLocaleString('id-ID')}</span>
          </div>

          <div class="p-4 rounded-2xl bg-gray-50 border border-gray-100 space-y-2.5 text-xs font-sans">
            <div class="flex items-center justify-between pb-1.5 border-b border-gray-200/60">
              <span class="text-[10px] uppercase font-bold text-gray-400 tracking-wider">User Identity & Session</span>
              <div class="flex items-center gap-1.5">
                ${user.username ? `<span class="px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-200/70 font-mono text-[10px] font-bold">NIK: ${escapeHtml(user.username)}</span>` : ''}
                <span class="px-2 py-0.5 rounded-md bg-gray-200 text-gray-800 font-mono text-[10px] font-bold">User ID: ${escapeHtml(user.id)}</span>
              </div>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-gray-700">
              <div><span class="text-gray-500">Full Name:</span> <strong class="text-gray-900 ml-1">${escapeHtml(user.name)}</strong></div>
              <div><span class="text-gray-500">Position:</span> <span class="font-semibold text-gray-900 ml-1">${escapeHtml(user.role)}</span></div>
              <div><span class="text-gray-500">Branch Point:</span> <span class="font-semibold text-gray-900 ml-1">${escapeHtml(user.point || '-')}</span></div>
              <div><span class="text-gray-500">Area:</span> <span class="font-semibold text-gray-900 ml-1">${escapeHtml(user.area || '-')}</span></div>
              <div><span class="text-gray-500">Regional:</span> <span class="font-semibold text-gray-900 ml-1">${escapeHtml(user.regional || '-')}</span></div>
              <div><span class="text-gray-500">Island:</span> <span class="font-semibold text-gray-900 ml-1">${escapeHtml(user.pulau || '-')}</span></div>
            </div>
            <div class="pt-1.5 border-t border-gray-200/60">
              <div class="text-[11px] text-gray-500 font-semibold mb-1">Full Session ID</div>
              <div class="font-mono text-[11px] text-gray-800 bg-white p-2.5 rounded-xl border border-gray-200/80 break-all select-all shadow-2xs">
                ${escapeHtml(user.raw)}
              </div>
            </div>
          </div>

          <div class="p-4 rounded-xl bg-gray-50 border border-gray-100 space-y-1">
            <div class="text-[11px] text-gray-500 font-semibold">User Query</div>
            <div class="text-gray-900 text-sm whitespace-pre-wrap font-medium">${escapeHtml(row.query || '-')}</div>
          </div>

          <div class="p-4 rounded-xl bg-gray-50 border border-gray-100 space-y-1">
            <div class="text-[11px] text-gray-500 font-semibold">Assistant Response</div>
            <div class="text-gray-800 text-sm whitespace-pre-wrap leading-relaxed">${escapeHtml(row.answer || '-')}</div>
          </div>
        </div>
      `;
      openDetailModal(`${user.name} (${user.role})`, `Recorded at ${formatTime(row.created_at)}`, contentHtml);
    });
  });
}

export async function loadSessionsView(force = false) {
  const sessionSummaryRows = document.getElementById('session-summary-rows');
  const explorerSearchInput = document.getElementById('explorer-search-input') as HTMLInputElement | null;
  const statUniqueUsers = document.getElementById('explorer-stat-unique-users');
  const statAdoptionPct = document.getElementById('explorer-stat-adoption-pct');
  const statAdoptionRatio = document.getElementById('explorer-stat-adoption-ratio');
  const statAdoptionBar = document.getElementById('explorer-stat-adoption-bar') as HTMLElement | null;
  const pageIndicator = document.getElementById('explorer-page-indicator');
  const currentPageEl = document.getElementById('explorer-current-page');
  const btnPrev = document.getElementById('btn-explorer-prev') as HTMLButtonElement | null;
  const btnNext = document.getElementById('btn-explorer-next') as HTMLButtonElement | null;

  if (!sessionSummaryRows) return;

  const gen = ++_sessionsGen;
  setSessionsLoadingState();

  const { dateFrom, dateTo } = getActiveDateRange();
  const q = (explorerSearchInput?.value || '').trim();
  const params = new URLSearchParams({
    view: 'sessions',
    account_type: explorerAccountFilter,
    page: String(explorerPage),
    limit: String(explorerPageSize),
  });
  if (dateFrom) params.set('date_from', dateFrom);
  if (dateTo) params.set('date_to', dateTo);
  if (q) params.set('search', q);
  if (force) params.set('refresh', '1');

  try {
    const res = await fetch(`/api/logs?${params.toString()}`);
    if (gen !== _sessionsGen) return;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (gen !== _sessionsGen) return;

    sessionsDirty = false;
    const uniqueUsersCount = Number(data.unique_users_count || 0);
    const totalSessions = Number(data.total_sessions || 0);
    const headcount = Number(data.total_headcount || totalEmployeeHeadcount || 0);
    totalSessionsCount = totalSessions;
    if (headcount > 0) totalEmployeeHeadcount = headcount;

    if (statUniqueUsers) statUniqueUsers.innerText = uniqueUsersCount.toLocaleString('id-ID');

    if (explorerAccountFilter === 'TESTING' || headcount <= 0) {
      if (statAdoptionPct) statAdoptionPct.innerText = '-';
      if (statAdoptionRatio) statAdoptionRatio.innerText = '-';
      if (statAdoptionBar) statAdoptionBar.style.width = '0%';
    } else {
      const adoptionPct = Math.min(100, (uniqueUsersCount / headcount) * 100);
      if (statAdoptionPct) statAdoptionPct.innerText = `${adoptionPct.toFixed(1)}%`;
      if (statAdoptionRatio) {
        statAdoptionRatio.innerText = `${uniqueUsersCount.toLocaleString('id-ID')} / ${headcount.toLocaleString('id-ID')}`;
      }
      if (statAdoptionBar) statAdoptionBar.style.width = `${adoptionPct.toFixed(1)}%`;
    }

    const sessions = Array.isArray(data.sessions) ? data.sessions : [];
    if (sessions.length === 0) {
      currentExplorerPageSessions = [];
      sessionSummaryRows.innerHTML = `<tr><td colspan="5" class="py-8 text-center text-gray-400">No matching sessions found.</td></tr>`;
      if (pageIndicator) pageIndicator.innerText = 'Showing 0 sessions';
      if (currentPageEl) currentPageEl.innerText = '1 / 1';
      if (btnPrev) btnPrev.disabled = true;
      if (btnNext) btnNext.disabled = true;
      return;
    }

    const totalPages = Math.max(1, Math.ceil(totalSessions / explorerPageSize));
    const startIdx = (explorerPage - 1) * explorerPageSize;
    const endIdx = startIdx + sessions.length;

    const mappedSessions = sessions.map((s: any) => ({
      sessionId: s.session_id || 'Unknown',
      user: parseSessionUser(s.session_id || 'Unknown', s),
      turnsCount: Number(s.turns_count || 0),
      latestActivity: s.latest_activity || '',
    }));
    currentExplorerPageSessions = mappedSessions;

    if (pageIndicator) {
      pageIndicator.innerText = `Showing ${startIdx + 1}-${endIdx} of ${totalSessions.toLocaleString('id-ID')} sessions (${uniqueUsersCount.toLocaleString('id-ID')} unique users)`;
    }
    if (currentPageEl) currentPageEl.innerText = `${explorerPage} / ${totalPages}`;
    if (btnPrev) btnPrev.disabled = explorerPage <= 1;
    if (btnNext) btnNext.disabled = explorerPage >= totalPages;

    sessionSummaryRows.innerHTML = mappedSessions.map((s: any, idx: number) => {
      const geoParts = [s.user.point, s.user.area, s.user.regional, s.user.pulau].filter(Boolean);
      const geoText = geoParts.join(' • ');
      return `
      <tr data-session-idx="${idx}" class="session-summary-row hover:bg-gray-50/80 transition-colors cursor-pointer group">
        <td class="py-3 px-4">
          <div class="font-bold text-gray-900 group-hover:text-blue-600 transition-colors">${escapeHtml(s.user.name)}</div>
          <div class="mt-0.5 flex flex-wrap items-center gap-1">
            <span class="inline-block px-2 py-0.5 rounded-full bg-gray-100 text-gray-700 font-medium text-[10px]">
              ${escapeHtml(s.user.role)}
            </span>
          </div>
          ${geoText ? `<div class="mt-1 text-[10px] text-gray-500">${escapeHtml(geoText)}</div>` : ''}
        </td>
        <td class="py-3 px-4 font-mono text-gray-500 text-xs truncate max-w-[220px]" title="${escapeHtml(s.sessionId)}">
          ${escapeHtml(s.sessionId)}
        </td>
        <td class="py-3 px-4">
          <span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-100">
            ${s.turnsCount} turns
          </span>
        </td>
        <td class="py-3 px-4 font-mono text-gray-500 tabular-nums text-xs whitespace-nowrap">
          ${formatTimeNumeric(s.latestActivity)}
        </td>
        <td class="py-3 px-4 text-right">
          <button type="button" class="btn-open-session px-3 py-1.5 rounded-xl border border-gray-200 bg-white hover:bg-gray-100 text-xs font-semibold text-gray-700 shadow-2xs cursor-pointer group-hover:border-gray-300">
            View Chat ›
          </button>
        </td>
      </tr>
    `;
    }).join('');
  } catch (err: any) {
    if (gen !== _sessionsGen) return;
    console.error('Failed to load active users sessions:', err);
    sessionSummaryRows.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-rose-600 font-mono">Error loading data: ${escapeHtml(err.message)}</td></tr>`;
  }
}

export function renderSessionExplorer() {
  void loadSessionsView(false);
}

async function openSessionThread(sessionGroup: any) {
  const threadModal = document.getElementById('thread-modal') as HTMLDialogElement | null;
  const threadSessionTitle = document.getElementById('thread-session-title');
  const threadSessionSubtitle = document.getElementById('thread-session-subtitle');
  const threadMessagesList = document.getElementById('thread-messages-list');

  if (!sessionGroup || !threadModal || !threadSessionTitle || !threadSessionSubtitle || !threadMessagesList) return;

  const u = sessionGroup.user;
  const geoLine = [
    u.point ? `Point: ${u.point}` : '',
    u.area ? `Area: ${u.area}` : '',
    u.regional ? `Regional: ${u.regional}` : '',
    u.pulau ? `Pulau: ${u.pulau}` : '',
  ].filter(Boolean).join(' • ');

  threadSessionTitle.innerText = `${u.name} (${u.role})`;
  threadSessionSubtitle.innerText = [
    geoLine,
    `Session ID: ${sessionGroup.sessionId}`,
    `${sessionGroup.turnsCount} turns`,
    `Latest: ${formatTimeNumeric(sessionGroup.latestActivity)}`,
  ].filter(Boolean).join(' • ');

  threadMessagesList.innerHTML = `<div class="py-10 text-center text-xs text-gray-500">Loading data...</div>`;
  threadModal.showModal();

  try {
    const { dateFrom, dateTo } = getActiveDateRange();
    const params = new URLSearchParams({
      view: 'session-turns',
      session_id: sessionGroup.sessionId,
    });
    if (dateFrom) params.set('date_from', dateFrom);
    if (dateTo) params.set('date_to', dateTo);

    const res = await fetch(`/api/logs?${params.toString()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const turns = Array.isArray(data.turns) ? data.turns : [];

    if (turns.length === 0) {
      threadMessagesList.innerHTML = `<div class="py-8 text-center text-xs text-gray-400">No chat turns found for this session in the selected range.</div>`;
      return;
    }

    threadMessagesList.innerHTML = turns.map((turn: any, idx: number) => `
      <div class="space-y-3 pb-4 border-b border-gray-200/50 last:border-0">
        <div class="flex items-center justify-between text-[11px] text-gray-400 font-mono">
          <span>Turn #${idx + 1}</span>
          <span>${formatTimeNumeric(turn.created_at)}</span>
        </div>

        <div class="flex justify-end">
          <div class="max-w-[85%] rounded-2xl rounded-tr-xs bg-gray-900 text-white p-3.5 shadow-2xs">
            <div class="text-[10px] uppercase font-bold text-gray-400 mb-1">${escapeHtml(sessionGroup.user.name)}</div>
            <div class="text-xs font-medium whitespace-pre-wrap leading-relaxed">${escapeHtml(turn.query || '-')}</div>
          </div>
        </div>

        <div class="flex justify-start">
          <div class="max-w-[85%] rounded-2xl rounded-tl-xs bg-white border border-gray-200 p-3.5 space-y-2 shadow-2xs">
            <div class="flex items-center justify-between gap-2">
              <span class="text-[10px] uppercase font-bold text-gray-500">AI Assistant</span>
              ${getIntentBadge(turn.intent)}
            </div>
            <div class="text-xs text-gray-800 whitespace-pre-wrap leading-relaxed">${escapeHtml(turn.answer || '-')}</div>
            <div class="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-gray-500 font-mono border-t border-gray-100">
              <span>Latency: ${((turn.latency_ms || 0)/1000).toFixed(2)}s</span>
              <span>Tokens: ${(turn.tokens || 0).toLocaleString('id-ID')}</span>
              <span>Cost: Rp ${Math.round((turn.cost || 0) * USD_TO_IDR).toLocaleString('id-ID')}</span>
              ${turn.cache_hit || (turn.or_cached_tokens > 0) ? '<span class="text-emerald-700 font-semibold">Cached</span>' : ''}
            </div>
          </div>
        </div>
      </div>
    `).join('');
  } catch (err: any) {
    threadMessagesList.innerHTML = `<div class="py-8 text-center text-xs text-rose-600 font-mono">Error loading data: ${escapeHtml(err.message)}</div>`;
  }
}

export function renderLTMTable() {
  const ltmRows = document.getElementById('ltm-rows');
  const ltmSearchInput = document.getElementById('ltm-search-input') as HTMLInputElement | null;
  if (!ltmRows) return;

  const q = (ltmSearchInput?.value || '').toLowerCase().trim();

  const filtered = rawUsersLTM.filter(u => {
    if (!q) return true;
    const matchId = String(u.user_id || '').toLowerCase().includes(q);
    const matchSummary = String(u.learning_summary || '').toLowerCase().includes(q);
    return matchId || matchSummary;
  });

  if (filtered.length === 0) {
    ltmRows.innerHTML = `<tr><td colspan="3" class="py-8 text-center text-gray-400">No matching user LTM records.</td></tr>`;
    return;
  }

  ltmRows.innerHTML = filtered.map(u => `
    <tr class="hover:bg-gray-50/80 transition-colors">
      <td class="py-3 px-4 font-mono font-bold text-gray-900">${escapeHtml(u.user_id || '-')}</td>
      <td class="py-3 px-4 text-gray-700 whitespace-pre-line text-xs leading-relaxed">${escapeHtml(u.learning_summary || '-')}</td>
      <td class="py-3 px-4 text-right font-mono text-gray-500 tabular-nums text-xs whitespace-nowrap">${formatTimeNumeric(u.updated_at)}</td>
    </tr>
  `).join('');
}

function csvCell(val: unknown): string {
  let s = val === null || val === undefined ? '' : String(val);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

let sessionsExportRunning = false;

async function exportSessionsToCsv() {
  if (sessionsExportRunning) return;
  const btn = document.getElementById('btn-export-sessions-csv') as HTMLButtonElement | null;
  const label = document.getElementById('btn-export-sessions-csv-label');
  const searchInput = document.getElementById('explorer-search-input') as HTMLInputElement | null;

  const { dateFrom, dateTo } = getActiveDateRange();
  const q = (searchInput?.value || '').trim();
  const pageLimit = 100;

  sessionsExportRunning = true;
  if (btn) btn.disabled = true;

  try {
    const all: any[] = [];
    let page = 1;
    let totalPages = 1;
    do {
      const params = new URLSearchParams({
        view: 'sessions',
        account_type: explorerAccountFilter,
        page: String(page),
        limit: String(pageLimit),
      });
      if (dateFrom) params.set('date_from', dateFrom);
      if (dateTo) params.set('date_to', dateTo);
      if (q) params.set('search', q);

      const res = await fetch(`/api/logs?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const sessions = Array.isArray(data.sessions) ? data.sessions : [];
      all.push(...sessions);
      totalPages = Math.max(1, Math.ceil(Number(data.total_sessions || 0) / pageLimit));
      if (label) label.innerText = `Exporting ${Math.min(page, totalPages)}/${totalPages}...`;
      if (sessions.length === 0) break;
      page++;
    } while (page <= totalPages);

    if (all.length === 0) {
      alert('Tidak ada session untuk di-export dengan filter saat ini.');
      return;
    }

    const header = [
      'User', 'Username', 'User ID', 'Role', 'Point', 'Area', 'Regional', 'Pulau',
      'Session ID', 'Total Turns', 'Latest Activity',
    ];
    const lines = [header.map(csvCell).join(',')];
    for (const s of all) {
      const sid = s.session_id || 'Unknown';
      const u = parseSessionUser(sid, s);
      lines.push([
        u.name, u.username, u.id, u.role, u.point, u.area, u.regional, u.pulau,
        sid, Number(s.turns_count || 0), s.latest_activity || '',
      ].map(csvCell).join(','));
    }

    const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `active_users_sessions_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err: any) {
    console.error('Failed to export sessions CSV:', err);
    alert(`Gagal export CSV: ${err.message || err}`);
  } finally {
    sessionsExportRunning = false;
    if (btn) btn.disabled = false;
    if (label) label.innerText = 'Export CSV';
  }
}

function exportFilteredLogsToCsv() {
  const { dateFrom, dateTo } = getActiveDateRange();
  const { search, intent } = getLogsFilterParams();
  const params = new URLSearchParams({
    view: 'export',
    scope: 'logs',
    usd_to_idr: String(USD_TO_IDR),
  });
  if (dateFrom) params.set('date_from', dateFrom);
  if (dateTo) params.set('date_to', dateTo);
  if (intent && intent !== 'ALL') params.set('intent', intent);
  if (search) params.set('search', search);

  const a = document.createElement('a');
  a.href = `/api/logs?${params.toString()}`;
  a.download = `ava_chat_logs_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

// ==========================================
// 4. CLASSIFICATION & REGIONAL ANALYTICS
// ==========================================

export const CONSOLIDATED_DOMAINS = [
  "KPI, Target & Remunerasi (Insentif / Bonus)",
  "Portofolio, Penagihan (Collection) & Recovery Cabang",
  "Produk Pembiayaan, Proses Bisnis & Akuisisi Lapangan",
  "Kepemimpinan Cabang & Manajemen Tim (Leadership BM & AM)",
  "Sistem, Aplikasi Lapangan & Helpdesk (PST / Amartha Care)",
  "LMS, Pelatihan & Materi Pembelajaran",
  "HR, Karir, Benefit & Regulasi Kepegawaian",
  "Kepatuhan, Mitigasi Fraud & Perlindungan Nasabah (Client Protection)",
  "Simulasi Interaktif & Roleplay Lapangan (Sales & Penagihan)",
  "Budaya Perusahaan, Profil Organisasi & Personel Lapangan",
  "Interaksi Percakapan, Sapaan & Obrolan Santai (Off-Scope)",
];

const DOMAIN_SUBTOPICS_HINT: Record<string, string> = {
  "KPI, Target & Remunerasi (Insentif / Bonus)": "Pengecekan Skor, Syarat & Jadwal Pencairan Insentif, Parameter Bobot, Metrik Loan Paid & Dashboard Ranking",
  "Portofolio, Penagihan (Collection) & Recovery Cabang": "Penurunan PAR/NPL, Teknik Negosiasi Mitra Mangkir/Kabur, Flow Rate, DPD, WOB, RR & Sistem Tanggung Renteng",
  "Produk Pembiayaan, Proses Bisnis & Akuisisi Lapangan": "Modal Usaha vs GL, Prosedur UK/KL, NTB, ETB/Renewal, Pelunasan Dini (Peldin), AmarthaFin & Pelayanan Majelis",
  "Kepemimpinan Cabang & Manajemen Tim (Leadership BM & AM)": "Briefing Pagi, Penanganan BP Mangkir, Kepemimpinan Situasional, Pemetaan R1-R4 & Revamping Wilayah",
  "Sistem, Aplikasi Lapangan & Helpdesk (PST / Amartha Care)": "Alur Eskalasi Insiden PST, Troubleshooting Aplikasi BP, Input VA/Setoran & Berkas Onboarding Cabang",
  "LMS, Pelatihan & Materi Pembelajaran": "Presensi Kehadiran Pelatihan, Kuis/Post-Test, Akses Modul Amarthapedia & Troubleshooting Video Materi",
  "HR, Karir, Benefit & Regulasi Kepegawaian": "Kompensasi, Reimburse Bensin/Tol, Benefit Melahirkan, Lembur Sabtu, Hak Cuti & Promosi Assesment BM/AM",
  "Kepatuhan, Mitigasi Fraud & Perlindungan Nasabah (Client Protection)": "Mitigasi Fraud Lapangan, Fraud Joki, Pelaporan Fraud, Perlindungan Nasabah & Kode Etik",
  "Simulasi Interaktif & Roleplay Lapangan (Sales & Penagihan)": "Roleplay Pitching Sales Mitra, Penanganan Keberatan Pinjaman & Latihan Negosiasi Penagihan",
  "Budaya Perusahaan, Profil Organisasi & Personel Lapangan": "Internalisasi Nilai Budaya, Yel-Yel Amartha, Profil Pendiri, CEO & Struktur Organisasi",
  "Interaksi Percakapan, Sapaan & Obrolan Santai (Off-Scope)": "Sapaan (Greeting), Tanggapan Singkat Pengguna, Konfirmasi & Obrolan Santai di Luar Konteks",
};

let classFilterPulau = 'ALL';
let classFilterRegional = 'ALL';
let classFilterArea = 'ALL';
let classFilterPoint = 'ALL';
let classFilterPosition = 'ALL';
let classFilterAccountType = 'REAL'; // 'REAL' (User ID > 20) | 'ALL' | 'TESTING' (User ID <= 20)
let classFilterSearch = '';

export function isRealUserLog(row: any): boolean {
  const sid = String(row?.session_id || '').trim();
  if (!sid || sid === 'Unknown' || sid === 'dev_user_123') return false;
  const rawId = sid.split('_')[0];
  const n = parseInt(rawId, 10);
  return !isNaN(n) && n > 20;
}

function getLogTopicCategory(row: any): string {
  if (row.topic_category && row.topic_category !== 'UNKNOWN' && CONSOLIDATED_DOMAINS.includes(row.topic_category)) {
    return row.topic_category;
  }
  const q = String(row.query || '').toLowerCase().trim();
  if (!q) return "Interaksi Percakapan, Sapaan & Obrolan Santai (Off-Scope)";
  
  if (["kpi", "insentif", "bonus", "skor", "target", "disburse", "loan paid", "ranking", "rangking", "superset", "drawdown", "kintamani"].some(k => q.includes(k))) {
    return "KPI, Target & Remunerasi (Insentif / Bonus)";
  }
  if (["par", "npl", "dpd", "wob", "rr", "flow rate", "tagih", "nagih", "mangkir", "kabur", "jb", "ptp", "btc", "tanggung renteng", "recovery"].some(k => q.includes(k))) {
    return "Portofolio, Penagihan (Collection) & Recovery Cabang";
  }
  if (["gl", "modal", "pembiayaan", "uk", "kl", "ntb", "etb", "ranwel", "renewal", "peldin", "poket", "celengan", "afin", "amarthafin", "sosialisasi", "topsheet", "kumpulan"].some(k => q.includes(k))) {
    return "Produk Pembiayaan, Proses Bisnis & Akuisisi Lapangan";
  }
  if (["briefing", "morning", "r1-r4", "1-on-1", "leadership", "kepemimpinan", "split", "revamping", "petakan", "wilayah", "bp senior", "tim"].some(k => q.includes(k))) {
    return "Kepemimpinan Cabang & Manajemen Tim (Leadership BM & AM)";
  }
  if (["pst", "care", "aplikasi", "va", "save va", "50/50", "upload", "onboarding", "incident"].some(k => q.includes(k))) {
    return "Sistem, Aplikasi Lapangan & Helpdesk (PST / Amartha Care)";
  }
  if (["absen", "hadir", "presensi", "post test", "pre test", "kuis", "sertifikat", "video", "vd", "materi", "amarthapedia"].some(k => q.includes(k))) {
    return "LMS, Pelatihan & Materi Pembelajaran";
  }
  if (["gaji", "payroll", "benefit", "reimburse", "lembur", "sabtu", "cuti", "karir", "assesment", "bmdp", "promosi"].some(k => q.includes(k))) {
    return "HR, Karir, Benefit & Regulasi Kepegawaian";
  }
  if (["fraud", "joki", "atas nama", "etik", "pelecehan", "client protection"].some(k => q.includes(k))) {
    return "Kepatuhan, Mitigasi Fraud & Perlindungan Nasabah (Client Protection)";
  }
  if (["latihan sales", "berperan", "roleplay", "simulasi", "bu siti"].some(k => q.includes(k))) {
    return "Simulasi Interaktif & Roleplay Lapangan (Sales & Penagihan)";
  }
  if (["yel yel", "budaya", "culture", "ceo", "pendiri", "kapan amartha"].some(k => q.includes(k))) {
    return "Budaya Perusahaan, Profil Organisasi & Personel Lapangan";
  }
  if (["halo", "hallo", "pagi", "sore", "malam", "hi", "ok", "oke", "siap", "makasih", "thanks", "ganteng", "lapar", "ngantuk", "pacar", "iya"].some(k => q.includes(k))) {
    return "Interaksi Percakapan, Sapaan & Obrolan Santai (Off-Scope)";
  }
  return "Produk Pembiayaan, Proses Bisnis & Akuisisi Lapangan";
}

function fillClassificationFilterSelects(options: any) {
  const pulauSelect = document.getElementById('class-filter-pulau') as HTMLSelectElement | null;
  const regionalSelect = document.getElementById('class-filter-regional') as HTMLSelectElement | null;
  const areaSelect = document.getElementById('class-filter-area') as HTMLSelectElement | null;
  const pointSelect = document.getElementById('class-filter-point') as HTMLSelectElement | null;
  const positionSelect = document.getElementById('class-filter-position') as HTMLSelectElement | null;

  if (!pulauSelect || !regionalSelect || !areaSelect || !pointSelect || !options) return;

  const fillSelect = (selectEl: HTMLSelectElement, list: string[], allLabel: string, currentVal: string) => {
    const vals = Array.isArray(list) ? list : [];
    const html = [`<option value="ALL">${allLabel}</option>`].concat(
      vals.map(val => `<option value="${escapeHtml(val)}" ${val === currentVal ? 'selected' : ''}>${escapeHtml(val)}</option>`)
    );
    selectEl.innerHTML = html.join('');
  };

  fillSelect(pulauSelect, options.pulau, 'All Islands', classFilterPulau);
  fillSelect(regionalSelect, options.regional, 'All Regions', classFilterRegional);
  fillSelect(areaSelect, options.area, 'All Areas', classFilterArea);
  fillSelect(pointSelect, options.point, 'All Branch Points', classFilterPoint);
  if (positionSelect) {
    fillSelect(positionSelect, options.position, 'All Roles', classFilterPosition);
  }
}

export function populateClassificationFilters() {
  if (lastClassificationData?.filter_options) {
    fillClassificationFilterSelects(lastClassificationData.filter_options);
  }
}

export async function loadClassificationView(force = false) {
  const tableRows = document.getElementById('classification-table-rows');
  const statTotalQueries = document.getElementById('class-stat-total-queries');
  const statTopCategory = document.getElementById('class-stat-top-category');
  const statTopPct = document.getElementById('class-stat-top-pct');
  const statTopPosition = document.getElementById('class-stat-top-position');
  const statTopPositionPct = document.getElementById('class-stat-top-position-pct');
  const statIslandsCount = document.getElementById('class-stat-islands-count');
  const statTopIsland = document.getElementById('class-stat-top-island');
  const statBranchesCount = document.getElementById('class-stat-branches-count');
  const filterCountBadge = document.getElementById('class-filter-count-badge');
  const geoIslandsContainer = document.getElementById('class-geo-islands-container');
  const geoPointsContainer = document.getElementById('class-geo-points-container');

  if (!tableRows) return;

  const gen = ++_classificationGen;
  setClassificationLoadingState();

  const { dateFrom, dateTo } = getActiveDateRange();
  const params = new URLSearchParams({
    view: 'classification',
    account_type: classFilterAccountType,
  });
  if (dateFrom) params.set('date_from', dateFrom);
  if (dateTo) params.set('date_to', dateTo);
  if (classFilterPulau !== 'ALL') params.set('pulau', classFilterPulau);
  if (classFilterRegional !== 'ALL') params.set('regional', classFilterRegional);
  if (classFilterArea !== 'ALL') params.set('area', classFilterArea);
  if (classFilterPoint !== 'ALL') params.set('point', classFilterPoint);
  if (classFilterPosition !== 'ALL') params.set('position', classFilterPosition);
  if (classFilterSearch.trim()) params.set('search', classFilterSearch.trim());
  if (force) params.set('refresh', '1');

  try {
    const res = await fetch(`/api/logs?${params.toString()}`);
    if (gen !== _classificationGen) return;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (gen !== _classificationGen) return;

    classificationDirty = false;
    lastClassificationData = data;
    fillClassificationFilterSelects(data.filter_options);

    const total = Number(data.total || 0);
    if (filterCountBadge) {
      const typeLabel =
        classFilterAccountType === 'REAL'
          ? 'Real Accounts (>20)'
          : classFilterAccountType === 'TESTING'
            ? 'Test Accounts'
            : 'All Accounts';
      filterCountBadge.innerText = `${typeLabel}: ${total.toLocaleString('en-US')} turns`;
    }
    if (statTotalQueries) {
      statTotalQueries.innerText = total.toLocaleString('en-US');
    }

    if (total === 0) {
      tableRows.innerHTML = `<tr><td colspan="7" class="py-12 text-center text-gray-400">No query logs match the selected filters.</td></tr>`;
      if (geoIslandsContainer) geoIslandsContainer.innerHTML = `<div class="text-xs text-gray-400 py-4 text-center">No distribution data available.</div>`;
      if (geoPointsContainer) geoPointsContainer.innerHTML = `<div class="text-xs text-gray-400 py-4 text-center">No branch points mapped for this dataset.</div>`;
      if (statTopCategory) statTopCategory.innerText = '-';
      if (statTopPct) statTopPct.innerText = '0%';
      if (statTopPosition) statTopPosition.innerText = '-';
      if (statTopPositionPct) statTopPositionPct.innerText = '0%';
      if (statIslandsCount) statIslandsCount.innerText = '0';
      if (statBranchesCount) statBranchesCount.innerText = '0';
      return;
    }

    const topCat = data.top_category;
    if (statTopCategory && topCat) {
      statTopCategory.innerText = topCat.name;
      statTopCategory.title = topCat.name;
    }
    if (statTopPct && topCat) {
      statTopPct.innerText = `${Number(topCat.pct || 0).toFixed(1)}% (${Number(topCat.count || 0).toLocaleString('id-ID')})`;
    }

    const topRole = data.top_role;
    if (statTopPosition && topRole) {
      statTopPosition.innerText = topRole.name;
      statTopPosition.title = topRole.name;
    }
    if (statTopPositionPct && topRole) {
      statTopPositionPct.innerText = `${Number(topRole.pct || 0).toFixed(1)}% (${Number(topRole.count || 0).toLocaleString('en-US')})`;
    }

    if (statIslandsCount) {
      statIslandsCount.innerText = String(data.unique_islands_count || 0);
    }
    const islands = Array.isArray(data.islands) ? data.islands : [];
    if (statTopIsland && islands.length > 0) {
      statTopIsland.innerText = `Dominant: ${islands[0].name} (${Number(islands[0].pct || 0).toFixed(1)}%)`;
    }
    if (statBranchesCount) {
      statBranchesCount.innerText = String(data.unique_points_count || 0);
    }

    if (geoIslandsContainer) {
      geoIslandsContainer.innerHTML = islands.map((isl: any) => {
        const pct = Number(isl.pct || 0).toFixed(1);
        const regList = (Array.isArray(isl.regionals) ? isl.regionals : [])
          .map(([rName, rCount]: [string, number]) => `<span class="inline-block px-1.5 py-0.5 rounded bg-gray-100 text-gray-600 text-[10px] font-medium">${escapeHtml(rName)} (${rCount})</span>`)
          .join(' ');
        return `
          <div class="space-y-1 p-2 rounded-xl hover:bg-gray-50/80 transition-colors">
            <div class="flex items-center justify-between text-xs">
              <span class="font-bold text-gray-900">${escapeHtml(isl.name)}</span>
              <div class="flex items-center gap-1.5 font-mono">
                <span class="font-extrabold text-gray-900">${pct}%</span>
                <span class="text-gray-400 text-[11px]">(${Number(isl.count || 0).toLocaleString('en-US')} turns)</span>
              </div>
            </div>
            <div class="w-full h-2 rounded-full bg-gray-100 overflow-hidden">
              <div class="h-full rounded-full bg-gray-900" style="width: ${pct}%;"></div>
            </div>
            ${regList ? `<div class="pt-0.5 flex flex-wrap gap-1">${regList}</div>` : ''}
          </div>
        `;
      }).join('');
    }

    if (geoPointsContainer) {
      const topPoints = Array.isArray(data.top_points) ? data.top_points : [];
      geoPointsContainer.className = 'space-y-2 pt-1';
      if (topPoints.length === 0) {
        geoPointsContainer.innerHTML = `<div class="text-xs text-gray-400 py-4 text-center">No branch points mapped for this dataset.</div>`;
      } else {
        geoPointsContainer.innerHTML = topPoints.map((info: any, idx: number) => {
          const pct = Number(info.pct || 0).toFixed(1);
          return `
            <div class="flex items-center justify-between p-2 rounded-xl bg-gray-50/60 hover:bg-gray-100/80 transition-colors border border-gray-100">
              <div class="flex items-center gap-2.5 min-w-0">
                <span class="w-5 h-5 rounded-full bg-white border border-gray-200 text-gray-500 text-[10px] font-bold flex items-center justify-center shrink-0 shadow-2xs">${idx + 1}</span>
                <div class="min-w-0">
                  <div class="font-bold text-gray-900 text-xs truncate">${escapeHtml(info.point)}</div>
                  <div class="text-[10px] text-gray-400 truncate">
                    ${info.area ? escapeHtml(info.area) : ''}${info.regional ? ` • ${escapeHtml(info.regional)}` : ''}${info.pulau ? ` (${escapeHtml(info.pulau)})` : ''}
                  </div>
                </div>
              </div>
              <div class="text-right shrink-0 font-mono text-xs pl-2">
                <span class="font-bold text-gray-900">${info.count}</span>
                <span class="text-[10px] text-gray-400 block">${pct}%</span>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    const categories = Array.isArray(data.categories) ? data.categories : [];
    const catByName = new Map<string, any>();
    categories.forEach((c: any) => catByName.set(c.category, c));

    tableRows.innerHTML = categories.map((agg: any, idx: number) => {
      const verbatims = Array.isArray(agg.verbatims) ? agg.verbatims : [];
      const verbatimCount = Number(agg.verbatim_total ?? verbatims.length);

      const islandBadges = (Array.isArray(agg.islands) ? agg.islands : [])
        .slice(0, 3)
        .map(([isl, cnt]: [string, number]) => `
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-gray-100 text-gray-700">
            <span>${escapeHtml(isl)}</span>
            <span class="text-gray-400">(${cnt})</span>
          </span>
        `).join(' ');

      const positionBadges = (Array.isArray(agg.positions) ? agg.positions : [])
        .slice(0, 3)
        .map(([pos, cnt]: [string, number]) => `
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-gray-100 text-gray-700">
            <span>${escapeHtml(pos)}</span>
            <span class="text-gray-400">(${cnt})</span>
          </span>
        `).join(' ');

      const accordionId = `class-accordion-${idx}`;

      return `
        <tr class="hover:bg-gray-50/80 transition-colors group">
          <td class="py-3 px-4 text-center font-mono text-gray-400 font-bold">${idx + 1}</td>
          <td class="py-3 px-4">
            <div class="font-bold text-gray-900 text-xs">${escapeHtml(agg.category)}</div>
            <div class="mt-0.5 text-[11px] text-gray-400 leading-snug line-clamp-2">${escapeHtml(agg.subtopic_hint || '')}</div>
          </td>
          <td class="py-3 px-4 text-right">
            <span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-gray-100 text-gray-900 border border-gray-200/80 font-mono">
              ${Number(agg.count || 0).toLocaleString('en-US')}
            </span>
          </td>
          <td class="py-3 px-4 text-right font-mono font-extrabold text-gray-900">
            ${Number(agg.pct || 0).toFixed(2)}%
          </td>
          <td class="py-3 px-4">
            <div class="flex flex-wrap gap-1">
              ${islandBadges || '<span class="text-gray-500 text-[10px]">-</span>'}
            </div>
          </td>
          <td class="py-3 px-4">
            <div class="flex flex-wrap gap-1">
              ${positionBadges || '<span class="text-gray-500 text-[10px]">-</span>'}
            </div>
          </td>
          <td class="py-3 px-4 text-center">
            <button
              type="button"
              data-target="${accordionId}"
              class="btn-toggle-verbatim px-3 py-1.5 rounded-xl border border-gray-200 bg-white hover:bg-gray-100 text-[11px] font-semibold text-gray-700 shadow-2xs cursor-pointer transition-all flex items-center justify-center gap-1 mx-auto"
            >
              <span>Verbatim (${verbatimCount})</span>
              <svg class="w-3.5 h-3.5 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
            </button>
          </td>
        </tr>

        <tr id="${accordionId}" class="hidden bg-gray-50/40 border-y border-gray-200/60">
          <td colspan="7" class="p-4 sm:p-5">
            <div class="bg-white rounded-2xl border border-gray-200/80 p-4 shadow-xs space-y-3">
              <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-gray-100 pb-2">
                <div class="flex items-center gap-2">
                  <span class="w-2.5 h-2.5 rounded-full bg-gray-900"></span>
                  <span class="text-xs font-bold text-gray-900">Field Verbatim Query Variations</span>
                  <span class="text-[11px] font-mono text-gray-400">(${verbatimCount} unique variations, total ${agg.count} turns)</span>
                </div>
                <button
                  type="button"
                  data-cat="${escapeHtml(agg.category)}"
                  class="btn-copy-verbatims text-[11px] font-semibold text-gray-700 hover:text-black cursor-pointer flex items-center gap-1 self-start sm:self-auto"
                >
                  <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"/></svg>
                  <span>Copy All Verbatims</span>
                </button>
              </div>

              <div class="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-72 overflow-y-auto pr-1">
                ${verbatims.map((vInfo: any) => {
                  const samplePts = (Array.isArray(vInfo.sample_points) ? vInfo.sample_points : []).filter(Boolean).join(', ');
                  return `
                    <div class="p-2.5 rounded-xl border border-gray-100 bg-gray-50/50 hover:bg-white hover:border-gray-300 transition-all text-xs flex flex-col justify-between">
                      <div class="flex items-start justify-between gap-2">
                        <div class="font-medium text-gray-900 leading-snug">“${escapeHtml(vInfo.query)}”</div>
                        ${vInfo.count > 1 ? `
                          <span class="px-2 py-0.5 rounded-full bg-gray-100 text-gray-800 font-mono font-bold text-[10px] shrink-0">
                            ${vInfo.count}x
                          </span>
                        ` : ''}
                      </div>
                      ${samplePts ? `
                        <div class="mt-1.5 text-[11px] text-gray-500 font-sans flex items-center gap-1 truncate">
                          <span>Origin:</span>
                          <span class="text-gray-700 truncate">${escapeHtml(samplePts)}</span>
                        </div>
                      ` : ''}
                    </div>
                  `;
                }).join('')}
              </div>
            </div>
          </td>
        </tr>
      `;
    }).join('');

    document.querySelectorAll('.btn-toggle-verbatim').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const targetId = btn.getAttribute('data-target');
        if (!targetId) return;
        const targetEl = document.getElementById(targetId);
        if (!targetEl) return;
        const isHidden = targetEl.classList.contains('hidden');
        if (isHidden) {
          targetEl.classList.remove('hidden');
          btn.querySelector('svg')?.classList.add('rotate-180');
        } else {
          targetEl.classList.add('hidden');
          btn.querySelector('svg')?.classList.remove('rotate-180');
        }
      });
    });

    document.querySelectorAll('.btn-copy-verbatims').forEach(btn => {
      btn.addEventListener('click', () => {
        const catName = btn.getAttribute('data-cat');
        const agg = catName ? catByName.get(catName) : null;
        if (!agg) return;
        const list = Array.isArray(agg.verbatims) ? agg.verbatims : [];
        const textToCopy = list
          .map((v: any) => (v.count > 1 ? `• ${v.query} (${v.count}x)` : `• ${v.query}`))
          .join('\n');
        navigator.clipboard.writeText(textToCopy).then(() => {
          const originalText = btn.innerHTML;
          btn.innerHTML = `<span class="text-gray-900 font-bold">✓ Copied!</span>`;
          setTimeout(() => { btn.innerHTML = originalText; }, 2000);
        });
      });
    });
  } catch (err: any) {
    if (gen !== _classificationGen) return;
    console.error('Failed to load classification:', err);
    tableRows.innerHTML = `<tr><td colspan="7" class="py-6 text-center text-rose-600 font-mono">Error loading data: ${escapeHtml(err.message)}</td></tr>`;
    if (geoIslandsContainer) geoIslandsContainer.innerHTML = `<div class="text-center py-6 text-xs text-rose-600 font-mono">Error loading data</div>`;
    if (geoPointsContainer) geoPointsContainer.innerHTML = `<div class="text-center py-6 text-xs text-rose-600 font-mono">Error loading data</div>`;
  }
}

export function renderClassificationView() {
  void loadClassificationView(false);
}

export function exportClassificationCsv() {
  const { dateFrom, dateTo } = getActiveDateRange();
  const params = new URLSearchParams({
    view: 'export',
    scope: 'classification',
    account_type: classFilterAccountType,
  });
  if (dateFrom) params.set('date_from', dateFrom);
  if (dateTo) params.set('date_to', dateTo);
  if (classFilterPulau !== 'ALL') params.set('pulau', classFilterPulau);
  if (classFilterRegional !== 'ALL') params.set('regional', classFilterRegional);
  if (classFilterArea !== 'ALL') params.set('area', classFilterArea);
  if (classFilterPoint !== 'ALL') params.set('point', classFilterPoint);
  if (classFilterPosition !== 'ALL') params.set('position', classFilterPosition);
  if (classFilterSearch.trim()) params.set('search', classFilterSearch.trim());

  const a = document.createElement('a');
  a.href = `/api/logs?${params.toString()}`;
  a.download = `klasifikasi_query_user_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

// ==========================================
// 5. KPI IMPACT (ACTIVE USERS VS NON-USERS)
// ==========================================

function formatImpactMonthLabel(ym: string): string {
  if (!ym || ym === 'ALL') return 'Latest KPI';
  const parts = ym.split('-');
  if (parts.length !== 2) return ym;
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const mIdx = parseInt(parts[1], 10) - 1;
  return `${names[mIdx] || parts[1]} ${parts[0]}`;
}

function formatSignedPts(val: number | null | undefined): string {
  if (val === null || val === undefined || isNaN(Number(val))) return '-';
  const n = Number(val);
  return `${n > 0 ? '+' : ''}${n.toFixed(1)} pts`;
}

function formatKpiPct(val: number | null | undefined): string {
  if (val === null || val === undefined || isNaN(Number(val))) return '-';
  return `${Number(val).toFixed(1)}%`;
}

function deltaToneClass(val: number | null | undefined): string {
  if (val === null || val === undefined || isNaN(Number(val))) return 'text-gray-500';
  if (Number(val) > 0.05) return 'text-emerald-700';
  if (Number(val) < -0.05) return 'text-rose-700';
  return 'text-gray-700';
}

function buildSmoothSparkPath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i === 0 ? 0 : i - 1];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;

    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function renderImpactTrendSparkline(scoresObj: any): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthScores: (number | null)[] = [];

  if (scoresObj && typeof scoresObj === 'object') {
    months.forEach((m) => {
      const rawVal = scoresObj[m] ?? scoresObj[m.toUpperCase()] ?? scoresObj[m.toLowerCase()] ?? null;
      if (rawVal !== null && rawVal !== undefined) {
        const sVal = String(rawVal).trim();
        if (sVal !== '' && sVal !== '-' && sVal !== 'null' && sVal !== 'undefined') {
          const v = parseFloat(sVal.replace('%', ''));
          monthScores.push(isNaN(v) ? null : v);
          return;
        }
      }
      monthScores.push(null);
    });
  }

  const validVals = monthScores.filter((v): v is number => v !== null);
  if (validVals.length < 2) {
    return `<span class="text-xs text-gray-400 font-mono">-</span>`;
  }

  const chartW = 144;
  const chartH = 28;
  const padX = 6;
  const padY = 4;
  const minV = Math.max(0, Math.min(...validVals) - 4);
  const maxV = Math.min(100, Math.max(...validVals) + 4);
  const vRange = maxV - minV || 1;
  const totalSlots = 11;

  const points: { x: number; y: number; val: number; month: string }[] = [];
  monthScores.forEach((val, idx) => {
    if (val !== null) {
      const x = padX + (idx / totalSlots) * (chartW - padX * 2);
      const y = padY + (1 - (val - minV) / vRange) * (chartH - padY * 2);
      points.push({ x, y, val, month: months[idx] });
    }
  });

  const firstPt = points[0];
  const lastPt = points[points.length - 1];
  const diff = lastPt.val - firstPt.val;
  const diffFormatted = `${diff >= 0 ? '+' : ''}${diff.toFixed(1)}%`;

  let strokeColor = '#3b82f6';
  let trendLabel = `→ ${diffFormatted} Stable`;
  if (diff > 0.5) {
    strokeColor = '#10b981';
    trendLabel = `↑ ${diffFormatted} Increase`;
  } else if (diff < -0.5) {
    strokeColor = '#ef4444';
    trendLabel = `↓ ${diffFormatted} Decrease`;
  }

  const pathD = buildSmoothSparkPath(points);
  return `
    <div class="inline-flex items-center justify-center w-full" title="KPI Trend: ${escapeHtml(trendLabel)} (${firstPt.month} ${firstPt.val}% → ${lastPt.month} ${lastPt.val}%)">
      <svg class="w-36 h-7 overflow-visible" viewBox="0 0 ${chartW} ${chartH}" fill="none">
        <path d="${pathD}" stroke="${strokeColor}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        <circle cx="${lastPt.x.toFixed(1)}" cy="${lastPt.y.toFixed(1)}" r="2.8" fill="${strokeColor}"/>
      </svg>
    </div>
  `;
}

function setKpiImpactLoadingState() {
  const empRows = document.getElementById('impact-employee-rows');
  const btnPrev = document.getElementById('btn-impact-prev') as HTMLButtonElement | null;
  const btnNext = document.getElementById('btn-impact-next') as HTMLButtonElement | null;
  if (empRows) {
    empRows.innerHTML = `<tr><td colspan="7" class="py-8 text-center text-gray-500">Loading data...</td></tr>`;
  }
  if (btnPrev) btnPrev.disabled = true;
  if (btnNext) btnNext.disabled = true;
}

function fillImpactFilters(options: any, selectedMonth: string, currentMonth: string) {
  const monthSel = document.getElementById('impact-month-filter') as HTMLSelectElement | null;
  const roleSel = document.getElementById('impact-role-filter') as HTMLSelectElement | null;
  const topicSel = document.getElementById('impact-topic-filter') as HTMLSelectElement | null;

  if (monthSel && Array.isArray(options?.months)) {
    const opts = [
      `<option value="ALL" ${selectedMonth === 'ALL' ? 'selected' : ''}>All Active FO (Latest KPI)</option>`,
    ].concat(
      options.months.map((ym: string) => {
        const suffix = ym === currentMonth ? ' (Current)' : '';
        return `<option value="${escapeHtml(ym)}" ${ym === selectedMonth ? 'selected' : ''}>${escapeHtml(formatImpactMonthLabel(ym) + suffix)}</option>`;
      })
    );
    monthSel.innerHTML = opts.join('');
  }

  const fillSimple = (sel: HTMLSelectElement | null, vals: any, allLabel: string, currentVal: string) => {
    if (!sel || !Array.isArray(vals)) return;
    sel.innerHTML = [`<option value="ALL">${allLabel}</option>`]
      .concat(vals.map((v: string) => `<option value="${escapeHtml(v)}" ${v === currentVal ? 'selected' : ''}>${escapeHtml(v)}</option>`))
      .join('');
  };

  fillSimple(roleSel, options?.roles, 'All Roles', impactRole);
  fillSimple(topicSel, options?.topics, 'All Topics', impactTopic);
}

function renderGapBadge(el: HTMLElement | null, val: number | null | undefined, unit = 'pts') {
  if (!el) return;
  if (val === null || val === undefined || isNaN(Number(val))) {
    el.classList.add('hidden');
    el.innerHTML = '';
    return;
  }
  const n = Number(val);
  const absText = `${Math.abs(n).toFixed(1)}${unit === '%' ? '%' : ` ${unit}`}`;
  if (n > 0.05) {
    el.className = 'inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-md tabular-nums bg-emerald-50 text-emerald-700';
    el.innerHTML = `<svg class="w-2.5 h-2.5 fill-current shrink-0" viewBox="0 0 10 10" aria-hidden="true"><path d="M5 2L9 8H1L5 2Z"/></svg><span>${absText}</span>`;
  } else if (n < -0.05) {
    el.className = 'inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-md tabular-nums bg-rose-50 text-rose-700';
    el.innerHTML = `<svg class="w-2.5 h-2.5 fill-current shrink-0" viewBox="0 0 10 10" aria-hidden="true"><path d="M5 8L1 2H9L5 8Z"/></svg><span>${absText}</span>`;
  } else {
    el.className = 'inline-flex items-center gap-1 text-xs font-semibold px-2 py-0.5 rounded-md tabular-nums bg-gray-100 text-gray-600';
    el.innerHTML = `<span>0.0${unit === '%' ? '%' : ` ${unit}`}</span>`;
  }
}

export async function loadKpiImpactView(force = false) {
  const empRows = document.getElementById('impact-employee-rows');
  const statActiveKpi = document.getElementById('impact-stat-active-kpi');
  const statKpiGapBadge = document.getElementById('impact-stat-kpi-gap-badge');
  const statNonVs = document.getElementById('impact-stat-non-vs');
  const statAchievedRate = document.getElementById('impact-stat-achieved-rate');
  const statAchievedGapBadge = document.getElementById('impact-stat-achieved-gap-badge');
  const statAchievedNonVs = document.getElementById('impact-stat-achieved-non-vs');
  const pageIndicator = document.getElementById('impact-page-indicator');
  const currentPageEl = document.getElementById('impact-current-page');
  const btnPrev = document.getElementById('btn-impact-prev') as HTMLButtonElement | null;
  const btnNext = document.getElementById('btn-impact-next') as HTMLButtonElement | null;

  if (!empRows) return;

  const gen = ++_kpiImpactGen;
  setKpiImpactLoadingState();

  const params = new URLSearchParams({
    view: 'kpi-impact',
    month: impactMonth,
    page: String(impactPage),
    limit: String(IMPACT_PAGE_SIZE),
  });
  if (impactRole !== 'ALL') params.set('role', impactRole);
  if (impactTopic !== 'ALL') params.set('topic', impactTopic);
  if (impactSearch.trim()) params.set('search', impactSearch.trim());
  if (force) params.set('refresh', '1');

  try {
    const res = await fetch(`/api/logs?${params.toString()}`);
    if (gen !== _kpiImpactGen) return;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (gen !== _kpiImpactGen) return;

    kpiImpactDirty = false;
    const selectedMonth = String(data.selected_month || '');
    const currentMonth = String(data.current_month || selectedMonth);
    if (selectedMonth) impactMonth = selectedMonth;
    fillImpactFilters(data.filter_options, selectedMonth, currentMonth);

    const s = data.summary || {};

    if (statActiveKpi) statActiveKpi.innerText = formatKpiPct(s.active_avg_kpi);
    renderGapBadge(statKpiGapBadge, s.kpi_gap, 'pts');
    if (statNonVs) {
      statNonVs.innerText = `vs. ${formatKpiPct(s.non_user_avg_kpi)} non-user`;
      statNonVs.title = `${Number(s.non_user_with_kpi || 0).toLocaleString('id-ID')} FO non-users with KPI`;
    }

    if (statAchievedRate) {
      statAchievedRate.innerText = formatKpiPct(s.active_achieved_pct);
    }
    const achievedGap =
      s.active_achieved_pct !== null &&
      s.active_achieved_pct !== undefined &&
      s.non_user_achieved_pct !== null &&
      s.non_user_achieved_pct !== undefined
        ? Number(s.active_achieved_pct) - Number(s.non_user_achieved_pct)
        : null;
    renderGapBadge(statAchievedGapBadge, achievedGap, 'pts');
    if (statAchievedNonVs) {
      statAchievedNonVs.innerText = `vs. ${formatKpiPct(s.non_user_achieved_pct)} non-user`;
    }

    const users = Array.isArray(data.users) ? data.users : [];
    const totalFiltered = Number(data.total_users || 0);
    impactTotalFiltered = totalFiltered;
    const totalPages = Math.max(1, Math.ceil(totalFiltered / IMPACT_PAGE_SIZE));

    if (users.length === 0) {
      empRows.innerHTML = `<tr><td colspan="7" class="py-8 text-center text-gray-400">No matching Field Office users found in this month.</td></tr>`;
      if (pageIndicator) pageIndicator.innerText = 'Showing 0 users';
      if (currentPageEl) currentPageEl.innerText = '1 / 1';
      if (btnPrev) btnPrev.disabled = true;
      if (btnNext) btnNext.disabled = true;
      return;
    }

    const startIdx = (impactPage - 1) * IMPACT_PAGE_SIZE;
    const endIdx = startIdx + users.length;
    if (pageIndicator) {
      pageIndicator.innerText = `Showing ${startIdx + 1}-${endIdx} of ${totalFiltered.toLocaleString('id-ID')} Field Office users`;
    }
    if (currentPageEl) currentPageEl.innerText = `${impactPage} / ${totalPages}`;
    if (btnPrev) btnPrev.disabled = impactPage <= 1;
    if (btnNext) btnNext.disabled = impactPage >= totalPages;

    empRows.innerHTML = users.map((u: any) => {
      const geoParts = [u.point, u.area, u.regional].filter(Boolean);
      const secondTopicHtml = u.second_topic
        ? `<div class="text-[10px] text-gray-400 mt-0.5 truncate">Also asked: ${escapeHtml(u.second_topic)} (${u.second_topic_count}x)</div>`
        : '';
      const activeDays = Number(u.active_days || 0);
      const activeDaysLabel = `${activeDays} ${activeDays === 1 ? 'active day' : 'active days'}`;
      const hasKpi = u.kpi_score !== null && u.kpi_score !== undefined;
      const statusLower = String(u.kpi_status || '').toLowerCase();
      let skorClass = 'text-gray-900';
      if (statusLower.includes('exceed')) skorClass = 'text-purple-600';
      else if (statusLower.includes('achieve')) skorClass = 'text-emerald-600';

      return `
        <tr class="hover:bg-gray-50/80 transition-colors">
          <td class="py-3 px-4 whitespace-nowrap">
            ${u.username
              ? `<span class="text-xs text-gray-900 font-mono font-bold tabular-nums">${escapeHtml(u.username)}</span>`
              : `<span class="text-xs text-gray-400 font-mono">-</span>`
            }
          </td>
          <td class="py-3 px-4">
            <div class="font-bold text-gray-900 text-xs">${escapeHtml(u.full_name || u.username || '-')}</div>
            ${geoParts.length ? `<div class="text-[10px] text-gray-500 mt-0.5 truncate max-w-[260px]">${escapeHtml(geoParts.join(' • '))}</div>` : ''}
          </td>
          <td class="py-3 px-4 whitespace-nowrap">
            <span class="inline-block px-2.5 py-0.5 rounded-full bg-gray-100 text-gray-700 font-semibold text-[11px]">${escapeHtml(u.role || '-')}</span>
          </td>
          <td class="py-3 px-4 text-right whitespace-nowrap">
            <div class="font-mono font-extrabold text-gray-900 text-xs tabular-nums">${Number(u.total_turns || 0).toLocaleString('id-ID')}x</div>
            <div class="text-[10px] text-gray-500 font-mono tabular-nums">${activeDaysLabel}</div>
          </td>
          <td class="py-3 px-4 max-w-md min-w-0">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="font-semibold text-gray-900 text-xs truncate" title="${escapeHtml(u.top_topic || '-')}">${escapeHtml(u.top_topic || '-')}</span>
              <span class="px-1.5 py-0.5 rounded-md bg-gray-100 text-gray-700 font-mono font-bold text-[10px] shrink-0 tabular-nums">${Number(u.top_topic_count || 0)}x</span>
            </div>
            ${secondTopicHtml}
          </td>
          <td class="py-3 px-4 text-center">
            ${renderImpactTrendSparkline(u.scores)}
          </td>
          <td class="py-3 px-4 text-right whitespace-nowrap">
            ${hasKpi
              ? `<div class="font-mono font-extrabold text-xs tabular-nums ${skorClass}">${formatKpiPct(u.kpi_score)}</div>`
              : `<span class="text-xs text-gray-400 font-mono">-</span>`
            }
          </td>
        </tr>
      `;
    }).join('');
  } catch (err: any) {
    if (gen !== _kpiImpactGen) return;
    console.error('Failed to load KPI impact:', err);
    empRows.innerHTML = `<tr><td colspan="7" class="py-6 text-center text-rose-600 font-mono">Error loading data: ${escapeHtml(err.message)}</td></tr>`;
  }
}

export function exportKpiImpactCsv() {
  const params = new URLSearchParams({
    view: 'kpi-impact-export',
    month: impactMonth,
  });
  if (impactRole !== 'ALL') params.set('role', impactRole);
  if (impactTopic !== 'ALL') params.set('topic', impactTopic);
  if (impactSearch.trim()) params.set('search', impactSearch.trim());

  const a = document.createElement('a');
  a.href = `/api/logs?${params.toString()}`;
  a.download = `kpi_impact_${impactMonth}_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export function initLogsTab() {
  const logSearchInput = document.getElementById('log-search-input');
  const logIntentFilter = document.getElementById('log-intent-filter');
  const btnExportLogsCsv = document.getElementById('btn-export-logs-csv');
  const btnLogPrev = document.getElementById('btn-log-prev');
  const btnLogNext = document.getElementById('btn-log-next');

  const logSubtabBtns = document.querySelectorAll<HTMLButtonElement>('.log-subtab-btn');
  const logSubtabPanes = document.querySelectorAll<HTMLElement>('.log-subtab-pane');

  const explorerSearchInput = document.getElementById('explorer-search-input');
  const explorerAccountFilterSelect = document.getElementById('explorer-account-filter') as HTMLSelectElement | null;
  const explorerPageSizeSelect = document.getElementById('explorer-page-size') as HTMLSelectElement | null;
  const btnExplorerPrev = document.getElementById('btn-explorer-prev');
  const btnExplorerNext = document.getElementById('btn-explorer-next');
  const sessionSummaryRows = document.getElementById('session-summary-rows');
  const ltmSearchInput = document.getElementById('ltm-search-input');
  const threadModal = document.getElementById('thread-modal') as HTMLDialogElement | null;
  const btnCloseThreadModal = document.getElementById('btn-close-thread-modal');

  // Classification Filter Controls
  const classFilterPulauSelect = document.getElementById('class-filter-pulau') as HTMLSelectElement | null;
  const classFilterRegionalSelect = document.getElementById('class-filter-regional') as HTMLSelectElement | null;
  const classFilterAreaSelect = document.getElementById('class-filter-area') as HTMLSelectElement | null;
  const classFilterPointSelect = document.getElementById('class-filter-point') as HTMLSelectElement | null;
  const classFilterPositionSelect = document.getElementById('class-filter-position') as HTMLSelectElement | null;
  const classFilterSearchInput = document.getElementById('class-filter-search') as HTMLInputElement | null;
  const classFilterAccountSelect = document.getElementById('class-filter-account') as HTMLSelectElement | null;
  const btnResetClassFilters = document.getElementById('btn-reset-class-filters');
  const btnExportClassCsv = document.getElementById('btn-export-classification-csv');

  if (classFilterAccountSelect) {
    classFilterAccountSelect.addEventListener('change', () => {
      classFilterAccountType = classFilterAccountSelect.value;
      populateClassificationFilters();
      renderClassificationView();
    });
  }

  if (classFilterPulauSelect) {
    classFilterPulauSelect.addEventListener('change', () => {
      classFilterPulau = classFilterPulauSelect.value;
      renderClassificationView();
    });
  }

  if (classFilterRegionalSelect) {
    classFilterRegionalSelect.addEventListener('change', () => {
      classFilterRegional = classFilterRegionalSelect.value;
      renderClassificationView();
    });
  }

  if (classFilterAreaSelect) {
    classFilterAreaSelect.addEventListener('change', () => {
      classFilterArea = classFilterAreaSelect.value;
      renderClassificationView();
    });
  }

  if (classFilterPointSelect) {
    classFilterPointSelect.addEventListener('change', () => {
      classFilterPoint = classFilterPointSelect.value;
      renderClassificationView();
    });
  }

  if (classFilterPositionSelect) {
    classFilterPositionSelect.addEventListener('change', () => {
      classFilterPosition = classFilterPositionSelect.value;
      renderClassificationView();
    });
  }

  if (classFilterSearchInput) {
    classFilterSearchInput.addEventListener('input', () => {
      classFilterSearch = classFilterSearchInput.value;
      if (classSearchTimer) clearTimeout(classSearchTimer);
      classSearchTimer = setTimeout(() => {
        void loadClassificationView(false);
      }, 250);
    });
  }

  if (btnResetClassFilters) {
    btnResetClassFilters.addEventListener('click', () => {
      classFilterPulau = 'ALL';
      classFilterRegional = 'ALL';
      classFilterArea = 'ALL';
      classFilterPoint = 'ALL';
      classFilterPosition = 'ALL';
      classFilterAccountType = 'REAL';
      classFilterSearch = '';
      if (classFilterPulauSelect) classFilterPulauSelect.value = 'ALL';
      if (classFilterRegionalSelect) classFilterRegionalSelect.value = 'ALL';
      if (classFilterAreaSelect) classFilterAreaSelect.value = 'ALL';
      if (classFilterPointSelect) classFilterPointSelect.value = 'ALL';
      if (classFilterPositionSelect) classFilterPositionSelect.value = 'ALL';
      if (classFilterAccountSelect) classFilterAccountSelect.value = 'REAL';
      if (classFilterSearchInput) classFilterSearchInput.value = '';
      void loadClassificationView(false);
    });
  }

  if (btnExportClassCsv) {
    btnExportClassCsv.addEventListener('click', exportClassificationCsv);
  }

  if (btnCloseThreadModal && threadModal) {
    btnCloseThreadModal.addEventListener('click', () => threadModal.close());
    threadModal.addEventListener('click', (e) => {
      if (e.target === threadModal) threadModal.close();
    });
  }

  if (logSearchInput) {
    logSearchInput.addEventListener('input', () => {
      if (logSearchTimer) clearTimeout(logSearchTimer);
      logSearchTimer = setTimeout(() => {
        chatLogPage = 1;
        logCursorStack = [null];
        void fetchLogsPage(1, { includeOverview: false });
      }, 250);
    });
  }

  if (logIntentFilter) {
    logIntentFilter.addEventListener('change', () => {
      chatLogPage = 1;
      logCursorStack = [null];
      void fetchLogsPage(1, { includeOverview: false });
    });
  }

  document.getElementById('btn-export-sessions-csv')?.addEventListener('click', exportSessionsToCsv);

  if (btnExportLogsCsv) {
    btnExportLogsCsv.addEventListener('click', exportFilteredLogsToCsv);
  }

  if (btnLogPrev) {
    btnLogPrev.addEventListener('click', () => {
      if (chatLogPage > 1 && !_isFetchingLogs) {
        void fetchLogsPage(chatLogPage - 1, { includeOverview: false });
      }
    });
  }

  if (btnLogNext) {
    btnLogNext.addEventListener('click', () => {
      if (nextLogCursor && !_isFetchingLogs) {
        void fetchLogsPage(chatLogPage + 1, { includeOverview: false });
      }
    });
  }

  // Synchronized date range controls across Logs, Classification, and Session Explorer
  const datePresetSelects = document.querySelectorAll<HTMLSelectElement>('.log-date-preset-select');
  const customDateWraps = document.querySelectorAll<HTMLElement>('.log-custom-date-wrap');
  const dateFromInputs = document.querySelectorAll<HTMLInputElement>('.log-date-from-input');
  const dateToInputs = document.querySelectorAll<HTMLInputElement>('.log-date-to-input');
  const applyDateBtns = document.querySelectorAll<HTMLButtonElement>('.btn-apply-date-range');

  const syncDateRangeControls = () => {
    const isCustom = logDatePreset === 'custom';
    datePresetSelects.forEach(sel => {
      if (sel.value !== logDatePreset) sel.value = logDatePreset;
    });
    customDateWraps.forEach(wrap => {
      wrap.classList.toggle('hidden', !isCustom);
    });
    dateFromInputs.forEach(inp => {
      if (inp.value !== logCustomDateFrom) inp.value = logCustomDateFrom;
    });
    dateToInputs.forEach(inp => {
      if (inp.value !== logCustomDateTo) inp.value = logCustomDateTo;
    });
  };

  datePresetSelects.forEach(sel => {
    sel.addEventListener('change', () => {
      logDatePreset = sel.value;
      if (logDatePreset === 'custom') {
        if (!logCustomDateFrom) {
          logCustomDateFrom = formatWibDate(new Date(Date.now() - 29 * 86_400_000));
        }
        if (!logCustomDateTo) {
          logCustomDateTo = formatWibDate(new Date());
        }
        syncDateRangeControls();
      } else {
        syncDateRangeControls();
        loadChatLogs(false);
      }
    });
  });

  dateFromInputs.forEach(inp => {
    inp.addEventListener('change', () => {
      logCustomDateFrom = inp.value;
      syncDateRangeControls();
    });
  });

  dateToInputs.forEach(inp => {
    inp.addEventListener('change', () => {
      logCustomDateTo = inp.value;
      syncDateRangeControls();
    });
  });

  applyDateBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const wrap = btn.closest('.log-custom-date-wrap');
      const fromEl = wrap?.querySelector<HTMLInputElement>('.log-date-from-input');
      const toEl = wrap?.querySelector<HTMLInputElement>('.log-date-to-input');
      if (fromEl) logCustomDateFrom = fromEl.value;
      if (toEl) logCustomDateTo = toEl.value;
      syncDateRangeControls();
      loadChatLogs(false);
    });
  });

  logSubtabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const subtab = btn.getAttribute('data-log-subtab') || 'recent';
      if (subtab === activeLogSubtab) return;
      activeLogSubtab = subtab;

      logSubtabBtns.forEach(b => {
        b.classList.remove('active', 'text-gray-900', 'bg-white', 'border', 'border-gray-200/80', 'shadow-xs', 'font-bold');
        b.classList.add('text-gray-500', 'hover:text-gray-900', 'hover:bg-gray-100', 'font-semibold');
      });
      btn.classList.add('active', 'text-gray-900', 'bg-white', 'border', 'border-gray-200/80', 'shadow-xs', 'font-bold');
      btn.classList.remove('text-gray-500', 'hover:text-gray-900', 'hover:bg-gray-100', 'font-semibold');

      logSubtabPanes.forEach(p => p.classList.add('hidden'));
      const targetPane = document.getElementById(`subtab-pane-${subtab}`);
      if (targetPane) targetPane.classList.remove('hidden');

      if (subtab === 'explorer') {
        if (sessionsDirty || currentExplorerPageSessions.length === 0) {
          void loadSessionsView(false);
        }
      } else if (subtab === 'kpi-impact') {
        if (kpiImpactDirty) {
          void loadKpiImpactView(false);
        }
      } else if (subtab === 'ltm') {
        renderLTMTable();
      } else if (subtab === 'classification') {
        if (classificationDirty || !lastClassificationData) {
          void loadClassificationView(false);
        }
      }
    });
  });

  // KPI Impact Filter & Pagination Controls
  const impactMonthFilter = document.getElementById('impact-month-filter') as HTMLSelectElement | null;
  const impactRoleFilter = document.getElementById('impact-role-filter') as HTMLSelectElement | null;
  const impactTopicFilter = document.getElementById('impact-topic-filter') as HTMLSelectElement | null;
  const impactSearchInput = document.getElementById('impact-search-input') as HTMLInputElement | null;
  const btnExportKpiImpactCsv = document.getElementById('btn-export-kpi-impact-csv');
  const btnImpactPrev = document.getElementById('btn-impact-prev');
  const btnImpactNext = document.getElementById('btn-impact-next');

  if (impactMonthFilter) {
    impactMonthFilter.addEventListener('change', () => {
      impactMonth = impactMonthFilter.value;
      impactPage = 1;
      void loadKpiImpactView(false);
    });
  }
  if (impactRoleFilter) {
    impactRoleFilter.addEventListener('change', () => {
      impactRole = impactRoleFilter.value;
      impactPage = 1;
      void loadKpiImpactView(false);
    });
  }
  if (impactTopicFilter) {
    impactTopicFilter.addEventListener('change', () => {
      impactTopic = impactTopicFilter.value;
      impactPage = 1;
      void loadKpiImpactView(false);
    });
  }
  if (impactSearchInput) {
    impactSearchInput.addEventListener('input', () => {
      impactSearch = impactSearchInput.value;
      if (impactSearchTimer) clearTimeout(impactSearchTimer);
      impactSearchTimer = setTimeout(() => {
        impactPage = 1;
        void loadKpiImpactView(false);
      }, 250);
    });
  }
  if (btnExportKpiImpactCsv) {
    btnExportKpiImpactCsv.addEventListener('click', exportKpiImpactCsv);
  }
  if (btnImpactPrev) {
    btnImpactPrev.addEventListener('click', () => {
      if (impactPage > 1) {
        impactPage--;
        void loadKpiImpactView(false);
      }
    });
  }
  if (btnImpactNext) {
    btnImpactNext.addEventListener('click', () => {
      const totalPages = Math.max(1, Math.ceil(impactTotalFiltered / IMPACT_PAGE_SIZE));
      if (impactPage < totalPages) {
        impactPage++;
        void loadKpiImpactView(false);
      }
    });
  }

  if (explorerSearchInput) {
    explorerSearchInput.addEventListener('input', () => {
      if (explorerSearchTimer) clearTimeout(explorerSearchTimer);
      explorerSearchTimer = setTimeout(() => {
        explorerPage = 1;
        void loadSessionsView(false);
      }, 250);
    });
  }

  if (explorerAccountFilterSelect) {
    explorerAccountFilterSelect.addEventListener('change', () => {
      explorerAccountFilter = explorerAccountFilterSelect.value;
      explorerPage = 1;
      void loadSessionsView(false);
    });
  }

  if (explorerPageSizeSelect) {
    explorerPageSizeSelect.addEventListener('change', () => {
      const parsed = parseInt(explorerPageSizeSelect.value, 10);
      explorerPageSize = !isNaN(parsed) && parsed > 0 ? parsed : 25;
      explorerPage = 1;
      void loadSessionsView(false);
    });
  }

  if (btnExplorerPrev) {
    btnExplorerPrev.addEventListener('click', () => {
      if (explorerPage > 1) {
        explorerPage--;
        void loadSessionsView(false);
      }
    });
  }

  if (btnExplorerNext) {
    btnExplorerNext.addEventListener('click', () => {
      const totalPages = Math.max(1, Math.ceil(totalSessionsCount / explorerPageSize));
      if (explorerPage < totalPages) {
        explorerPage++;
        void loadSessionsView(false);
      }
    });
  }

  if (sessionSummaryRows) {
    sessionSummaryRows.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      const tr = target?.closest('.session-summary-row') as HTMLElement | null;
      if (!tr) return;
      const idx = parseInt(tr.getAttribute('data-session-idx') || '-1', 10);
      const selected = currentExplorerPageSessions[idx];
      if (selected) openSessionThread(selected);
    });
  }

  if (ltmSearchInput) {
    ltmSearchInput.addEventListener('input', renderLTMTable);
  }

  // Daily Request Trends Zoom & Pan Controls
  const btnTrendsZoomIn = document.getElementById('btn-trends-zoom-in');
  const btnTrendsZoomOut = document.getElementById('btn-trends-zoom-out');
  const btnTrendsZoomReset = document.getElementById('btn-trends-zoom-reset');
  const trendsScrollArea = document.getElementById('trends-scroll-area');

  if (btnTrendsZoomIn) {
    btnTrendsZoomIn.addEventListener('click', () => {
      if (currentTrendZoomIdx < TREND_ZOOM_CONFIGS.length - 1) {
        currentTrendZoomIdx++;
        renderDailyTrends();
      }
    });
  }

  if (btnTrendsZoomOut) {
    btnTrendsZoomOut.addEventListener('click', () => {
      if (currentTrendZoomIdx > 0) {
        currentTrendZoomIdx--;
        renderDailyTrends();
      }
    });
  }

  if (btnTrendsZoomReset) {
    btnTrendsZoomReset.addEventListener('click', () => {
      currentTrendZoomIdx = 0;
      renderDailyTrends();
    });
  }

  if (trendsScrollArea) {
    trendsScrollArea.addEventListener('wheel', (e) => {
      if (e.ctrlKey) {
        e.preventDefault();
        if (e.deltaY < 0 && currentTrendZoomIdx < TREND_ZOOM_CONFIGS.length - 1) {
          currentTrendZoomIdx++;
          renderDailyTrends();
        } else if (e.deltaY > 0 && currentTrendZoomIdx > 0) {
          currentTrendZoomIdx--;
          renderDailyTrends();
        }
      } else if (currentTrendZoomIdx > 0 && e.deltaY !== 0 && trendsScrollArea.scrollWidth > trendsScrollArea.clientWidth) {
        trendsScrollArea.scrollLeft += e.deltaY;
      }
    }, { passive: false });
  }
}
