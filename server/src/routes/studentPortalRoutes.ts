import { requireLearnerSession, learnerSessionClaims, revokeLearnerSession } from '../services/learnerSessionService';
import { prisma } from '../prisma';
import express from 'express';
import { loginStudent, verifyStudentLoginOtp, selectStudentAccount, lookupPublicStudent, registerPublicQuiz, getPublicQuizInfo, getStudentDashboard, getInstituteBranding, getStudentQuizzes, startOnlineQuiz, autosaveOnlineQuiz, logQuizCheatingEvent, submitOnlineQuiz, getOnlineQuizResult, sendQuizHeartbeat } from '../controllers/studentPortalController';
import { studentLoginLimiter, quizActivityLimiter, studentPortalLimiter } from '../middleware/security';

import { studentLearningRoutes } from './learningLibraryRoutes';
import assessmentDeliveryRoutes from './assessmentDeliveryRoutes';
import { assessmentDeliveryEnabled, DeliveryError } from '../services/assessmentDeliveryContract';

const router = express.Router();

// Apply general limiter to all student portal routes
router.use(studentPortalLimiter);

router.get('/branding/:slug', getInstituteBranding); // public — no auth
router.get('/quizzes/:id/info-public', getPublicQuizInfo); // public
router.post('/quizzes/:id/lookup-public', lookupPublicStudent); // public — phone lookup
router.post('/quizzes/:id/register-public', registerPublicQuiz); // public
router.post('/login', studentLoginLimiter, loginStudent);
router.post('/verify-login-otp', studentLoginLimiter, verifyStudentLoginOtp);
router.post('/select-account', studentLoginLimiter, selectStudentAccount);
router.use(requireLearnerSession);
router.use('/intelligence/v1', studentLearningRoutes);
if (assessmentDeliveryEnabled()) router.use(assessmentDeliveryRoutes);
router.post('/logout', async (req, res) => {
    try {
        await revokeLearnerSession(prisma, learnerSessionClaims(req.headers.authorization));
        res.status(204).end();
    } catch (error) {
        if (error instanceof DeliveryError && error.status === 401) {
            res.status(401).json({ code: 'UNAUTHORIZED' });
        } else {
            res.status(503).json({ code: 'SESSION_UNAVAILABLE' });
        }
    }
});
router.get('/dashboard', getStudentDashboard);
router.get('/quizzes', getStudentQuizzes);
router.post('/quizzes/:id/start', quizActivityLimiter, startOnlineQuiz);
router.patch('/quizzes/:id/autosave', quizActivityLimiter, autosaveOnlineQuiz);
router.post('/quizzes/:id/heartbeat', quizActivityLimiter, sendQuizHeartbeat);
router.post('/quizzes/:id/cheating-events', quizActivityLimiter, logQuizCheatingEvent);
router.post('/quizzes/:id/submit', quizActivityLimiter, submitOnlineQuiz);
router.get('/quizzes/:id/result', getOnlineQuizResult);

export default router;
