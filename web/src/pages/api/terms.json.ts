import type { APIRoute } from 'astro'
import terms from '../../data/terms-slim.json'

export const GET: APIRoute = () => {
  const rows = Array.isArray(terms) ? terms : []
  return new Response(
    JSON.stringify({
      schema: 'oiml-g18-terms-api/1',
      count: rows.length,
      terms: rows,
    }, null, 2),
    {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=3600',
      },
    },
  )
}
