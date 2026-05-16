const Joi = require('joi');
const { ValidationError } = require('../middleware/error.middleware');

function validate(schema, property = 'body') {
  return (req, res, next) => {
    const { error, value } = schema.validate(req[property], {
      abortEarly: false,
      stripUnknown: true,
    });

    if (error) {
      const details = error.details.map((d) => ({
        field: d.path.join('.'),
        message: d.message.replace(/['"]/g, ''),
      }));
      throw new ValidationError('Validation failed', details);
    }

    req[property] = value;
    next();
  };
}

// Common schemas
const schemas = {
  contact: Joi.object({
    firstName: Joi.string().min(1).max(100).required(),
    lastName: Joi.string().max(100).optional().allow(''),
    email: Joi.string().email().required(),
    jobTitle: Joi.string().max(255).optional().allow(''),
    phone: Joi.string().max(50).optional().allow(''),
    linkedinUrl: Joi.string().uri().optional().allow(''),
    companyId: Joi.string().uuid().optional().allow(null),
    tags: Joi.array().items(Joi.string()).optional(),
    metadata: Joi.object().optional(),
  }),

  company: Joi.object({
    name: Joi.string().min(1).max(255).required(),
    domain: Joi.string().max(255).optional().allow(''),
    industry: Joi.string().max(100).optional().allow(''),
    size: Joi.string().valid('startup', 'smb', 'enterprise').optional(),
    location: Joi.string().max(255).optional().allow(''),
    websiteUrl: Joi.string().uri().optional().allow(''),
    notes: Joi.string().optional().allow(''),
    metadata: Joi.object().optional(),
  }),

  emailTemplate: Joi.object({
    name: Joi.string().min(1).max(255).required(),
    subject: Joi.string().min(1).max(500).required(),
    body: Joi.string().min(1).required(),
  }),

  campaign: Joi.object({
    name: Joi.string().min(1).max(255).required(),
    templateId: Joi.string().uuid().required(),
    gmailConnectionId: Joi.string().uuid().required(),
    defaultSubject: Joi.string().max(500).optional().allow(''),
    sendMode: Joi.string().valid('immediate', 'scheduled', 'batched').required(),
    scheduledAt: Joi.date().iso().optional().allow(null),
    timezone: Joi.string().optional(),
    contactIds: Joi.array().items(Joi.string().uuid()).min(1).required(),
    settings: Joi.object().optional(),
  }),

  batchSchedule: Joi.object({
    campaignId: Joi.string().uuid().required(),
    startDate: Joi.date().iso().required(),
    endDate: Joi.date().iso().required(),
    weekdays: Joi.array().items(Joi.number().min(0).max(6)).min(1).required(),
    sendTimes: Joi.array().items(
      Joi.object({
        time: Joi.string().pattern(/^\d{2}:\d{2}$/).required(),
        subjectOverride: Joi.string().max(500).optional().allow(''),
      })
    ).min(1).required(),
    daySubjects: Joi.object().optional(), // { 'monday': 'Subject A', ... }
  }),
};

module.exports = { validate, schemas };
