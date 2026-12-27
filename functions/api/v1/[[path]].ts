type PagesContext = {
  request: Request;
  env: { API_ORIGIN: string };
};

export async function onRequest({ request, env }: PagesContext): Promise<Response> {
  let origin: URL;
  try {
    origin = new URL(env.API_ORIGIN);
  } catch {
    return Response.json(
      { error: { code: 'API_PROXY_NOT_CONFIGURED', message: 'API proxy is not configured.' } },
      { status: 503 },
    );
  }

  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  ) {
    return Response.json(
      {
        error: { code: 'API_PROXY_NOT_CONFIGURED', message: 'API proxy configuration is invalid.' },
      },
      { status: 503 },
    );
  }

  const incoming = new URL(request.url);
  const target = new URL(origin);
  target.pathname = incoming.pathname;
  target.search = incoming.search;
  const method = request.method.toUpperCase();
  const headers = new Headers(request.headers);
  headers.delete('host');

  const upstream = new AbortController();
  const timeout = setTimeout(() => upstream.abort(), 60_000);
  const signal = AbortSignal.any([request.signal, upstream.signal]);
  const init: RequestInit & { duplex?: 'half' } = { method, headers, redirect: 'manual', signal };
  if (method !== 'GET' && method !== 'HEAD' && request.body) {
    init.body = request.body;
    init.duplex = 'half';
  }

  try {
    return await fetch(target, init);
  } catch (error) {
    if (request.signal.aborted) throw error;
    const timedOut = upstream.signal.aborted;
    return Response.json(
      {
        error: {
          code: timedOut ? 'API_TIMEOUT' : 'API_UNAVAILABLE',
          message: timedOut
            ? 'The server took too long to respond.'
            : 'The server is temporarily unavailable. Please try again.',
        },
      },
      { status: timedOut ? 504 : 502, headers: { 'Cache-Control': 'no-store' } },
    );
  } finally {
    // Only limit the wait for response headers. Keep open media and event streams usable.
    clearTimeout(timeout);
  }
}
