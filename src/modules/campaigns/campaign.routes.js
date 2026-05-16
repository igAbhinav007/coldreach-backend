const express = require('express');
const { query, withTransaction } = require('../../shared/database');
const contactRepo = require('../contacts/contact.repository');
const { requireAuth } = require('../../shared/middleware/auth.middleware');
const { validate, schemas } = require('../../shared/validators');
const { asyncHandler, NotFoundError, ForbiddenError } = require('../../shared/middleware/error.middleware');
const { queueEmailSend, scheduleCampaignKickoff } = require('../../shared/queue');
const logger = require('../../shared/logger');

const router = express.Router();
router.use(requireAuth);

class CampaignService {
  async kickoffCampaign(campaignId) {
    const campResult = await query('SELECT * FROM campaigns WHERE id = $1', [campaignId]);
    if (!campResult.rows[0]) throw new Error(`Campaign ${campaignId} not found`);

    const recipients = await query(
      `SELECT id FROM campaign_recipients WHERE campaign_id = $1 AND status = 'queued'`,
      [campaignId]
    );

    for (const r of recipients.rows) {
      await queueEmailSend({ recipientId: r.id, campaignId });
      await query(`UPDATE campaign_recipients SET status = 'scheduled' WHERE id = $1`, [r.id]);
    }

    await query(`UPDATE campaigns SET status = 'running' WHERE id = $1`, [campaignId]);
    logger.info('Campaign kicked off', { campaignId, recipients: recipients.rows.length });
    return { started: recipients.rows.length };
  }

  async checkAndFinalizeCampaign(campaignId) {
    const result = await query(
      `SELECT
        COUNT(*) FILTER (WHERE status IN ('queued', 'scheduled')) as pending,
        COUNT(*) FILTER (WHERE status = 'sent') as sent,
        COUNT(*) FILTER (WHERE status = 'failed') as failed,
        COUNT(*) as total
       FROM campaign_recipients
       WHERE campaign_id = $1`,
      [campaignId]
    );

    const { pending, sent, failed, total } = result.rows[0];

    // All done - no more pending
    if (parseInt(pending) === 0 && parseInt(total) > 0) {
      const newStatus = parseInt(sent) > 0 ? 'completed' : 'failed';
      await query(
        `UPDATE campaigns SET status = $1 WHERE id = $2 AND status = 'running'`,
        [newStatus, campaignId]
      );
      logger.info('Campaign finalized', { campaignId, status: newStatus, sent, failed });
    }
  }
}

