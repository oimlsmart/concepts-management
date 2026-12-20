import type { APIRoute } from 'astro'
import dashboard from '../../data/dashboard.json'

export const GET: APIRoute = () =>
  new Response(
    JSON.stringify({
      schema: 'oiml-g18-dashboard-api/1',
      dashboard,
    }, null, 2),
    {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
      },
    },
  )
