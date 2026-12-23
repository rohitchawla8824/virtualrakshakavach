import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { cameraApi, statusLabel, type CameraRow } from './camera-api';
import { Feedback, Field, StreamingSetup, input, panel, primary, secondary } from './camera-forms';
import { TrialPlayer } from './camera-trial';

type StreamSettings = {
  camera: CameraRow;
  available: boolean;
  customer: { name: string; number: string } | null;
  version: string;
};

export function CameraStreamSetup({ camera, onDone }: { camera: CameraRow; onDone: () => void }) {
  const prefix = '/' + camera.id + '/source';
  const cache = useQueryClient();
  const settings = useQuery({
    queryKey: ['camera', 'stream-source', camera.id],
    queryFn: () => cameraApi.get<StreamSettings>(prefix),
  });
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function submit(work: () => Promise<unknown>, success: string) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await work();
      setMessage(success);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Camera settings could not be saved.');
    } finally {
      await cache.invalidateQueries({ queryKey: ['camera'] });
      setBusy(false);
    }
  }

  const data = settings.data;
  if (!data)
    return (
      <Feedback
        error={settings.error?.message}
        message={settings.isPending ? 'Loading streaming settings…' : undefined}
      />
    );
  const current = data.camera;
  const granted = !!current.customerLive && !!current.streamingEnabled;
  const configured = current.configurationStatus === 'CONFIGURED';
  const customer = data.customer
    ? [data.customer.name, data.customer.number].filter(Boolean).join(' · ')
    : 'No active customer assigned';

  function changeAccess(enabled: boolean) {
    if (!current.customerId || !data) return;
    if (enabled && !window.confirm('Allow ' + customer + ' to watch ' + current.name + '?')) return;
    void submit(
      () =>
        cameraApi.send(prefix + '/access', 'PATCH', {
          customerId: current.customerId,
          enabled,
          version: data.version,
        }),
      enabled ? 'Customer can now watch this camera in Live Cam.' : 'Customer live access revoked.',
    );
  }

  return (
    <section className={panel + ' grid gap-4'}>
      <div>
        <h2 className="text-lg font-bold">Stream URL · {current.name}</h2>
        <p className="text-sm">
          {current.number} · {customer}
        </p>
        <p className="mt-2 text-sm">
          {current.sourceConfigured ? statusLabel(current.configurationStatus) : 'No URL saved'}
          {' · '}
          {granted ? 'Customer access granted' : 'Customer access off'}
        </p>
      </div>
      {!data.available && (
        <Feedback message="Enable the managed streaming gateway on the server to save and test URLs here." />
      )}
      {data.available && (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (
              granted &&
              !window.confirm('Replace this stream URL and revoke current customer access?')
            )
              return;
            void submit(async () => {
              await cameraApi.send(prefix, 'PUT', { url: url.trim() });
              setUrl('');
            }, 'Stream URL saved. Test and preview the feed, then grant customer access.');
          }}
        >
          <Field
            label={current.sourceConfigured ? 'Replacement RTSP or HLS URL' : 'RTSP or HLS URL'}
          >
            <input
              className={input}
              type="password"
              name="camera-stream-source"
              autoComplete="new-password"
              spellCheck={false}
              maxLength={4096}
              placeholder={
                current.sourceConfigured
                  ? 'URL saved securely'
                  : 'Paste the authorized camera stream URL'
              }
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              required
            />
          </Field>
          <p className="text-sm">
            The URL and any credentials stay private. Saving a replacement turns off customer access
            until you grant it again.
          </p>
          <button className={primary + ' justify-self-start'} disabled={busy || !url.trim()}>
            Save stream URL
          </button>
        </form>
      )}
      <Feedback error={error || settings.error?.message} message={message} />
      {current.sourceConfigured && (
        <>
          <div className="flex flex-wrap gap-2">
            <button
              className={secondary}
              disabled={busy || !current.enabled || !data.available}
              onClick={() =>
                void submit(
                  () => cameraApi.send(prefix + '/test', 'POST'),
                  'Stream ready. Preview the feed and confirm it belongs to the assigned customer.',
                )
              }
            >
              Test connection
            </button>
            {granted ? (
              <button className={secondary} disabled={busy} onClick={() => changeAccess(false)}>
                Revoke customer access
              </button>
            ) : (
              <button
                className={primary}
                disabled={
                  busy || !current.enabled || !configured || !data.customer || !data.available
                }
                onClick={() => changeAccess(true)}
              >
                Grant customer access
              </button>
            )}
            <button
              className={secondary}
              disabled={busy}
              onClick={() => {
                if (window.confirm('Remove the saved stream URL and revoke customer access?'))
                  void submit(() => cameraApi.send(prefix, 'DELETE'), 'Stream URL removed.');
              }}
            >
              Remove URL
            </button>
          </div>
          {data.available && configured && (
            <TrialPlayer
              key={data.version}
              camera={{ ...current, managedStream: true }}
              preview
              onRefresh={() => void settings.refetch()}
            />
          )}
        </>
      )}
      {!current.sourceConfigured && (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">Connection plan</summary>
          <div className="mt-2">
            <StreamingSetup camera={current} onDone={onDone} />
          </div>
        </details>
      )}
      <button className={secondary + ' justify-self-start'} disabled={busy} onClick={onDone}>
        Done
      </button>
    </section>
  );
}
