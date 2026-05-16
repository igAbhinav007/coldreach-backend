const { google } = require('googleapis');
const { query } = require('../../shared/database');
const logger = require('../../shared/logger');

class EmailSendingService {
  /**
   * Personalize template subject/body with contact data
   */
  personalize(template, contact) {
    const vars = {
      name: contact.first_name,
      firstName: contact.first_name,
      lastName: contact.last_name || '',
      fullName: [contact.first_name, contact.last_name].filter(Boolean).join(' '),
      email: contact.email,
      company: contact.company_name || contact.metadata?.company || '',
      jobTitle: contact.job_title || '',
      ...contact.metadata,
    };

    let subject = template.subject;
    let body = template.body;

    for (const [key, value] of Object.entries(vars)) {
      const regex = new RegExp(`\\{\\{?${key}\\}?\\}`, 'gi');
      subject = subject.replace(regex, value || '');
      body = body.replace(regex, value || '');
    }

    return { subject, body };
  }

  /**
   * Get a refreshed Gmail OAuth2 client for a connection
   */
  async getGmailClient(connectionId) {
    const result = await query(
      'SELECT * FROM gmail_connections WHERE id = $1 AND is_active = true',
      [connectionId]
    );

    if (!result.rows[0]) {
      throw new Error('Gmail connection not found or inactive');
    }

    const conn = result.rows[0];
    const oauth2Client = new google.auth.OAuth2(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET
    );

    oauth2Client.setCredentials({
      access_token: conn.access_token,
      refresh_token: conn.refresh_token,
      expiry_date: conn.token_expiry ? new Date(conn.token_expiry).getTime() : null,
    });

    // Auto-refresh token
    oauth2Client.on('tokens', async (tokens) => {
      if (tokens.access_token) {
        await query(
          `UPDATE gmail_connections SET access_token = $1, token_expiry = $2 WHERE id = $3`,
          [tokens.access_token, tokens.expiry_date ? new Date(tokens.expiry_date) : null, connectionId]
        );
      }
    });

    return { client: oauth2Client, gmailAddress: conn.gmail_address };
  }

  /**
   * Send a single email via Gmail API
   */
  async sendEmail({ recipientEmail, subject, body, fromAddress, fromName }) {
    const emailLines = [
      `From: ${fromName} <${fromAddress}>`,
      `To: ${recipientEmail}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      body,
    ];

    const raw = Buffer.from(emailLines.join('\r\n'))
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    return raw;
  }

  /**
   * Process a single email job from the queue
   */
  async processEmailJob(data) {
    const { recipientId, campaignId } = data;

    try {
      // Get recipient details
      const recipResult = await query(
        `SELECT cr.*, c.first_name, c.last_name, c.email as contact_email, c.job_title,
                c.metadata, co.name as company_name
         FROM campaign_recipients cr
         JOIN contacts c ON cr.contact_id = c.id
         LEFT JOIN companies co ON c.company_id = co.id
         WHERE cr.id = $1`,
        [recipientId]
      );

      if (!recipResult.rows[0]) {
        throw new Error(`Recipient ${recipientId} not found`);
      }

      const recipient = recipResult.rows[0];

      // Get campaign and template
      const campResult = await query(
        `SELECT ca.*, et.subject, et.body
         FROM campaigns ca
         JOIN email_templates et ON ca.template_id = et.id
         WHERE ca.id = $1`,
        [campaignId]
      );

      if (!campResult.rows[0]) {
        throw new Error(`Campaign ${campaignId} not found`);
      }

      const campaign = campResult.rows[0];

      // Get subject (check batch override first)
      let subjectToUse = campaign.default_subject || campaign.subject;
      if (recipient.batch_id) {
        const batchResult = await query(
          'SELECT subject_override FROM campaign_batches WHERE id = $1',
          [recipient.batch_id]
        );
        if (batchResult.rows[0]?.subject_override) {
          subjectToUse = batchResult.rows[0].subject_override;
        }
      }

      // Personalize
      const personalized = this.personalize(
        { subject: subjectToUse, body: campaign.body },
        {
          first_name: recipient.first_name,
          last_name: recipient.last_name,
          email: recipient.contact_email,
          job_title: recipient.job_title,
          company_name: recipient.company_name,
          metadata: recipient.metadata,
        }
      );

      // Get Gmail client
      const { client, gmailAddress } = await this.getGmailClient(campaign.gmail_connection_id);
      const gmail = google.gmail({ version: 'v1', auth: client });

      const rawEmail = await this.sendEmail({
        recipientEmail: recipient.contact_email,
        subject: personalized.subject,
        body: personalized.body,
        fromAddress: gmailAddress,
        fromName: campaign.settings?.fromName || gmailAddress,
      });

      // Send via Gmail API
      const gmailResponse = await gmail.users.messages.send({
        userId: 'me',
        requestBody: { raw: rawEmail },
      });

      // Update recipient status
      await query(
        `UPDATE campaign_recipients SET status = 'sent', sent_at = NOW() WHERE id = $1`,
        [recipientId]
      );

      // Update campaign counters
      await query(
        `UPDATE campaigns SET sent_count = sent_count + 1 WHERE id = $1`,
        [campaignId]
      );

      // Log delivery
      await query(
        `INSERT INTO delivery_logs 
          (campaign_id, recipient_id, contact_id, gmail_connection_id, event_type, subject, recipient_email, message_id)
         VALUES ($1, $2, $3, $4, 'sent', $5, $6, $7)`,
        [
          campaignId, recipientId, recipient.contact_id, campaign.gmail_connection_id,
          personalized.subject, recipient.contact_email, gmailResponse.data.id,
        ]
      );

      logger.info('Email sent', { recipientId, campaignId, to: recipient.contact_email });

      
      const { CampaignService } = require('../campaigns/campaign.routes');
      await new CampaignService().checkAndFinalizeCampaign(campaignId);

      return { success: true, messageId: gmailResponse.data.id };

    } catch (err) {
      logger.error('Email send failed', { recipientId, campaignId, error: err.message });

      // Update recipient status
      await query(
        `UPDATE campaign_recipients SET status = 'failed', error_message = $2, retry_count = retry_count + 1
         WHERE id = $1`,
        [recipientId, err.message]
      );

      // Update campaign counters
      await query(
        `UPDATE campaigns SET failed_count = failed_count + 1 WHERE id = $1`,
        [campaignId]
      );

      // Log failure
      await query(
        `INSERT INTO delivery_logs 
          (campaign_id, recipient_id, event_type, recipient_email, error_message)
         VALUES ($1, $2, 'failed', (SELECT email FROM contacts WHERE id = (SELECT contact_id FROM campaign_recipients WHERE id = $2)), $3)`,
        [campaignId, recipientId, err.message]
      );

      throw err; // Re-throw for Bull retry
    }
  }

  /**
   * Process a batch job
   */
  async processBatchJob(data) {
    const { batchId } = data;
    const { queueEmailSend } = require('../../shared/queue');

    const recipients = await query(
      `SELECT cr.id, cr.campaign_id
       FROM campaign_recipients cr
       WHERE cr.batch_id = $1 AND cr.status = 'scheduled'`,
      [batchId]
    );

    await query(
      `UPDATE campaign_batches SET status = 'processing' WHERE id = $1`,
      [batchId]
    );

    for (const r of recipients.rows) {
      await queueEmailSend({ recipientId: r.id, campaignId: r.campaign_id });
    }

    logger.info('Batch processing started', { batchId, count: recipients.rows.length });
    return { queued: recipients.rows.length };
  }
}

module.exports = { EmailSendingService };
