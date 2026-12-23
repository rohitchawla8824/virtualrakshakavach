import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { AuthError } from '../auth/auth.errors.js';
import type { CameraDocument } from './camera.model.js';

export const managedStreamsEnabled = () => process.env.LIVE_CAM_MANAGED_ENABLED === 'true';
const unavailable = () =>
  new AuthError(
    409,
    'CAMERA_SOURCE_UNAVAILABLE',
    'The private camera gateway or source settings are unavailable.',
  );
const invalidSource = () =>
  new AuthError(
    400,
    'CAMERA_SOURCE_INVALID',
    'Enter a full RTSP, RTSPS or HTTP(S) HLS stream URL from an approved camera endpoint.',
  );
const sourceProtocols = new Set(['rtsp:', 'rtsps:', 'http:', 'https:']);

function checkStreamSource(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalidSource();
  }
  const host = url.hostname.toLowerCase();
  const hls = url.protocol === 'https:' || url.protocol === 'http:';
  const origin = url.protocol + '//' + host + (url.port ? ':' + url.port : '');
  const approved = (process.env.LIVE_CAM_SOURCE_ORIGINS ?? '')
    .split(',')
    .map((entry) => entry.trim());
  if (
    !sourceProtocols.has(url.protocol) ||
    !host ||
    url.hash ||
    /[\s\\]/.test(value) ||
    (hls && !url.pathname.toLowerCase().endsWith('.m3u8')) ||
    /^(?:localhost|.*\.localhost|0\.|127\.|169\.254\.|\[)/.test(host) ||
    !approved.includes(origin)
  )
    throw invalidSource();
  return { url: url.href, method: hls ? ('HLS' as const) : ('RTSP' as const) };
}

function sourceKey() {
  const encoded = process.env.LIVE_CAM_SOURCE_KEY;
  if (!encoded || !/^[a-f0-9]{64}$/i.test(encoded)) throw unavailable();
  return Buffer.from(encoded, 'hex');
}

export function saveStreamSource(value: string, cameraId: string) {
  const source = checkStreamSource(value);
  const revision = randomUUID();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sourceKey(), iv);
  cipher.setAAD(Buffer.from(cameraId + ':' + revision));
  const encrypted = Buffer.concat([cipher.update(source.url, 'utf8'), cipher.final()]);
  return {
    method: source.method,
    streamRevision: revision,
    streamSource: [iv, cipher.getAuthTag(), encrypted]
      .map((part) => part.toString('base64'))
      .join('.'),
  };
}

export function managedPath(revision: string) {
  if (!/^[a-f0-9-]{36}$/.test(revision)) throw unavailable();
  return 'vrk-managed-' + revision;
}

function readStreamSource(camera: CameraDocument) {
  try {
    const [iv, tag, encrypted] = (camera.streamSource ?? '').split('.');
    const decipher = createDecipheriv('aes-256-gcm', sourceKey(), Buffer.from(iv, 'base64'));
    decipher.setAAD(Buffer.from(camera.id + ':' + camera.streamRevision));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(encrypted, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw unavailable();
  }
}

async function gatewayControl(action: 'get' | 'add' | 'delete', path: string, source?: string) {
  const origin = process.env.LIVE_CAM_CONTROL_ORIGIN;
  const secret = process.env.LIVE_CAM_CONTROL_PASSWORD;
  if (
    !origin ||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) ||
    !secret ||
    secret.length < 24
  )
    throw unavailable();
  try {
    const result = await fetch(origin + '/v3/config/paths/' + action + '/' + path, {
      method: action === 'add' ? 'POST' : action === 'delete' ? 'DELETE' : 'GET',
      headers: {
        Authorization: 'Basic ' + Buffer.from('vrk-controller:' + secret).toString('base64'),
        'Content-Type': 'application/json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
      ...(source
        ? {
            body: JSON.stringify({
              source,
              sourceOnDemand: true,
              rtspTransport: 'tcp',
              record: false,
            }),
          }
        : {}),
    });
    await result.body?.cancel();
    return result.status;
  } catch {
    throw unavailable();
  }
}

export async function provisionSource(camera: CameraDocument) {
  if (!camera.streamRevision || !camera.streamSource) throw unavailable();
  const path = managedPath(camera.streamRevision);
  const { url } = checkStreamSource(readStreamSource(camera));
  const source = url.replace(/^http(s?):/, 'hls$1:');
  const present = await gatewayControl('get', path);
  if (present === 200) return path;
  if (present !== 404) throw unavailable();
  const created = await gatewayControl('add', path, source);
  if (created === 200) return path;
  // A parallel viewer can install the same immutable revision first.
  if (created === 400 && (await gatewayControl('get', path)) === 200) return path;
  throw unavailable();
}

export async function discardGatewaySource(revision?: string | null) {
  if (revision) await gatewayControl('delete', managedPath(revision)).catch(() => undefined);
}
