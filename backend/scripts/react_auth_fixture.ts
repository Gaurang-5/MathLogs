// Runs the existing web API wrapper against an isolated, synthetic loopback fixture.
import assert from 'node:assert/strict';
import { API_URL, ApiRequestError, api } from '../../client/src/utils/api';

const origin = new URL(API_URL);
assert.equal(process.env.NODE_ENV, 'test');
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
assert.equal(origin.pathname, '/api');
assert.equal(origin.username, '');
assert.equal(origin.password, '');

function storage() {
    const values = new Map<string, string>();
    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
    };
}

const browserStorage = storage();
Object.defineProperties(globalThis, {
    localStorage: { configurable: true, value: browserStorage },
    sessionStorage: { configurable: true, value: storage() },
    window: { configurable: true, value: { location: { pathname: '/dashboard' } } },
});

type Pair = { token: string; refreshToken: string };
const store = ({ token, refreshToken }: Pair) => {
    browserStorage.setItem('token', token);
    browserStorage.setItem('refreshToken', refreshToken);
};
const isStatus = (status: number) => (error: unknown) =>
    error instanceof ApiRequestError && error.status === status;

const pair = await api.post<Pair>('/auth/login', {
    username: 'fixture-admin-3',
    password: 'fixture-only-strong-password',
});
assert.equal(typeof pair.token, 'string');
store(pair);
const profile = await api.get<{ instituteName: string }>('/auth/me');
assert.equal(profile.instituteName, 'Synthetic institute');
const rotated = await api.post<Pair>('/auth/refresh', {
    refreshToken: browserStorage.getItem('refreshToken'),
});
assert.notEqual(rotated.refreshToken, pair.refreshToken);
store(rotated);
await assert.rejects(() => api.post('/auth/refresh', { refreshToken: pair.refreshToken }), isStatus(401));
assert.deepEqual(await api.post('/auth/logout', { refreshToken: rotated.refreshToken }), { success: true });
await assert.rejects(() => api.get('/auth/me'), isStatus(403));
process.stdout.write(JSON.stringify({
    webApiWrapper: true,
    loginAndStoredBearer: true,
    refreshResponseAndReplayDenial: true,
    logoutAndForbiddenStatus: true,
}));
