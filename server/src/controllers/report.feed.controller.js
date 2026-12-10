import { pool } from '../config/db.js';
import { env } from '../config/env.js';
import { getVerificationProgress, isNearIssue } from '../services/report.service.js';
import { asyncHandler, HttpError, isValidUuid, parseCoordinates } from '../utils/validators.js';
import { ISSUE_STATUSES, MAP_FEED_STATUSES } from '../utils/constants.js';

const buildPriorityExpression = () =>
  `(n.density_score * 2 + n.likes_count + n.escalation_count * 3) AS priority_score`;

// ---------------------------------------------------------------------------
// MAP FEED — anonymized, priority-sorted, bounding-box & category filtered
// ---------------------------------------------------------------------------

export const getMapFeed = asyncHandler(async (req, res) => {
  const { regionId, role } = req.user;
  const { page = 1, limit = 100, south_lat, west_lng, north_lat, east_lng, category, status } = req.query;

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(500, Math.max(1, parseInt(limit, 10) || 100));
  const offset = (pageNum - 1) * limitNum;

  const params = [];
  let where;
  if (role === 'SUPER_ADMIN') {
    where = `WHERE n.status IN ('ACTIVE', 'NEEDS_VERIFICATION', 'CONTESTED')`;
  } else {
    params.push(regionId);
    where = `WHERE n.region_id = $1 AND n.status IN ('ACTIVE', 'NEEDS_VERIFICATION', 'CONTESTED')`;
  }

  if (status && MAP_FEED_STATUSES.includes(String(status))) {
    params.push(String(status));
    where += ` AND n.status = $${params.length}`;
  }
  if (category) {
    params.push(String(category).slice(0, 50));
    where += ` AND n.category = $${params.length}`;
  }

  const s = parseFloat(south_lat);
  const w = parseFloat(west_lng);
  const n2 = parseFloat(north_lat);
  const e = parseFloat(east_lng);
  if ([s, w, n2, e].every((v) => !Number.isNaN(v)) && s < n2 && w < e) {
    params.push(w, s, e, n2);
    where += ` AND ST_Intersects(n.coordinates, ST_MakeEnvelope($${params.length - 3}, $${params.length - 2}, $${params.length - 1}, $${params.length}, 4326))`;
  }

  params.push(limitNum, offset);
  const { rows } = await pool.query(
    `SELECT n.id, n.h3_index,
            ST_Y(n.coordinates::geometry) AS lat,
            ST_X(n.coordinates::geometry) AS lng,
            n.title, n.category, n.density_score, n.likes_count, n.flag_count,
            n.status, n.escalation_count, n.ai_unverified, n.created_at, n.updated_at,
            ${buildPriorityExpression()},
            (SELECT image_url FROM issue_reports
             WHERE issue_node_id = n.id AND action_type = 'INITIAL_REPORT' AND image_url IS NOT NULL
             ORDER BY created_at LIMIT 1) AS "imageUrl"
     FROM issue_nodes n
     ${where}
     ORDER BY priority_score DESC, n.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  res.status(200).json({ items: rows, page: pageNum, limit: limitNum });
});

// ---------------------------------------------------------------------------
// ISSUE DETAILS — with anonymized history, consensus progress, and permissions
// ---------------------------------------------------------------------------

export const getIssueDetails = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!isValidUuid(id)) throw new HttpError(400, 'Invalid issue id.');
  const { regionId, role } = req.user;
  const userId = req.user.id;
  const viewerCoords = req.query.lat != null && req.query.lng != null
    ? parseCoordinates(req.query.lat, req.query.lng)
    : null;

  const scopeParams = role === 'SUPER_ADMIN' ? [id] : [id, regionId];
  const scopeClause = role === 'SUPER_ADMIN' ? 'n.id = $1' : 'n.id = $1 AND n.region_id = $2';

  const nodeRes = await pool.query(
    `SELECT n.id, n.title, n.description, n.category, n.density_score, n.likes_count,
            n.flag_count, n.status, n.escalation_count, n.contested_at, n.resolution_deadline,
            n.verification_started_at, COALESCE(n.verification_cycle, 1)::int AS verification_cycle,
            COALESCE(n.ai_unverified, false) AS ai_unverified,
            n.created_at, n.updated_at, n.h3_index,
            ST_Y(n.coordinates::geometry) AS lat, ST_X(n.coordinates::geometry) AS lng,
            (SELECT image_url FROM issue_reports
             WHERE issue_node_id = n.id AND action_type = 'INITIAL_REPORT' AND image_url IS NOT NULL
             ORDER BY created_at LIMIT 1) AS "imageUrl",
            (SELECT proof_images FROM issue_reports
             WHERE issue_node_id = n.id AND action_type = 'INITIAL_REPORT' AND image_url IS NOT NULL
             ORDER BY created_at LIMIT 1) AS "proofImages"
     FROM issue_nodes n
     WHERE ${scopeClause}`,
    scopeParams,
  );
  if (nodeRes.rows.length === 0) throw new HttpError(404, 'Issue not found in your jurisdiction.');
  const node = nodeRes.rows[0];

  const [reportsRes, commentsRes, likeRes, actionsRes, ownerRes, verificationProgress, nearCheck] = await Promise.all([
    pool.query(
      `SELECT action_type, image_url, proof_images, verification_cycle, created_at FROM issue_reports
       WHERE issue_node_id = $1 ORDER BY created_at ASC`,
      [id],
    ),
    pool.query(
      `SELECT id, content, created_at FROM issue_comments
       WHERE issue_node_id = $1 ORDER BY created_at ASC LIMIT 200`,
      [id],
    ),
    pool.query(`SELECT 1 FROM issue_likes WHERE issue_node_id = $1 AND user_id = $2`, [id, userId]),
    pool.query(
      `SELECT action_type FROM issue_reports
       WHERE issue_node_id = $1 AND user_id = $2
         AND (
           action_type IN ('INITIAL_REPORT', 'FLAG_SPAM')
           OR verification_cycle = $3
         )`,
      [id, userId, node.verification_cycle],
    ),
    pool.query(
      `SELECT user_id FROM issue_reports WHERE issue_node_id = $1 AND action_type = 'INITIAL_REPORT' ORDER BY created_at LIMIT 1`,
      [id],
    ),
    getVerificationProgress(pool, id),
    viewerCoords ? isNearIssue(pool, id, viewerCoords.lat, viewerCoords.lng, env.verificationRadiusMeters) : Promise.resolve(null),
  ]);

  const isOwner = ownerRes.rows.length > 0 && String(ownerRes.rows[0].user_id) === String(userId);
  const myActions = actionsRes.rows.map((r) => r.action_type);
  const isOpen = [ISSUE_STATUSES.ACTIVE, ISSUE_STATUSES.NEEDS_VERIFICATION, ISSUE_STATUSES.CONTESTED].includes(node.status);

  res.status(200).json({
    ...node,
    hasLiked: likeRes.rows.length > 0,
    myActions,
    isNear: nearCheck,
    verificationProgress,
    permissions: {
      canLike: isOpen,
      canComment: isOpen,
      canVerify: role === 'USER' && node.status === ISSUE_STATUSES.NEEDS_VERIFICATION,
      canAppeal: node.status === ISSUE_STATUSES.CONTESTED,
      canEdit: isOpen && isOwner,
      canDelete: isOpen && isOwner,
    },
    history: reportsRes.rows,
    comments: commentsRes.rows,
  });
});

// ---------------------------------------------------------------------------
// MY REPORTS
// ---------------------------------------------------------------------------

export const getMyReports = asyncHandler(async (req, res) => {
  const { id: userId } = req.user;
  const { rows } = await pool.query(
    `SELECT n.id, n.title, n.category, n.status, n.density_score, n.likes_count, n.flag_count,
            n.created_at, n.updated_at, n.contested_at, n.escalation_count,
            ST_Y(n.coordinates::geometry) AS lat, ST_X(n.coordinates::geometry) AS lng,
            (SELECT image_url FROM issue_reports
             WHERE issue_node_id = n.id AND action_type = 'INITIAL_REPORT' AND image_url IS NOT NULL
             ORDER BY created_at LIMIT 1) AS "imageUrl"
     FROM issue_reports r
     JOIN issue_nodes n ON n.id = r.issue_node_id
     WHERE r.user_id = $1 AND r.action_type = 'INITIAL_REPORT'
     ORDER BY r.created_at DESC`,
    [userId],
  );
  res.status(200).json({ items: rows });
});
