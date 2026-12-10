import { pool } from '../config/db.js';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { verifyTurnstile } from '../services/turnstile.service.js';
import { analyzeReportEvidence, verifyAppealEvidence } from '../services/vision.service.js';
import { uploadImageBuffer, destroyImage } from '../services/cloudinary.service.js';
import { getH3Index, getNeighborCells } from '../services/h3.service.js';
import { verifyJurisdiction } from '../services/region.service.js';
import {
  findActiveNode,
  incrementNodeDensity,
  createNewNode,
  logUserAction,
  checkSpecificActionExists,
  checkSpatialRateLimit,
  isNearIssue,
} from '../services/report.service.js';
import { notifyRegionAdmins } from '../services/notification.service.js';
import { notifyRegionCitizens, notifyRegionAuthorities } from '../services/email.service.js';
import { hasValidImageSignature } from '../middleware/upload.js';
import { asyncHandler, HttpError, parseCoordinates, isValidUuid } from '../utils/validators.js';
import { cleanText, cleanTitle } from '../utils/sanitize.js';
import { ISSUE_STATUSES, ACTION_TYPES, CIVIC_CATEGORIES } from '../utils/constants.js';

const buildManualAiFallback = (body) => {
  const category = cleanText(body?.category, 50);
  const title = cleanTitle(body?.title);
  const description = body?.description
    ? cleanText(body.description, 1000)
    : 'Submitted manually while automated AI inspection was unavailable.';

  if (!category || !CIVIC_CATEGORIES.includes(category) || !title) {
    return null;
  }

  return {
    isValid: true,
    category,
    title,
    description,
    dynamicMessage: 'Thank you for reporting this issue. Local authorities have been notified.',
    aiUnverified: true,
  };
};

// ---------------------------------------------------------------------------
// CREATE REPORT — the full ingestion pipeline
// ---------------------------------------------------------------------------

