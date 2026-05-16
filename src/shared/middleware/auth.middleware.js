const { UnauthorizedError } = require('./error.middleware');

/**
 * Require authenticated session
 */
function requireAuth(req, res, next) {
  if (!req.isAuthenticated || !req.isAuthenticated()) {
    throw new UnauthorizedError('You must be logged in to access this resource');
  }
  next();
}

/**
 * Require connected Gmail account
 */
function requireGmailConnection(req, res, next) {
  if (!req.user?.hasGmailConnection) {
    return res.status(403).json({
      success: false,
      error: {
        code: 'GMAIL_NOT_CONNECTED',
        message: 'You must connect a Gmail account to use this feature',
      },
    });
  }
  next();
}

/**
 * Require paid subscription tier
 */
function requireSubscription(tier = 'starter') {
  const tierOrder = { free: 0, starter: 1, pro: 2, enterprise: 3 };
  return (req, res, next) => {
    const userTier = req.user?.subscriptionTier || 'free';
    if (tierOrder[userTier] < tierOrder[tier]) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'SUBSCRIPTION_REQUIRED',
          message: `This feature requires a ${tier} plan or higher`,
          requiredTier: tier,
          currentTier: userTier,
        },
      });
    }
    next();
  };
}

module.exports = { requireAuth, requireGmailConnection, requireSubscription };
