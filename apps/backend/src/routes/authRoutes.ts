import { Router } from 'express';
import {
  demoLogin,
  getAuthConfig,
  getCurrentUser,
  initiateGitHubLogin,
  logout,
} from '../controllers/authController';
import { requireAuth } from '../middleware/auth';

const router = Router();

router.get('/config', getAuthConfig);
router.get('/github', initiateGitHubLogin);
router.get('/me', requireAuth, getCurrentUser);
router.post('/logout', logout);
router.post('/demo-login', demoLogin);

export default router;
