const express = require('express');
const { query } = require('../../shared/database');
const { requireAuth } = require('../../shared/middleware/auth.middleware');
const { asyncHandler } = require('../../shared/middleware/error.middleware');
const logger = require('../../shared/logger');

const router = express.Router();
router.use(requireAuth);

const PLANS = {
  free: { name: 'Free', price: 0, currency: 'USD', limits: { contacts: 100, emailsPerMonth: 100 } },
  starter: { name: 'Starter', monthlyPrice: 2900, annualPrice: 2400, currency: 'USD', limits: { contacts: 2500, emailsPerMonth: 5000 } },
  pro: { name: 'Pro', monthlyPrice: 7900, annualPrice: 6600, currency: 'USD', limits: { contacts: 10000, emailsPerMonth: 25000 } },
  enterprise: { name: 'Enterprise', monthlyPrice: 19900, annualPrice: 16600, currency: 'USD', limits: { contacts: -1, emailsPerMonth: -1 } },
};

// Get plans
router.get('/plans', (req, res) => {
  res.json({ success: true, data: { plans: PLANS } });
});

// Get current subscription
router.get('/subscription', asyncHandler(async (req, res) => {
  const result = await query(
    `SELECT * FROM payment_transactions WHERE user_id = $1 AND status = 'success'
     ORDER BY created_at DESC LIMIT 1`,
    [req.user.id]
  );

  res.json({
    success: true,
    data: {
      tier: req.user.subscription_tier,
      status: req.user.subscription_status,
      plan: PLANS[req.user.subscription_tier],
      lastTransaction: result.rows[0] || null,
    },
  });
}));

// Initiate checkout (demo)
router.post('/checkout', asyncHandler(async (req, res) => {
  const { planId, billingCycle = 'monthly' } = req.body;

  if (!PLANS[planId] || planId === 'free') {
    return res.status(400).json({ success: false, error: { message: 'Invalid plan' } });
  }

  const plan = PLANS[planId];
  const amountCents = billingCycle === 'annual' ? plan.annualPrice : plan.monthlyPrice;

  const result = await query(
    `INSERT INTO payment_transactions 
      (user_id, plan_id, plan_name, amount_cents, currency, status, billing_cycle, payment_method)
     VALUES ($1, $2, $3, $4, $5, 'pending', $6, 'demo')
     RETURNING id`,
    [req.user.id, planId, plan.name, amountCents, 'USD', billingCycle]
  );

  const transactionId = result.rows[0].id;

  // Simulate async processing time
  setTimeout(async () => {
    logger.info('Demo payment initiated', { transactionId, planId });
  }, 0);

  res.json({
    success: true,
    data: {
      transactionId,
      planId,
      planName: plan.name,
      amountCents,
      currency: 'USD',
      billingCycle,
      status: 'pending',
    },
  });
}));

// Process payment (demo simulation)
router.post('/process/:transactionId', asyncHandler(async (req, res) => {
  const { cardNumber, expiry, cvv, cardholderName, scenario = 'success' } = req.body;
  const { transactionId } = req.params;

  const txResult = await query(
    'SELECT * FROM payment_transactions WHERE id = $1 AND user_id = $2',
    [transactionId, req.user.id]
  );

  if (!txResult.rows[0]) {
    return res.status(404).json({ success: false, error: { message: 'Transaction not found' } });
  }

  const tx = txResult.rows[0];

  // Simulate card validation
  const cleanCard = (cardNumber || '').replace(/\s/g, '');
  const lastFour = cleanCard.slice(-4);

  // Demo: if card ends in 0000, simulate failure
  const isFailure = scenario === 'failure' || cleanCard.endsWith('0000');

  await new Promise((r) => setTimeout(r, 1500)); // Simulate processing delay

  if (isFailure) {
    await query(
      `UPDATE payment_transactions SET status = 'failed', card_last_four = $1, demo_scenario = 'failure'
       WHERE id = $2`,
      [lastFour, transactionId]
    );

    return res.json({
      success: false,
      data: {
        transactionId,
        status: 'failed',
        errorCode: 'CARD_DECLINED',
        message: 'Your card was declined. Please try a different card.',
      },
    });
  }

  // Success path
  await query(
    `UPDATE payment_transactions SET status = 'success', card_last_four = $1, demo_scenario = 'success'
     WHERE id = $2`,
    [lastFour, transactionId]
  );

  // Upgrade user subscription
  await query(
    `UPDATE users SET subscription_tier = $1, subscription_status = 'active' WHERE id = $2`,
    [tx.plan_id, req.user.id]
  );

  logger.info('Demo payment success', { userId: req.user.id, plan: tx.plan_id });

  res.json({
    success: true,
    data: {
      transactionId,
      status: 'success',
      planId: tx.plan_id,
      planName: tx.plan_name,
      message: `Successfully upgraded to ${tx.plan_name} plan!`,
      accessGranted: true,
    },
  });
}));

// Get payment history
router.get('/history', asyncHandler(async (req, res) => {
  const result = await query(
    `SELECT id, plan_id, plan_name, amount_cents, currency, status, billing_cycle,
            card_last_four, created_at
     FROM payment_transactions WHERE user_id = $1 ORDER BY created_at DESC`,
    [req.user.id]
  );
  res.json({ success: true, data: { transactions: result.rows } });
}));

// Cancel subscription (demo)
router.post('/cancel', asyncHandler(async (req, res) => {
  await query(
    `UPDATE users SET subscription_status = 'cancelled' WHERE id = $1`,
    [req.user.id]
  );
  res.json({ success: true, message: 'Subscription cancelled' });
}));

module.exports = router;
