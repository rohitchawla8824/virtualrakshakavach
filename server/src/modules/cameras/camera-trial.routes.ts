import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AuthError } from '../auth/auth.errors.js';
import { requireCsrf, requireRole } from '../auth/auth.middleware.js';
import type { AuthContext } from '../auth/auth.types.js';
import {
  discardGatewaySource,
  managedPath,
  managedStreamsEnabled,
  provisionSource,
  saveStreamSource,
} from './camera-source.service.js';
import { CustomerModel } from '../identity/identity.model.js';
import { Camera, CameraAudit, CameraSettings, CameraViewing } from './camera.model.js';
import {
  missing,
  recordEvent,
  requestViewing,
  saveCamera,
  visibleCamera,
} from './camera.service.js';

const id = z.string().regex(/^[a-f0-9]{24}$/);
const mediaName = /^[A-Za-z0-9_-]+\.(m3u8|mp4|m4s|ts)$/;
const lifetime = 90_000;
const flag = () => process.env.LIVE_CAM_TRIAL_ENABLED === 'true';
const sandbox = () => process.env.LIVE_CAM_TEST_STREAM === 'true';
const admin = requireRole('ADMIN');
const denial = () =>
  new AuthError(403, 'TRIAL_ACCESS_DENIED', 'Live camera access is unavailable.');
const gatewayError = (code: string, message: string) => new AuthError(409, code, message);

function gateway(cameraNumber: string, sourcePath?: string) {
  const supplied = process.env.LIVE_CAM_GATEWAY_ORIGIN;
  const key = process.env.LIVE_CAM_GATEWAY_PASSWORD;
  if (
    !supplied ||
    !key ||
    key.length < 24 ||
    (!sourcePath && sandbox() && process.env.NODE_ENV === 'production')
  )
    throw gatewayError(
      'CAMERA_NOT_CONFIGURED',
      'The private streaming gateway has not been configured.',
    );
  const origin = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(supplied) ? supplied : undefined;
  if (!origin)
    throw gatewayError('CAMERA_NOT_CONFIGURED', 'Set a loopback-only HTTP streaming gateway.');
  const configuredCamera = process.env.LIVE_CAM_CAMERA_ID;
  if (
    !sourcePath &&
    !sandbox() &&
    (!/^VRK-CAM-\d{6,}$/.test(configuredCamera ?? '') || configuredCamera !== cameraNumber)
  )
    throw gatewayError(
      'CAMERA_NOT_CONFIGURED',
      'The private source is not configured for this Camera ID.',
    );
  const basic = Buffer.from('vrk-reader:' + key).toString('base64');
  return {
    origin,
    basic,
    path: sourcePath ?? (sandbox() ? 'vrk-test' : 'vrk-trial-' + cameraNumber.toLowerCase()),
  };
}

async function fetchMedia(config: ReturnType<typeof gateway>, name: string, session?: string) {
  if (!mediaName.test(name)) throw missing();
  const resource = new URL(config.origin + '/' + config.path + '/' + name);
  if (session) resource.searchParams.set('session', session);
  const options = {
    headers: { Authorization: 'Basic ' + config.basic },
    redirect: 'manual' as const,
    signal: AbortSignal.timeout(9000),
  };
  let response: Response;
  try {
    response = await fetch(resource, options);
    if (name === 'index.m3u8' && !session && response.status >= 300 && response.status < 400) {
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
      ) {
        throw gatewayError(
          'STREAM_UNAVAILABLE',
          'The gateway returned an invalid playlist redirect.',
        );
      }
      response = await fetch(target, options);
    }
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw gatewayError('GATEWAY_OFFLINE', 'The private camera gateway could not be reached.');
  }
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403)
      throw gatewayError('AUTHENTICATION_FAILED', 'The gateway declined application access.');
    throw gatewayError('STREAM_UNAVAILABLE', 'The gateway has no playable camera stream.');
  }
  return response;
}

