import type { APIRoute } from 'astro';
import { BACKEND_API_URL, ADMIN_API_KEY } from 'astro:env/server';

export const GET: APIRoute = async ({ params }) => {
  const { id } = params;
  if (!id || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    return new Response(JSON.stringify({ error: 'Invalid job ID' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const backendUrl = BACKEND_API_URL || 'https://ai-trainer.lifeatamartha.com/api/v1';
  const adminKey = ADMIN_API_KEY || '';

  try {
    const res = await fetch(`${backendUrl}/ingest/courses/status/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: {
        'X-API-Key': adminKey,
      },
    });

    const data = await res.json();
    return new Response(JSON.stringify(data), {
      status: res.status,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message || 'Failed to fetch course sync status' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    });
  }
};
