const { query, withTransaction } = require('../../shared/database');

class ContactRepository {
  async findAll(userId, { search, companyId, tags, page = 1, limit = 50 } = {}) {
    const offset = (page - 1) * limit;
    let params = [userId];
    let conditions = ['c.user_id = $1'];
    let idx = 2;

    if (search) {
      conditions.push(`(c.first_name ILIKE $${idx} OR c.last_name ILIKE $${idx} OR c.email ILIKE $${idx})`);
      params.push(`%${search}%`);
      idx++;
    }

    if (companyId) {
      conditions.push(`c.company_id = $${idx}`);
      params.push(companyId);
      idx++;
    }

    if (tags && tags.length > 0) {
      conditions.push(`c.tags && $${idx}`);
      params.push(tags);
      idx++;
    }

    const where = conditions.join(' AND ');

    const countResult = await query(
      `SELECT COUNT(*) FROM contacts c WHERE ${where}`,
      params
    );

    const result = await query(
      `SELECT c.*, co.name as company_name
       FROM contacts c
       LEFT JOIN companies co ON c.company_id = co.id
       WHERE ${where}
       ORDER BY c.created_at DESC
       LIMIT $${idx} OFFSET $${idx + 1}`,
      [...params, limit, offset]
    );

    return {
      contacts: result.rows,
      total: parseInt(countResult.rows[0].count),
      page,
      limit,
      totalPages: Math.ceil(parseInt(countResult.rows[0].count) / limit),
    };
  }

  async findById(id, userId) {
    const result = await query(
      `SELECT c.*, co.name as company_name
       FROM contacts c
       LEFT JOIN companies co ON c.company_id = co.id
       WHERE c.id = $1 AND c.user_id = $2`,
      [id, userId]
    );
    return result.rows[0] || null;
  }

  async findByIds(ids, userId) {
    const result = await query(
      `SELECT c.*, co.name as company_name
       FROM contacts c
       LEFT JOIN companies co ON c.company_id = co.id
       WHERE c.id = ANY($1) AND c.user_id = $2 AND c.is_unsubscribed = false`,
      [ids, userId]
    );
    return result.rows;
  }

  async create(userId, data) {
    const result = await query(
      `INSERT INTO contacts 
        (user_id, company_id, first_name, last_name, email, job_title, phone, linkedin_url, tags, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING *`,
      [
        userId, data.companyId || null, data.firstName, data.lastName || null,
        data.email, data.jobTitle || null, data.phone || null,
        data.linkedinUrl || null, data.tags || [], data.metadata || {},
      ]
    );
    return result.rows[0];
  }

  async update(id, userId, data) {
    const result = await query(
      `UPDATE contacts SET
        company_id = $3, first_name = $4, last_name = $5, email = $6,
        job_title = $7, phone = $8, linkedin_url = $9, tags = $10, metadata = $11
       WHERE id = $1 AND user_id = $2
       RETURNING *`,
      [
        id, userId, data.companyId || null, data.firstName, data.lastName || null,
        data.email, data.jobTitle || null, data.phone || null,
        data.linkedinUrl || null, data.tags || [], data.metadata || {},
      ]
    );
    return result.rows[0] || null;
  }

  async delete(id, userId) {
    const result = await query(
      'DELETE FROM contacts WHERE id = $1 AND user_id = $2 RETURNING id',
      [id, userId]
    );
    return result.rows[0] || null;
  }

  async bulkCreate(userId, contacts) {
    return withTransaction(async (client) => {
      const results = [];
      for (const c of contacts) {
        const r = await client.query(
          `INSERT INTO contacts 
            (user_id, company_id, first_name, last_name, email, job_title, tags, metadata)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (user_id, email)
           DO UPDATE SET
             first_name = EXCLUDED.first_name,
             last_name = EXCLUDED.last_name,
             job_title = EXCLUDED.job_title,
             updated_at = NOW()
           RETURNING *`,
          [userId, c.companyId || null, c.firstName, c.lastName || null,
           c.email, c.jobTitle || null, c.tags || [], c.metadata || {}]
        );
        results.push(r.rows[0]);
      }
      return results;
    });
  }
}

module.exports = new ContactRepository();
