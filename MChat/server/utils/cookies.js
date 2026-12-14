import cookie from 'cookie';

export function parseCookies(header = '') {
  return cookie.parse(header || '');
}

export function serializeCookie(name, value, options = {}) {
  return cookie.serialize(name, value, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: ['1', 'true', 'yes'].includes(String(process.env.COOKIE_SECURE || '').toLowerCase()) || process.env.NODE_ENV === 'production',
    ...options
  });
}