function checkedReference(reference: string) {
  const parts = reference.split('?');
  const name = parts[0];
  const query = parts[1] ?? '';
  if (
    !mediaName.test(name) ||
    parts.length > 2 ||
    (query && !/^session=[a-f0-9-]{36}$/.test(query))
  )
    throw gatewayError('STREAM_UNAVAILABLE', 'The gateway returned an invalid media reference.');
  return { name, session: query ? query.slice(8) : undefined };
}

function readPlaylist(content: string) {
  if (!content.startsWith('#EXTM3U') || content.includes('#EXT-X-ENDLIST'))
    throw gatewayError('STREAM_UNAVAILABLE', 'A live HLS playlist is unavailable.');
  let session: string | undefined;
  let variant: string | undefined;
  function clean(reference: string) {
    const checked = checkedReference(reference);
    if (session && checked.session && session !== checked.session)
      throw gatewayError('STREAM_UNAVAILABLE', 'Unexpected gateway session change.');
    session ??= checked.session;
    return checked.name;
  }
  const body = content
    .split(/\r?\n/)
    .map((line) => {
      if (!line) return line;
      if (line.startsWith('#'))
        return line.replace(
          /URI="([^"]*)"/g,
          (_match, reference: string) => 'URI="' + clean(reference) + '"',
        );
      const filename = clean(line);
      if (!variant && filename.endsWith('.m3u8')) variant = filename;
      return filename;
    })
    .join('\n');
  return { body, session, variant };
}

async function mediaBytes(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) throw gatewayError('STREAM_UNAVAILABLE', 'The gateway returned no media.');
  const pieces: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(pieces);
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw gatewayError('STREAM_UNAVAILABLE', 'A gateway media object is too large.');
      }
      pieces.push(value);
    }
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw gatewayError('STREAM_UNAVAILABLE', 'The gateway media transfer timed out.');
  } finally {
    reader.releaseLock();
  }
}

async function probePlaylist(config: ReturnType<typeof gateway>) {
  const master = readPlaylist(
    (await mediaBytes(await fetchMedia(config, 'index.m3u8'), 262144)).toString('utf8'),
  );
  if (master.variant && !/CODECS="[^"]*avc[13]\./i.test(master.body))
    throw gatewayError('UNSUPPORTED_CODEC', 'Use an H.264 video source for this browser trial.');
  const list = master.variant
    ? readPlaylist(
        (
          await mediaBytes(await fetchMedia(config, master.variant, master.session), 262144)
        ).toString('utf8'),
      )
    : master;
  if (!/^#EXTINF:/m.test(list.body))
    throw gatewayError('STREAM_UNAVAILABLE', 'The gateway has not produced video segments yet.');
}

const settings = () => CameraSettings.findById('global').lean();
async function permittedCamera(auth: AuthContext, cameraId: string, forLease: boolean) {
  const trial = await settings();
  const camera =
    trial?.trialCameraId?.toString() === cameraId
      ? await Camera.findOne({ _id: cameraId, removedAt: null }).select('+trialVerificationMode')
      : null;
  if (
    !flag() ||
    !trial?.trialRevision ||
    !camera ||
    !camera.enabled ||
    !!camera.streamRevision ||
    !camera.customerId?.equals(trial.trialCustomerId) ||
    camera.configurationStatus === 'DISABLED'
  )
    throw denial();
  if (auth.role === 'EMPLOYEE') throw denial();
  if (
    auth.role === 'CUSTOMER' &&
    (!trial.trialEnabled ||
      !camera.customerLive ||
      auth.customerId !== String(trial.trialCustomerId))
  )
    throw denial();
  if (
    forLease &&
    (camera.configurationStatus !== 'CONFIGURED' ||
      camera.trialVerificationMode !== (sandbox() ? 'TEST' : 'CAMERA'))
  )
    throw denial();
  const customer = await CustomerModel.findOne({
    _id: trial.trialCustomerId,
    status: 'ACTIVE',
    archivedAt: null,
  })
    .select('displayName customerNumber')
    .lean();
  if (!customer) throw denial();
  return { trial, camera, customer };
}

