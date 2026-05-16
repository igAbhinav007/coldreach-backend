const passport = require('passport');
const { Strategy: GoogleStrategy } = require('passport-google-oauth20');
const { query } = require('../../shared/database');
const logger = require('../../shared/logger');

function setupPassport() {
  passport.use(
    new GoogleStrategy(
      {
        clientID: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        callbackURL: process.env.GOOGLE_CALLBACK_URL,
        scope: ['profile', 'email'],
      },
      async (accessToken, refreshToken, profile, done) => {
        try {
          const email = profile.emails?.[0]?.value;
          const name = profile.displayName;
          const avatarUrl = profile.photos?.[0]?.value;

          if (!email) {
            return done(new Error('No email returned from Google'));
          }

          // Upsert user
          const result = await query(
            `INSERT INTO users (google_id, email, name, avatar_url)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (google_id)
             DO UPDATE SET
               email = EXCLUDED.email,
               name = EXCLUDED.name,
               avatar_url = EXCLUDED.avatar_url,
               updated_at = NOW()
             RETURNING *`,
            [profile.id, email, name, avatarUrl]
          );

          const user = result.rows[0];

          // Check Gmail connections
          const gmailResult = await query(
            'SELECT COUNT(*) FROM gmail_connections WHERE user_id = $1 AND is_active = true',
            [user.id]
          );

          user.hasGmailConnection = parseInt(gmailResult.rows[0].count) > 0;

          logger.info('User authenticated', { userId: user.id, email });
          return done(null, user);
        } catch (err) {
          logger.error('Google auth error', { error: err.message });
          return done(err);
        }
      }
    )
  );

  passport.serializeUser((user, done) => {
    done(null, user.id);
  });

  passport.deserializeUser(async (id, done) => {
    try {
      const result = await query('SELECT * FROM users WHERE id = $1', [id]);
      if (!result.rows[0]) return done(null, false);

      const user = result.rows[0];
      const gmailResult = await query(
        'SELECT COUNT(*) FROM gmail_connections WHERE user_id = $1 AND is_active = true',
        [user.id]
      );
      user.hasGmailConnection = parseInt(gmailResult.rows[0].count) > 0;

      done(null, user);
    } catch (err) {
      done(err);
    }
  });
}

module.exports = { setupPassport };
