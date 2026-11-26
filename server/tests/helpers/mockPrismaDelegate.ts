import type { TestContext } from 'node:test';

// Prisma exposes model methods through a proxy, so mock.method cannot see their descriptors.
export function mockPrismaDelegate<Args extends unknown[], Result>(
    t: TestContext, delegate: object, method: string, implementation: (...args: Args) => Result,
) {
    const model = delegate as Record<string, unknown>;
    const original = model[method];
    const mock = t.mock.fn(implementation);
    model[method] = mock;
    t.after(() => { model[method] = original; });
    return mock;
}
