import { authenticatedApiDownload, authenticatedApiRequest } from '@/features/auth/auth-api';

export type CameraRow = {
  id: string;
  number: string;
  name: string;
  location: string;
  customerId: string | null;
  employeeId?: string | null;
  customerName?: string;
  customerNumber?: string;
  shopName?: string;
  employeeName?: string;
  employeeCode?: string;
  enabled: boolean;
  liveAccess: boolean;
  health?: 'UNKNOWN' | 'ONLINE' | 'OFFLINE';
  configurationStatus: 'NOT_CONFIGURED' | 'CONFIGURED' | 'CONNECTION_FAILED' | 'DISABLED';
  brand?: string;
  assetTag?: string;
  modelNumber?: string;
  kind?: string;
  connection?: string;
  installationAddress?: string;
  installedOn?: string;
  customerLive?: boolean;
  sourceConfigured?: boolean;
  streamingEnabled?: boolean;
  managedStream?: boolean;
  employeeLive?: boolean;
  notes?: string;
  method?: string | null;
  lastHealthCheck?: string;
  lastSuccessfulConnection?: string;
};

export type CameraSettings = { launched: boolean; providerReady: boolean; retentionDays?: number };
export type CameraList = CameraSettings & { items: CameraRow[]; total: number };
export type DirectoryEntry = {
  id: string;
  name: string;
  number?: string;
  shop?: string;
  address?: string;
};
export type Capacity = {
  subscribed: number | null;
  registered: number;
  remaining: number | null;
  excess: number | null;
};
export type Ticket = {
  id: string;
  number: string;
  cameraId: string;
  cameraNumber: string;
  location: string;
  customerId: string;
  category: string;
  status: string;
  description: string;
  createdAt: string;
  hasAttachment: boolean;
  occurredAt?: string;
  priority?: string;
  actionTaken?: string;
  internalNotes?: string;
  resolution?: string;
  assignedEmployeeId?: string;
};
export type Event = {
  _id: string;
  cameraNumber?: string;
  customerId?: string;
  previousCustomerId?: string;
  employeeId?: string;
  previousEmployeeId?: string;
  actorId?: string;
  role: string;
  event: string;
  access?: string;
  reason?: string;
  createdAt: string;
  endedAt?: string;
};
export type List<T> = { items: T[]; total: number };

export const cameraApi = {
  get: <T>(path = '', signal?: AbortSignal) => authenticatedApiRequest<T>('/cameras' + path, { signal }),
  send: <T>(path: string, method: string, body?: unknown) =>
    authenticatedApiRequest<T>('/cameras' + path, {
      method,
      body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
    }),
  async download(path: string, name: string) {
    const file = await authenticatedApiDownload('/cameras' + path);
    const url = URL.createObjectURL(file);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  },
};
export const cameraDate = (value?: string) =>
  value
    ? new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(new Date(value))
    : '—';
export const statusLabel = (value: string) =>
  value
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/^./, (first) => first.toUpperCase());
