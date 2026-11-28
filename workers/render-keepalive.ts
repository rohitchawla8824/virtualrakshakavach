interface Env {
  RENDER_HEALTH_URL?: string;
}

interface ScheduledController {
  cron: string;
  scheduledTime: number;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

const defaultHealthUrl = 'https://virtualrakshakavach.onrender.com/api/v1/health';

export default {
  scheduled(_controller: ScheduledController, env: Env, context: ExecutionContext) {
    context.waitUntil(
      (async () => {
        const healthUrl = env.RENDER_HEALTH_URL ?? defaultHealthUrl;
        const response = await fetch(healthUrl, {
          headers: { 'user-agent': 'Virtual-Raksha-Kavach-Cloudflare-Keepalive/1.0' },
          signal: AbortSignal.timeout(20_000),
        });

        if (!response.ok) {
          throw new Error(`Render API health check returned HTTP ${response.status}`);
        }

        console.log(`Render API health check succeeded: HTTP ${response.status}`);
      })(),
    );
  },
};
