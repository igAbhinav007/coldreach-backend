const Bull = require('bull');
const logger = require('../logger');

// Parse Redis URL into options Bull can use reliably
function getRedisOptions() {
  const url = process.env.REDIS_URL || 'redis://localhost:6379';
  
  try {
    const parsed = new URL(url);
    return {
      host: parsed.hostname,
      port: parseInt(parsed.port) || 6379,
      password: parsed.password || undefined,
      username: parsed.username && parsed.username !== 'default' ? parsed.username : undefined,
      tls: url.startsWith('rediss://') ? { rejectUnauthorized: false } : undefined,
    };
  } catch (e) {
    logger.error('Failed to parse REDIS_URL', { error: e.message });
    return { host: 'localhost', port: 6379 };
  }
}

const redisOptions = getRedisOptions();

logger.info('Redis config', {
  host: redisOptions.host,
  port: redisOptions.port,
  hasPassword: !!redisOptions.password,
});

const defaultJobOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: 100,
  removeOnFail: 500,
};

const bullConfig = {
  redis: redisOptions,
  defaultJobOptions,
};

const emailQueue = new Bull('email-sending', bullConfig);
const schedulingQueue = new Bull('campaign-scheduling', bullConfig);

[emailQueue, schedulingQueue].forEach((queue) => {
  queue.on('error', (err) => {
    logger.error(`Queue error [${queue.name}]`, { error: err.message, stack: err.stack });
  });
  queue.on('failed', (job, err) => {
    logger.error(`Job failed [${queue.name}]`, {
      jobId: job.id, jobName: job.name,
      error: err.message, attempts: job.attemptsMade,
    });
  });
  queue.on('completed', (job) => {
    logger.info(`Job completed [${queue.name}]`, { jobId: job.id, jobName: job.name });
  });
  queue.on('stalled', (job) => {
    logger.warn(`Job stalled [${queue.name}]`, { jobId: job.id });
  });
  queue.on('ready', () => {
    logger.info(`Queue ready [${queue.name}]`);
  });
});

async function queueEmailSend(payload, opts = {}) {
  const job = await emailQueue.add('send-email', payload, {
    ...defaultJobOptions, ...opts, delay: opts.delay || 0,
  });
  logger.info('Email job queued', { jobId: job.id, recipientId: payload.recipientId });
  return job;
}

async function scheduleBatch(batchId, scheduledAt, payload) {
  const delay = Math.max(0, new Date(scheduledAt).getTime() - Date.now());
  const job = await emailQueue.add('send-batch', { batchId, ...payload }, {
    ...defaultJobOptions, delay, jobId: `batch-${batchId}`,
  });
  logger.info('Batch scheduled', { jobId: job.id, batchId, scheduledAt, delayMs: delay });
  return job;
}

async function scheduleCampaignKickoff(campaignId, scheduledAt) {
  const delay = Math.max(0, new Date(scheduledAt).getTime() - Date.now());
  const job = await schedulingQueue.add('campaign-kickoff', { campaignId }, {
    ...defaultJobOptions, delay, jobId: `campaign-${campaignId}`,
  });
  return job;
}

module.exports = {
  emailQueue, schedulingQueue,
  queueEmailSend, scheduleBatch, scheduleCampaignKickoff,
};