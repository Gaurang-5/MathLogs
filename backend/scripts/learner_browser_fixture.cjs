// Acceptance against the actual Vite client and the existing Express student handlers.
const assert = require('node:assert/strict');
const path = require('node:path');
const readline = require('node:readline/promises');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');

async function withLearnerBrowser({ express, playwright, chromium, recovery, pinned = false }, scenario) {
    const api = new URL(express);
    assert(api.protocol === 'http:' && api.hostname === '127.0.0.1' && !api.username && !api.password);
    const root = path.resolve(__dirname, '../../client');
    const clientRequire = createRequire(path.join(root, 'package.json'));
    const { createServer } = await import(pathToFileURL(path.join(root, 'node_modules/vite/dist/node/index.js')));
    const web = await createServer({ root, envFile: false, define: {
        'import.meta.env.VITE_LEARNER_QUIZ_RECOVERY': JSON.stringify(String(recovery)),
        'import.meta.env.VITE_PINNED_QUIZ_DELIVERY': JSON.stringify(String(pinned)),
    },
        // The harness runs from server/. Tailwind must scan the actual client,
        // otherwise responsive utilities are omitted from the acceptance UI.
        css: { postcss: { plugins: [
            clientRequire('@tailwindcss/postcss')({ base: root }),
            clientRequire('autoprefixer')(),
        ] } },
        server: { host: '127.0.0.1', port: 0, ws: false,
        proxy: { '/api': { target: api.origin, changeOrigin: true }, '/s/': { target: api.origin } } } });
    try {
        await web.listen();
        const address = web.httpServer.address();
        assert(address && typeof address === 'object' && address.address === '127.0.0.1');
        const origin = `http://127.0.0.1:${address.port}`;
        const browser = await require(playwright).chromium.launch({ executablePath: chromium, headless: true });
        try {
            const context = await browser.newContext({ serviceWorkers: 'block' });
            const report = { externalRequestsBlocked: 0 };
            if (pinned) context.setDefaultTimeout(10_000);
            await context.route('**/*', async route => {
                const url = new URL(route.request().url());
                if (url.origin === origin || url.protocol === 'data:') return route.continue();
                report.externalRequestsBlocked++;
                return route.abort();
            });
            return await scenario(context, origin, report);
        } finally {
            await browser.close();
        }
    } finally {
        await web.close();
    }
}