async function managedCamera(
  auth: AuthContext,
  cameraId: string,
  options: { viewing?: boolean; source?: boolean } = {},
) {
  if (!managedStreamsEnabled() || auth.role === 'EMPLOYEE') throw denial();
  const camera = await Camera.findOne({
    _id: cameraId,
    removedAt: null,
    ...(auth.role === 'CUSTOMER' ? { customerId: auth.customerId } : {}),
  }).select(options.source ? '+streamSource' : '');
  if (!camera || (auth.role === 'CUSTOMER' && !auth.customerId)) throw denial();
  if (
    options.viewing &&
    (!camera.streamRevision ||
      !camera.enabled ||
      camera.configurationStatus !== 'CONFIGURED' ||
      (auth.role === 'CUSTOMER' && (!camera.customerLive || !camera.streamingEnabled)))
  )
    throw denial();
  if (
    options.viewing &&
    auth.role === 'CUSTOMER' &&
    !(await CustomerModel.exists({
      _id: auth.customerId,
      status: 'ACTIVE',
      archivedAt: null,
    }))
  )
    throw denial();
  return camera;
}

export const trialRouter = Router();
trialRouter.get('/trial', async (req, res) => {
  const auth = req.auth!;
  if (auth.role === 'EMPLOYEE') throw denial();
  const trial = await settings();
  if (auth.role === 'ADMIN') {
    res.json({
      flag: flag(),
      enabled: flag() && !!trial?.trialEnabled,
      customerId: trial?.trialCustomerId,
      cameraId: trial?.trialCameraId,
      test: sandbox() && process.env.NODE_ENV !== 'production',
    });
    return;
  }
  const trialSelected =
    flag() && trial?.trialEnabled && auth.customerId === String(trial.trialCustomerId);
  const managed =
    managedStreamsEnabled() && auth.customerId
      ? await Camera.find({
          customerId: auth.customerId,
          removedAt: null,
          enabled: true,
          customerLive: true,
          streamingEnabled: true,
          streamRevision: { $type: 'string' },
          configurationStatus: 'CONFIGURED',
        }).sort({ number: 1 })
      : [];
  if (!trialSelected && !managed.length) {
    res.json({ selected: false });
    return;
  }
  const customer = await CustomerModel.findOne({
    _id: auth.customerId,
    status: 'ACTIVE',
    archivedAt: null,
  })
    .select('displayName customerNumber')
    .lean();
  if (!customer) throw denial();
  const camera = trialSelected
    ? await Camera.findOne({
        _id: trial?.trialCameraId,
        customerId: auth.customerId,
        removedAt: null,
        streamRevision: null,
      })
    : null;
  res.json({
    selected: true,
    customerName: customer.displayName,
    customerNumber: customer.customerNumber,
    camera: camera && visibleCamera(camera, auth),
    cameras: managed.map((row) => ({ ...visibleCamera(row, auth), managedStream: true })),
    test: !!camera && sandbox() && process.env.NODE_ENV !== 'production',
  });
});

