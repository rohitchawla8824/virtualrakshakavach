import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const test = process.env.LIVE_CAM_TEST_STREAM === 'true';
const managed = process.env.LIVE_CAM_MANAGED_ENABLED === 'true';
const control = process.env.LIVE_CAM_CONTROL_PASSWORD;
const source = process.env.LIVE_CAM_AUTHORIZED_SOURCE;
const cameraId = process.env.LIVE_CAM_CAMERA_ID;
const reader = process.env.LIVE_CAM_GATEWAY_PASSWORD;
const publisher = process.env.LIVE_CAM_PUBLISH_PASSWORD;
const media = process.env.MEDIAMTX_EXE || 'mediamtx';
const ffmpeg = process.env.FFMPEG_EXE || 'ffmpeg';
const check = (binary, arg) =>
  spawnSync(binary, [arg], { stdio: 'ignore', windowsHide: true }).status === 0;
function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}
function hasSupportedSource(value) {
  try {
    const parsed = new URL(value);
    return (
      ['rtsp:', 'rtsps:', 'http:', 'https:'].includes(parsed.protocol) &&
      !!parsed.hostname &&
      (!['http:', 'https:'].includes(parsed.protocol) || parsed.pathname.endsWith('.m3u8'))
    );
  } catch {
    return false;
  }
}

requireCondition(
  !test || process.env.NODE_ENV !== 'production',
  'Test streams are disabled in production.',
);
requireCondition(
  reader?.length >= 24,
  'Set LIVE_CAM_GATEWAY_PASSWORD to a private value of at least 24 characters.',
);
requireCondition(
  !test || publisher?.length >= 24,
  'Set LIVE_CAM_PUBLISH_PASSWORD for the local test publisher.',
);
requireCondition(
  test || managed || hasSupportedSource(source),
  'STREAM_URL_REQUIRED: supply an authorized RTSP or HLS source URL.',
);
requireCondition(
  test || managed || /^VRK-CAM-\d{6,}$/.test(cameraId ?? ''),
  'CAMERA_NOT_CONFIGURED: set LIVE_CAM_CAMERA_ID to the registered Camera ID.',
);
requireCondition(
  !managed || (control?.length >= 24 && control !== reader),
  'Set a distinct LIVE_CAM_CONTROL_PASSWORD of at least 24 characters.',
);
requireCondition(check(media, '--version'), 'MediaMTX binary unavailable. Set MEDIAMTX_EXE.');
requireCondition(
  !test || check(ffmpeg, '-version'),
  'FFmpeg is needed to generate the test pattern.',
);

const local = JSON.parse(readFileSync(new URL('../config/local.json', import.meta.url), 'utf8'));
if (process.argv.includes('--validate')) {
  console.log(
    'Configuration inputs valid. Start the gateway to validate MediaMTX version and live readiness.',
  );
  process.exit(0);
}
const path = test ? 'vrk-test' : managed ? undefined : 'vrk-trial-' + cameraId.toLowerCase();
const directory = mkdtempSync(join(tmpdir(), 'vrk-camera-'));
const config = join(directory, 'mediamtx.yml');
local.rtsp = test;
local.api = managed;
if (managed) local.apiAddress = '127.0.0.1:9997';
local.authMethod = 'internal';
local.authInternalUsers = [
  {
    user: 'vrk-reader',
    pass: reader,
    ips: ['127.0.0.1'],
    permissions: [
      ...(path ? [{ action: 'read', path }] : []),
      ...(managed ? [{ action: 'read', path: '~^vrk-managed-[a-f0-9-]{36}$' }] : []),
    ],
  },
  ...(managed
    ? [
        {
          user: 'vrk-controller',
          pass: control,
          ips: ['127.0.0.1'],
          permissions: [{ action: 'api' }],
        },
      ]
    : []),
  ...(test
    ? [
        {
          user: 'vrk-test-publisher',
          pass: publisher,
          ips: ['127.0.0.1'],
          permissions: [{ action: 'publish', path }],
        },
      ]
    : []),
];
const normalizedSource = source?.startsWith('http:')
  ? 'hls:' + source.slice(5)
  : source?.startsWith('https:')
    ? 'hlss:' + source.slice(6)
    : source;
local.paths = path
  ? {
      [path]: test ? { source: 'publisher' } : { source: normalizedSource, sourceOnDemand: true },
    }
  : {};
writeFileSync(config, JSON.stringify(local), { mode: 0o600 });

const child = spawn(media, [config], { stdio: 'ignore', windowsHide: true });
let generator;
let killed = false;
function clean() {
  if (killed) return;
  killed = true;
  generator?.kill();
  child.kill();
  rmSync(directory, { recursive: true, force: true });
}
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    clean();
    process.exit(0);
  });
process.on('exit', clean);
child.on('error', () => {
  console.error('GATEWAY_OFFLINE: MediaMTX could not start.');
  process.exitCode = 1;
  clean();
});
child.on('exit', (code) => {
  if (!killed) {
    console.error(
      'GATEWAY_OFFLINE: MediaMTX exited (' +
        String(code) +
        '). Check the supported version and local ports.',
    );
    process.exitCode = 1;
  }
  clean();
});
await delay(650);
if (!killed && test) {
  generator = spawn(
    ffmpeg,
    [
      '-nostdin',
      '-re',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=15',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'ultrafast',
      '-tune',
      'zerolatency',
      '-g',
      '15',
      '-an',
      '-f',
      'rtsp',
      '-rtsp_transport',
      'tcp',
      'rtsp://vrk-test-publisher:' + encodeURIComponent(publisher) + '@127.0.0.1:8554/' + path,
    ],
    { stdio: 'ignore', windowsHide: true },
  );
  generator.on('error', () => {
    console.error('Test generator could not start.');
    process.exitCode = 1;
    clean();
  });
  generator.on('exit', () => {
    if (!killed) {
      console.error('Test generator exited. Check FFmpeg H.264 support.');
      process.exitCode = 1;
      clean();
    }
  });
}
if (!killed)
  console.log(
    test
      ? 'TEST STREAM — NOT LIVE CCTV (loopback only)'
      : 'Private trial gateway started (loopback only).',
  );

export { clean as stopGateway };