export const createReport = asyncHandler(async (req, res) => {
  const { lat, lng, turnstileToken, website, locationSource } = req.body || {};
  const files = req.files || [];
  const { id: userId, regionId } = req.user;

  // Honeypot — humans never fill this hidden field.
  if (website) throw new HttpError(400, 'Invalid request.');

  if (files.length < 2 || lat === undefined || lng === undefined) {
    throw new HttpError(400, 'At least two proof photos and an issue location are required.');
  }
  if (!['UPLOAD', 'CAMERA'].includes(locationSource)) {
    throw new HttpError(400, 'Location must come from an uploaded-photo map pin or a live camera capture.');
  }
  if (files.some((file, index) => files.slice(0, index).some((other) => file.buffer.equals(other.buffer)))) {
    throw new HttpError(400, 'Upload distinct proof photos of the issue.');
  }
  for (const f of files) {
    if (!hasValidImageSignature(f.buffer)) {
      throw new HttpError(415, 'Invalid file type. Only authentic images (JPEG, PNG, WEBP) are allowed.');
    }
  }

  const coords = parseCoordinates(lat, lng);
  if (!coords) throw new HttpError(400, 'Invalid coordinates.');

  const isBotFree = await verifyTurnstile(turnstileToken);
  if (!isBotFree) throw new HttpError(403, 'Failed bot validation. Please retry.');

  // Zero-trust authorization: the coordinate must fall inside the user's jurisdiction.
  const isAuthorized = await verifyJurisdiction(regionId, coords.lat, coords.lng);
  if (!isAuthorized) {
    throw new HttpError(403, 'These coordinates are outside your authorized civic jurisdiction.');
  }

  const centerH3Index = getH3Index(coords.lat, coords.lng);
  const kRingHexagons = getNeighborCells(centerH3Index, 1);

  // Tier-2 spatial velocity rate limiting (pre-check; definitive check in txn).
  const alreadyRecent = await checkSpatialRateLimit(pool, userId, kRingHexagons, env.spatialRateLimitHours);
  if (alreadyRecent) {
    throw new HttpError(429, `You already reported in this area within the last ${env.spatialRateLimitHours}h.`);
  }

  // --- AI inspection of every submitted evidence photo (with validated manual fallback) ---
  let aiResult;
  let aiUnavailable = false;
  try {
    aiResult = await analyzeReportEvidence(files);
    if (!aiResult.isValid) {
      throw new HttpError(422, aiResult.reason || 'The submitted photos do not form valid evidence of one civic issue.');
    }
  } catch (err) {
    if (err.code !== 'AI_UNAVAILABLE') throw err;
    const manual = buildManualAiFallback(req.body);
    if (!manual) throw err;
    aiResult = manual;
    aiUnavailable = true;
  }

  // --- Image storage (upload every proof photo) ---
  const uploadedPublicIds = [];
  const imageUrls = [];
  try {
    for (const f of files) {
      const uploadResult = await uploadImageBuffer(f.buffer);
      uploadedPublicIds.push(uploadResult.publicId);
      imageUrls.push(uploadResult.url);
    }
    aiResult.imageUrl = imageUrls[0];
  } catch (err) {
    logger.error('Cloudinary upload failed:', err.message);
    await Promise.all(uploadedPublicIds.map((pid) => destroyImage(pid)));
    throw new HttpError(502, 'Image upload failed. Please try again.');
  }

  // --- H3 clustering & DAG transition (transactional) ---
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Definitive velocity check inside the transaction.
    const rateLimited = await checkSpatialRateLimit(client, userId, kRingHexagons, env.spatialRateLimitHours);
    if (rateLimited) {
      await client.query('ROLLBACK');
      await Promise.all(uploadedPublicIds.map((pid) => destroyImage(pid)));
      throw new HttpError(429, `You already reported in this area within the last ${env.spatialRateLimitHours}h.`);
    }

    const existing = await findActiveNode(client, kRingHexagons, aiResult.category, regionId, coords.lat, coords.lng);

    let nodeId;
    let nodeStatus;
    if (existing) {
      nodeId = existing.id;
      await incrementNodeDensity(client, nodeId);
      if (existing.status === ISSUE_STATUSES.NEEDS_VERIFICATION) {
        await client.query(
          `UPDATE issue_nodes
           SET status = 'ACTIVE', flag_count = 0, verification_started_at = NULL, updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [nodeId],
        );
        nodeStatus = ISSUE_STATUSES.ACTIVE;
      } else {
        nodeStatus = existing.status;
      }
    } else {
      nodeId = await createNewNode(client, {
        h3Index: centerH3Index,
        lat: coords.lat,
        lng: coords.lng,
        title: aiResult.title,
        description: aiResult.description,
        category: aiResult.category,
        regionId,
        aiUnverified: Boolean(aiResult.aiUnverified),
      });
      nodeStatus = ISSUE_STATUSES.ACTIVE;
    }

    await logUserAction(client, nodeId, userId, ACTION_TYPES.INITIAL_REPORT, aiResult.imageUrl, imageUrls);

    await notifyRegionAdmins(
      client,
      regionId,
      'NEW_REPORT',
      aiResult.title,
      `A new ${aiResult.category} report was filed in your jurisdiction (density is now updated).`,
      `/admin/issue/${nodeId}`,
    );

    await client.query('COMMIT');

    notifyRegionCitizens(
      pool,
      regionId,
      'New issue reported near you',
      `A new "${aiResult.category}" issue — "${aiResult.title}" — was reported in your locality.`,
    ).catch(() => {});
    notifyRegionAuthorities(
      pool,
      regionId,
      'New issue in your jurisdiction',
      `A new "${aiResult.category}" issue — "${aiResult.title}" — was reported in your jurisdiction.`,
    ).catch(() => {});

    res.status(200).json({
      message: 'Report ingested successfully!',
      nodeId,
      status: nodeStatus,
      category: aiResult.category,
      title: aiResult.title,
      imageUrl: aiResult.imageUrl,
      dynamicMessage: aiResult.dynamicMessage,
      aiUnavailable,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (uploadedPublicIds.length) await Promise.all(uploadedPublicIds.map((pid) => destroyImage(pid)));
    if (err.code === '23505') {
      throw new HttpError(409, 'You have already reported this exact issue.');
    }
    throw err;
  } finally {
    client.release();
  }
});

// ---------------------------------------------------------------------------
// CREATOR APPEAL (contested -> active, requires fresh photo)
// ---------------------------------------------------------------------------

export const appealIssue = asyncHandler(async (req, res) => {
  const { id: nodeId } = req.params;
  if (!isValidUuid(nodeId)) throw new HttpError(400, 'Invalid issue id.');
  const files = req.files || [];
  const { lat, lng, locationSource, turnstileToken } = req.body || {};
  const { id: userId, regionId } = req.user;

  if (files.length < 2) throw new HttpError(400, 'At least two fresh proof photos are required to appeal an issue.');
  if (!['UPLOAD', 'CAMERA'].includes(locationSource)) {
    throw new HttpError(400, 'Appeal location must come from an uploaded-photo map pin or a live camera capture.');
  }
  if (files.some((file, index) => !hasValidImageSignature(file.buffer) || files.slice(0, index).some((other) => file.buffer.equals(other.buffer)))) {
    throw new HttpError(415, 'Upload distinct authentic JPEG, PNG, or WEBP evidence images.');
  }
  if (!(await verifyTurnstile(turnstileToken))) {
    throw new HttpError(403, 'Failed bot validation. Please retry.');
  }

  const appealCoords = parseCoordinates(lat, lng);
  if (!appealCoords) throw new HttpError(400, 'Valid evidence coordinates are required.');
  if (!(await verifyJurisdiction(regionId, appealCoords.lat, appealCoords.lng))) {
    throw new HttpError(403, 'Appeal evidence was captured outside your registered civic jurisdiction.');
  }

  const appealPreflight = await pool.query(
    'SELECT region_id, status FROM issue_nodes WHERE id = $1',
    [nodeId],
  );
  if (appealPreflight.rows.length === 0) throw new HttpError(404, 'Issue not found.');
  if (String(appealPreflight.rows[0].region_id) !== String(regionId)) {
    throw new HttpError(403, 'Outside your jurisdiction.');
  }
  if (appealPreflight.rows[0].status !== ISSUE_STATUSES.CONTESTED) {
    throw new HttpError(400, 'Only contested issues can be appealed.');
  }

  const originalEvidenceRes = await pool.query(
    `SELECT COALESCE(NULLIF(proof_images, '{}'), ARRAY[image_url]) AS proof_images
     FROM issue_reports
     WHERE issue_node_id = $1 AND action_type = 'INITIAL_REPORT' AND image_url IS NOT NULL
     ORDER BY created_at ASC LIMIT 1`,
    [nodeId],
  );
  const originalEvidence = originalEvidenceRes.rows[0]?.proof_images || [];
  const evidenceReview = await verifyAppealEvidence(originalEvidence, files);
  if (!evidenceReview.isValid) {
    throw new HttpError(422, evidenceReview.reason || 'New evidence does not match the original civic issue.');
  }

  const imagePublicIds = [];
  const imageUrls = [];
  try {
    for (const file of files) {
      const uploadResult = await uploadImageBuffer(file.buffer);
      imageUrls.push(uploadResult.url);
      imagePublicIds.push(uploadResult.publicId);
    }
  } catch {
    await Promise.all(imagePublicIds.map((publicId) => destroyImage(publicId)));
    throw new HttpError(502, 'Image upload failed. Please try again.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const nodeRes = await client.query(
      'SELECT region_id, status, title, COALESCE(verification_cycle, 1) AS verification_cycle FROM issue_nodes WHERE id = $1 FOR UPDATE',
      [nodeId],
    );
    if (nodeRes.rows.length === 0) throw new HttpError(404, 'Issue not found.');
    const node = nodeRes.rows[0];

    if (String(node.region_id) !== String(regionId)) throw new HttpError(403, 'Outside your jurisdiction.');
    if (node.status !== ISSUE_STATUSES.CONTESTED) throw new HttpError(400, 'Only contested issues can be appealed.');
    if (!(await isNearIssue(client, nodeId, appealCoords.lat, appealCoords.lng, env.verificationRadiusMeters))) {
      throw new HttpError(403, 'Appeal evidence must be captured within 1 km of the issue.');
    }

    if (await checkSpecificActionExists(client, nodeId, userId, 'STILL_EXISTS', node.verification_cycle)) {
      throw new HttpError(409, 'You have already appealed this issue.');
    }

    await client.query(
      `UPDATE issue_nodes
       SET status = 'ACTIVE', flag_count = 0, density_score = density_score + 1,
           contested_at = NULL, updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [nodeId],
    );

    await logUserAction(client, nodeId, userId, 'STILL_EXISTS', imageUrls[0], imageUrls, node.verification_cycle);

    await notifyRegionAdmins(
      client,
      node.region_id,
      'APPEAL_ACCEPTED',
      'Contested issue re-verified with evidence',
      `"${node.title}" was re-verified by a citizen with fresh evidence and is back in the active queue.`,
      `/admin/issue/${nodeId}`,
    );

    await client.query('COMMIT');
    notifyRegionCitizens(
      pool,
      node.region_id,
      'Issue appeal accepted',
      `Fresh local evidence restored "${node.title}" to the active civic queue.`,
    ).catch(() => {});
    notifyRegionAuthorities(
      pool,
      node.region_id,
      'Issue appeal accepted',
      `Fresh local evidence restored "${node.title}" to the active civic queue.`,
    ).catch(() => {});
    res.status(200).json({
      message: 'Appeal successful — your issue is back on the map.',
      imageUrl: imageUrls[0],
      status: ISSUE_STATUSES.ACTIVE,
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    await Promise.all(imagePublicIds.map((publicId) => destroyImage(publicId)));
    throw err;
  } finally {
    client.release();
  }
});
