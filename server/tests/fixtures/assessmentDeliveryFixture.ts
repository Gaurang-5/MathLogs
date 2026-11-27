import assert from 'node:assert/strict';
import { realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PrismaClient } from '@prisma/client';

export async function openAssessmentDeliveryFixture() {
    assert.equal(process.env.NODE_ENV, 'test');
    assert.equal(process.env.ASSESSMENT_DELIVERY_TEST_DISPOSABLE, '1');
    const url = new URL(process.env.ASSESSMENT_DELIVERY_TEST_DATABASE_URL ?? '');
    const socket = url.searchParams.get('host') ?? '';
    const marker = process.env.ASSESSMENT_DELIVERY_TEST_MARKER;
    assert.equal(url.protocol, 'postgresql:');
    assert.equal(url.hostname, 'localhost');
    assert.equal(url.port, '55463');
    assert.equal(url.username, 'mathlogs_m1_owner');
    assert.equal(url.password, '');
    assert.equal(url.pathname, '/mathlogs_m1');
    assert.equal(url.hash, '');
    assert.deepEqual([...url.searchParams.keys()], ['host']);
    assert.match(socket, /^\/(?:private\/)?tmp\/mathlogs-m1\.[A-Za-z0-9]+\/socket$/);
    assert.match(marker ?? '', /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    const datadir = join(dirname(socket), 'pg');
    for (const path of [dirname(socket), socket, datadir]) {
        assert.equal(realpathSync(path), path);
        const info = statSync(path);
        assert(info.isDirectory());
        assert.equal(info.mode & 0o777, 0o700);
        assert.equal(info.uid, process.getuid?.());
    }

    const db = new PrismaClient({ datasourceUrl: url.href });
    try {
        const [identity] = await db.$queryRaw<unknown[]>`
            SELECT current_database() AS database, current_user AS role, inet_server_addr() IS NULL AS socket,
                current_setting('listen_addresses') = '' AS "tcpDisabled",
                current_setting('data_directory') AS directory,
                current_setting('mathlogs.m1_isolation_id', true) AS marker,
                to_regclass('public."AssessmentDeliveryReceipt"') IS NOT NULL AS proposed`;
        assert.deepEqual(identity, { database: 'mathlogs_m1', role: 'mathlogs_m1_owner', socket: true,
            tcpDisabled: true, directory: datadir, marker, proposed: true });
        return { db, url };
    } catch (error) {
        await db.$disconnect();
        throw error;
    }
}