// List campaigns
router.get('/', asyncHandler(async (req, res) => {
  const { status, page = 1, limit = 20 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(limit);
  let params = [req.user.id];
  let where = 'c.user_id = $1';
  if (status) { where += ' AND c.status = $2'; params.push(status); }

  const countResult = await query(
    `SELECT COUNT(*) FROM campaigns c WHERE ${where}`,
    params
  );
  const result = await query(
    `SELECT c.*, et.name as template_name
     FROM campaigns c
     LEFT JOIN email_templates et ON c.template_id = et.id
     WHERE ${where}
     ORDER BY c.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, limit, offset]
  );
  res.json({ success: true, data: { campaigns: result.rows, total: parseInt(countResult.rows[0].count) } });
}));

// Get single campaign with recipients
router.get('/:id', asyncHandler(async (req, res) => {
  const result = await query(
    `SELECT c.*, et.name as template_name, et.subject as template_subject
     FROM campaigns c
     LEFT JOIN email_templates et ON c.template_id = et.id
     WHERE c.id = $1 AND c.user_id = $2`,
    [req.params.id, req.user.id]
  );
  if (!result.rows[0]) throw new NotFoundError('Campaign');

  const recipients = await query(
    `SELECT cr.*, ct.first_name, ct.last_name, ct.email as contact_email, co.name as company_name
     FROM campaign_recipients cr
     JOIN contacts ct ON cr.contact_id = ct.id
     LEFT JOIN companies co ON ct.company_id = co.id
     WHERE cr.campaign_id = $1
     ORDER BY cr.created_at DESC
     LIMIT 100`,
    [req.params.id]
  );

  const batches = await query(
    'SELECT * FROM campaign_batches WHERE campaign_id = $1 ORDER BY scheduled_datetime ASC',
    [req.params.id]
  );

  res.json({
    success: true,
    data: {
      campaign: result.rows[0],
      recipients: recipients.rows,
      batches: batches.rows,
    },
  });
}));

// Create campaign
router.post('/', validate(schemas.campaign), asyncHandler(async (req, res) => {
  const { name, templateId, gmailConnectionId, defaultSubject, sendMode,
          scheduledAt, timezone, contactIds, settings } = req.body;

  // Verify Gmail connection belongs to user
  const gmailCheck = await query(
    'SELECT id FROM gmail_connections WHERE id = $1 AND user_id = $2 AND is_active = true',
    [gmailConnectionId, req.user.id]
  );
  if (!gmailCheck.rows[0]) throw new ForbiddenError('Gmail connection not found');

  // Get contacts
  const contacts = await contactRepo.findByIds(contactIds, req.user.id);
  if (contacts.length === 0) throw new Error('No valid contacts found');

  const campaign = await withTransaction(async (client) => {
    const campResult = await client.query(
      `INSERT INTO campaigns 
        (user_id, template_id, gmail_connection_id, name, default_subject, send_mode,
         scheduled_at, timezone, total_recipients, settings, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING *`,
      [req.user.id, templateId, gmailConnectionId, name, defaultSubject || null,
       sendMode, scheduledAt || null, timezone || 'UTC', contacts.length,
       settings || {}, 'draft']
    );

    const camp = campResult.rows[0];

    // Create recipient records
    for (const contact of contacts) {
      await client.query(
        `INSERT INTO campaign_recipients (campaign_id, contact_id, status, scheduled_at)
         VALUES ($1, $2, 'queued', $3)
         ON CONFLICT (campaign_id, contact_id) DO NOTHING`,
        [camp.id, contact.id, scheduledAt || null]
      );
    }

    return camp;
  });

  // Handle send modes
  if (sendMode === 'immediate') {
    await new CampaignService().kickoffCampaign(campaign.id);
  } else if (sendMode === 'scheduled' && scheduledAt) {
    await scheduleCampaignKickoff(campaign.id, scheduledAt);
    await query(`UPDATE campaigns SET status = 'scheduled' WHERE id = $1`, [campaign.id]);
  }

  res.status(201).json({ success: true, data: { campaign } });
}));

// Setup batch schedule
router.post('/:id/batch-schedule', asyncHandler(async (req, res) => {
  const { startDate, endDate, weekdays, sendTimes, daySubjects } = req.body;
  const campaignId = req.params.id;

  const campResult = await query(
    'SELECT * FROM campaigns WHERE id = $1 AND user_id = $2',
    [campaignId, req.user.id]
  );
  if (!campResult.rows[0]) throw new NotFoundError('Campaign');
  const campaign = campResult.rows[0];

  // Get all queued recipients
  const recipientsResult = await query(
    `SELECT id FROM campaign_recipients WHERE campaign_id = $1 AND status = 'queued'`,
    [campaignId]
  );
  const recipients = recipientsResult.rows;

  if (recipients.length === 0) {
    return res.status(400).json({ success: false, error: { message: 'No queued recipients' } });
  }

  // Calculate batching
  const { addDays, parseISO, isWithinInterval, getDay, format } = require('date-fns');
  const dayNames = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

  const start = parseISO(startDate);
  const end = parseISO(endDate);
  const selectedDays = [];

  let current = start;
  while (current <= end) {
    const dayOfWeek = getDay(current);
    if (weekdays.includes(dayOfWeek)) {
      selectedDays.push(new Date(current));
    }
    current = addDays(current, 1);
  }

  if (selectedDays.length === 0) {
    return res.status(400).json({ success: false, error: { message: 'No valid days in range' } });
  }

  const totalSlots = selectedDays.length * sendTimes.length;
  const perSlot = Math.ceil(recipients.length / totalSlots);

  let recipientIdx = 0;
  const batchResults = [];

  await withTransaction(async (client) => {
    // Delete old batches
    await client.query('DELETE FROM campaign_batches WHERE campaign_id = $1', [campaignId]);

    for (const day of selectedDays) {
      const dayName = dayNames[getDay(day)];
      const daySubject = daySubjects?.[dayName] || campaign.default_subject;

      for (const timeSlot of sendTimes) {
        if (recipientIdx >= recipients.length) break;

        const [hours, minutes] = timeSlot.time.split(':').map(Number);
        const scheduledDatetime = new Date(day);
        scheduledDatetime.setHours(hours, minutes, 0, 0);

        const subject = timeSlot.subjectOverride || daySubject || campaign.default_subject;

        const batchResult = await client.query(
          `INSERT INTO campaign_batches 
            (campaign_id, batch_date, send_time, scheduled_datetime, subject_override, recipient_count, status)
           VALUES ($1, $2, $3, $4, $5, $6, 'pending')
           RETURNING id`,
          [campaignId, format(day, 'yyyy-MM-dd'), timeSlot.time, scheduledDatetime, subject, 0]
        );
        const batchId = batchResult.rows[0].id;

        const sliceEnd = Math.min(recipientIdx + perSlot, recipients.length);
        const batchRecipients = recipients.slice(recipientIdx, sliceEnd);
        recipientIdx = sliceEnd;

        for (const r of batchRecipients) {
          await client.query(
            `UPDATE campaign_recipients SET batch_id = $1, status = 'scheduled', scheduled_at = $2
             WHERE id = $3`,
            [batchId, scheduledDatetime, r.id]
          );
        }

        await client.query(
          `UPDATE campaign_batches SET recipient_count = $1 WHERE id = $2`,
          [batchRecipients.length, batchId]
        );

        batchResults.push({ batchId, scheduledDatetime, count: batchRecipients.length, subject });
      }
    }

    await client.query(
      `UPDATE campaigns SET status = 'scheduled', send_mode = 'batched' WHERE id = $1`,
      [campaignId]
    );
  });

  // Queue batch jobs
  const { scheduleBatch } = require('../../shared/queue');
  for (const batch of batchResults) {
    await scheduleBatch(batch.batchId, batch.scheduledDatetime, { campaignId });
  }

  res.json({
    success: true,
    data: {
      batches: batchResults.length,
      totalRecipients: recipients.length,
      schedule: batchResults,
    },
  });
}));

// Cancel campaign
router.post('/:id/cancel', asyncHandler(async (req, res) => {
  const result = await query(
    `UPDATE campaigns SET status = 'failed'
     WHERE id = $1 AND user_id = $2 AND status NOT IN ('completed', 'failed')
     RETURNING id`,
    [req.params.id, req.user.id]
  );
  if (!result.rows[0]) throw new NotFoundError('Campaign');

  await query(
    `UPDATE campaign_recipients SET status = 'failed', error_message = 'Campaign cancelled'
     WHERE campaign_id = $1 AND status IN ('queued', 'scheduled')`,
    [req.params.id]
  );

  res.json({ success: true, message: 'Campaign cancelled' });
}));

// Campaign stats
router.get('/:id/stats', asyncHandler(async (req, res) => {
  const stats = await query(
    `SELECT 
      COUNT(*) FILTER (WHERE status = 'queued') as queued,
      COUNT(*) FILTER (WHERE status = 'scheduled') as scheduled,
      COUNT(*) FILTER (WHERE status = 'sent') as sent,
      COUNT(*) FILTER (WHERE status = 'failed') as failed,
      COUNT(*) FILTER (WHERE status = 'bounced') as bounced,
      COUNT(*) as total
     FROM campaign_recipients
     WHERE campaign_id = $1`,
    [req.params.id]
  );

  res.json({ success: true, data: { stats: stats.rows[0] } });
}));

module.exports = { router, CampaignService };
