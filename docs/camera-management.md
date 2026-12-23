# Camera management

## Portal access

- Admin → Camera Management at `/admin/cameras` provides inventory, assignments, live-access controls, configuration plans, issue and incident review, access history, camera reports, and service settings.
- Employee → Live Monitoring at `/employee/cameras` appears when the employee has camera permissions. Grant View assigned cameras and Live camera monitoring together for the monitoring grid. Each employee sees only their assigned cameras. Use Employee Management to set status, issue, incident, history, export and notification permissions separately.
- Customer → Live Cam at `/portal/live-cam` is available from the existing three-dot menu. It shows Coming Soon while the service is closed. Customers can still see their registered cameras and report issues. The service switch opens the Live Cam workspace for rollout but cannot activate video by itself.

Register a camera with its real hardware serial number or a stable company asset tag. The database rejects duplicate tags, including tags for removed cameras, and generates separate VRK camera, issue and incident numbers. Reassignment requires confirmation and resets the affected live access. Select a customer in Customer Cameras to see active-subscription quantity and registered inventory. Inventory and assignment changes do not update subscriptions, invoices or payments.

An administrator can review tickets, assign an issue owner and explicitly send a resolution to the current customer through the existing in-app notification system. Issues and incidents can include one private PNG or JPEG image of up to 2 MB. Attachments use authenticated download endpoints. No footage is stored. Camera records can be removed from inventory while assignments and prior events remain in the audit history for their configured retention period.

## Storage

The module adds camera inventory, settings, counters, audit events, issue and incident collections. Existing customer and employee records supply identities and permissions. Existing subscription records supply camera capacity. Camera write and audit operations use transactions, so MongoDB Atlas or a replica set is required. Startup creates the new inventory indexes, unique identifiers and audit expiry index. Retention defaults to 365 days and changes apply to future audit events.

## API

Routes are under `/api/v1/cameras`. All require authentication. Mutations use the existing CSRF protection.

| Method             | Path                                                  | Behavior                                                                                                                                  |
| ------------------ | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| GET                | `/`, `/:id`                                           | Scoped inventory or one camera. Inventory accepts paging, search, sort, status, customer, employee and IST date filters where authorized. |
| GET                | `/summary`, `/directory`                              | Admin statistics and searchable assignment lists.                                                                                         |
| GET                | `/capacity/:id`                                       | Admin or own customer subscription and inventory counts.                                                                                  |
| POST               | `/`, `/:id/assignment`                                | Admin registration and confirmed reassignment.                                                                                            |
| PATCH / DELETE     | `/:id`                                                | Admin editing, access changes and removal.                                                                                                |
| PATCH              | `/:id/configuration`                                  | Admin saves the intended method or disables streaming configuration.                                                                      |
| GET / PUT / DELETE | `/:id/source`                                         | Admin reads redacted setup, stores an encrypted RTSP/HLS URL, or removes it.                                                              |
| POST / PATCH       | `/:id/source/test`, `/:id/source/access`              | Admin verifies a source and grants or revokes access for the current customer assignment.                                                 |
| POST               | `/:id/source/watch`                                   | Admin previews or the assigned customer receives a session-bound playback lease.                                                          |
| GET / PATCH        | `/settings`                                           | Read launch status. Admin can update launch visibility and audit retention.                                                               |
| POST               | `/:id/stream-session`                                 | Opens a verified legacy single-camera trial stream for the selected customer or Admin.                                                    |
| GET / POST         | `/issues`, `/:id/issues`                              | Scoped issues and issue creation. Creation accepts JSON or multipart form data.                                                           |
| GET / POST         | `/incidents`, `/:id/incidents`                        | Scoped incident list and creation for authorized staff.                                                                                   |
| GET                | `/issues/:id/attachment`, `/incidents/:id/attachment` | Authorized evidence download.                                                                                                             |
| PATCH              | `/issues/:id`, `/incidents/:id`                       | Admin ticket review and resolution.                                                                                                       |
| POST               | `/:id/notify-customer`                                | Explicit in-app update to the camera’s current customer.                                                                                  |
| GET                | `/history`                                            | Admin audit list or authorized employee’s own monitoring events.                                                                          |

Inventory, issue, incident and history reports accept `format=csv|xlsx|pdf` with the same filters and role checks as the on-screen results. Exports are capped at 5,000 records.

## ThinkWill Secure AI compatibility and future integration

1. Confirm the exact ThinkWill model, firmware, Secure AI version and network topology. Obtain vendor confirmation for the supported local viewing method or official API/SDK and inspect codecs on an authorized test installation. Secure AI app access by itself does not establish RTSP, ONVIF or public API support.
2. For compatible devices, configure the private gateway and approved origins, then save the authorized RTSP/HLS URL under **Stream URL settings**. The saved URL is encrypted and never returned. [Streaming setup](../streaming/README.md)
3. Choose HTTPS browser playback based on supported codecs and latency requirements. MediaMTX documents WebRTC and HLS browser playback. [MediaMTX browser playback](https://mediamtx.org/docs/read/web-browsers)
4. Add a provider adapter that supplies verified health checks and issues short-lived read grants scoped to a single camera and session. Revalidate role, ownership, assignment and access at the gateway. Check logout, reassignment and permission revocation during playback, and close active sessions when access changes. [MediaMTX authentication](https://mediamtx.org/docs/features/authentication)
5. Test one authorized camera in staging before enabling live access. Test mobile and desktop playback, end-to-end revocation, health-state accuracy and idle logout. Successful connections and downtime reports require actual provider observations. Keep recording, public sharing, downloads and two-way audio out of the initial rollout.

## Test command

From PowerShell, set `$env:VRK_INTEGRATION='1'` and run `npm run test:server` to include the isolated replica-set camera workflow. No production data or physical footage is required.

## Changed files

- New backend files in `server/src/modules/cameras/` define the MongoDB models, camera policy and API routes.
- `server/src/app.ts` mounts the API. `server/src/server.ts` initializes indexes. `server/src/modules/employees/employee.service.ts` extends the existing permission catalog.
- New frontend files in `client/src/features/cameras/` implement the workspace, forms, API client and reports. `client/src/app/router.tsx` and `lazy-pages.tsx` add the protected routes. The existing portal layout and Live Cam page supply navigation and the Coming Soon state.
- Admin dashboard and employee management use the existing permission checkboxes for camera grants.
- `server/tests/cameras.test.ts` verifies authenticated access, registration, duplicate asset rejection, subscription capacity, access changes, issue and incident reporting, private screenshots, exports and billing isolation.
