import type { APIRoute } from 'astro';
import { BACKEND_API_URL, ADMIN_API_KEY, SPREADSHEET_SYNC_URL, SPREADSHEET_SYNC_TOKEN } from 'astro:env/server';

const ALLOWED_SCOPES = new Set(['summary', 'users', 'branches', 'history']);

export const GET: APIRoute = async ({ request }) => {
  const backendUrl = BACKEND_API_URL || 'https://ai-trainer.lifeatamartha.com/api/v1';
  const adminKey = ADMIN_API_KEY || '';
  const gasUrl = SPREADSHEET_SYNC_URL || 'https://script.google.com/macros/s/AKfycbwXqV2YPmdcU6PmHVqdEA3edLBd-ZSoYfvTE6cCEfgDszVIRD-rUH3mrNBWooN8MvhXOg/exec';
  const token = (SPREADSHEET_SYNC_TOKEN || '').trim();

  const url = new URL(request.url);
  const scope = url.searchParams.get('scope') || 'users';
  if (!ALLOWED_SCOPES.has(scope)) {
    return new Response(JSON.stringify({ error: 'Invalid scope parameter' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const page = url.searchParams.get('page') || '1';
  const limit = url.searchParams.get('limit') || '50';
  const search = url.searchParams.get('search') || '';
  const role = url.searchParams.get('role') || '';

  // 1. Primary Path: Query PostgreSQL on Proxmox Backend (Live, No Stale Cache)
  try {
    let pgEndpoint =
      scope === 'summary'
        ? `${backendUrl}/admin/spreadsheet/summary`
        : `${backendUrl}/admin/spreadsheet/${scope}?page=${encodeURIComponent(page)}&limit=${encodeURIComponent(limit)}`;
    if (scope !== 'summary') {
      if (search) {
        pgEndpoint += `&search=${encodeURIComponent(search)}`;
      }
      if (role && role !== 'ALL') {
        pgEndpoint += `&role=${encodeURIComponent(role)}`;
      }
    }

    let pgRes = await fetch(pgEndpoint, {
      headers: {
        'X-API-Key': adminKey,
      },
    });

    if (!pgRes.ok && scope === 'summary' && pgRes.status === 404) {
      pgRes = await fetch(`${backendUrl}/admin/spreadsheet/users?page=1&limit=1`, {
        headers: {
          'X-API-Key': adminKey,
        },
      });
    }

    if (pgRes.ok) {
      return new Response(pgRes.body, {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'X-DataSource': 'PostgreSQL-Proxmox',
          'Cache-Control': 'private, max-age=20',
        },
      });
    }
  } catch (pgErr) {
    console.warn('PostgreSQL fetch fallback to GAS:', pgErr);
  }

  // 2. Fallback Path: Google Apps Script API (if backend route not yet deployed)
  if (!token) {
    return new Response(JSON.stringify({ error: 'KPI backend unavailable and fallback token not configured' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  try {
    let targetUrl = `${gasUrl}?token=${encodeURIComponent(token)}&scope=${encodeURIComponent(scope)}&page=${encodeURIComponent(page)}&limit=${encodeURIComponent(limit)}`;
    if (search) {
      targetUrl += `&search=${encodeURIComponent(search)}`;
    }
    if (role && role !== 'ALL') {
      targetUrl += `&role=${encodeURIComponent(role)}`;
    }

    const res = await fetch(targetUrl, {
      headers: { 'Accept': 'application/json' },
    });

    if (!res.ok) {
      throw new Error(`GAS returned status ${res.status}`);
    }

    const data = await res.json();
    data.source = 'google_apps_script';

    // Compute dynamic role counts if not already present
    if (!data.role_counts && Array.isArray(data.users)) {
      const counts: Record<string, number> = {};
      for (const u of data.users) {
        const r = (u.role || u.position || 'UNKNOWN').toUpperCase();
        counts[r] = (counts[r] || 0) + 1;
      }
      data.role_counts = counts;
    }

    return new Response(JSON.stringify(data), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'X-DataSource': 'GoogleAppsScript-Fallback',
      },
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message || 'Failed to fetch KPI data' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};

export const DELETE: APIRoute = async () => {
  const backendUrl = BACKEND_API_URL || 'https://ai-trainer.lifeatamartha.com/api/v1';
  const adminKey = ADMIN_API_KEY || '';

  try {
    const res = await fetch(`${backendUrl}/admin/spreadsheet/clean`, {
      method: 'DELETE',
      headers: {
        'X-API-Key': adminKey,
      },
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      let msg = err.detail || `Backend error (HTTP ${res.status})`;
      if (res.status === 404) {
        msg = 'Endpoint belum aktif di server Proxmox. Jalankan git pull & docker restart cag-lms-backend di Proxmox.';
      }
      return new Response(JSON.stringify({ error: msg }), {
        status: res.status,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const data = await res.json();
    return new Response(JSON.stringify(data), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message || 'Failed to connect to backend' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};

export const POST: APIRoute = async (ctx) => {
  return DELETE(ctx);
};