async function changeTrial(
  selection: { customerId: string; cameraId: string } | undefined,
  auth: AuthContext,
) {
  const next = {
    trialEnabled: false,
    trialRevision: randomUUID(),
    ...(selection
      ? { trialCameraId: selection.cameraId, trialCustomerId: selection.customerId }
      : {}),
  };
  await saveCamera(async (session) => {
    if (selection) {
      const customer = await CustomerModel.exists({
        _id: selection.customerId,
        status: 'ACTIVE',
        archivedAt: null,
      }).session(session);
      const camera = await Camera.exists({
        _id: selection.cameraId,
        customerId: selection.customerId,
        removedAt: null,
        streamRevision: null,
      }).session(session);
      if (!customer || !camera)
        throw gatewayError(
          'CAMERA_NOT_ASSIGNED',
          'Assign this registered camera to the selected customer first.',
        );
    }
    const activeViews = await CameraViewing.find({
      managed: { $ne: true },
      expiresAt: { $gt: new Date() },
    })
      .select('auditId')
      .session(session)
      .lean();
    const auditIds = activeViews.flatMap((view) => (view.auditId ? [view.auditId] : []));
    await CameraAudit.updateMany(
      { _id: { $in: auditIds }, endedAt: null },
      { $set: { endedAt: new Date() } },
      { session },
    );
    await CameraViewing.deleteMany({ managed: { $ne: true } }, { session });
    await CameraSettings.findByIdAndUpdate('global', { $set: next }, { upsert: true, session });
    await recordEvent(auth, selection ? 'TRIAL_SELECTION_SAVED' : 'TRIAL_REVOKED', null, session);
  });
}
trialRouter.patch('/trial', admin, requireCsrf, async (req, res) => {
  if (!flag()) throw denial();
  const selection = z.object({ cameraId: id, customerId: id }).strict().parse(req.body);
  await changeTrial(selection, req.auth!);
  res.status(204).end();
});
trialRouter.post('/trial/disable', admin, requireCsrf, async (req, res) => {
  await changeTrial(undefined, req.auth!);
  res.status(204).end();
});
trialRouter.post('/trial/enable', admin, requireCsrf, async (req, res) => {
  z.object({ confirmed: z.literal(true) })
    .strict()
    .parse(req.body);
  const selected = await settings();
  const { camera, trial } = await permittedCamera(req.auth!, String(selected?.trialCameraId), true);
  if (!camera.customerLive)
    throw gatewayError('ACCESS_DISABLED', 'Enable customer live access on the camera first.');
  await probePlaylist(gateway(camera.number));
  await saveCamera(async (session) => {
    const matchingCamera = await Camera.exists({
      _id: camera._id,
      updatedAt: camera.updatedAt,
      customerLive: true,
    }).session(session);
    const result = await CameraSettings.updateOne(
      { _id: 'global', trialRevision: trial.trialRevision },
      { $set: { trialEnabled: true, trialRevision: randomUUID() } },
      { session },
    );
    if (!matchingCamera || !result.matchedCount) throw denial();
    await recordEvent(req.auth!, 'TRIAL_ENABLED', camera, session);
  });
  res.status(204).end();
});

trialRouter.post('/:id/test', admin, requireCsrf, async (req, res) => {
  const { camera } = await permittedCamera(req.auth!, id.parse(req.params.id), false);
  async function updateCamera(set: Record<string, unknown>) {
    const result = await Camera.updateOne(
      { _id: camera._id, updatedAt: camera.updatedAt },
      { $set: set },
    );
    if (!result.matchedCount) throw denial();
  }
  try {
    await probePlaylist(gateway(camera.number));
  } catch (error) {
    const code = error instanceof AuthError ? error.code : 'STREAM_UNAVAILABLE';
    await updateCamera({
      health: 'UNKNOWN',
      configurationStatus:
        code === 'CAMERA_NOT_CONFIGURED' ? 'NOT_CONFIGURED' : 'CONNECTION_FAILED',
      lastHealthCheck: new Date(),
    });
    await recordEvent(req.auth!, 'TRIAL_CONNECTION_CHECK', camera, undefined, { reason: code });
    throw error;
  }
  const now = new Date();
  await updateCamera({
    method: 'MediaMTX',
    configurationStatus: 'CONFIGURED',
    trialVerificationMode: sandbox() ? 'TEST' : 'CAMERA',
    health: sandbox() ? 'UNKNOWN' : 'ONLINE',
    lastHealthCheck: now,
    ...(!sandbox() ? { lastSuccessfulConnection: now } : {}),
  });
  await recordEvent(req.auth!, 'TRIAL_CONNECTION_CHECK', camera, undefined, {
    reason: sandbox() ? 'TEST_STREAM_READY' : 'STREAM_READY',
  });
  res.json({ result: 'STREAM_READY', test: sandbox() });
});

