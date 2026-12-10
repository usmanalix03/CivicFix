import { pool } from '../config/db.js';
import { env } from '../config/env.js';
import { uploadImageBuffer, destroyImage, extractPublicIdFromUrl } from '../services/cloudinary.service.js';
import { verifyJurisdiction } from '../services/region.service.js';
import {
  logUserAction,
  checkSpecificActionExists,
  isNearIssue,
  evaluateConsensus,
} from '../services/report.service.js';
import { notifyIssueParticipants, notifyRegionAdmins } from '../services/notification.service.js';
import { notifyRegionCitizens, notifyRegionAuthorities } from '../services/email.service.js';
import { hasValidImageSignature } from '../middleware/upload.js';
import { asyncHandler, HttpError, isValidUuid, parseCoordinates } from '../utils/validators.js';
import { cleanText } from '../utils/sanitize.js';
import { ISSUE_STATUSES } from '../utils/constants.js';

// ---------------------------------------------------------------------------
// LIKE / COMMENT
// ---------------------------------------------------------------------------

export const toggleLike = asyncHandler(async (req, res) => {
  const { id: nodeId } = req.params;
  if (!isValidUuid(nodeId)) throw new HttpError(400, 'Invalid issue id.');
  const { id: userId, regionId } = req.user;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const nodeRes = await client.query(
      'SELECT region_id, status FROM issue_nodes WHERE id = $1 FOR UPDATE',
      [nodeId],
    );
    if (nodeRes.rows.length === 0) throw new HttpError(404, 'Issue not found.');
    if (req.user.role !== 'SUPER_ADMIN' && String(nodeRes.rows[0].region_id) !== String(regionId)) {
      throw new HttpError(403, 'This issue is outside your jurisdiction.');
    }
    if (['RESOLVED', 'ARCHIVED'].includes(nodeRes.rows[0].status)) {
      throw new HttpError(400, 'This issue is closed.');
    }

    const likeRes = await client.query(
      'SELECT 1 FROM issue_likes WHERE issue_node_id = $1 AND user_id = $2',
      [nodeId, userId],
    );

    let isLiked;
    if (likeRes.rows.length > 0) {
      await client.query('DELETE FROM issue_likes WHERE issue_node_id = $1 AND user_id = $2', [nodeId, userId]);
      await client.query('UPDATE issue_nodes SET likes_count = GREATEST(likes_count - 1, 0) WHERE id = $1', [nodeId]);
      isLiked = false;
    } else {
      await client.query('INSERT INTO issue_likes (issue_node_id, user_id) VALUES ($1, $2)', [nodeId, userId]);
      await client.query('UPDATE issue_nodes SET likes_count = likes_count + 1 WHERE id = $1', [nodeId]);
      isLiked = true;
    }

    await client.query('COMMIT');
    res.status(200).json({ message: isLiked ? 'Issue liked.' : 'Like removed.', isLiked });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

export const addComment = asyncHandler(async (req, res) => {
  const { id: nodeId } = req.params;
  if (!isValidUuid(nodeId)) throw new HttpError(400, 'Invalid issue id.');
  const { content } = req.body || {};
  const { id: userId, regionId } = req.user;

  const safeContent = cleanText(content, 500);
  if (!safeContent) throw new HttpError(400, 'Comment content is required (max 500 characters).');

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const nodeRes = await client.query('SELECT region_id, status FROM issue_nodes WHERE id = $1 FOR UPDATE', [nodeId]);
    if (nodeRes.rows.length === 0) throw new HttpError(404, 'Issue not found.');
    if (req.user.role !== 'SUPER_ADMIN' && String(nodeRes.rows[0].region_id) !== String(regionId)) {
      throw new HttpError(403, 'This issue is outside your jurisdiction.');
    }
    if (['RESOLVED', 'ARCHIVED'].includes(nodeRes.rows[0].status)) {
      throw new HttpError(400, 'This issue is closed.');
    }

    const { rows } = await client.query(
      `INSERT INTO issue_comments (issue_node_id, user_id, content)
       VALUES ($1, $2, $3) RETURNING id, content, created_at`,
      [nodeId, userId, safeContent],
    );

    await client.query('COMMIT');
    res.status(201).json({ message: 'Comment added.', comment: rows[0] });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

// ---------------------------------------------------------------------------
// COMMUNITY MODERATION — CONFIRM_FIXED / FLAG_SPAM / STILL_EXISTS
// ---------------------------------------------------------------------------

export const submitAction = asyncHandler(async (req, res) => {
  const { id: nodeId } = req.params;
  if (!isValidUuid(nodeId)) throw new HttpError(400, 'Invalid issue id.');
  const { action, lat, lng } = req.body || {};
  const file = req.file;
  const { id: userId, role, regionId } = req.user;

  const validActions = ['CONFIRM_FIXED', 'FLAG_SPAM', 'STILL_EXISTS'];
  if (!validActions.includes(action)) throw new HttpError(400, 'Invalid action type.');
  if (action === 'FLAG_SPAM' && file) {
    throw new HttpError(400, 'Spam reports do not accept image uploads. An authority will review the issue.');
  }

  const isSuperAdmin = role === 'SUPER_ADMIN';
  const isAuthority = role === 'ADMIN' || role === 'SUPER_ADMIN';

  let coords = null;
  if (!isAuthority && ['CONFIRM_FIXED', 'STILL_EXISTS'].includes(action)) {
    coords = parseCoordinates(lat, lng);
    if (!coords) {
      throw new HttpError(400, 'Live GPS coordinates near the issue are required to verify.');
    }
    if (!(await verifyJurisdiction(regionId, coords.lat, coords.lng))) {
      throw new HttpError(403, 'Verification location is outside your registered civic jurisdiction.');
    }
  }

  let imageUrl = null;
  let imagePublicId = null;
  if (file) {
    if (!hasValidImageSignature(file.buffer)) {
      throw new HttpError(415, 'Invalid file type. Only authentic images (JPEG, PNG, WEBP) are allowed.');
    }
    try {
      const uploadResult = await uploadImageBuffer(file.buffer);
      imageUrl = uploadResult.url;
      imagePublicId = uploadResult.publicId;
    } catch {
      throw new HttpError(502, 'Image upload failed. Please try again.');
    }
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const nodeRes = await client.query(
      'SELECT region_id, status, density_score, title, COALESCE(verification_cycle, 1)::int AS verification_cycle FROM issue_nodes WHERE id = $1 FOR UPDATE',
      [nodeId],
    );
    if (nodeRes.rows.length === 0) throw new HttpError(404, 'Issue not found.');
    const node = nodeRes.rows[0];

    if (!isSuperAdmin && String(node.region_id) !== String(regionId)) {
      throw new HttpError(403, 'This issue is outside your authorized jurisdiction.');
    }
    if (['RESOLVED', 'ARCHIVED'].includes(node.status)) {
      throw new HttpError(400, `This issue is already ${node.status}.`);
    }
    if (node.status === ISSUE_STATUSES.CONTESTED) {
      throw new HttpError(400, 'This issue is contested and awaiting a citizen appeal.');
    }

    if (isAuthority && action === 'CONFIRM_FIXED' && node.status !== ISSUE_STATUSES.ACTIVE) {
      throw new HttpError(400, 'Only active issues can be marked as fixed by an authority.');
    }
    if (isAuthority && action === 'FLAG_SPAM') {
      throw new HttpError(400, 'Authorities review spam reports. Use “Mark as not found” if the complaint is invalid.');
    }

    // Sequential verification: citizens verify only during the authority-opened "Fixed" window.
    if (!isAuthority && ['CONFIRM_FIXED', 'STILL_EXISTS'].includes(action)) {
      if (node.status !== ISSUE_STATUSES.NEEDS_VERIFICATION) {
        throw new HttpError(403, 'You can only verify this issue after an authority marks it as fixed.');
      }
      if (!(await isNearIssue(client, nodeId, coords.lat, coords.lng, env.verificationRadiusMeters))) {
        throw new HttpError(403, 'You must be within 1 km of the issue location to verify it.');
      }
    }

    const activeCycle =
      isAuthority && action === 'CONFIRM_FIXED'
        ? node.verification_cycle + 1
        : node.verification_cycle;

    if (!isAuthority && (await checkSpecificActionExists(client, nodeId, userId, action, activeCycle))) {
      throw new HttpError(409, 'You have already recorded this action on this issue.');
    }

    let updatedStatus = node.status;

    if (action === 'CONFIRM_FIXED') {
      if (isAuthority) {
        // Authority says "fixed" -> open a fresh community verification cycle.
        await client.query(
          `UPDATE issue_nodes
           SET status = 'NEEDS_VERIFICATION',
               verification_started_at = CURRENT_TIMESTAMP,
               verification_cycle = $2,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [nodeId, activeCycle],
        );
        await logUserAction(client, nodeId, userId, action, imageUrl, imageUrl ? [imageUrl] : [], activeCycle);
        updatedStatus = ISSUE_STATUSES.NEEDS_VERIFICATION;
        await notifyIssueParticipants(
          client,
          nodeId,
          'VERIFICATION_REQUESTED',
          'Authority marked the issue as fixed',
          `The authority marked "${node.title}" as fixed. Verify it on the ground so the community can close it.`,
          userId,
        );
      } else {
        await logUserAction(client, nodeId, userId, action, imageUrl, imageUrl ? [imageUrl] : [], activeCycle);
        updatedStatus = (await evaluateConsensus(client, nodeId)) || updatedStatus;
      }
    } else if (action === 'STILL_EXISTS') {
      await logUserAction(client, nodeId, userId, action, imageUrl, imageUrl ? [imageUrl] : [], activeCycle);
      updatedStatus = (await evaluateConsensus(client, nodeId)) || updatedStatus;
    } else if (action === 'FLAG_SPAM') {
      await logUserAction(client, nodeId, userId, action, null, [], activeCycle);
      await client.query('UPDATE issue_nodes SET flag_count = flag_count + 1 WHERE id = $1', [nodeId]);
      await notifyRegionAdmins(
        client,
        node.region_id,
        'SPAM_REPORTED',
        'Community spam review requested',
        `A citizen flagged "${node.title}" as possible spam. Review the evidence and use “Mark as not found” only if the complaint is invalid.`,
        `/admin/issue/${nodeId}`,
      );
    }

    if (updatedStatus === ISSUE_STATUSES.RESOLVED) {
      await notifyIssueParticipants(
        client,
        nodeId,
        'ISSUE_RESOLVED',
        'Issue resolved by citizen consensus',
        `"${node.title}" was verified as fixed by the community. Thank you for your civic contribution.`,
      );
    } else if (updatedStatus === ISSUE_STATUSES.ACTIVE && node.status === ISSUE_STATUSES.NEEDS_VERIFICATION) {
      await notifyIssueParticipants(
        client,
        nodeId,
        'VERIFICATION_REJECTED',
        'Citizens report the issue still exists',
        `"${node.title}" was verified as still existing by the community and returned to the active queue.`,
      );
    }

    await client.query('COMMIT');

    const issueRegionId = node.region_id;
    if (action === 'CONFIRM_FIXED' && isAuthority) {
      notifyRegionCitizens(
        pool,
        issueRegionId,
        'Verify a reported fix',
        `The authority marked "${node.title}" as fixed. Verify it on the ground so the community can close it.`,
      ).catch(() => {});
    }
    if (updatedStatus === ISSUE_STATUSES.RESOLVED) {
      notifyRegionCitizens(
        pool,
        issueRegionId,
        `Issue ${updatedStatus.toLowerCase()}`,
        `"${node.title}" was ${updatedStatus.toLowerCase()} by the community.`,
      ).catch(() => {});
    }
    if (updatedStatus !== node.status) {
      notifyRegionAuthorities(
        pool,
        issueRegionId,
        `Issue status updated: ${updatedStatus.toLowerCase()}`,
        `"${node.title}" changed from ${node.status.toLowerCase()} to ${updatedStatus.toLowerCase()}.`,
      ).catch(() => {});
    }

    res.status(200).json({ message: 'Action recorded successfully.', status: updatedStatus, imageUrl });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (imagePublicId) await destroyImage(imagePublicId);
    if (err.code === '23505') {
      throw new HttpError(409, 'You have already recorded this action on this issue.');
    }
    throw err;
  } finally {
    client.release();
  }
});

// ---------------------------------------------------------------------------
// OWNER EDIT / SMART DELETE
// ---------------------------------------------------------------------------

export const updateIssue = asyncHandler(async (req, res) => {
  const { id: nodeId } = req.params;
  if (!isValidUuid(nodeId)) throw new HttpError(400, 'Invalid issue id.');
  const { description } = req.body || {};
  const { id: userId } = req.user;

  const safeDescription = description ? cleanText(description, 1000) : null;
  if (!safeDescription) {
    throw new HttpError(400, 'Provide a description to update.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const nodeRes = await client.query('SELECT status FROM issue_nodes WHERE id = $1 FOR UPDATE', [nodeId]);
    if (nodeRes.rows.length === 0) throw new HttpError(404, 'Issue not found.');
    if (['RESOLVED', 'ARCHIVED'].includes(nodeRes.rows[0].status)) {
      throw new HttpError(403, `Cannot edit an issue that is already ${nodeRes.rows[0].status}.`);
    }

    const ownerRes = await client.query(
      'SELECT user_id FROM issue_reports WHERE issue_node_id = $1 AND action_type = $2 ORDER BY created_at LIMIT 1',
      [nodeId, 'INITIAL_REPORT'],
    );
    if (ownerRes.rows.length === 0 || String(ownerRes.rows[0].user_id) !== String(userId)) {
      throw new HttpError(403, 'Only the original reporter can edit this issue.');
    }

    await client.query(
      'UPDATE issue_nodes SET description = COALESCE($1, description), updated_at = CURRENT_TIMESTAMP WHERE id = $2',
      [safeDescription, nodeId],
    );

    await client.query('COMMIT');
    res.status(200).json({ message: 'Issue updated successfully.' });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

export const deleteIssue = asyncHandler(async (req, res) => {
  const { id: nodeId } = req.params;
  if (!isValidUuid(nodeId)) throw new HttpError(400, 'Invalid issue id.');
  const { id: userId } = req.user;

  const client = await pool.connect();
  let urlsToDelete = [];
  try {
    await client.query('BEGIN');

    const nodeRes = await client.query('SELECT density_score FROM issue_nodes WHERE id = $1 FOR UPDATE', [nodeId]);
    if (nodeRes.rows.length === 0) throw new HttpError(404, 'Issue not found.');

    const ownerRes = await client.query(
      'SELECT user_id, id AS report_id FROM issue_reports WHERE issue_node_id = $1 AND action_type = $2 ORDER BY created_at LIMIT 1',
      [nodeId, 'INITIAL_REPORT'],
    );
    if (ownerRes.rows.length === 0 || String(ownerRes.rows[0].user_id) !== String(userId)) {
      throw new HttpError(403, 'Only the original reporter can delete this issue.');
    }

    const density = parseInt(nodeRes.rows[0].density_score, 10);

    if (density <= 1) {
      const mediaRes = await client.query(
        'SELECT image_url, proof_images FROM issue_reports WHERE issue_node_id = $1',
        [nodeId],
      );
      urlsToDelete = mediaRes.rows.flatMap((r) => [r.image_url, ...(r.proof_images || [])]).filter(Boolean);

      await client.query('DELETE FROM issue_nodes WHERE id = $1', [nodeId]);
      await client.query('COMMIT');

      const publicIds = [...new Set(urlsToDelete.map(extractPublicIdFromUrl).filter(Boolean))];
      await Promise.allSettled(publicIds.map((pid) => destroyImage(pid)));

      return res.status(200).json({ message: 'Complaint deleted entirely from the map.' });
    }

    // Smart withdrawal: the community has rallied — remove the user, keep the pin.
    await client.query('DELETE FROM issue_reports WHERE id = $1', [ownerRes.rows[0].report_id]);
    await client.query(
      'UPDATE issue_nodes SET density_score = GREATEST(density_score - 1, 1) WHERE id = $1',
      [nodeId],
    );
    await client.query('COMMIT');
    res.status(200).json({ message: 'You were removed from this complaint; it remains active for the community.' });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});
