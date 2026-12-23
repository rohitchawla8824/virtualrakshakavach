# Camera streaming on Windows

The Customer Portal plays private HLS streams for cameras granted to the signed-in customer. Administrators can configure multiple cameras in the portal or use the legacy single-camera trial for isolated testing. Both modes are disabled by default. Generated test mode is unavailable in production.

## Admin-managed RTSP and HLS sources

Open **Camera Management → All Cameras → Stream URL settings** on the assigned camera. Paste the authorized RTSP/RTSPS or HTTP(S) HLS URL, then select **Save stream URL → Test connection → Preview Camera → Grant customer access**. The assigned customer can select the camera in **Live Cam**. Repeat for each camera and customer. Replacing or removing the URL revokes access. Reassigning a registered camera to a different customer also clears the saved URL so the new customer can only receive a separately verified feed.

Configure the gateway once before using the portal form. MediaMTX v1.23.0 runs its Control API on loopback port 9997 and HLS on loopback port 8888. Keep both private. Run the API and gateway on the same host. Before enabling managed sources on a deployed host, restrict MediaMTX's network egress to the approved camera or recorder endpoints and ports so upstream redirects and HLS playlist references cannot reach other services. Use only trusted sources. [MediaMTX Control API](https://mediamtx.org/docs/features/control-api)

The application and gateway receive the same reader and controller passwords. Configure the encryption key and source origins on the application side. Keep the encryption key stable across restarts and back it up privately. Approve the actual camera/recorder origin including any non-default port. Cameras behind the same recorder can share an approved origin and use different URL paths or channel parameters. No camera URL belongs in these environment settings.

```powershell
$env:LIVE_CAM_MANAGED_ENABLED = 'true'
$env:LIVE_CAM_TEST_STREAM = 'false'
$env:LIVE_CAM_GATEWAY_ORIGIN = 'http://127.0.0.1:8888'
$env:LIVE_CAM_CONTROL_ORIGIN = 'http://127.0.0.1:9997'
$env:LIVE_CAM_GATEWAY_PASSWORD = (node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")
$env:LIVE_CAM_CONTROL_PASSWORD = (node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")
$env:LIVE_CAM_SOURCE_KEY = (node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")
$env:LIVE_CAM_SOURCE_ORIGINS = 'rtsp://192.0.2.10:554,https://hls.example.test'
```

Replace the example origins with your approved endpoints and set MEDIAMTX_EXE or place MediaMTX on PATH. Run `node streaming/scripts/start.mjs --validate`, then `node streaming/scripts/start.mjs` in one shell. Run `node streaming/scripts/diagnose.mjs` to check the private Control API. Run `npm run dev` with the same application settings in another. Paste the source URL in the Admin Portal after startup. Camera links with credentials are stored encrypted and the portal never returns them. Keep the camera on H.264 for browser playback. Existing trial leases and Admin-managed leases use the same private HLS delivery with separate authorization modes.

## Installation and local startup for the legacy trial

