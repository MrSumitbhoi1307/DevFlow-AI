const express = require('express')
const cors = require('cors')
const helmet = require('helmet')
const mongoose = require('mongoose')
const { getConfig } = require('./config/env')
const { createAuthRouter } = require('./routes/auth')
const { createAdminRouter } = require('./routes/admin')
const { createProjectsRouter } = require('./routes/projects')
const { createIssuesRouter } = require('./routes/issues')
const { createDashboardRouter } = require('./routes/dashboard')
const { createTeamRouter } = require('./routes/team')
const { createApiTesterRouter } = require('./routes/apiTester')
const { createCodeReviewRouter } = require('./routes/codeReview')
const { createAiRouter } = require('./routes/ai')
const { createGeminiClient } = require('./services/gemini')

function createApp(config = getConfig(), apiTesterDependencies = {}, codeReviewDependencies = {}, aiDependencies = {}) {
  const app = express()

  app.disable('x-powered-by')
  app.use(helmet())
  const allowedOrigins = [
  config.clientOrigin,
  'http://localhost:5173',
  'https://dev-flow-ai-pi.vercel.app',
].filter(Boolean)

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true)
      }

      return callback(new Error('Origin not allowed by CORS'))
    },
    credentials: true,
  })
)
  app.use((req, res, next) => {
    const limit = req.path.startsWith('/api/api-tester/') ? '768kb'
      : req.path === '/api/code-review' || req.path === '/api/ai/code-review' ? '64kb' : '16kb'
    return express.json({ limit })(req, res, next)
  })

  app.use('/api/auth', createAuthRouter({ jwtSecret: config.jwtSecret }))
  app.use('/api/admin', createAdminRouter({ jwtSecret: config.jwtSecret }))
  app.use('/api/projects', createProjectsRouter({ jwtSecret: config.jwtSecret }))
  app.use('/api/issues', createIssuesRouter({ jwtSecret: config.jwtSecret }))
  app.use('/api/dashboard', createDashboardRouter({ jwtSecret: config.jwtSecret }))
  app.use('/api/team', createTeamRouter({ jwtSecret: config.jwtSecret }))
  app.use('/api/api-tester', createApiTesterRouter({ ...apiTesterDependencies, jwtSecret: config.jwtSecret }))
  app.use('/api/code-review', createCodeReviewRouter({ ...codeReviewDependencies, jwtSecret: config.jwtSecret }))
  const aiClient = aiDependencies.aiClient
    || createGeminiClient({ apiKey: config.geminiApiKey, model: config.geminiModel })
  app.use('/api/ai', createAiRouter({ ...aiDependencies, aiClient, jwtSecret: config.jwtSecret }))

  app.get('/', (req, res) => {
    res.json({
      success: true,
      message: 'DevFlow AI backend is running!',
    })
  })

  app.get('/api/health', (req, res) => {
    const connected = mongoose.connection.readyState === 1
    res.status(connected ? 200 : 503).json({
      success: connected,
      status: connected ? 'healthy' : 'unavailable',
      database: connected ? 'connected' : 'disconnected',
    })
  })

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    if (error.type === 'entity.parse.failed') {
      return res.status(400).json({ success: false, error: 'Request body must contain valid JSON' })
    }
    console.error('Unhandled API error:', error.message)
    return res.status(500).json({ success: false, error: 'An unexpected error occurred' })
  })

  return app
}

module.exports = { createApp }
