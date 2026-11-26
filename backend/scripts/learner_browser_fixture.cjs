// Acceptance against the actual Vite client and the existing Express student handlers.
const assert = require('node:assert/strict');
const path = require('node:path');
const readline = require('node:readline/promises');
const { pathToFileURL } = require('node:url');

async function main() {
    const input = readline.createInterface({ input: process.stdin });
    const lines = input[Symbol.asyncIterator]();
    const { express, slug, quiz, expiredBearer, phone, diagram, playwright, chromium } = JSON.parse((await lines.next()).value);
    const api = new URL(express);
    assert(api.protocol === 'http:' && api.hostname === '127.0.0.1' && !api.username && !api.password);
    assert(/^fixture-m2-[a-z0-9-]+$/.test(slug));
    const root = path.resolve(__dirname, '../../client');
    const { createServer } = await import(pathToFileURL(path.join(root, 'node_modules/vite/dist/node/index.js')));
    const web = await createServer({ root, server: { host: '127.0.0.1', port: 0,
        proxy: { '/api': { target: api.origin, changeOrigin: true }, '/s/': { target: api.origin } } } });
    try {
        await web.listen();
        const origin = `http://127.0.0.1:${web.httpServer.address().port}`;
        const browser = await require(playwright).chromium.launch({ executablePath: chromium, headless: true });
        try {
            const context = await browser.newContext({ serviceWorkers: 'block' });
            const report = { externalRequestsBlocked: 0 };
            await context.route('**/*', async route => {
                const url = new URL(route.request().url());
                if (url.origin === origin || url.protocol === 'data:') return route.continue();
                report.externalRequestsBlocked++;
                return route.abort();
            });
            const page = await context.newPage();
            const rootUrl = `${origin}/${slug}/student`;
            const attemptUrl = `${rootUrl}/quiz/${quiz}`;
            const endpoint = `/api/student-portal/quizzes/${quiz}`;
            const tokenKey = `student_token_${slug}`;
            const preview = () => page.waitForResponse(r => r.url().endsWith(endpoint + '/start'));
            await page.goto(rootUrl);
            await page.evaluate(({ key, token }) => localStorage.setItem(key, token), { key: tokenKey, token: expiredBearer });
            const withExpired = preview();
            await page.goto(attemptUrl);
            report.expiredAttemptHttp = (await withExpired).status();
            assert([401, 403].includes(report.expiredAttemptHttp));

            await page.goto(rootUrl);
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
            await page.getByRole('button', { name: 'Verify & Continue' }).click();
            const verified = await verify;
            assert.equal(verified.status(), 200);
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
        } finally {
            await browser.close();
        }
    } finally {
        await web.close();
        input.close();
    }
}

main().catch(err => { console.error(err.name + ': ' + err.message.split('\n')[0]); process.exitCode = 1; });
