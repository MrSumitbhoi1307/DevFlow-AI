// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import AiAssistantPage from './AiAssistantPage.jsx'

const { requestMock } = vi.hoisted(() => ({ requestMock: vi.fn() }))
vi.mock('./auth/AuthContext.jsx', () => ({ useAuth: () => ({ request: requestMock }) }))

const project = { _id: 'p1', name: 'Shop' }
const issue = { _id: 'i1', title: 'Login broken', status: 'open', project }

function baseRoutes(overrides = {}) {
  return async (path, options) => {
    if (overrides[path]) return overrides[path](options)
    if (path === '/api/projects') return { projects: [project] }
    if (path === '/api/issues' && !options) return { issues: [issue] }
    if (path === '/api/ai/status') return { configured: true, model: 'gemini-test' }
    throw new Error(`Unexpected request: ${path}`)
  }
}

// Buttons start disabled until the page has loaded and preselected the first issue/project.
async function clickWhenEnabled(name) {
  const button = await screen.findByRole('button', { name })
  await waitFor(() => expect(button.disabled).toBe(false))
  fireEvent.click(button)
}

describe('AI Assistant page', () => {
  beforeEach(() => { requestMock.mockReset() })
  afterEach(cleanup)

  it('analyzes the selected issue and shows causes, fix steps and tests', async () => {
    requestMock.mockImplementation(baseRoutes({
      '/api/ai/issues/i1/analyze': async () => ({
        analysis: {
          summary: 'The click handler is probably missing.',
          likelyCauses: ['Missing onClick'],
          fixSteps: ['Attach the handler'],
          testingTips: ['Add a login test'],
          suggestedPriority: 'high',
        },
      }),
    }))
    render(<AiAssistantPage />)

    expect(await screen.findByText('AI ready · gemini-test')).toBeTruthy()
    await screen.findByRole('option', { name: /Login broken/ })
    await clickWhenEnabled('Analyze with AI')

    expect(await screen.findByText('The click handler is probably missing.')).toBeTruthy()
    expect(screen.getByText('Missing onClick')).toBeTruthy()
    expect(screen.getByText('Attach the handler')).toBeTruthy()
    expect(screen.getByText('Add a login test')).toBeTruthy()
    expect(requestMock).toHaveBeenCalledWith('/api/ai/issues/i1/analyze', { method: 'POST' })
  })

  it('shows a readable error when the AI request fails', async () => {
    requestMock.mockImplementation(baseRoutes({
      '/api/ai/issues/i1/analyze': async () => { throw new Error('AI usage limit reached. Wait a minute and try again.') },
    }))
    render(<AiAssistantPage />)
    await screen.findByRole('option', { name: /Login broken/ })
    await clickWhenEnabled('Analyze with AI')
    expect(await screen.findByText(/AI usage limit reached/)).toBeTruthy()
  })

  it('warns when the server has no Gemini key', async () => {
    requestMock.mockImplementation(baseRoutes({ '/api/ai/status': async () => ({ configured: false, model: null }) }))
    render(<AiAssistantPage />)
    expect(await screen.findByText(/no Gemini key/)).toBeTruthy()
    expect(screen.getByText('AI not configured')).toBeTruthy()
  })

  it('generates tasks and only creates the ones the user keeps selected', async () => {
    requestMock.mockImplementation(baseRoutes({
      '/api/ai/generate-tasks': async () => ({
        tasks: [
          { title: 'Build cart', description: 'Add cart page', priority: 'high' },
          { title: 'Add payments', description: 'Stripe checkout', priority: 'medium' },
        ],
      }),
      '/api/issues': async (options) => (options?.method === 'POST'
        ? { issue: { _id: 'new', ...options.body, status: 'open', project } }
        : { issues: [issue] }),
    }))
    render(<AiAssistantPage />)
    await screen.findByRole('option', { name: 'Shop' })

    fireEvent.change(screen.getByLabelText(/What should be planned/), { target: { value: 'checkout' } })
    await clickWhenEnabled('Generate tasks')
    expect(await screen.findByText('Build cart')).toBeTruthy()

    fireEvent.click(screen.getByRole('checkbox', { name: /Add payments/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 selected as issues' }))

    expect(await screen.findByText('1 issue created in your Issue Tracker.')).toBeTruthy()
    await waitFor(() => expect(requestMock).toHaveBeenCalledWith('/api/issues', {
      method: 'POST',
      body: { title: 'Build cart', description: 'Add cart page', priority: 'high', projectId: 'p1' },
    }))
    const creations = requestMock.mock.calls.filter(([path, options]) => path === '/api/issues' && options?.method === 'POST')
    expect(creations).toHaveLength(1)
    expect(requestMock).toHaveBeenCalledWith('/api/ai/generate-tasks', {
      method: 'POST', body: { projectId: 'p1', goal: 'checkout' },
    })
  })
})
