const express = require('express');
const { query } = require('../../shared/database');
const { requireAuth } = require('../../shared/middleware/auth.middleware');
const { validate, schemas } = require('../../shared/validators');
const { asyncHandler, NotFoundError } = require('../../shared/middleware/error.middleware');

const router = express.Router();
router.use(requireAuth);

// List companies
router.get('/', asyncHandler(async (req, res) => {
  const { search, industry, page = 1, limit = 50 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(limit);
  
  let conditions = ['user_id = $1'];
  let params = [req.user.id];
  let idx = 2;

  if (search) {
    conditions.push(`name ILIKE $${idx}`);
    params.push(`%${search}%`);
    idx++;
  }

  if (industry) {
    conditions.push(`industry = $${idx}`);
    params.push(industry);
    idx++;
  }

  const where = conditions.join(' AND ');
  const countResult = await query(`SELECT COUNT(*) FROM companies WHERE ${where}`, params);
  const result = await query(
    `SELECT c.*, 
      (SELECT COUNT(*) FROM contacts WHERE company_id = c.id) as contact_count
     FROM companies c
     WHERE ${where}
     ORDER BY c.created_at DESC
     LIMIT $${idx} OFFSET $${idx + 1}`,
    [...params, limit, offset]
  );

  res.json({
    success: true,
    data: {
      companies: result.rows,
      total: parseInt(countResult.rows[0].count),
      page: parseInt(page),
      limit: parseInt(limit),
    },
  });
}));

// Get single company
router.get('/:id', asyncHandler(async (req, res) => {
  const result = await query(
    'SELECT * FROM companies WHERE id = $1 AND user_id = $2',
    [req.params.id, req.user.id]
  );
  if (!result.rows[0]) throw new NotFoundError('Company');
  res.json({ success: true, data: { company: result.rows[0] } });
}));

// Create company
router.post('/', validate(schemas.company), asyncHandler(async (req, res) => {
  const { name, domain, industry, size, location, websiteUrl, notes, metadata } = req.body;
  const result = await query(
    `INSERT INTO companies (user_id, name, domain, industry, size, location, website_url, notes, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [req.user.id, name, domain || null, industry || null, size || null, location || null,
     websiteUrl || null, notes || null, metadata || {}]
  );
  res.status(201).json({ success: true, data: { company: result.rows[0] } });
}));

// Update company
router.put('/:id', validate(schemas.company), asyncHandler(async (req, res) => {
  const { name, domain, industry, size, location, websiteUrl, notes, metadata } = req.body;
  const result = await query(
    `UPDATE companies SET name=$3, domain=$4, industry=$5, size=$6, location=$7,
     website_url=$8, notes=$9, metadata=$10 WHERE id=$1 AND user_id=$2 RETURNING *`,
    [req.params.id, req.user.id, name, domain || null, industry || null, size || null,
     location || null, websiteUrl || null, notes || null, metadata || {}]
  );
  if (!result.rows[0]) throw new NotFoundError('Company');
  res.json({ success: true, data: { company: result.rows[0] } });
}));

// Delete company
router.delete('/:id', asyncHandler(async (req, res) => {
  const result = await query(
    'DELETE FROM companies WHERE id = $1 AND user_id = $2 RETURNING id',
    [req.params.id, req.user.id]
  );
  if (!result.rows[0]) throw new NotFoundError('Company');
  res.json({ success: true, message: 'Company deleted' });
}));

module.exports = router;
