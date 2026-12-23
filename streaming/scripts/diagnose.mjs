import { spawnSync } from 'node:child_process';

for (const [name, binary, arg] of [
  ['Node.js', process.execPath, '--version'],
  ['MediaMTX', process.env.MEDIAMTX_EXE || 'mediamtx', '--version'],
  ['FFmpeg', process.env.FFMPEG_EXE || 'ffmpeg', '-version'],
  ['FFprobe', process.env.FFPROBE_EXE || 'ffprobe', '-version'],
]) {
  const result = spawnSync(binary, [arg], { encoding: 'utf8', timeout: 4000, windowsHide: true });
  console.log(name + ': ' + (result.status === 0 ? 'Available' : 'Missing or unavailable'));
}
function report(code, message) {
  console.log(code + ': ' + message);
  process.exitCode = code === 'STREAM_READY' ? 0 : 1;
}
const host = process.env.LIVE_CAM_GATEWAY_ORIGIN;
const password = process.env.LIVE_CAM_GATEWAY_PASSWORD;
const test = process.env.LIVE_CAM_TEST_STREAM === 'true';
const cameraId = process.env.LIVE_CAM_CAMERA_ID;
if (process.env.LIVE_CAM_MANAGED_ENABLED === 'true' && !test) {
  const control = process.env.LIVE_CAM_CONTROL_ORIGIN;
  const secret = process.env.LIVE_CAM_CONTROL_PASSWORD;
  if (
    !control ||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(control) ||
    !secret ||
    secret.length < 24
  ) {
    report(
      'CAMERA_NOT_CONFIGURED',
      'Set the loopback Control API origin and private controller password.',
    );
  } else {
    try {
      const response = await fetch(control + '/v3/config/paths/list?itemsPerPage=1', {
        headers: {
          Authorization: 'Basic ' + Buffer.from('vrk-controller:' + secret).toString('base64'),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      });
      await response.body?.cancel();
      if (response.ok) {
        console.log('GATEWAY_READY: Test each saved source from the Admin Portal.');
      } else {
        report('AUTHENTICATION_FAILED', 'The Control API rejected the request.');
      }
    } catch {
      report('GATEWAY_OFFLINE', 'The private Control API connection failed or timed out.');
    }
  }
} else if (!test && !process.env.LIVE_CAM_AUTHORIZED_SOURCE) {
  report(
    'STREAM_URL_REQUIRED',
    'Obtain an authorized stream address from the vendor or installer.',
  );
} else if (
  !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(host ?? '') ||
  !password ||
  password.length < 24
) {
  report('CAMERA_NOT_CONFIGURED', 'Set a loopback gateway origin and private reader password.');
} else if (!test && !/^VRK-CAM-\d{6,}$/.test(cameraId ?? '')) {
  report('CAMERA_NOT_CONFIGURED', 'Set LIVE_CAM_CAMERA_ID to the registered Camera ID.');
} else if (test && process.env.NODE_ENV === 'production') {
  report('CAMERA_NOT_CONFIGURED', 'Test streams are disabled in production.');
} else {
  const base = host + '/' + (test ? 'vrk-test' : 'vrk-trial-' + cameraId.toLowerCase()) + '/';
  const headers = {
    Authorization: 'Basic ' + Buffer.from('vrk-reader:' + password).toString('base64'),
  };
  async function playlist(name) {
    const resource = new URL(name, base);
    const options = { headers, redirect: 'manual', signal: AbortSignal.timeout(9000) };
    let response = await fetch(resource, options);
    if (name === 'index.m3u8' && response.status >= 300 && response.status < 400) {
      const location = response.headers.get('Location');
      await response.body?.cancel();
      const target = location && new URL(location, resource);
      if (
        !target ||
        target.origin !== resource.origin ||
        target.pathname !== resource.pathname ||
        target.username ||
        target.password ||
        target.hash ||
        target.search !== '?cookieCheck=1'
      )
        throw new Error('STREAM_UNAVAILABLE');
      response = await fetch(target, options);
    }
    if (response.status === 401 || response.status === 403)
      throw new Error('AUTHENTICATION_FAILED');
    if (!response.ok) throw new Error('STREAM_UNAVAILABLE');
    const body = await response.text();
    if (!body.startsWith('#EXTM3U')) throw new Error('STREAM_UNAVAILABLE');
    return body;
  }
  try {
    const master = await playlist('index.m3u8');
    const variant = master
      .split(/\r?\n/)
      .find((line) => /^[a-zA-Z0-9_-]+\.m3u8(?:\?session=[a-f0-9-]{36})?$/.test(line));
    if (variant && !/CODECS="[^"]*avc[13]\./i.test(master)) throw new Error('UNSUPPORTED_CODEC');
    if (!/^#EXTINF:/m.test(variant ? await playlist(variant) : master))
      throw new Error('STREAM_UNAVAILABLE');
    report(
      'STREAM_READY',
      test ? 'Generated H.264 HLS test stream available.' : 'Gateway produced a live HLS playlist.',
    );
  } catch (error) {
    const messages = {
      AUTHENTICATION_FAILED: 'The gateway rejected its application reader credentials.',
      UNSUPPORTED_CODEC: 'A compatible H.264 track was not advertised.',
      STREAM_UNAVAILABLE:
        'No playable live playlist. Verify that the configured source is reachable and already publishing.',
      GATEWAY_OFFLINE: 'The loopback gateway connection failed or timed out.',
    };
    const code = Object.hasOwn(messages, error.message) ? error.message : 'GATEWAY_OFFLINE';
    report(code, messages[code]);
  }
}
