import { useCallback, useEffect, useState } from 'react'
import { useAuth } from './auth/AuthContext.jsx'
import './ProjectsPage.css'
import './AiAssistantPage.css'

function AiList({ title, items }) {
  if (!items?.length) return null
  return (
    <div className="ai-result-block">
      <h3>{title}</h3>
      <ol>{items.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ol>
    </div>
  )
}

function AiAssistantPage() {
  const { request } = useAuth()
  const [status, setStatus] = useState(null)
  const [projects, setProjects] = useState([])
  const [issues, setIssues] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  const [issueId, setIssueId] = useState('')
  const [analyzing, setAnalyzing] = useState(false)
  const [analysis, setAnalysis] = useState(null)
  const [analysisError, setAnalysisError] = useState('')

  const [projectId, setProjectId] = useState('')
  const [goal, setGoal] = useState('')
  const [generating, setGenerating] = useState(false)
  const [tasks, setTasks] = useState([])
  const [selected, setSelected] = useState({})
  const [adding, setAdding] = useState(false)
  const [taskMessage, setTaskMessage] = useState('')
  const [taskError, setTaskError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const [projectResult, issueResult, statusResult] = await Promise.all([
        request('/api/projects'),
        request('/api/issues'),
        request('/api/ai/status').catch(() => null),
      ])
      setProjects(projectResult.projects || [])
      setIssues(issueResult.issues || [])
      setStatus(statusResult)
    } catch (requestError) {
      setLoadError(requestError.message)
    } finally {
      setLoading(false)
    }
  }, [request])

  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (projects.length && !projectId) setProjectId(projects[0]._id)
  }, [projects, projectId])
  useEffect(() => {
    if (issues.length && !issueId) setIssueId(issues[0]._id)
  }, [issues, issueId])

  async function analyzeIssue(event) {
    event.preventDefault()
    setAnalysis(null)
    setAnalysisError('')
    setAnalyzing(true)
    try {
      const result = await request(`/api/ai/issues/${issueId}/analyze`, { method: 'POST' })
      setAnalysis(result.analysis)
    } catch (requestError) {
      setAnalysisError(requestError.message)
    } finally {
      setAnalyzing(false)
    }
  }

  async function generateTasks(event) {
    event.preventDefault()
    setTasks([])
    setTaskMessage('')
    setTaskError('')
    setGenerating(true)
    try {
      const result = await request('/api/ai/generate-tasks', {
        method: 'POST',
        body: { projectId, ...(goal.trim() ? { goal: goal.trim() } : {}) },
      })
      setTasks(result.tasks)
      setSelected(Object.fromEntries(result.tasks.map((_, index) => [index, true])))
    } catch (requestError) {
      setTaskError(requestError.message)
    } finally {
      setGenerating(false)
    }
  }

  async function addSelectedAsIssues() {
    setAdding(true)
    setTaskError('')
    setTaskMessage('')
    const chosen = tasks.filter((_, index) => selected[index])
    const failed = []
    let created = 0
    for (const task of chosen) {
      try {
        const result = await request('/api/issues', {
          method: 'POST',
          body: { title: task.title, description: task.description, priority: task.priority, projectId },
        })
        setIssues((current) => [result.issue, ...current])
        created += 1
      } catch {
        failed.push(task)
      }
    }
    // Keep only the tasks that failed so the user can retry them.
    setTasks(failed)
    setSelected(Object.fromEntries(failed.map((_, index) => [index, true])))
    setTaskMessage(`${created} issue${created === 1 ? '' : 's'} created in your Issue Tracker.`)
    if (failed.length) setTaskError(`${failed.length} task${failed.length === 1 ? '' : 's'} could not be created. You can try again.`)
    setAdding(false)
  }

  const selectedCount = Object.values(selected).filter(Boolean).length
  const issueLabel = (issue) => `${issue.title} (${issue.project?.name || 'Project'} · ${issue.status})`

  return (
    <section className="projects-page ai-assistant-page">
      <header className="projects-heading">
        <div>
          <p className="eyebrow">DEVELOPER TOOLS</p>
          <h1>AI Assistant</h1>
          <p>Analyze bugs and plan work with Google Gemini. Only the text you pick is sent to the AI.</p>
        </div>
        {status && <span className={`ai-status ${status.configured ? 'ai-status-on' : 'ai-status-off'}`}>
          {status.configured ? `AI ready · ${status.model}` : 'AI not configured'}
        </span>}
      </header>

      {status && !status.configured && (
        <p className="project-error" role="alert">
          The server has no Gemini key. Add GEMINI_API_KEY to server/.env and restart the backend.
        </p>
      )}
      {loadError && <p className="project-error" role="alert">{loadError}</p>}
      {loading && <p role="status">Loading your projects and issues…</p>}

      <form className="project-form" onSubmit={analyzeIssue}>
        <h2>AI Bug Analyzer</h2>
        <p className="ai-help">Pick an issue and the AI explains the likely cause, how to fix it and how to test the fix.</p>
        <label>Issue
          <select required value={issueId} onChange={(event) => setIssueId(event.target.value)} disabled={issues.length === 0}>
            {issues.length === 0 && <option value="">No issues yet</option>}
            {issues.map((issue) => <option key={issue._id} value={issue._id}>{issueLabel(issue)}</option>)}
          </select>
        </label>
        <div className="project-form-actions">
          <button type="submit" disabled={analyzing || !issueId}>{analyzing ? 'Analyzing…' : 'Analyze with AI'}</button>
        </div>
        {analysisError && <p className="project-error" role="alert">{analysisError}</p>}
        {analysis && (
          <div className="ai-result" aria-label="Bug analysis">
            <p className="ai-summary">{analysis.summary}</p>
            <AiList title="Likely causes" items={analysis.likelyCauses} />
            <AiList title="How to fix it" items={analysis.fixSteps} />
            <AiList title="How to test the fix" items={analysis.testingTips} />
            <p className="ai-priority">Suggested priority: <strong>{analysis.suggestedPriority}</strong></p>
          </div>
        )}
      </form>

      <form className="project-form" onSubmit={generateTasks}>
        <h2>AI Task Generator</h2>
        <p className="ai-help">Describe what you want to build and the AI proposes development tasks. Nothing is saved until you add them.</p>
        <label>Project
          <select required value={projectId} onChange={(event) => setProjectId(event.target.value)} disabled={projects.length === 0}>
            {projects.length === 0 && <option value="">No projects yet</option>}
            {projects.map((project) => <option key={project._id} value={project._id}>{project.name}</option>)}
          </select>
        </label>
        <label>What should be planned? (optional)
          <textarea maxLength="1000" value={goal} onChange={(event) => setGoal(event.target.value)}
            placeholder="Example: Plan the checkout flow with cart, address and payment" />
        </label>
        <div className="project-form-actions">
          <button type="submit" disabled={generating || !projectId}>{generating ? 'Generating…' : 'Generate tasks'}</button>
        </div>
        {taskError && <p className="project-error" role="alert">{taskError}</p>}
        {taskMessage && <p className="ai-success" role="status">{taskMessage}</p>}
        {tasks.length > 0 && (
          <div className="ai-result" aria-label="Suggested tasks">
            <ul className="ai-task-list">
              {tasks.map((task, index) => (
                <li key={`${task.title}-${index}`}>
                  <label>
                    <input type="checkbox" checked={Boolean(selected[index])}
                      onChange={(event) => setSelected((current) => ({ ...current, [index]: event.target.checked }))} />
                    <span>
                      <strong>{task.title}</strong>
                      <span className="project-status">{task.priority}</span>
                      <small>{task.description}</small>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="project-form-actions">
              <button type="button" onClick={addSelectedAsIssues} disabled={adding || selectedCount === 0}>
                {adding ? 'Adding…' : `Add ${selectedCount} selected as issues`}
              </button>
            </div>
          </div>
        )}
      </form>
    </section>
  )
}

export default AiAssistantPage
