import http from 'k6/http';
import { fail } from 'k6';

// Authenticate a small pool of seeded shoppers before measuring shopping traffic.
export function sessions(base, offset = 0) {
  const requests = [1, 2, 3, 4].map(n => ({
    method: 'POST',
    url: base + '/auth/login',
    body: JSON.stringify({
      email: 'user' + (offset + n) + '@test.com',
      password: __ENV.TEST_USER_PASSWORD || 'test1234',
    }),
    params: { headers: { 'Content-Type': 'application/json' }, tags: { phase: 'setup' } },
  }));
  return http.batch(requests).map(response => {
    const name = Object.keys(response.cookies).find(key => key.startsWith('token_'));
    if (response.status !== 200 || !name) fail('Seeded shopper login failed');
    return { [name]: response.cookies[name][0].value };
  });
}

export function shopper(accounts) {
  return {
    cookies: accounts[(__VU - 1) % accounts.length],
    headers: { 'Content-Type': 'application/json' },
    tags: { phase: 'shopping' },
  };
}
