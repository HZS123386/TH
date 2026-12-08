import { expect, test } from '@playwright/test';

test('the browser test server uses a fresh development session', async ({ request }) => {
  await expect((await request.get('/ready')).json()).resolves.toEqual({ status: 'ok' });
  const config = await (await request.get('/api/config')).json();
  expect(config.default_provider).toBe('mock');
  expect(config.account_login).toBe(true);

  const created = await request.post('/api/auth/guest');
  expect(created.status()).toBe(201);
  const { token } = await created.json();
  const profile = await request.get('/api/profile', { headers: { Authorization: `Bearer ${token}` } });
  expect(profile.status()).toBe(200);
});
