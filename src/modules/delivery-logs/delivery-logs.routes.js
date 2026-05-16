const express = require('express');
const { query } = require('../../shared/database');
const { requireAuth } = require('../../shared/middleware/auth.middleware');
const { asyncHandler } = require('../../shared/middleware/error.middleware');

const router = express.Router();
router.use(requireAuth);

// Get delivery logs
router.get('/', asyncHandler(async (req, res) => {
  const { campaignId, eventType, page = 1, limit = 50 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(limit);

  let params = [req.user.id];
  let conditions = [
    'ca.user_id = $1'
  ];
  let idx = 2;

  if (campaignId) {
    conditions.push(`dl.campaign_id = $${idx}`);
    params.push(campaignId);
    idx++;
  }

  if (eventType) {
    conditions.push(`dl.event_type = $${idx}`);
    params.push(eventType);
    idx++;
  }

  const where = conditions.join(' AND ');

  const countResult = await query(
    `SELECT COUNT(*) FROM delivery_logs dl
     JOIN campaigns ca ON dl.campaign_id = ca.id
     WHERE ${where}`,
    params
  );

  const result = await query(
    `SELECT dl.*, ca.name as campaign_name
     FROM delivery_logs dl
     JOIN campaigns ca ON dl.campaign_id = ca.id
     WHERE ${where}
     ORDER BY dl.created_at DESC
     LIMIT $${idx} OFFSET $${idx + 1}`,
    [...params, limit, offset]
  );

  res.json({
    success: true,
    data: {
      logs: result.rows,
      total: parseInt(countResult.rows[0].count),
      page: parseInt(page),
      limit: parseInt(limit),
    },
  });
}));

// Campaign-specific summary
router.get('/summary', asyncHandler(async (req, res) => {
  const result = await query(
    `SELECT 
      ca.id, ca.name, ca.status, ca.created_at,
      ca.total_recipients, ca.sent_count, ca.failed_count,
      COUNT(dl.id) FILTER (WHERE dl.event_type = 'sent') as delivered,
      COUNT(dl.id) FILTER (WHERE dl.event_type = 'failed') as failed,
      MAX(dl.created_at) as last_activity
     FROM campaigns ca
     LEFT JOIN delivery_logs dl ON ca.id = dl.campaign_id
     WHERE ca.user_id = $1
     GROUP BY ca.id
     ORDER BY ca.created_at DESC
     LIMIT 20`,
    [req.user.id]
  );
  res.json({ success: true, data: { summary: result.rows } });
}));

module.exports = router;
