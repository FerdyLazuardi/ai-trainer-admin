import type { APIRoute } from 'astro';
import { BACKEND_API_URL, ADMIN_API_KEY } from 'astro:env/server';

export const GET: APIRoute = async ({ request }) => {
  const backendUrl = BACKEND_API_URL || 'https://ai-trainer.lifeatamartha.com/api/v1';
  const adminKey = ADMIN_API_KEY || '';
  const url = new URL(request.url);
  const isRefresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';

  try {
    const res = await fetch(`${backendUrl}/admin/kb`, {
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

    return new Response(res.body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': isRefresh ? 'no-store' : 'private, max-age=60',
      },
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message || 'Failed to fetch active KB from backend' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
