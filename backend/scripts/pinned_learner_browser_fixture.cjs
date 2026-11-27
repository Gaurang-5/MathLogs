const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { withLearnerBrowser } = require('./learner_browser_fixture.cjs');

async function expectResponse(wait, status) {
    const response = await wait;
    assert.equal(response.status(), status, new URL(response.url()).pathname);
    return response.json();
}

async function runPinnedLearnerBrowser(options) {
    const { slug, quiz, legacy, attempt, phone, cutoff, answers, originalPrompt, originalDiagram,
        replacementPrompt, replacementCutoff, staleWriter, shortToken, freshToken, takeOtp, replaceAndBreakPin, corruptPin, restorePin } = options;
    assert(/^fixture-m2-browser-[a-z0-9-]+$/.test(slug));
    return withLearnerBrowser({ ...options, recovery: true, pinned: true }, async (context, origin, report) => {
        const portal = `${origin}/${slug}/student`;
        const quizUrl = `${portal}/quiz/${quiz}`;
        const quizApi = `/api/student-portal/quizzes/${quiz}`;
        const attempts = `${quizApi}/attempts`;
        const recover = `${attempts}/${attempt}/recover`;
        const receiptPath = `${attempts}/${attempt}/receipt`;
        const operations = `${attempts}/${attempt}/operations`;
        const tokenKey = `student_token_${slug}`;
        const page = await context.newPage();
        const matches = (response, path, method = 'GET') => new URL(response.url()).pathname === path &&
            response.request().method() === method;
        const wait = (tab, path, method) => tab.waitForResponse(response => matches(response, path, method));
        const assessmentWrites = [];
        let resultRequests = 0;
        page.on('request', request => {
            const pathname = new URL(request.url()).pathname;
            if (pathname === quizApi + '/result') resultRequests++;
            if (pathname.startsWith(quizApi) && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method())) {
                assessmentWrites.push(pathname);
            }
        });
        const setToken = (tab, token) => tab.evaluate(({ key, access }) => localStorage.setItem(key, access), { key: tokenKey, access: token });
        const bear = token => ({ Authorization: `Bearer ${token}` });
        const openQuiz = (tab, url, path, expected) => {
            const response = wait(tab, path);
            return tab.goto(url).then(() => expectResponse(response, expected));
        };
        const continueQuiz = tab => tab.getByRole('button', { name: 'Continue Quiz', exact: true }).click();
        const showOriginal = async () => {
            await page.getByText(originalPrompt, { exact: false }).filter({ visible: true }).waitFor();
            const image = page.getByAltText(originalDiagram);
            await image.waitFor();
            assert(await image.evaluate(element => element instanceof HTMLImageElement && element.src.startsWith('blob:')));
        };
        const assertOriginal = state => {
            assert.equal(state.submission.id, attempt);
            assert.equal(state.submission.deadlineAt, cutoff);
            assert.equal(state.submission.answerRevision, 1);
            assert.equal(state.submission.canWrite, false);
            assert.deepEqual(state.submission.autoSavedAnswers, answers);
            assert.equal(state.quiz.questions[0].questionText, originalPrompt);
            assert.deepEqual(state.quiz.questions[0].optionIds, ['option-b', 'option-a']);
        };

        await page.goto(portal);
        await page.getByPlaceholder('Enter 10-digit number').waitFor();
        const expired = shortToken();
        await setToken(page, expired);
        assertOriginal(await openQuiz(page, quizUrl, attempts + '/current', 200));
        await continueQuiz(page);
        await showOriginal();
        const initialTakeover = wait(page, operations, 'POST');
        await page.getByRole('button', { name: 'Use this tab' }).click();
        assert.equal((await expectResponse(initialTakeover, 200)).writerGeneration, 2);
        await page.getByRole('button', { name: 'Use this tab' }).waitFor({ state: 'hidden' });
        await page.route('**' + operations, route => route.request().postDataJSON().kind === 'answers'
            ? route.abort('connectionreset') : route.continue());
        await page.getByRole('button', { name: 'B A', exact: true }).click();
        await page.getByRole('button', { name: /^(Submit Quiz|Submit)$/ }).filter({ visible: true }).first().click();
        await page.getByRole('dialog', { name: 'Confirm Submission' }).getByRole('button', { name: 'Submit', exact: true }).click();
        await page.waitForFunction(() => Object.keys(sessionStorage).some(key => key.startsWith('pinned_quiz_draft_v1:') &&
            JSON.parse(sessionStorage.getItem(key)).pendingSave));
        const unsentBeforeOtp = await page.evaluate(() => {
            const key = Object.keys(sessionStorage).find(key => key.startsWith('pinned_quiz_draft_v1:'));
            return JSON.parse(sessionStorage.getItem(key));
        });
        assert.equal(Object.values(unsentBeforeOtp.answers)[0], 'option-a');
        await page.getByRole('heading', { name: 'Sign in to continue your quiz' }).waitFor({ timeout: 25_000 });
        assert.equal(await page.getByAltText(originalDiagram).count(), 0);
        assert.equal((await context.request.get(origin + recover, { headers: bear(expired) })).status(), 401);

        await page.unroute('**' + operations);
        await page.getByRole('button', { name: 'Sign in with OTP' }).click();
        await page.getByPlaceholder('Enter 10-digit number').fill(phone);
        const send = wait(page, '/api/student-portal/login', 'POST');
        await page.getByRole('button', { name: 'Send WhatsApp OTP' }).click();
        assert.equal((await send).status(), 200);
        const otp = takeOtp();
        const digits = page.locator('form input[inputmode="numeric"]');
        for (let i = 0; i < otp.length; i++) await digits.nth(i).fill(otp[i]);
        await replaceAndBreakPin();
        const verified = wait(page, '/api/student-portal/verify-login-otp', 'POST');
        const broken = wait(page, recover);
        await page.getByRole('button', { name: 'Verify & Continue' }).click();
        const learner = (await expectResponse(verified, 200)).token;
        assert.deepEqual(await expectResponse(broken, 409), { code: 'ATTEMPT_CONTENT_UNAVAILABLE' });
        await page.getByRole('heading', { name: 'Unable to recover this attempt' }).waitFor();
        assert.equal(await page.getByAltText(originalDiagram).count(), 0);

        corruptPin();
        const corrupted = wait(page, recover);
        await page.reload();
        assert.deepEqual(await expectResponse(corrupted, 409), { code: 'ATTEMPT_CONTENT_UNAVAILABLE' });
        await page.getByRole('heading', { name: 'Unable to recover this attempt' }).waitFor();
        assert.equal(await page.getByAltText(originalDiagram).count(), 0);

        restorePin();
        const retry = wait(page, recover);
        await page.reload();
        assertOriginal(await expectResponse(retry, 200));
        await continueQuiz(page);
        await showOriginal();
        await page.getByText('This tab is read-only.', { exact: false }).waitFor();
        await page.getByRole('heading', { name: 'Unsent answers recovered' }).waitFor();
        const unsentAfterOtp = await page.evaluate(() => {
            const key = Object.keys(sessionStorage).find(key => key.startsWith('pinned_quiz_draft_v1:'));
            return JSON.parse(sessionStorage.getItem(key));
        });
        assert.equal(unsentAfterOtp.pendingSave.operationId, unsentBeforeOtp.pendingSave.operationId);
        assert.deepEqual(unsentAfterOtp.answers, unsentBeforeOtp.answers);

        const takeover = wait(page, operations, 'POST');
        const taken = page.waitForResponse(async response => matches(response, recover) &&
            response.status() === 200 && (await response.json()).submission?.canWrite === true);
        await page.getByRole('button', { name: 'Use this tab' }).click();
        assert.deepEqual(await expectResponse(takeover, 200), { answerRevision: 1, writerGeneration: 3 });
        assert.equal((await expectResponse(taken, 200)).submission.canWrite, true);
        await page.getByRole('button', { name: 'Use this tab' }).waitFor({ state: 'hidden' });
        await page.getByRole('button', { name: 'Keep accepted answers' }).click();
        const stale = await context.request.post(origin + operations, { headers: bear(learner), data: {
            kind: 'answers', operationId: randomUUID(), writerKey: staleWriter, generation: 1, revision: 1, answers: {},
        } });
        assert.equal(stale.status(), 409);
        assert.deepEqual(await stale.json(), { code: 'ATTEMPT_WRITER_CONFLICT' });

        let receipt;
        let submissions = 0;
        await page.route('**' + operations, async route => {
            const data = route.request().postDataJSON();
            if (data.kind !== 'submit') return route.continue();
            submissions++;
            const [first, duplicate] = await Promise.all([
                route.fetch({ timeout: 8_000 }),
                context.request.post(origin + operations, { headers: bear(learner), data, timeout: 8_000 }),
            ]);
            assert.equal(first.status(), 200);
            assert.equal(duplicate.status(), 200);
            receipt = (await first.json()).receipt;
            assert.deepEqual(await duplicate.json(), { receipt });
            const conflict = await context.request.post(origin + operations, {
                headers: bear(learner), data: { ...data, operationId: randomUUID() },
            });
            assert.equal(conflict.status(), 409);
            assert.deepEqual(await conflict.json(), { code: 'ATTEMPT_FINALIZED' });
            corruptPin();
            await route.abort('connectionreset');
        });
        const afterLoss = wait(page, receiptPath);
        // Observe immediately so a failure during the preceding UI action is not
        // reported as an unrelated unhandled rejection.
        void afterLoss.catch(() => {});
        await page.getByRole('button', { name: /^(Submit Quiz|Submit)$/ }).filter({ visible: true }).first().click();
        await page.getByRole('dialog', { name: 'Confirm Submission' }).getByRole('button', { name: 'Submit', exact: true }).click();
        const recovered = await expectResponse(afterLoss, 200);
        assert(receipt);
        assert.equal(submissions, 1);
        assert.deepEqual(recovered.receipt, receipt);
        assert.equal(receipt.answerRevision, 1);
        assert.deepEqual(Object.keys(recovered), ['receipt']);
        await page.getByRole('heading', { name: 'Quiz submitted' }).waitFor();
        await page.getByText('Receipt ' + receipt.id, { exact: true }).waitFor();

        const reopened = wait(page, recover);
        const reopenedReceipt = wait(page, receiptPath);
        await page.reload();
        assert.deepEqual(await expectResponse(reopened, 409), { code: 'ATTEMPT_CONTENT_UNAVAILABLE' });
        assert.deepEqual((await expectResponse(reopenedReceipt, 200)).receipt, receipt);
        await page.getByText('Receipt ' + receipt.id, { exact: true }).waitFor();
        assert.equal(resultRequests, 0);

        const receiptTab = await context.newPage();
        const terminal = await openQuiz(receiptTab, quizUrl, attempts + '/current', 200);
        assert.deepEqual(terminal, { deliveryVersion: 1, receipt });
        await receiptTab.getByText('Receipt ' + receipt.id, { exact: true }).waitFor();
        await receiptTab.close();

        const fresh = await context.newPage();
        await fresh.goto(portal);
        await setToken(fresh, freshToken());
        const preview = await openQuiz(fresh, quizUrl, attempts + '/current', 200);
        assert.equal(preview.submission, null);
        assert.equal(preview.quiz.availableUntil, replacementCutoff);
        const start = wait(fresh, attempts + '/start', 'POST');
        await fresh.getByRole('button', { name: 'Start Quiz', exact: true }).click();
        await fresh.getByRole('dialog', { name: 'Start quiz now?' }).getByRole('button', { name: 'Start Quiz', exact: true }).click();
        const newAttempt = await expectResponse(start, 200);
        assert.notEqual(newAttempt.submission.id, attempt);
        assert.equal(newAttempt.submission.deadlineAt, replacementCutoff);
        assert.equal(newAttempt.submission.answerRevision, 0);
        assert.equal(newAttempt.quiz.questions[0].questionText, replacementPrompt);

        await fresh.route('**' + attempts + '/' + newAttempt.submission.id + '/operations', route =>
            route.request().postDataJSON().kind === 'answers' ? route.abort('connectionreset') : route.continue());
        await fresh.getByRole('button', { name: 'B A', exact: true }).click();
        await fresh.waitForFunction(() => Object.keys(sessionStorage).some(key => key.startsWith('pinned_quiz_draft_v1:')));
        await fresh.reload();
        await continueQuiz(fresh);
        await fresh.getByRole('heading', { name: 'Unsent answers recovered' }).waitFor();
        assert(await fresh.getByRole('button', { name: 'Restore unsent answers' }).isDisabled());
        await fresh.getByRole('button', { name: 'Use this tab' }).click();
        await fresh.getByRole('button', { name: 'Use this tab' }).waitFor({ state: 'hidden' });
        await fresh.getByRole('button', { name: 'Restore unsent answers' }).click();
        await fresh.unroute('**' + attempts + '/' + newAttempt.submission.id + '/operations');
        const savedDraft = fresh.waitForResponse(response => matches(response,
            attempts + '/' + newAttempt.submission.id + '/operations', 'POST') && response.request().postDataJSON().kind === 'answers');
        await fresh.getByRole('button', { name: /^(Submit Quiz|Submit)$/ }).filter({ visible: true }).first().click();
        await fresh.getByRole('dialog', { name: 'Confirm Submission' }).getByRole('button', { name: 'Submit', exact: true }).click();
        assert.equal((await expectResponse(savedDraft, 200)).answerRevision, 1);
        await fresh.getByRole('heading', { name: 'Quiz submitted' }).waitFor();
        const acceptedDraft = await context.request.get(origin + attempts + '/' + newAttempt.submission.id + '/recover',
            { headers: bear(freshToken()) });
        assert.deepEqual(Object.values((await acceptedDraft.json()).submission.autoSavedAnswers), ['option-a']);

        const legacyApi = `/api/student-portal/quizzes/${legacy}`;
        const legacyProbe = wait(fresh, legacyApi + '/attempts/current');
        const legacyPreview = wait(fresh, legacyApi + '/start', 'POST');
        await fresh.goto(`${portal}/quiz/${legacy}`);
        assert.deepEqual(await expectResponse(legacyProbe, 200), { deliveryVersion: null });
        const legacyState = await expectResponse(legacyPreview, 200);
        assert.equal(legacyState.quiz.title, 'Synthetic legacy quiz');
        assert.equal(legacyState.submission, null);
        await fresh.getByRole('button', { name: 'Start Quiz', exact: true }).click();
        const legacyStart = wait(fresh, legacyApi + '/start', 'POST');
        await fresh.getByRole('dialog', { name: 'Start quiz now?' }).getByRole('button', { name: 'Start Quiz', exact: true }).click();
        assert((await expectResponse(legacyStart, 200)).submission.id);
        await fresh.getByText('Synthetic legacy question', { exact: false }).filter({ visible: true }).waitFor();

        return { ...report, expiredActiveAccess: true, sameLearnerReauthenticated: true, recoveryReadOnly: true,
            missingAndCorruptPinUi: true, originalPublicationAndCutoffPreserved: true, staleTabWriteRejected: true,
            concurrentSubmitSameReceipt: true, lostResponseReceiptRecovered: true, receiptRestoredOnReload: true,
            unsentAnswersSurviveOtp: true, pendingOperationPreserved: true, draftReloadExplicitRestore: true, receiptSurvivesUnavailableContent: true, freshTabReceiptWithoutContent: true,
            freshLearnerReceivedReplacement: true, legacyPreviewAndStart: true, receiptId: receipt.id };
    });
}

module.exports = { runPinnedLearnerBrowser };