async function main() {
    const input = readline.createInterface({ input: process.stdin });
    const lines = input[Symbol.asyncIterator]();
    const { express, slug, quiz, expiredBearer, phone, diagram, playwright, chromium, inTabExpiry, recoveryCases } = JSON.parse((await lines.next()).value);
    assert(/^fixture-m2-[a-z0-9-]+$/.test(slug));
    try {
        await withLearnerBrowser({ express, playwright, chromium, recovery: inTabExpiry }, async (context, origin, report) => {
            const page = await context.newPage();
            const rootUrl = `${origin}/${slug}/student`;
            const attemptUrl = `${rootUrl}/quiz/${quiz}`;
            const endpoint = `/api/student-portal/quizzes/${quiz}`;
            const tokenKey = `student_token_${slug}`;
            const preview = () => page.waitForResponse(r => r.url().endsWith(endpoint + '/start'));
            await page.goto(rootUrl);
            let original;
            let oldToken = expiredBearer;
            let writesDuringRecovery = 0;
            if (inTabExpiry) {
                process.stdout.write('M2_BROWSER_SESSION\n');
                oldToken = (await lines.next()).value;
            }
            await page.evaluate(({ key, token }) => localStorage.setItem(key, token), { key: tokenKey, token: oldToken });
            const openAttempt = preview();
            await page.goto(attemptUrl);
            if (inTabExpiry) {
                const opened = await openAttempt;
                assert.equal(opened.status(), 200);
                original = await opened.json();
                await page.getByRole('button', { name: 'Continue Quiz' }).click();
                await page.getByAltText('Question figure').waitFor();
                await page.evaluate(key => localStorage.setItem(key, 'changed-in-another-tab'), tokenKey);
                page.on('request', req => {
                    if (['PATCH', 'POST'].includes(req.method()) && new URL(req.url()).pathname.startsWith(endpoint)) writesDuringRecovery++;
                });
                await page.getByRole('heading', { name: 'Sign in to continue your quiz' }).waitFor();
                assert.equal(await page.getByAltText('Question figure').count(), 0);
                await page.getByRole('button', { name: 'Sign in with OTP' }).click();
                await page.waitForURL(rootUrl);
            } else {
                report.expiredAttemptHttp = (await openAttempt).status();
                assert([401, 403].includes(report.expiredAttemptHttp));
                await page.goto(rootUrl);
            }
            await page.getByPlaceholder('Enter 10-digit number').fill(phone);
            const send = page.waitForResponse(r => r.url().endsWith('/api/student-portal/login'));
            await page.getByRole('button', { name: 'Send WhatsApp OTP' }).click();
            assert.equal((await send).status(), 200);
            process.stdout.write('M2_BROWSER_OTP\n');
            const otp = (await lines.next()).value;
            assert(/^\d{6}$/.test(otp));
            const digits = page.locator('form input[inputmode="numeric"]');
            await digits.first().waitFor();
            for (let i = 0; i < otp.length; i++) await digits.nth(i).fill(otp[i]);
            const verify = page.waitForResponse(r => r.url().endsWith('/api/student-portal/verify-login-otp'));
            const resumed = inTabExpiry ? page.waitForResponse(r => r.url().endsWith('/recover')) : null;
            await page.getByRole('button', { name: 'Verify & Continue' }).click();
            const verified = await verify;
            assert.equal(verified.status(), 200);
            if (resumed) {
                const recovered = await resumed;
                assert.equal(recovered.status(), 200);
                const state = await recovered.json();
                assert.equal(state.submission.id, original.submission.id);
                assert.deepEqual(state.submission.autoSavedAnswers, original.submission.autoSavedAnswers);
                assert.deepEqual(state.quiz.questions, original.quiz.questions);
                assert.equal(Date.parse(state.submission.deadlineAt), Date.parse(original.submission.startedAt) + 10 * 60_000);
                assert.equal(state.quiz.timeLimitMins, 99);
                await page.getByRole('button', { name: 'Continue Quiz' }).click();
                await page.getByAltText('Question figure').waitFor();
                const recoveryPath = entry => `/api/student-portal/quizzes/${entry.quizId}/attempts/${entry.attemptId}/recover`;
                const get = (entry, token) => context.request.get(origin + recoveryPath(entry), { headers: { Authorization: `Bearer ${token}` } });
                assert.equal((await get(recoveryCases[0], oldToken)).status(), 401);
                const freshToken = (await verified.json()).token;
                const corrupt = await get(recoveryCases[1], freshToken);
                const elapsed = await get(recoveryCases[2], freshToken);
                assert.equal(corrupt.status(), 409);
                assert.deepEqual(await corrupt.json(), { code: 'ATTEMPT_CONTENT_UNAVAILABLE' });
                assert.equal(elapsed.status(), 409);
                assert.deepEqual(await elapsed.json(), { code: 'ATTEMPT_DEADLINE_ELAPSED' });
                assert.equal(writesDuringRecovery, 0);
                Object.assign(report, { expiredInOpenQuiz: true, expiredBearerHttp: 401, sameAttemptResumed: true,
                    browserStorageChangeDidNotSwitchActiveLearner: true,
                    acceptedAnswersAndDiagramPreserved: true, originalDeadlinePreservedDespiteDurationEdit: true,
                    missingVisualHttp: 409, elapsedDeadlineHttp: 409, browserAssessmentWritesDuringRecovery: 0 });
                process.stdout.write(`M2_BROWSER_RESULT=${JSON.stringify(report)}\n`);
                return;
            }
            await page.waitForURL('**/student/dashboard');
            report.manualPortalOtpHttp = verified.status();

            const open = preview();
            await page.goto(attemptUrl);
            const initial = await (await open).json();
            assert(initial.submission?.id && initial.quiz.questions.length >= 2);
            await page.getByRole('button', { name: 'Continue Quiz' }).click();
            if (diagram) await page.getByAltText('Question figure').waitFor();
            const accepted = initial.submission.autoSavedAnswers;
            assert(Object.keys(accepted).length);
            await context.setOffline(true);
            await page.evaluate(async () => {
                await fetch('/version', { cache: 'no-store' }).then(() => { throw new Error('Expected offline'); }, () => {});
            });
            await context.setOffline(false);

            const reopening = preview();
            await page.reload();
            const reopened = await (await reopening).json();
            const deadline = data => new Date(data.submission.startedAt).getTime() + data.quiz.timeLimitMins * 60_000;
            assert.deepEqual(reopened.submission.autoSavedAnswers, accepted);
            assert.deepEqual(reopened.quiz.questions, initial.quiz.questions);
            assert.equal(reopened.submission.id, initial.submission.id);
            assert.equal(deadline(reopened), deadline(initial));
            Object.assign(report, { reopenedSameAttempt: true, snapshotAndOrderRestored: true,
                serverAcceptedAnswersRestored: true, unchangedDerivedDeadline: true, seededDiagramDisplayed: Boolean(diagram) });

            await page.getByRole('button', { name: 'Continue Quiz' }).click();
            const submitUrl = '**' + endpoint + '/submit';
            let committed = null;
            await page.route(submitUrl, async route => {
                const upstream = await route.fetch({ maxRetries: 0 });
                committed = upstream.status();
                await route.abort('connectionreset');
            }, { times: 1 });
            const submit = async () => {
                await page.getByRole('button', { name: 'Submit Quiz', exact: true }).filter({ visible: true }).first().click();
                await page.getByRole('button', { name: 'Submit', exact: true }).last().click();
            };
            await submit();
            await page.getByText('Submit failed. Please try again.').first().waitFor();
            assert.equal(committed, 200);
            const duplicate = page.waitForResponse(r => r.url().endsWith(endpoint + '/submit'));
            const receipt = page.waitForResponse(r => r.url().endsWith(endpoint + '/result'));
            await submit();
            report.duplicateSubmitHttp = (await duplicate).status();
            report.recoveredResultHttp = (await receipt).status();
            assert.equal(report.duplicateSubmitHttp, 400);
            assert.equal(report.recoveredResultHttp, 200);
            process.stdout.write(`M2_BROWSER_RESULT=${JSON.stringify(report)}\n`);
        });
    } finally {
        input.close();
    }
}

module.exports = { withLearnerBrowser };
if (require.main === module) {
    main().catch(err => { console.error(err.name + ': ' + err.message.split('\n')[0]); process.exitCode = 1; });
}
