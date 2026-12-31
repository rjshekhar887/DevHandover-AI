import { Router } from 'express';
import {
  demoLogin,
  getAuthConfig,
  getCurrentUser,
  initiateGitHubLogin,
  logout,
} from '../controllers/authController';
import { requireAuth } from '../middleware/auth';
import { authRateLimiter } from '../middleware/rateLimit';

const router = Router();

router.get('/config', getAuthConfig);
router.get('/github', authRateLimiter, initiateGitHubLogin);
router.get('/me', requireAuth, getCurrentUser);
router.post('/logout', logout);
router.post('/demo-login', authRateLimiter, demoLogin);

export default router;
