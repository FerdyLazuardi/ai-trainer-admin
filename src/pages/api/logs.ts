import type { APIRoute } from 'astro';
import { BACKEND_API_URL, ADMIN_API_KEY } from 'astro:env/server';

const VIEW_PATH_MAP: Record<string, string> = {
  '': '/admin/logs',
  sessions: '/admin/logs/sessions',
  'session-turns': '/admin/logs/session-turns',
  classification: '/admin/logs/classification',
  export: '/admin/logs/export',
  'kpi-impact': '/admin/logs/kpi-impact',
  'kpi-impact-export': '/admin/logs/kpi-impact/export',
};

const ALLOWED_PARAMS = [
  'limit',
  'page',
  'cursor',
  'date_from',
  'date_to',
  'month',
  'role',
  'topic',
  'status',
  'intent',
  'search',
  'account_type',
  'session_id',
  'pulau',
  'regional',
  'area',
  'point',
  'position',
  'scope',
  'usd_to_idr',
  'refresh',
];

export const GET: APIRoute = async ({ request }) => {
  const backendUrl = BACKEND_API_URL || 'https://ai-trainer.lifeatamartha.com/api/v1';
  const adminKey = ADMIN_API_KEY || '';

  const url = new URL(request.url);
  const view = url.searchParams.get('view') || '';
  const path = VIEW_PATH_MAP[view];

  if (!path) {
    return new Response(JSON.stringify({ error: `Unsupported view: ${view}` }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const params = new URLSearchParams();
  for (const key of ALLOWED_PARAMS) {
    const val = url.searchParams.get(key);
    if (val !== null && val !== '') {
      if (key === 'refresh') {
        if (val === '1' || val === 'true') params.set('refresh', 'true');
      } else {
        params.set(key, val);
      }
    }
  }
  if (!view && !params.has('limit')) {
    params.set('limit', '50');
  }

  const qs = params.toString();
  const targetUrl = qs ? `${backendUrl}${path}?${qs}` : `${backendUrl}${path}`;

  try {
    const res = await fetch(targetUrl, {
      headers: {
        'X-API-Key': adminKey,
      },
    });

    if (!res.ok) {
      const errText = await res.text();
      return new Response(errText, {
        status: res.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (view === 'export' || view === 'kpi-impact-export') {
      const disposition =
        res.headers.get('content-disposition') ||
        'attachment; filename="ava_export.csv"';
      return new Response(res.body, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': disposition,
          'Cache-Control': 'no-store',
        },
      });
    }

    const refreshVal = url.searchParams.get('refresh') || '';
    const isRefresh = refreshVal === '1' || refreshVal === 'true';
    const maxAge = view === 'kpi-impact' || view === 'classification' ? 60 : 30;
    return new Response(res.body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': isRefresh ? 'no-store' : `private, max-age=${maxAge}`,
      },
    });
  } catch (err: any) {
    return new Response(
      JSON.stringify({ error: err.message || 'Failed to fetch logs from backend' }),
      {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
};
