const express = require('express');
const contactRepo = require('./contact.repository');
const { requireAuth } = require('../../shared/middleware/auth.middleware');
const { validate, schemas } = require('../../shared/validators');
const { asyncHandler, NotFoundError } = require('../../shared/middleware/error.middleware');

const router = express.Router();
router.use(requireAuth);

// List contacts
router.get('/', asyncHandler(async (req, res) => {
  const { search, companyId, tags, page, limit } = req.query;
  const result = await contactRepo.findAll(req.user.id, {
    search,
    companyId,
    tags: tags ? tags.split(',') : undefined,
    page: parseInt(page) || 1,
    limit: parseInt(limit) || 50,
  });
  res.json({ success: true, data: result });
}));

// Get single contact
router.get('/:id', asyncHandler(async (req, res) => {
  const contact = await contactRepo.findById(req.params.id, req.user.id);
  if (!contact) throw new NotFoundError('Contact');
  res.json({ success: true, data: { contact } });
}));

// Create contact
router.post('/', validate(schemas.contact), asyncHandler(async (req, res) => {
  const contact = await contactRepo.create(req.user.id, req.body);
  res.status(201).json({ success: true, data: { contact } });
}));

// Update contact
router.put('/:id', validate(schemas.contact), asyncHandler(async (req, res) => {
  const contact = await contactRepo.update(req.params.id, req.user.id, req.body);
  if (!contact) throw new NotFoundError('Contact');
  res.json({ success: true, data: { contact } });
}));

// Delete contact
router.delete('/:id', asyncHandler(async (req, res) => {
  const result = await contactRepo.delete(req.params.id, req.user.id);
  if (!result) throw new NotFoundError('Contact');
  res.json({ success: true, message: 'Contact deleted' });
}));

// Bulk import
router.post('/bulk', asyncHandler(async (req, res) => {
  const { contacts } = req.body;
  if (!Array.isArray(contacts) || contacts.length === 0) {
    return res.status(400).json({ success: false, error: { message: 'contacts array required' } });
  }
  const result = await contactRepo.bulkCreate(req.user.id, contacts);
  res.status(201).json({ success: true, data: { imported: result.length, contacts: result } });
}));

module.exports = router;
