import mongoose from 'mongoose';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { saveEnquiry } from '../src/modules/enquiries/enquiry.service.js';

vi.mock('../src/modules/enquiries/enquiry.service.js', async (original) => ({
  ...await original<typeof import('../src/modules/enquiries/enquiry.service.js')>(),
  saveEnquiry: vi.fn(),
}));

const example = {
  fullName: 'Isolated Test',
  mobileNumber: '+919000000000',
  propertyType: 'Home',
  location: 'Jodhpur Test',
  serviceInterest: 'Camera installation',
  consent: true,
};
const key = '5ce7de54-4001-4c2a-a9a1-c338e6f052d6';

afterEach(() => vi.restoreAllMocks());

describe('website enquiry intake', () => {
  it('returns a reference only after portal persistence resolves', async () => {
    vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(1);
    vi.mocked(saveEnquiry).mockResolvedValueOnce('VRK-ENQ-2026-000001');
    const response = await request(app).post('/api/enquiries').set('Idempotency-Key', key).send(example);
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ success: true, enquiryId: 'VRK-ENQ-2026-000001' });
    expect(saveEnquiry).toHaveBeenCalledWith(expect.objectContaining({
      ...example, email: '', numberOfCameras: null, selectedPlan: '',
    }), key);
  });

  it.each([
    { mobileNumber: '+915000000000' },
    { numberOfCameras: 0 },
    { email: 'invalid' },
    { consent: false },
    { status: 'APPROVED' },
  ])('rejects invalid or internal fields %j', async (invalid) => {
    expect((await request(app).post('/api/enquiries').send({ ...example, ...invalid })).status).toBe(400);
  });

  it('returns 503 while MongoDB is unavailable', async () => {
    vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(0);
    expect((await request(app).post('/api/enquiries').send(example)).status).toBe(503);
  });

  it('requires authentication before listing enquiries', async () => {
    expect((await request(app).get('/api/v1/enquiries')).status).toBe(401);
  });
});