trialRouter.get('/:id/source', admin, async (req, res) => {
  const camera = await Camera.findOne({ _id: id.parse(req.params.id), removedAt: null });
  if (!camera) throw missing();
  const customer = camera.customerId
    ? await CustomerModel.findOne({ _id: camera.customerId, status: 'ACTIVE', archivedAt: null })
        .select('displayName customerNumber')
        .lean()
    : null;
  res.json({
    available: managedStreamsEnabled(),
    camera: visibleCamera(camera, req.auth!),
    customer: customer ? { name: customer.displayName, number: customer.customerNumber } : null,
    version: camera.updatedAt.toISOString(),
  });
});

trialRouter.put('/:id/source', admin, requireCsrf, async (req, res) => {
  const auth = req.auth!;
  const cameraId = id.parse(req.params.id);
  const { url } = z
    .object({ url: z.string().trim().min(1).max(4096) })
    .strict()
    .parse(req.body);
  if (!managedStreamsEnabled()) throw denial();
  const secret = saveStreamSource(url, cameraId);
  const previous = await saveCamera(async (session) => {
    const camera = await Camera.findOne({ _id: cameraId, removedAt: null }).session(session);
    if (!camera) throw missing();
    const revision = camera.streamRevision;
    camera.set({
      ...secret,
      configurationStatus: 'NOT_CONFIGURED',
      health: 'UNKNOWN',
      streamingEnabled: false,
      customerLive: false,
      lastSuccessfulConnection: undefined,
      lastHealthCheck: undefined,
    });
    await camera.save({ session });
    await recordEvent(auth, 'STREAM_SOURCE_SAVED', camera, session);
    return revision;
  });
  await discardGatewaySource(previous);
  res.status(204).end();
});

trialRouter.delete('/:id/source', admin, requireCsrf, async (req, res) => {
  const auth = req.auth!;
  const cameraId = id.parse(req.params.id);
  const previous = await saveCamera(async (session) => {
    const camera = await Camera.findOne({ _id: cameraId, removedAt: null })
      .select('+streamSource')
      .session(session);
    if (!camera) throw missing();
    const revision = camera.streamRevision;
    if (!revision) return;
    camera.set({
      streamRevision: undefined,
      streamSource: undefined,
      method: undefined,
      configurationStatus: 'NOT_CONFIGURED',
      health: 'UNKNOWN',
      streamingEnabled: false,
      customerLive: false,
      lastSuccessfulConnection: undefined,
      lastHealthCheck: undefined,
    });
    await camera.save({ session });
    await recordEvent(auth, 'STREAM_SOURCE_REMOVED', camera, session);
    return revision;
  });
  await discardGatewaySource(previous);
  res.status(204).end();
});

trialRouter.post('/:id/source/test', admin, requireCsrf, async (req, res) => {
  const auth = req.auth!;
  const camera = await managedCamera(auth, id.parse(req.params.id), { source: true });
  if (!camera.streamRevision || !camera.enabled)
    throw gatewayError('CAMERA_NOT_CONFIGURED', 'Save a stream URL and enable the camera first.');
  let failure: AuthError | undefined;
  try {
    await probePlaylist(gateway(camera.number, await provisionSource(camera)));
  } catch (error) {
    failure =
      error instanceof AuthError
        ? error
        : gatewayError('STREAM_UNAVAILABLE', 'The camera stream could not be opened.');
  }
  const now = new Date();
  await saveCamera(async (session) => {
    const saved = await Camera.updateOne(
      { _id: camera._id, updatedAt: camera.updatedAt, streamRevision: camera.streamRevision },
      {
        $set: failure
          ? {
              configurationStatus: 'CONNECTION_FAILED',
              health: 'UNKNOWN',
              lastHealthCheck: now,
              streamingEnabled: false,
              customerLive: false,
            }
          : {
              configurationStatus: 'CONFIGURED',
              health: 'ONLINE',
              lastHealthCheck: now,
              lastSuccessfulConnection: now,
            },
      },
      { session },
    );
    if (!saved.matchedCount)
      throw gatewayError('CAMERA_CHANGED', 'The camera changed. Refresh and test it again.');
    await recordEvent(auth, 'STREAM_SOURCE_TESTED', camera, session, {
      reason: failure?.code ?? 'STREAM_READY',
    });
  });
  if (failure) throw failure;
  res.json({ result: 'STREAM_READY' });
});

