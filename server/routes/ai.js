const express = require('express')
const mongoose = require('mongoose')
const { rateLimit } = require('express-rate-limit')
const { z } = require('zod')
const User = require('../models/user')
const Project = require('../models/project')
const Issue = require('../models/issue')
const CodeReview = require('../models/codeReview')
const { createAuthenticate } = require('../middleware/authenticate')
const { MAX_CODE_BYTES } = require('../services/codeReview')
const { AiError } = require('../services/gemini')
const { analyzeBugWithAi, generateTasksWithAi, reviewCodeWithAi } = require('../services/aiFeatures')

const objectId = z.string().regex(/^[a-f\d]{24}$/i)
const reviewSchema = z.object({
  language: z.enum(['javascript', 'typescript', 'other']),
  title: z.string().trim().max(100).optional(),
  code: z.string().min(1).refine((value) => Buffer.byteLength(value, 'utf8') <= MAX_CODE_BYTES, {
    message: 'Code must not exceed 50 KB',
  }),
}).strict()
const tasksSchema = z.object({
  projectId: objectId,
  goal: z.string().trim().max(1000).optional(),
  count: z.number().int().min(1).max(12).optional(),
}).strict()

function projectScope(user) {
  return user.role === 'admin' ? {} : { $or: [{ owner: user._id }, { members: user._id }] }
}

function validationError(res, error, message) {
  return res.status(400).json({
    success: false,
    error: message,
    details: error.issues.map(({ path, message: issueMessage }) => ({ path, message: issueMessage })),
  })
}

function createAiRouter({
  jwtSecret,
  aiClient,
  userModel = User,
  projectModel = Project,
  issueModel = Issue,
  codeReviewModel = CodeReview,
  limiter,
} = {}) {
  const router = express.Router()
  router.use(createAuthenticate({ jwtSecret, userModel }))

  const aiLimiter = limiter || rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => String(req.user?._id || 'anonymous'),
    validate: { keyGeneratorIpFallback: false },
    message: { success: false, error: 'Too many AI requests. Try again in a few minutes.' },
  })

  // Turns provider failures into clean JSON errors; anything else goes to the global handler.
  function handleAiError(error, res, next) {
    if (error instanceof AiError) {
      return res.status(error.status).json({ success: false, error: error.message, code: error.code })
    }
    return next(error)
  }

  router.get('/status', (req, res) => {
    res.json({ success: true, configured: Boolean(aiClient?.configured), model: aiClient?.model || null })
  })

  router.post('/code-review', aiLimiter, async (req, res, next) => {
    const parsed = reviewSchema.safeParse(req.body)
    if (!parsed.success) return validationError(res, parsed.error, 'Invalid AI code review request')

    try {
      const result = await reviewCodeWithAi(aiClient, parsed.data)
      const review = await codeReviewModel.create({
        owner: req.user._id,
        title: parsed.data.title || 'Untitled AI review',
        language: parsed.data.language,
        reviewer: 'ai',
        summary: result.summary,
        findings: result.findings,
      })
      return res.json({
        success: true,
        reviewer: 'ai',
        overview: result.overview,
        summary: result.summary,
        findings: result.findings,
        createdAt: review.createdAt,
      })
    } catch (error) {
      return handleAiError(error, res, next)
    }
  })

  router.post('/issues/:issueId/analyze', aiLimiter, async (req, res, next) => {
    if (!mongoose.isValidObjectId(req.params.issueId)) {
      return res.status(404).json({ success: false, error: 'Issue not found' })
    }
    try {
      const issue = await issueModel.findById(req.params.issueId)
      const project = issue && await projectModel.findOne({ _id: issue.project, ...projectScope(req.user) })
      if (!issue || !project) return res.status(404).json({ success: false, error: 'Issue not found' })

      const analysis = await analyzeBugWithAi(aiClient, {
        issue,
        projectName: project.name,
        projectDescription: project.description,
      })
      return res.json({ success: true, issueId: String(issue._id), analysis })
    } catch (error) {
      return handleAiError(error, res, next)
    }
  })

  router.post('/generate-tasks', aiLimiter, async (req, res, next) => {
    const parsed = tasksSchema.safeParse(req.body)
    if (!parsed.success) return validationError(res, parsed.error, 'Invalid task generation request')

    try {
      const project = await projectModel.findOne({ _id: parsed.data.projectId, ...projectScope(req.user) })
      if (!project) return res.status(404).json({ success: false, error: 'Project not found' })

      const existing = await issueModel.find({ project: project._id }).select('title').limit(40).lean()
      const result = await generateTasksWithAi(aiClient, {
        project,
        goal: parsed.data.goal,
        count: parsed.data.count,
        existingTitles: existing.map((item) => item.title),
      })
      // Tasks are only suggestions. The client creates real issues through POST /api/issues.
      return res.json({ success: true, projectId: String(project._id), tasks: result.tasks })
    } catch (error) {
      return handleAiError(error, res, next)
    }
  })

  return router
}

module.exports = { createAiRouter }
