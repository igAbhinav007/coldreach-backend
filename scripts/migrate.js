require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

async function migrate() {
  const caPath = path.join(process.cwd(), 'ca.pem');

  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: {
      rejectUnauthorized: false,
    },
  });

  try {
    console.log('Connecting to database...');
    await client.connect();
    console.log('✅ Database connection successful');

    console.log('Running database migrations...');
    const schema = fs.readFileSync(
      path.join(__dirname, '../src/shared/database/schema.sql'),
      'utf8'
    );

    await client.query(schema);
    console.log('✅ Schema applied successfully');
  } catch (err) {
    console.error('❌ Migration failed:', err.message);
    console.error('Error code:', err.code || '');
    process.exit(1);
  } finally {
    await client.end();
  }
}

migrate();