trialRouter.patch('/:id/source/access', admin, requireCsrf, async (req, res) => {
  const auth = req.auth!;
  const cameraId = id.parse(req.params.id);
  const access = z
    .object({ customerId: id, enabled: z.boolean(), version: z.iso.datetime() })
    .strict()
    .parse(req.body);
  if (access.enabled && !managedStreamsEnabled()) throw denial();
  await saveCamera(async (session) => {
    const camera = await Camera.findOne({ _id: cameraId, removedAt: null }).session(session);
    if (
      !camera?.streamRevision ||
      String(camera.customerId) !== access.customerId ||
      (access.enabled && camera.updatedAt.toISOString() !== access.version)
    )
      throw gatewayError(
        'CAMERA_CHANGED',
        'Assign the camera to the intended customer and refresh this screen.',
      );
    if (
      access.enabled &&
      (!camera.enabled ||
        camera.configurationStatus !== 'CONFIGURED' ||
        !(await CustomerModel.exists({
          _id: access.customerId,
          status: 'ACTIVE',
          archivedAt: null,
        }).session(session)))
    )
      throw gatewayError(
        'CAMERA_NOT_READY',
        'Test the camera successfully and assign it to an active customer before granting access.',
      );
    camera.set({ streamingEnabled: access.enabled, customerLive: access.enabled });
    await camera.save({ session });
    await recordEvent(
      auth,
      access.enabled ? 'STREAM_ACCESS_GRANTED' : 'STREAM_ACCESS_REVOKED',
      camera,
      session,
    );
  });
  res.status(204).end();
});

trialRouter.post(['/:id/stream-session', '/:id/source/watch'], requireCsrf, async (req, res) => {
  const auth = req.auth!;
  const cameraId = id.parse(req.params.id);
  const managed = req.path.endsWith('/source/watch');
  if (!managed && !flag()) await requestViewing(auth, cameraId);
  const connection = managed
    ? managedCamera(auth, cameraId, { viewing: true, source: true }).then(async (camera) => ({
        camera,
        revision: camera.streamRevision,
        retentionDays: (await settings())?.retentionDays,
      }))
    : permittedCamera(auth, cameraId, true).then(({ trial, camera }) => ({
        camera,
        revision: trial.trialRevision,
        retentionDays: trial.retentionDays,
      }));
  const { camera, revision, retentionDays } = await connection.catch(async (error) => {
    await recordEvent(auth, 'VIEW_REQUEST', null, undefined, {
      access: 'DENIED',
      reason: 'TRIAL_ACCESS_DENIED',
    });
    throw error;
  });
  await (async () => {
    const path = managed ? await provisionSource(camera) : undefined;
    await probePlaylist(gateway(camera.number, path));
  })().catch(async (error) => {
    await recordEvent(auth, 'VIEW_REQUEST', camera, undefined, {
      access: 'DENIED',
      reason: error instanceof AuthError ? error.code : 'STREAM_UNAVAILABLE',
    });
    throw error;
  });
  const expiresAt = new Date(Date.now() + lifetime);
  const lease = await saveCamera(async (session) => {
    const audit = await new CameraAudit({
      cameraId,
      cameraNumber: camera.number,
      customerId: camera.customerId,
      actorId: auth.userId,
      role: auth.role,
      event: 'VIEW_REQUEST',
      access: 'GRANTED',
      viewExpiresAt: expiresAt,
      expiresAt: new Date(Date.now() + (retentionDays ?? 365) * 86400000),
    }).save({ session });
    return new CameraViewing({
      cameraId,
      userId: auth.userId,
      sessionId: auth.sessionId,
      revision,
      managed,
      cameraVersion: camera.updatedAt,
      auditId: audit._id,
      expiresAt,
    }).save({ session });
  });
  res.json({
    id: String(lease._id),
    path: '/cameras/trial/media/' + lease._id + '/index.m3u8',
    test: !managed && sandbox(),
  });
});

