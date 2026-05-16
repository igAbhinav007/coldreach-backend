const express = require('express');
const passport = require('passport');
const { google } = require('googleapis');
const { query } = require('../../shared/database');
const { requireAuth } = require('../../shared/middleware/auth.middleware');
const { asyncHandler } = require('../../shared/middleware/error.middleware');
const logger = require('../../shared/logger');

const router = express.Router();

// Google OAuth login
router.get('/google', passport.authenticate('google', { scope: ['profile', 'email'] }));

// Google OAuth callback
router.get(
  '/google/callback',
  passport.authenticate('google', { failureRedirect: `${process.env.FRONTEND_URL}/auth?error=oauth_failed` }),
  (req, res) => {
    res.redirect(`${process.env.FRONTEND_URL}/dashboard`);
  }
);

// Connect Gmail for sending
router.get(
  '/gmail/connect',
  requireAuth,
  (req, res) => {
    const oauth2Client = new google.auth.OAuth2(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET,
      `${process.env.FRONTEND_URL?.replace('3000', '4000') || 'http://localhost:4000'}/api/auth/gmail/callback`
    );

    const url = oauth2Client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: [
        'https://www.googleapis.com/auth/gmail.send',
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/userinfo.email',
      ],
      state: req.user.id,
    });

    res.json({ success: true, data: { authUrl: url } });
  }
);

// Gmail OAuth callback
router.get(
  '/gmail/callback',
  asyncHandler(async (req, res) => {
    const { code, state: userId } = req.query;

    if (!code || !userId) {
      return res.redirect(`${process.env.FRONTEND_URL}/dashboard?gmail_error=missing_params`);
    }

    const oauth2Client = new google.auth.OAuth2(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET,
      `http://localhost:4000/api/auth/gmail/callback`
    );

    const { tokens } = await oauth2Client.getToken(code);
    oauth2Client.setCredentials(tokens);

    // Get Gmail address
    const gmail = google.oauth2({ version: 'v2', auth: oauth2Client });
    const userInfo = await gmail.userinfo.get();
    const gmailAddress = userInfo.data.email;

    // Store tokens (in production, encrypt these!)
    await query(
      `INSERT INTO gmail_connections 
        (user_id, gmail_address, access_token, refresh_token, token_expiry, scopes)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, gmail_address)
       DO UPDATE SET
         access_token = EXCLUDED.access_token,
         refresh_token = COALESCE(EXCLUDED.refresh_token, gmail_connections.refresh_token),
         token_expiry = EXCLUDED.token_expiry,
         is_active = true,
         updated_at = NOW()`,
      [
        userId,
        gmailAddress,
        tokens.access_token,
        tokens.refresh_token,
        tokens.expiry_date ? new Date(tokens.expiry_date) : null,
        ['gmail.send', 'gmail.readonly'],
      ]
    );

    logger.info('Gmail connected', { userId, gmailAddress });
    res.redirect(`${process.env.FRONTEND_URL}/dashboard?gmail_connected=true`);
  })
);

// Get current user
router.get('/me', requireAuth, asyncHandler(async (req, res) => {
  const gmailResult = await query(
    `SELECT id, gmail_address, connected_at FROM gmail_connections 
     WHERE user_id = $1 AND is_active = true ORDER BY connected_at DESC`,
    [req.user.id]
  );

  res.json({
    success: true,
    data: {
      user: {
        id: req.user.id,
        email: req.user.email,
        name: req.user.name,
        avatarUrl: req.user.avatar_url,
        subscriptionTier: req.user.subscription_tier,
        subscriptionStatus: req.user.subscription_status,
        hasGmailConnection: gmailResult.rows.length > 0,
        gmailAccounts: gmailResult.rows,
      },
    },
  });
}));

// Logout
router.post('/logout', (req, res) => {
  req.logout((err) => {
    if (err) return res.status(500).json({ success: false, error: { message: 'Logout failed' } });
    res.json({ success: true, message: 'Logged out' });
  });
});

// Disconnect Gmail
router.delete('/gmail/:connectionId', requireAuth, asyncHandler(async (req, res) => {
  await query(
    'UPDATE gmail_connections SET is_active = false WHERE id = $1 AND user_id = $2',
    [req.params.connectionId, req.user.id]
  );
  res.json({ success: true, message: 'Gmail account disconnected' });
}));

module.exports = router;
