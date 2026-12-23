import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type Hls from 'hls.js';
import { BackButton } from '@/components/ui/back-button';
import { LiveCamComingSoon } from '@/features/portals/live-cam-page';
import { cameraApi, type CameraList, type CameraRow } from './camera-api';
import { CameraRecords } from './camera-records';
import {
  Feedback,
  Field,
  Picker,
  TicketEditor,
  input,
  panel,
  primary,
  secondary,
} from './camera-forms';

type Trial = {
  flag?: boolean;
  enabled?: boolean;
  customerId?: string;
  cameraId?: string;
  selected?: boolean;
  customerName?: string;
  customerNumber?: string;
  camera?: CameraRow | null;
  cameras?: CameraRow[];
  test?: boolean;
};
type View = { id: string; path: string; test: boolean };

function Playing({ view, onFailure }: { view: View; onFailure: (message: string) => void }) {
  const player = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false),
    [muted, setMuted] = useState(true),
    [message, setMessage] = useState('');
  useEffect(() => {
    const video = player.current!;
    let closed = false;
    let hls: Hls | undefined;
    const failed = () => {
      if (!closed) onFailure('Unable to play the camera. Please try again later.');
    };
    const start = () => {
      void video.play().catch(() => {
        if (!closed) setMessage('Use the video play control to start playback.');
      });
    };
    const timer = window.setTimeout(failed, 20000);
    function started() {
      clearTimeout(timer);
      setPlaying(true);
      setMessage('');
    }
    video.addEventListener('playing', started);
    video.addEventListener('error', failed);
    video.addEventListener('canplay', start, { once: true });
    const source = (import.meta.env.VITE_API_BASE_URL || '/api/v1') + view.path;
    const nativePlayback = () => {
      if (closed) return;
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = source;
      } else {
        failed();
      }
    };
    void import('hls.js')
      .then(({ default: Hls }) => {
        if (closed) return;
        if (!Hls.isSupported()) {
          nativePlayback();
          return;
        }
        hls = new Hls({
          enableWorker: false,
          maxBufferLength: 6,
          backBufferLength: 0,
          liveSyncDurationCount: 2,
          xhrSetup: (xhr) => {
            xhr.withCredentials = true;
          },
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal) failed();
        });
        hls.loadSource(source);
        hls.attachMedia(video);
      })
      .catch(nativePlayback);
    const renewal = window.setInterval(() => {
      void cameraApi.send('/trial/views/' + view.id + '/renew', 'POST').catch(() => {
        if (!closed) onFailure('Camera access ended. Refresh to check availability.');
      });
    }, 20000);
    return () => {
      closed = true;
      clearInterval(renewal);
      clearTimeout(timer);
      video.removeEventListener('playing', started);
      video.removeEventListener('error', failed);
      video.removeEventListener('canplay', start);
      hls?.destroy();
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [view, onFailure]);
  return (
    <div className="grid gap-2">
      <div
        ref={frame}
        className="relative grid min-w-0 place-items-center overflow-hidden rounded-xl bg-[#0A0A0A] text-white"
      >
        <video
          ref={player}
          aria-label="Camera video"
          className="aspect-video max-h-screen w-full object-contain"
          muted={muted}
          playsInline
          crossOrigin="use-credentials"
          controls
          controlsList="nodownload noremoteplayback"
          disablePictureInPicture
          disableRemotePlayback
          onPause={() => setPlaying(false)}
          onWaiting={() => setPlaying(false)}
          onContextMenu={(event) => event.preventDefault()}
        />
        {(view.test || playing) && (
          <span
            className="pointer-events-none absolute left-3 top-3 rounded-md bg-[#991B1B] px-3 py-1 text-xs font-bold text-white"
            role="status"
          >
            {view.test ? 'TEST STREAM — NOT LIVE CCTV' : 'LIVE'}
          </span>
        )}
      </div>
      {!playing && (
        <p role="status" className="text-sm">
          {message || 'Connecting to camera…'}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} onClick={() => setMuted(!muted)}>
          {muted ? 'Unmute' : 'Mute'}
        </button>
        <button
          type="button"
          className={secondary}
          onClick={() =>
            void frame.current
              ?.requestFullscreen?.()
              .catch(() => setMessage('Use the video controls for full screen on this device.'))
          }
        >
          Full screen
        </button>
      </div>
    </div>
  );
}