function leaseScope(auth: AuthContext, leaseId: string) {
  return { _id: leaseId, userId: auth.userId, sessionId: auth.sessionId };
}
async function checkLease(auth: AuthContext, leaseId: string) {
  const query = { ...leaseScope(auth, leaseId), expiresAt: { $gt: new Date() } };
  const lease = await CameraViewing.findOne(query);
  if (!lease) throw denial();
  const current = lease.managed
    ? await managedCamera(auth, String(lease.cameraId), { viewing: true }).then((camera) => ({
        camera,
        revision: camera.streamRevision,
      }))
    : await permittedCamera(auth, String(lease.cameraId), true).then(({ camera, trial }) => ({
        camera,
        revision: trial.trialRevision,
      }));
  if (
    lease.revision !== current.revision ||
    lease.cameraVersion.getTime() !== current.camera.updatedAt.getTime()
  )
    throw denial();
  return { query, lease, camera: current.camera };
}
trialRouter.post('/trial/views/:id/renew', requireCsrf, async (req, res) => {
  const { query, lease } = await checkLease(req.auth!, id.parse(req.params.id));
  const expiresAt = new Date(Date.now() + lifetime);
  await saveCamera(async (session) => {
    const updated = await CameraViewing.updateOne(query, { $max: { expiresAt } }, { session });
    if (!updated.matchedCount) throw denial();
    if (lease.auditId)
      await CameraAudit.updateOne(
        { _id: lease.auditId, endedAt: null },
        { $max: { viewExpiresAt: expiresAt } },
        { session },
      );
  });
  res.status(204).end();
});
trialRouter.delete('/trial/views/:id', requireCsrf, async (req, res) => {
  const query = leaseScope(req.auth!, id.parse(req.params.id));
  await saveCamera(async (session) => {
    const lease = await CameraViewing.findOneAndDelete(query, { session });
    if (lease?.auditId)
      await CameraAudit.updateOne(
        { _id: lease.auditId },
        { $set: { endedAt: new Date(Math.min(Date.now(), lease.expiresAt.getTime())) } },
        { session },
      );
  });
  res.status(204).end();
});
trialRouter.get(
  '/trial/media/:view/:file',
  rateLimit({
    windowMs: 60000,
    limit: 480,
    keyGenerator: (req) => req.auth!.userId,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
  }),
  async (req, res) => {
    const leaseId = id.parse(req.params.view);
    const name = z.string().regex(mediaName).parse(req.params.file);
    const { lease, camera } = await checkLease(req.auth!, leaseId);
    const playlist = name.endsWith('.m3u8');
    const bytes = await mediaBytes(
      await fetchMedia(
        gateway(camera.number, lease.managed ? managedPath(lease.revision) : undefined),
        name,
        name === 'index.m3u8' ? undefined : (lease.gatewaySession ?? undefined),
      ),
      playlist ? 262144 : 10 * 1024 * 1024,
    );
    const { query } = await checkLease(req.auth!, leaseId);
    const parsed = playlist ? readPlaylist(bytes.toString('utf8')) : undefined;
    if (parsed?.session) {
      const result = await CameraViewing.updateOne(query, {
        $set: { gatewaySession: parsed.session },
      });
      if (!result.matchedCount) throw denial();
    }
    res
      .set('Cache-Control', 'private, no-store')
      .type(
        playlist
          ? 'application/vnd.apple.mpegurl'
          : name.endsWith('.ts')
            ? 'video/mp2t'
            : 'video/mp4',
      );
    res.send(parsed?.body ?? bytes);
  },
);
