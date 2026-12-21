import { authenticatedApiRequest } from '@/features/auth/auth-api';

export const enquiryGrants = [
  ['enquiries:view', 'View Enquiries'],
  ['enquiries:view-all', 'View All Enquiries'],
  ['enquiries:status', 'Update Enquiry Status'],
  ['enquiries:notes', 'Add Internal Notes'],
  ['enquiries:follow-ups', 'Schedule Follow-ups'],
  ['enquiries:site-visits', 'Schedule Site Visits'],
  ['enquiries:convert', 'Convert Enquiry to Customer'],
] as const;
export const statuses = [
  'New',
  'Contacted',
  'Interested',
  'Follow-up Required',
  'Site Visit Scheduled',
  'Quotation Sent',
  'Converted to Customer',
  'Not Interested',
  'Closed',
];
export const priorities = ['Low', 'Normal', 'High', 'Urgent'];
export const enquiryViews = [
  ['total', 'Total Enquiries'],
  ['new', 'New Enquiries'],
  ['today', "Today's Enquiries"],
  ['follow-ups', 'Pending Follow-ups'],
  ['visits', 'Site Visits Scheduled'],
  ['converted', 'Converted Customers'],
  ['closed', 'Closed Enquiries'],
  ['today-follow-ups', "Today's Follow-ups"],
  ['upcoming-follow-ups', 'Upcoming Follow-ups'],
  ['overdue-follow-ups', 'Overdue Follow-ups'],
] as const;
export type StaffRef = { _id: string; displayName: string };
export type Enquiry = {
  enquiryId: string;
  fullName: string;
  mobileNumber: string;
  email?: string;
  companyName?: string;
  propertyType: string;
  location: string;
  serviceInterest: string;
  selectedPlan?: string;
  status: string;
  priority: string;
  createdAt: string;
  assignedEmployee?: StaffRef;
  assignedBy?: StaffRef;
  assignedAt?: string;
  followUpDate?: string;
  followUpNotes?: string;
  siteVisitDate?: string;
  numberOfCameras?: number;
  message?: string;
  consent: boolean;
  consentTimestamp?: string;
  enquirySource?: string;
  archivedAt?: string;
  convertedCustomerId?: string;
  internalNotes?: { _id: string; text: string; author?: StaffRef; createdAt: string }[];
  activityHistory?: {
    action: string;
    previous?: unknown;
    next?: unknown;
    performedBy?: StaffRef;
    performedAt: string;
  }[];
};
export type EnquiryNotice = {
  _id: string;
  enquiryId: string;
  kind: string;
  dueAt: string;
  readAt?: string;
};
export const enquiryDate = (value?: string) =>
  value
    ? new Intl.DateTimeFormat('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Kolkata',
      }).format(new Date(value))
    : '—';
export const enquiryKey = ['enquiries'] as const;
export const enquiryApi = {
  list: (query: string, signal?: AbortSignal) =>
    authenticatedApiRequest<{ items: Enquiry[]; total: number; page: number; pageSize: number }>(
      `/enquiries?${query}`,
      { signal },
    ),
  details: (id: string, signal?: AbortSignal) =>
    authenticatedApiRequest<Enquiry>(`/enquiries/${id}`, { signal }),
  stats: (signal?: AbortSignal) =>
    authenticatedApiRequest<Record<string, number>>('/enquiries/stats', { signal }),
  employees: () => authenticatedApiRequest<{ items: StaffRef[] }>('/enquiries/employees'),
  notices: (signal?: AbortSignal) =>
    authenticatedApiRequest<{ items: EnquiryNotice[]; unread: number }>(
      '/enquiries/notifications',
      { signal },
    ),
  update: (id: string, body: object) =>
    authenticatedApiRequest<Enquiry>(`/enquiries/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  read: (id: string) => authenticatedApiRequest<void>(`/enquiries/${id}/read`, { method: 'POST' }),
  convert: (id: string, body: object) =>
    authenticatedApiRequest<{ customerId: string }>(`/enquiries/${id}/convert`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
