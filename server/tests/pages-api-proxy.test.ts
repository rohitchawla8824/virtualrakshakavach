import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequest } from '../../functions/api/v1/[[path]].js';

const env = { API_ORIGIN: 'https://api.example.test' };
const portal = 'https://portal.example.test';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Pages API proxy', () => {
  it('forwards the request body and headers to the configured origin', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: URL, init: RequestInit) => {
        expect(input.href).toBe('https://api.example.test/api/v1/notifications/management?tab=inbox');
        const upstream = new Request(input, init);
        expect(upstream.method).toBe('POST');
        expect(upstream.headers.get('x-csrf-token')).toBe('test-csrf-token');
        expect(await upstream.json()).toEqual({ title: 'Test' });
        return new Response(null, { status: 204 });
      }),
    );
    const request = new Request(portal + '/api/v1/notifications/management?tab=inbox', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-csrf-token': 'test-csrf-token' },
      body: JSON.stringify({ title: 'Test' }),
    });

    expect((await onRequest({ request, env })).status).toBe(204);
  });

  it('returns a non-cacheable 504 when the upstream has not sent response headers', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: URL, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
          }),
      ),
    );

    const pending = onRequest({ request: new Request(portal + '/api/v1/health'), env });
    await vi.advanceTimersByTimeAsync(60_000);
    const response = await pending;
    expect(response.status).toBe(504);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toMatchObject({ error: { code: 'API_TIMEOUT' } });
  });

  it('keeps an open event stream active after the header deadline', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | null | undefined;
    const streaming = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: test\n\n'));
        },
      }),
      { headers: { 'Content-Type': 'text/event-stream' } },
    );
    vi.stubGlobal(
      'fetch',
      vi.fn((_input: URL, init: RequestInit) => {
        signal = init.signal;
        return Promise.resolve(streaming);
      }),
    );

    const response = await onRequest({
      request: new Request(portal + '/api/v1/enquiries/events'),
      env,
    });
    await vi.advanceTimersByTimeAsync(60_001);
    expect(signal?.aborted).toBe(false);
    expect(response).toBe(streaming);
    await response.body?.cancel();
  });
});

