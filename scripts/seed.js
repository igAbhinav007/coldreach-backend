require('dotenv').config();
const { Client } = require('pg');

async function seed() {
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: {
      rejectUnauthorized: false,
    },
  });

  try {
    await client.connect();
    console.log('✅ Connected to database');
    console.log('Seeding sample data...');

    // Sample companies
    const companyResult = await client.query(`
      INSERT INTO companies (user_id, name, domain, industry, size, location)
      SELECT 
        u.id,
        c.name,
        c.domain,
        c.industry,
        c.size,
        c.location
      FROM (VALUES
        ('Acme Corp', 'acme.com', 'SaaS', 'smb', 'San Francisco, CA'),
        ('TechFlow Inc', 'techflow.io', 'FinTech', 'startup', 'New York, NY'),
        ('GrowthBase', 'growthbase.co', 'Marketing', 'smb', 'Austin, TX'),
        ('DataSphere', 'datasphere.ai', 'AI/ML', 'startup', 'Seattle, WA'),
        ('CloudPeak Solutions', 'cloudpeak.com', 'Cloud Infrastructure', 'enterprise', 'Boston, MA')
      ) as c(name, domain, industry, size, location)
      CROSS JOIN (SELECT id FROM users LIMIT 1) u
      ON CONFLICT DO NOTHING
      RETURNING id, name
    `);
    console.log(`✅ Inserted ${companyResult.rows.length} companies`);

    // Sample email template
    await client.query(`
      INSERT INTO email_templates (user_id, name, subject, body, variables)
      SELECT
        u.id,
        'Cold Outreach - SaaS',
        'Quick question about {company}''s growth strategy',
        '<p>Hi {name},</p>
        <p>I noticed {company} has been expanding rapidly in the {industry} space - congrats on the growth!</p>
        <p>I''m reaching out because we''ve helped similar companies like yours increase qualified pipeline by 3x using personalized outreach automation.</p>
        <p>Would you be open to a 15-minute call this week to explore if there''s a fit?</p>
        <p>Best,<br>Your Name</p>',
        ARRAY['name', 'company', 'industry']
      FROM (SELECT id FROM users LIMIT 1) u
      ON CONFLICT DO NOTHING
    `);
    console.log('✅ Inserted sample email template');
    console.log('✅ Seeding complete!');
  } catch (err) {
    console.error('❌ Seeding failed:', err.message);
    process.exit(1);
  } finally {
    await client.end();
  }
}

seed();