1. Install the project's Node.js version and run `npm ci` at the repository root.
2. Download the official Windows release of MediaMTX. This configuration targets v1.23.0. Extract the executable to a local tool directory. Install FFmpeg with libx264 for the standalone generated pattern. Set MEDIAMTX_EXE and FFMPEG_EXE to the executable paths or make the binaries available on PATH. [MediaMTX Windows releases](https://github.com/bluenviron/mediamtx/releases/tag/v1.23.0)
3. Start the application with a disposable MongoDB replica set or a dedicated test Atlas database. Use the normal development environment configuration and never use production customer records for the trial smoke test.
4. In PowerShell, set the same reader password in both application and gateway processes using a secure local shell. These values can be shared by configuring them in one PowerShell and opening a second PowerShell from it. The reader and publisher values should be distinct, random secrets.

```powershell
$env:LIVE_CAM_TRIAL_ENABLED = 'true'
$env:LIVE_CAM_TEST_STREAM = 'true'
$env:LIVE_CAM_GATEWAY_ORIGIN = 'http://127.0.0.1:8888'
$env:LIVE_CAM_GATEWAY_PASSWORD = [guid]::NewGuid().ToString('N')
$env:LIVE_CAM_PUBLISH_PASSWORD = [guid]::NewGuid().ToString('N')
```

In the gateway terminal, run `node streaming/scripts/start.mjs --validate`, then `node streaming/scripts/start.mjs`. In another terminal with the same environment, run `node streaming/scripts/diagnose.mjs`. Start Vite and the API with `npm run dev`, using the repository's normal development settings. The gateway accepts local HLS reads using a private read-only credential. Only test mode binds the local RTSP publisher. The launcher creates a temporary configuration and removes it on clean exit. Keep any locally configured secrets out of Git and browser environment variables.

## Camera and customer selection

1. Open `http://localhost:5173/admin/cameras`. Register a test camera with a stable asset identifier, then assign it to one isolated test customer. Turn on Customer live access on that camera.
2. Open **Live Cam Trial**. Select the customer and that customer's camera and save the selection. Use **Test Camera Connection** and **Preview Camera**. Preview works before customer access is enabled.
3. Confirm **Enable Trial**. Sign in as the selected customer, open `http://localhost:5173/portal/live-cam` from the three-dot menu, and select **Watch Live**. The pattern always displays **TEST STREAM — NOT LIVE CCTV**. Other customers see **Coming Soon**.
4. Select **Disable Trial / Revoke Access** to end the trial. Replacing the selection also revokes existing leases. Camera access changes and logout deny subsequent media requests. A browser may already have a few seconds of buffered video. Leaving the page destroys the player and closes its lease when the authenticated request can still be made. Otherwise, the 90-second idle lease expires and its expiry appears in access history. Access also ends when the underlying login session expires or rotates. If the account is still signed in, reopen Live Cam and select Watch Live again. The application never stores media footage.

## Actual ThinkWill camera

For the X505 AI 5MP, device C3-Q-A6 and firmware 4.10.30.0, obtain a documented, usable stream address and authentication details for this exact model from ThinkWill or the installer. Confirm the gateway machine is on an authorized network that can reach the device. The previously reported private IP and failed RTSP connection do not establish streaming compatibility. The local trial supports an explicitly supplied RTSP or HLS source. If the vendor only exposes a Secure AI share within its app, ask for documented browser or SDK integration before proceeding.

Disable the trial before changing its source. Set LIVE_CAM_TEST_STREAM to false and LIVE_CAM_CAMERA_ID to the registered VRK-CAM identifier in both processes. Set LIVE_CAM_AUTHORIZED_SOURCE only in the gateway process. Restart both, save the matching camera and customer selection, and run the connection test again. Preview the actual feed and confirm it belongs to the selected customer before enabling access. For initial browser interoperability, use H.264. FFmpeg conversion of an authorized source is an optional separate setup if the source codec is unsupported. The app does not perform conversion or discover devices. A gateway failure with the currently available inputs cannot distinguish a network issue from unsupported vendor access without a documented source and reachable test device.

## Diagnostic results

| Result                  | What to check                                                                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `CAMERA_NOT_CONFIGURED` | Check the reader password, loopback gateway origin and registered Camera ID in both processes.                                                                                 |
| `STREAM_URL_REQUIRED`   | Obtain the documented, authorized stream address for the exact model.                                                                                                          |
| `GATEWAY_OFFLINE`       | Start MediaMTX and check that port 8888 is listening on loopback.                                                                                                              |
| `AUTHENTICATION_FAILED` | Compare the reader configuration in the application and gateway shells.                                                                                                        |
| `STREAM_UNAVAILABLE`    | Check that the configured source is reachable and publishes video. The HLS probe alone cannot determine whether a physical device is unreachable or its source is unsupported. |
| `UNSUPPORTED_CODEC`     | Configure the authorized source to publish H.264 video.                                                                                                                        |
| `STREAM_READY`          | Verify decoding in the Customer Portal. A readable playlist confirms gateway readiness.                                                                                        |

## Deployment requirements

Trial delivery uses standard HLS with hls.js where Media Source Extensions are supported and native HLS as a fallback. WebRTC can be evaluated after confirming the camera source and a gateway that can enforce the same session and revocation rules. [MediaMTX browser playback](https://mediamtx.org/docs/read/web-browsers)

For remote viewing, the application must be able to reach MediaMTX over its private deployment network. This implementation restricts the gateway address to loopback on the same host as the API. Keep the browser media endpoint behind HTTPS and the existing authentication cookies. Configure Cloudflare to bypass caching for all `/api/v1/cameras/trial/media/*` requests, including segments. Re-evaluate the browser's media and CORS policies if hosting frontend and API on different origins. The cloud gateway location and private route from the gateway to the camera are deployment dependencies. The camera ports and gateway port must stay private.

Access sessions are stored in MongoDB with a TTL index and bound to an authenticated user, login session, camera version and trial revision. Configuration credentials live in the gateway environment, and only the authenticated application reads HLS objects. Validate any MediaMTX version upgrade against the official options before using it. [MediaMTX configuration](https://mediamtx.org/docs/references/configuration-file)

## API and files

- `GET/PATCH /api/v1/cameras/trial` reads availability or selects an existing customer and their assigned camera. Selection is Admin only.
- `POST /api/v1/cameras/trial/enable`, `/trial/disable` and `/:id/test` control activation and test the configured gateway.
- `POST /api/v1/cameras/:id/stream-session` starts a view. `POST /trial/views/:id/renew` renews it. `DELETE /trial/views/:id` stops it. `GET /trial/media/:view/:file` validates and serves one playlist or video segment.
- `server/src/modules/cameras/camera-trial.routes.ts`, `camera.routes.ts`, `camera.model.ts`, and `server/src/app.ts` implement the trial, session model and authenticated media route.
- `client/src/features/cameras/camera-trial.tsx` and `camera-workspace.tsx` implement Admin controls and Customer playback. `package.json` and its lock file add hls.js.
- `server/tests/camera-trial.test.ts` covers authorization, configuration errors, playlist filtering and revocation with isolated fixtures.
- `streaming/config/local.json`, `streaming/.env.example`, and `streaming/scripts/{start,diagnose}.mjs` provide the local gateway and diagnostic tools. This guide is `streaming/README.md`.