export function TrialPlayer({
  camera,
  preview = false,
  onRefresh,
}: {
  camera: CameraRow;
  preview?: boolean;
  onRefresh: () => void;
}) {
  const [view, setView] = useState<View | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const active = useRef<View | null>(null),
    attempt = useRef(0);
  const stop = useCallback(() => {
    ++attempt.current;
    const previous = active.current;
    active.current = null;
    if (previous)
      void cameraApi.send('/trial/views/' + previous.id, 'DELETE').catch(() => undefined);
  }, []);
  useEffect(() => () => stop(), [stop]);
  async function watch() {
    stop();
    setView(null);
    setError('');
    setBusy(true);
    const generation = attempt.current;
    try {
      const route = camera.managedStream ? '/source/watch' : '/stream-session';
      const response = await cameraApi.send<View>('/' + camera.id + route, 'POST');
      if (generation !== attempt.current) {
        void cameraApi.send('/trial/views/' + response.id, 'DELETE').catch(() => undefined);
        return;
      }
      active.current = response;
      setView(response);
    } catch (error) {
      if (generation === attempt.current)
        setError(error instanceof Error ? error.message : 'Unable to open camera.');
    } finally {
      if (generation === attempt.current) setBusy(false);
    }
  }
  const failure = useCallback(
    (message: string) => {
      stop();
      setView(null);
      setBusy(false);
      setError(message);
    },
    [stop],
  );
  const allowed =
    camera.enabled && camera.configurationStatus !== 'DISABLED' && (preview || camera.liveAccess);
  const ready = allowed && camera.configurationStatus === 'CONFIGURED';
  const blockedTitle = !allowed
    ? 'Live Camera Access Disabled'
    : camera.configurationStatus === 'CONNECTION_FAILED'
      ? 'Camera Unavailable'
      : 'Camera Setup in Progress';
  const blockedMessage = !allowed
    ? 'Please contact customer support.'
    : camera.configurationStatus === 'CONNECTION_FAILED'
      ? 'Unable to establish a live connection. Please try again later.'
      : 'Your live camera connection is being configured.';
  return (
    <div className="grid gap-3">
      {view ? (
        <Playing view={view} onFailure={failure} />
      ) : (
        <div className="grid min-h-40 place-content-center rounded-xl bg-[#0A0A0A] p-4 text-center text-white">
          <b>{ready ? 'Camera ready to open' : blockedTitle}</b>
          {!ready && <p className="mt-1 text-sm text-neutral-100">{blockedMessage}</p>}
        </div>
      )}
      <Feedback error={error} />
      <div className="flex flex-wrap gap-2">
        {!view && (
          <button className={primary} disabled={!ready || busy} onClick={() => void watch()}>
            {busy ? 'Connecting…' : preview ? 'Preview Camera' : 'Watch Live'}
          </button>
        )}
        {view && (
          <button
            className={secondary}
            onClick={() => {
              stop();
              setView(null);
            }}
          >
            Stop viewing
          </button>
        )}
        <button
          className={secondary}
          disabled={busy}
          onClick={() => {
            if (view) {
              stop();
              setView(null);
            }
            onRefresh();
          }}
        >
          Refresh status
        </button>
      </div>
    </div>
  );
}

