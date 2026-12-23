import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose, { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';
import { app } from '../src/app.js';
import { createCsrfToken, signAccessToken } from '../src/modules/auth/auth.crypto.js';
import {
  Camera,
  CameraAudit,
  CameraSettings,
  ensureCameraIndexes,
} from '../src/modules/cameras/camera.model.js';
import {
  AuthSessionModel,
  CustomerModel,
  EmployeeModel,
  UserModel,
} from '../src/modules/identity/identity.model.js';

const base = '/api/v1/cameras';
it('requires an authenticated session to inspect trial settings and fetch media', async () => {
  await request(app)
    .get(base + '/trial')
    .expect(401);
  await request(app)
    .get(base + '/trial/media/aaaaaaaaaaaaaaaaaaaaaaaa/index.m3u8')
    .expect(401);
});

describe.runIf(process.env.VRK_INTEGRATION === '1')('single camera trial', () => {
  let mongo: MongoMemoryReplSet;
  let gateway: Server;
  const first = new Types.ObjectId(),
    second = new Types.ObjectId();
  let cameraId: string;
  let gatewayMode = 'healthy';
  const gatewaySession = '00000000-0000-4000-8000-000000000000';
  const readerKey = 'integration-reader-password-fixture';
  const password = 'fixture-not-a-credential';
  const controlKey = 'integration-control-password-fixture';
  const sources = new Map<string, string>();
  async function account(
    role: 'ADMIN' | 'EMPLOYEE' | 'CUSTOMER',
    profile?: Types.ObjectId,
    existingUser?: Types.ObjectId,
  ) {
    const user = existingUser
      ? await UserModel.findById(existingUser).orFail()
      : await UserModel.create({
          email: String(new Types.ObjectId()) + '@example.test',
          passwordHash: password,
          role,
          status: 'ACTIVE',
          mustChangePassword: false,
        });
    if (profile)
      await CustomerModel.create({ _id: profile, userId: user._id, displayName: 'Test customer' });
    if (role === 'EMPLOYEE')
      await EmployeeModel.create({
        userId: user._id,
        displayName: 'Employee',
        permissions: ['cameras:view', 'cameras:monitor'],
      });
    const expiresAt = new Date(Date.now() + 600000);
    const session = await AuthSessionModel.create({
      userId: user._id,
      familyId: String(new Types.ObjectId()),
      refreshTokenHash: String(new Types.ObjectId()),
      expiresAt,
      familyExpiresAt: expiresAt,
      lastUsedAt: new Date(),
    });
    return {
      userId: user._id,
      sessionId: session.id,
      headers: {
        Cookie: 'vrk_access=' + (await signAccessToken(user.id, session.id)),
        'x-csrf-token': createCsrfToken(session.id),
      },
    };
  }
  let admin: Awaited<ReturnType<typeof account>>,
    a: typeof admin,
    b: typeof admin,
    anotherSession: typeof admin,
    employee: typeof admin;
  beforeAll(async () => {
    mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongo.getUri(), { autoIndex: false });
    await ensureCameraIndexes();
    [admin, a, b, employee] = await Promise.all([
      account('ADMIN'),
      account('CUSTOMER', first),
      account('CUSTOMER', second),
      account('EMPLOYEE'),
    ]);
    anotherSession = await account('CUSTOMER', undefined, a.userId);
    const camera = await Camera.create({
      number: 'VRK-CAM-900001',
      assetTag: 'ISOLATED-TRIAL',
      name: 'Test camera',
      location: 'Test site',
      brand: 'Test',
      modelNumber: 'Test',
      kind: 'Indoor',
      connection: 'Wi-Fi',
      customerId: first,
      customerLive: true,
    });
    cameraId = String(camera._id);
    gateway = createServer(async (req, res) => {
      const control = req.url?.match(
        /^\/v3\/config\/paths\/(get|add|delete)\/(vrk-managed-[a-f0-9-]+)$/,
      );
      if (control) {
        if (
          req.headers.authorization !==
          'Basic ' + Buffer.from('vrk-controller:' + controlKey).toString('base64')
        )
          return res.writeHead(401).end();
        const [, action, path] = control;
        if (action === 'get') return res.writeHead(sources.has(path) ? 200 : 404).end();
        if (action === 'delete') return res.writeHead(sources.delete(path) ? 200 : 404).end();
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        sources.set(path, body.source);
        return res.writeHead(200).end();
      }
      if (
        req.headers.authorization !==
        'Basic ' + Buffer.from('vrk-reader:' + readerKey).toString('base64')
      )
        return res.writeHead(401).end();
      const managed = req.url?.match(/^\/(vrk-managed-[a-f0-9-]+)\/(index.m3u8|segment.ts)$/);
      if (managed && sources.has(managed[1])) {
        if (managed[2] === 'index.m3u8') return res.end('#EXTM3U\n#EXTINF:1,\nsegment.ts\n');
        return res.end('segment from ' + managed[1]);
      }
      if (gatewayMode === 'offline') return res.writeHead(404).end();
      if (req.url === '/vrk-test/index.m3u8')
        return res.writeHead(307, { Location: 'index.m3u8?cookieCheck=1' }).end();
      if (req.url === '/vrk-test/index.m3u8?cookieCheck=1')
        return res.end(
          '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=10000,CODECS="avc1.42c01e"\nmain.m3u8?session=' +
            gatewaySession +
            '\n',
        );
      if (req.url === '/vrk-test/main.m3u8?session=' + gatewaySession)
        return res.end(
          gatewayMode === 'external'
            ? '#EXTM3U\n#EXTINF:1,\nhttps://example.test/segment.ts\n'
            : '#EXTM3U\n#EXTINF:1,\nsegment.ts\n',
        );
      if (req.url === '/vrk-test/segment.ts?session=' + gatewaySession)
        return res.end(Buffer.from('test bytes for access validation'));
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
    vi.stubEnv('LIVE_CAM_TEST_STREAM', 'true');
    vi.stubEnv(
      'LIVE_CAM_GATEWAY_ORIGIN',
      'http://127.0.0.1:' + (gateway.address() as { port: number }).port,
    );
    vi.stubEnv('LIVE_CAM_GATEWAY_PASSWORD', readerKey);
    vi.stubEnv('LIVE_CAM_TRIAL_ENABLED', 'false');
    vi.stubEnv('LIVE_CAM_MANAGED_ENABLED', 'false');
  }, 120000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    gateway?.closeAllConnections();
    await new Promise<void>((resolve) => (gateway ? gateway.close(() => resolve()) : resolve()));
    await mongoose.disconnect();
    await mongo?.stop();
  });
  const get = (url: string) => request(app).get(base + url);
  const post = (url: string) => request(app).post(base + url);

  it('enforces a private, revocable single-customer session for every media request', async () => {
    await get('/trial').set(a.headers).expect(200, { selected: false });
    await request(app)
      .patch(base + '/trial')
      .set(admin.headers)
      .send({ customerId: String(first), cameraId })
      .expect(403);
    vi.stubEnv('LIVE_CAM_TRIAL_ENABLED', 'true');
    await request(app)
      .patch(base + '/trial')
      .set(admin.headers)
      .send({ customerId: String(second), cameraId })
      .expect(409);
    await request(app)
      .patch(base + '/trial')
      .set(admin.headers)
      .send({ customerId: String(first), cameraId })
      .expect(204);
    await post('/' + cameraId + '/test')
      .set(employee.headers)
      .expect(403);
    vi.stubEnv('LIVE_CAM_TEST_STREAM', 'false');
    vi.stubEnv('LIVE_CAM_CAMERA_ID', 'VRK-CAM-900002');
    await post('/' + cameraId + '/test')
      .set(admin.headers)
      .expect(409)
      .expect((res) => expect(res.body.error.code).toBe('CAMERA_NOT_CONFIGURED'));
    vi.stubEnv('LIVE_CAM_TEST_STREAM', 'true');
    vi.stubEnv('LIVE_CAM_GATEWAY_PASSWORD', '');
    await post('/' + cameraId + '/test')
      .set(admin.headers)
      .expect(409)
      .expect((res) => expect(res.body.error.code).toBe('CAMERA_NOT_CONFIGURED'));
    vi.stubEnv('LIVE_CAM_GATEWAY_PASSWORD', readerKey);
    gatewayMode = 'offline';
    await post('/' + cameraId + '/test')
      .set(admin.headers)
      .expect(409)
      .expect((res) => expect(res.body.error.code).toBe('STREAM_UNAVAILABLE'));
    gatewayMode = 'external';
    await post('/' + cameraId + '/test')
      .set(admin.headers)
      .expect(409);
    gatewayMode = 'healthy';
    await post('/' + cameraId + '/test')
      .set(admin.headers)
      .expect(200, { result: 'STREAM_READY', test: true });
    expect((await Camera.findById(cameraId))?.health).toBe('UNKNOWN');
    await post('/trial/enable').set(admin.headers).send({ confirmed: false }).expect(400);
    await post('/trial/enable').set(admin.headers).send({ confirmed: true }).expect(204);
    await get('/trial').set(b.headers).expect(200, { selected: false });
    await post('/' + cameraId + '/stream-session')
      .set(employee.headers)
      .expect(403);
    await post('/' + cameraId + '/stream-session')
      .set(b.headers)
      .expect(403);
    await get('/trial')
      .set(a.headers)
      .expect(200)
      .expect((res) => {
        expect(res.body.selected).toBe(true);
        expect(JSON.stringify(res.body)).not.toMatch(/integration-reader|127\.0\.0\.1/);
      });
    const { body: view } = await post('/' + cameraId + '/stream-session')
      .set(a.headers)
      .expect(200);
    const playlist = view.path.slice('/cameras'.length) as string;
    const segment = playlist.replace('index.m3u8', 'segment.ts');
    await get(playlist)
      .set(a.headers)
      .expect(200)
      .expect('Cache-Control', 'private, no-store')
      .expect((res) => {
        expect(res.text).toContain('main.m3u8\n');
        expect(res.text).not.toContain(gatewaySession);
      });
    await get(playlist.replace('index.m3u8', 'main.m3u8')).set(a.headers).expect(200);
    await get(segment).set(a.headers).expect(200);
    await post('/trial/views/' + view.id + '/renew')
      .set(a.headers)
      .expect(204);
    await get(playlist).set(anotherSession.headers).expect(403);
    await get(segment).set(b.headers).expect(403);
    await request(app)
      .patch(base + '/' + cameraId)
      .set(admin.headers)
      .send({ customerLive: false })
      .expect(200);
    await get(segment).set(a.headers).expect(403);
    await request(app)
      .patch(base + '/' + cameraId)
      .set(admin.headers)
      .send({ customerLive: true })
      .expect(200);
    const { body: next } = await post('/' + cameraId + '/stream-session')
      .set(a.headers)
      .expect(200);
    await AuthSessionModel.findByIdAndUpdate(a.sessionId, { revokedAt: new Date() });
    await get(next.path.slice('/cameras'.length)).set(a.headers).expect(401);
    await post('/trial/disable').set(admin.headers).expect(204);
    await get('/trial').set(anotherSession.headers).expect(200, { selected: false });
    expect((await CameraSettings.findById('global'))?.trialEnabled).toBe(false);
    expect(await CameraAudit.countDocuments({ access: 'GRANTED', endedAt: { $ne: null } })).toBe(2);
  }, 30000);

  it('configures independent customer cameras without disclosing sources or permitting cross-customer playback', async () => {
    vi.stubEnv('LIVE_CAM_MANAGED_ENABLED', 'true');
    vi.stubEnv('LIVE_CAM_TRIAL_ENABLED', 'false');
    vi.stubEnv('LIVE_CAM_TEST_STREAM', 'false');
    vi.stubEnv(
      'LIVE_CAM_CONTROL_ORIGIN',
      'http://127.0.0.1:' + (gateway.address() as { port: number }).port,
    );
    vi.stubEnv('LIVE_CAM_CONTROL_PASSWORD', controlKey);
    vi.stubEnv('LIVE_CAM_SOURCE_KEY', '11'.repeat(32));
    vi.stubEnv('LIVE_CAM_SOURCE_ORIGINS', 'rtsp://192.0.2.10:8554,https://hls.example.test');
    const cameraFor = (n: number, customerId: Types.ObjectId) =>
      Camera.create({
        number: 'VRK-CAM-90000' + n,
        assetTag: 'managed-' + n,
        name: 'Managed camera ' + n,
        location: 'Fixture site',
        brand: 'Test',
        modelNumber: 'Test',
        kind: 'Indoor',
        connection: 'Wi-Fi',
        customerId,
      });
    const [left, other, another] = await Promise.all([
      cameraFor(2, first),
      cameraFor(3, second),
      cameraFor(4, first),
    ]);
    const stem = (camera: typeof left) => '/' + camera.id + '/source';
    const put = (path: string) => request(app).put(base + path);
    const patch = (path: string) => request(app).patch(base + path);
    const rtsp = 'rtsp://fixture-user:fixture-pass@192.0.2.10:8554/channel1';
    const hls = 'https://hls.example.test/customer/index.m3u8?token=fixture-secret';
    const grant = async (
      camera: typeof left,
      customerId: Types.ObjectId,
      enabled: boolean,
      status = 204,
    ) => {
      const { body } = await get(stem(camera)).set(admin.headers).expect(200);
      expect(JSON.stringify(body)).not.toMatch(/fixture-pass|fixture-secret|192.0.2.10/);
      await patch(stem(camera) + '/access')
        .set(admin.headers)
        .send({
          customerId: String(customerId),
          enabled,
          version: body.version,
        })
        .expect(status);
    };
    await get(stem(left)).set(b.headers).expect(403);
    await put(stem(left)).set(employee.headers).send({ url: rtsp }).expect(403);
    await put(stem(left)).set(admin.headers).unset('x-csrf-token').send({ url: rtsp }).expect(403);
    await put(stem(left)).set(admin.headers).send({ url: 'rtsp://127.0.0.1/internal' }).expect(400);
    await put(stem(left))
      .set(admin.headers)
      .send({ url: 'https://unapproved.example/index.m3u8' })
      .expect(400);
    await put(stem(left)).set(admin.headers).send({ url: rtsp }).expect(204);
    await grant(left, first, true, 409);
    await post(stem(left) + '/watch')
      .set(anotherSession.headers)
      .expect(403);
    const stored = await Camera.findById(left.id).select('+streamSource').orFail();
    expect(stored.streamSource).toBeTruthy();
    expect(stored.streamSource).not.toContain('fixture-pass');
    expect(await Camera.findById(left.id).then((row) => row?.streamSource)).toBeUndefined();
    await post(stem(left) + '/test')
      .set(admin.headers)
      .expect(200);
    await post(stem(left) + '/watch')
      .set(admin.headers)
      .expect(200);
    await grant(left, second, true, 409);
    await grant(left, first, true);
    await put(stem(other)).set(admin.headers).send({ url: hls }).expect(204);
    await post(stem(other) + '/test')
      .set(admin.headers)
      .expect(200);
    await grant(other, second, true);
    await put(stem(another))
      .set(admin.headers)
      .send({ url: rtsp.replace('channel1', 'channel2') })
      .expect(204);
    await post(stem(another) + '/test')
      .set(admin.headers)
      .expect(200);
    await grant(another, first, true);
    expect([...sources.values()]).toContain(rtsp);
    expect([...sources.values()]).toContain(hls.replace('https:', 'hlss:'));
    const leftPortal = await get('/trial').set(anotherSession.headers).expect(200);
    const otherPortal = await get('/trial').set(b.headers).expect(200);
    expect(leftPortal.body.cameras.map((row: { id: string }) => row.id)).toEqual([
      left.id,
      another.id,
    ]);
    expect(otherPortal.body.cameras.map((row: { id: string }) => row.id)).toEqual([other.id]);
    expect(JSON.stringify([leftPortal.body, otherPortal.body])).not.toMatch(
      /fixture-pass|fixture-secret/,
    );
    const { body: view } = await post(stem(left) + '/watch')
      .set(anotherSession.headers)
      .expect(200);
    const { body: otherView } = await post(stem(other) + '/watch')
      .set(b.headers)
      .expect(200);
    const media = view.path.slice('/cameras'.length);
    const otherMedia = otherView.path.slice('/cameras'.length);
    await get(media).set(anotherSession.headers).expect(200);
    await get(otherMedia).set(b.headers).expect(200);
    const segment = (url: string) =>
      get(url.replace('index.m3u8', 'segment.ts'))
        .buffer(true)
        .parse((message, callback) => {
          let body = '';
          message.setEncoding('utf8');
          message.on('data', (chunk: string) => {
            body += chunk;
          });
          message.on('end', () => callback(null, body));
        });
    const leftSegment = await segment(media).set(anotherSession.headers).expect(200);
    const otherSegment = await segment(otherMedia).set(b.headers).expect(200);
    expect(leftSegment.body).not.toEqual(otherSegment.body);
    expect(leftSegment.body).toMatch(/^segment from vrk-managed-/);
    await get(media).set(b.headers).expect(403);
    await get(otherMedia).set(anotherSession.headers).expect(403);
    await post(stem(left) + '/watch')
      .set(employee.headers)
      .expect(403);
    await post(stem(left) + '/watch')
      .set(b.headers)
      .expect(403);
    await post('/trial/disable').set(admin.headers).expect(204);
    await get(media).set(anotherSession.headers).expect(200);
    await grant(left, first, false);
    await get(media).set(anotherSession.headers).expect(403);
    await get(otherMedia).set(b.headers).expect(200);
    await patch('/' + other.id)
      .set(admin.headers)
      .send({ enabled: false })
      .expect(200);
    await get(otherMedia).set(b.headers).expect(403);
    await post('/' + another.id + '/assignment')
      .set(admin.headers)
      .send({
        customerId: String(second),
        employeeId: null,
        confirmed: true,
      })
      .expect(200);
    await post(stem(another) + '/watch')
      .set(b.headers)
      .expect(403);
    expect(
      (await Camera.findById(another.id).select('+streamSource'))?.streamSource,
    ).toBeUndefined();
    await request(app)
      .delete(base + stem(left))
      .set(admin.headers)
      .expect(204);
    expect((await Camera.findById(left.id).select('+streamSource'))?.streamSource).toBeUndefined();
  }, 30000);
});
