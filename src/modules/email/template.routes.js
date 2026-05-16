const express = require('express');
const { query } = require('../../shared/database');
const { requireAuth } = require('../../shared/middleware/auth.middleware');
const { validate, schemas } = require('../../shared/validators');
const { asyncHandler, NotFoundError } = require('../../shared/middleware/error.middleware');

const router = express.Router();
router.use(requireAuth);

// Extract placeholder variables from template body and subject
function extractVariables(subject, body) {
  const pattern = /\{\{([^}]+)\}\}|\{([^}]+)\}/g;
  const vars = new Set();
  let match;
  const combined = `${subject} ${body}`;
  while ((match = pattern.exec(combined)) !== null) {
    vars.add((match[1] || match[2]).trim());
  }
  return Array.from(vars);
}

// List templates
router.get('/', asyncHandler(async (req, res) => {
  const result = await query(
    `SELECT * FROM email_templates WHERE user_id = $1 AND is_archived = false ORDER BY updated_at DESC`,
    [req.user.id]
  );
  res.json({ success: true, data: { templates: result.rows } });
}));

// Get single template
router.get('/:id', asyncHandler(async (req, res) => {
  const result = await query(
    'SELECT * FROM email_templates WHERE id = $1 AND user_id = $2',
    [req.params.id, req.user.id]
  );
  if (!result.rows[0]) throw new NotFoundError('Template');
  res.json({ success: true, data: { template: result.rows[0] } });
}));

// Create template
router.post('/', validate(schemas.emailTemplate), asyncHandler(async (req, res) => {
  const { name, subject, body } = req.body;
  const variables = extractVariables(subject, body);

  const result = await query(
    `INSERT INTO email_templates (user_id, name, subject, body, variables)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [req.user.id, name, subject, body, variables]
  );
  res.status(201).json({ success: true, data: { template: result.rows[0] } });
}));

// Update template
router.put('/:id', validate(schemas.emailTemplate), asyncHandler(async (req, res) => {
  const { name, subject, body } = req.body;
  const variables = extractVariables(subject, body);

  const result = await query(
    `UPDATE email_templates SET name=$3, subject=$4, body=$5, variables=$6
     WHERE id=$1 AND user_id=$2 RETURNING *`,
    [req.params.id, req.user.id, name, subject, body, variables]
  );
  if (!result.rows[0]) throw new NotFoundError('Template');
  res.json({ success: true, data: { template: result.rows[0] } });
}));

// Archive template
router.delete('/:id', asyncHandler(async (req, res) => {
  const result = await query(
    'UPDATE email_templates SET is_archived = true WHERE id = $1 AND user_id = $2 RETURNING id',
    [req.params.id, req.user.id]
  );
  if (!result.rows[0]) throw new NotFoundError('Template');
  res.json({ success: true, message: 'Template archived' });
}));

// Preview personalized template
router.post('/:id/preview', asyncHandler(async (req, res) => {
  const result = await query(
    'SELECT * FROM email_templates WHERE id = $1 AND user_id = $2',
    [req.params.id, req.user.id]
  );
  if (!result.rows[0]) throw new NotFoundError('Template');

  const template = result.rows[0];
  const variables = req.body.variables || {};

  let subject = template.subject;
  let body = template.body;

  for (const [key, value] of Object.entries(variables)) {
    const regex = new RegExp(`\\{\\{?${key}\\}?\\}`, 'g');
    subject = subject.replace(regex, value);
    body = body.replace(regex, value);
  }

  res.json({ success: true, data: { subject, body } });
}));

module.exports = router;
