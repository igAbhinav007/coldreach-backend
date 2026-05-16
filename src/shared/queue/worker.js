require('dotenv').config({ path: require('path').join(__dirname, '../../../../.env') });

// Verify env loaded
console.log('REDIS_URL:', process.env.REDIS_URL ? 'loaded ✅' : 'MISSING ❌');
console.log('DATABASE_URL:', process.env.DATABASE_URL ? 'loaded ✅' : 'MISSING ❌');

const { emailQueue, schedulingQueue } = require('./index');
const logger = require('../logger');

logger.info('Queue worker starting...');

emailQueue.process('send-email', 5, async (job) => {
  const { EmailSendingService } = require('../../modules/email/email-sending.service');
  const service = new EmailSendingService();
  return await service.processEmailJob(job.data);
});

emailQueue.process('send-batch', 2, async (job) => {
  const { EmailSendingService } = require('../../modules/email/email-sending.service');
  const service = new EmailSendingService();
  return await service.processBatchJob(job.data);
});

schedulingQueue.process('campaign-kickoff', 2, async (job) => {
  const { CampaignService } = require('../../modules/campaigns/campaign.routes');
  const service = new CampaignService();
  return await service.kickoffCampaign(job.data.campaignId);
});

logger.info('Queue worker ready - listening for jobs');

process.on('SIGTERM', async () => {
  logger.info('Worker shutting down gracefully...');
  await emailQueue.close();
  await schedulingQueue.close();
  process.exit(0);
});