export function CustomerCameraTrial() {
  const trial = useQuery({
    queryKey: ['camera', 'trial'],
    queryFn: () => cameraApi.get<Trial>('/trial'),
    refetchInterval: 10000,
  });
  const [section, setSection] = useState<'camera' | 'issues'>('camera');
  const [report, setReport] = useState(false);
  const [chosenCamera, setChosenCamera] = useState('');
  const cameras = [
    ...(trial.data?.cameras ?? []),
    ...(trial.data?.camera ? [trial.data.camera] : []),
  ];
  const camera = cameras.find((row) => row.id === chosenCamera) ?? cameras[0];
  return (
    <section className="grid gap-4">
      <BackButton fallbackTo="/portal" />
      {trial.isPending && <p role="status">Loading Live Cam…</p>}
      <Feedback error={trial.error?.message} />
      {trial.data && !trial.data.selected && <LiveCamComingSoon />}
      {trial.data?.selected && (
        <>
          <header>
            <h1 className="text-2xl font-bold">Live Cam</h1>
            <p>
              {trial.data.customerName} · {trial.data.customerNumber}
            </p>
            {trial.data.test && !camera?.managedStream && (
              <p className="font-bold text-[#B91C1C]">TEST STREAM — NOT LIVE CCTV</p>
            )}
          </header>
          <nav className="flex gap-2" aria-label="Live Cam sections">
            <button
              className={section === 'camera' ? primary : secondary}
              onClick={() => setSection('camera')}
            >
              My Cameras
            </button>
            <button
              className={section === 'issues' ? primary : secondary}
              onClick={() => setSection('issues')}
            >
              My Camera Issues
            </button>
          </nav>
          {section === 'issues' ? (
            <CameraRecords kind="issues" admin={false} canExport={false} />
          ) : camera ? (
            <>
              {cameras.length > 1 && (
                <Field label="Camera">
                  <select
                    className={input}
                    value={camera.id}
                    onChange={(event) => {
                      setChosenCamera(event.target.value);
                      setReport(false);
                    }}
                  >
                    {cameras.map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name} · {row.location} · {row.number}
                      </option>
                    ))}
                  </select>
                </Field>
              )}
              <article className={panel + ' grid gap-3'}>
                <h2 className="text-xl font-bold">{camera.name}</h2>
                <p>
                  {camera.number} · {camera.location} · {camera.health ?? 'Unknown'}
                </p>
                <TrialPlayer
                  key={
                    camera.id +
                    camera.configurationStatus +
                    String(camera.enabled) +
                    String(camera.liveAccess)
                  }
                  camera={camera}
                  onRefresh={() => void trial.refetch()}
                />
                <button
                  className={secondary + ' justify-self-start'}
                  onClick={() => setReport(!report)}
                >
                  Report Problem
                </button>
                {report && (
                  <TicketEditor
                    camera={camera}
                    incident={false}
                    onDone={() => {
                      setReport(false);
                      setSection('issues');
                    }}
                  />
                )}
              </article>
            </>
          ) : (
            <div className={panel}>
              <h2 className="font-bold">No Camera Assigned</h2>
              <p>Please contact Virtual Raksha Kavach support.</p>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function AdminCameraTrial() {
  const cache = useQueryClient();
  const query = useQuery({
    queryKey: ['camera', 'trial'],
    queryFn: () => cameraApi.get<Trial>('/trial'),
  });
  const [customer, setCustomer] = useState<string | null>(null),
    [camera, setCamera] = useState<string | null>(null);
  const [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  const customerId = customer ?? query.data?.customerId ?? '';
  const cameraId = camera ?? query.data?.cameraId ?? '';
  const candidates = useQuery({
    queryKey: ['camera', 'trial-candidates', customerId],
    queryFn: () =>
      cameraApi.get<CameraList>('?' + new URLSearchParams({ customerId, limit: '100' })),
    enabled: !!customerId,
  });
  const selected = useQuery({
    queryKey: ['camera', 'trial-camera', query.data?.cameraId],
    queryFn: () => cameraApi.get<CameraRow>('/' + query.data?.cameraId),
    enabled: !!query.data?.cameraId,
  });
  const saved =
    !!cameraId && cameraId === query.data?.cameraId && customerId === query.data?.customerId;
  async function action(work: () => Promise<unknown>, success: string) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
      setMessage(success);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Camera operation failed.');
    } finally {
      await cache.invalidateQueries({ queryKey: ['camera'] });
      setBusy(false);
    }
  }
  if (!query.data)
    return (
      <Feedback
        error={query.error?.message}
        message={query.isPending ? 'Loading trial…' : undefined}
      />
    );
  return (
    <section className={panel + ' grid gap-4'}>
      <h2 className="text-xl font-bold">Single-customer Live Cam trial</h2>
      <p>Status · {query.data.enabled ? 'Enabled for the selected customer' : 'Disabled'}</p>
      {!query.data.flag && (
        <p>Set LIVE_CAM_TRIAL_ENABLED=true on the local server to configure this trial.</p>
      )}
      {query.data.test && <p className="font-bold text-[#B91C1C]">TEST STREAM — NOT LIVE CCTV</p>}
      <Picker
        type="customers"
        label="Trial customer"
        value={customerId}
        onChange={(id) => {
          setCustomer(id);
          setCamera('');
        }}
      />
      <Field label="Trial camera">
        <select
          className={input}
          value={cameraId}
          onChange={(event) => setCamera(event.target.value)}
        >
          <option value="">Select an assigned camera</option>
          {cameraId && !candidates.data?.items.some((row) => row.id === cameraId) && (
            <option value={cameraId}>{selected.data?.name ?? 'Selected camera'}</option>
          )}
          {candidates.data?.items
            .filter((row) => !row.sourceConfigured)
            .map((row) => (
              <option key={row.id} value={row.id}>
                {row.number} · {row.name}
              </option>
            ))}
        </select>
      </Field>
      <Feedback error={error || candidates.error?.message} message={message} />
      <div className="flex flex-wrap gap-2">
        <button
          className={primary}
          disabled={!query.data.flag || busy || !customerId || !cameraId || saved}
          onClick={() => {
            if (
              query.data.enabled &&
              !window.confirm('Replace the trial selection and revoke the current viewer?')
            )
              return;
            void action(
              () => cameraApi.send('/trial', 'PATCH', { customerId, cameraId }),
              'Trial selection saved.',
            );
          }}
        >
          Save selection
        </button>
        <button
          className={secondary}
          disabled={!query.data.flag || busy || !saved}
          onClick={() =>
            void action(
              () => cameraApi.send('/' + cameraId + '/test', 'POST'),
              'Gateway stream ready.',
            )
          }
        >
          Test Camera Connection
        </button>
        <button
          className={primary}
          disabled={
            !query.data.flag ||
            !saved ||
            busy ||
            query.data.enabled ||
            selected.data?.configurationStatus !== 'CONFIGURED'
          }
          onClick={() => {
            if (window.confirm('Allow this customer to view the selected camera?'))
              void action(
                () => cameraApi.send('/trial/enable', 'POST', { confirmed: true }),
                'Trial enabled.',
              );
          }}
        >
          Enable Trial
        </button>
        <button
          className={secondary}
          disabled={!query.data.enabled || busy}
          onClick={() =>
            void action(() => cameraApi.send('/trial/disable', 'POST'), 'Trial access revoked.')
          }
        >
          Disable Trial / Revoke Access
        </button>
      </div>
      {query.data.flag && saved && selected.data && (
        <TrialPlayer
          key={
            selected.data.id +
            selected.data.configurationStatus +
            String(selected.data.enabled) +
            String(query.data.enabled)
          }
          camera={selected.data}
          preview
          onRefresh={() => void selected.refetch()}
        />
      )}
    </section>
  );
}
