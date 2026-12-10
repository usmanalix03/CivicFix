import { Router } from 'express';
import { authenticateToken, requireRole } from '../middleware/auth.js';
import {
  getAdminFeed,
  getAdminStats,
  getAdminIssueDetails,
  markIssueNotFound,
  getSuperRegions,
  updateRegionParent,
  getSuperUsers,
  updateUserStatus,
} from '../controllers/admin.controller.js';

const router = Router();

router.use(authenticateToken, requireRole('ADMIN', 'SUPER_ADMIN'));

router.get('/stats', getAdminStats);
router.get('/issues', getAdminFeed);
router.get('/issues/:id', getAdminIssueDetails);
router.post('/issues/:id/not-found', markIssueNotFound);

// Super Admin governance
router.get('/super/regions', requireRole('SUPER_ADMIN'), getSuperRegions);
router.put('/super/regions/:id/parent', requireRole('SUPER_ADMIN'), updateRegionParent);
router.get('/super/users', requireRole('SUPER_ADMIN'), getSuperUsers);
router.patch('/super/users/:id/status', requireRole('SUPER_ADMIN'), updateUserStatus);

export default router;
