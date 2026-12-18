/**
 * Minimal Google Gemini client built on the public REST API (no extra npm package).
 * The API key is only ever sent in a request header from the server; it is never
 * logged and never included in an error message that reaches the browser.
 */
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models'
const DEFAULT_TIMEOUT_MS = 90_000

class AiError extends Error {
  constructor(message, status = 502, code = 'ai_error') {
    super(message)
    this.name = 'AiError'
    this.status = status
    this.code = code
  }
}

function extractText(payload) {
  const candidate = payload?.candidates?.[0]
  if (!candidate) {
    const blocked = payload?.promptFeedback?.blockReason
    throw new AiError(
      blocked ? 'The AI declined to process this request.' : 'The AI returned an empty response.',
      422,
      'ai_empty',
    )
  }
  const text = (candidate.content?.parts || []).map((part) => part.text || '').join('').trim()
  if (!text) throw new AiError('The AI returned an empty response.', 422, 'ai_empty')
  return text
}

function parseJson(text) {
  // JSON mode normally returns bare JSON, but strip a Markdown fence if one slips through.
  const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '')
  try {
    return JSON.parse(cleaned)
  } catch {
    throw new AiError('The AI response was not valid JSON. Please try again.', 502, 'ai_bad_json')
  }
}

function createGeminiClient({
  apiKey,
  model = 'gemini-3.6-flash',
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retries = 2,
  thinkingLevel = 'low',
  retryDelayMs = 1500,
} = {}) {
  return {
    configured: Boolean(apiKey),
    model,

    /** Sends a prompt and returns the parsed JSON object the model produced. */
    async generateJson({ system, prompt, temperature = 0.2, maxOutputTokens = 8192 }) {
      if (!apiKey) {
        throw new AiError(
          'AI is not configured on the server. Add GEMINI_API_KEY to server/.env.',
          503,
          'ai_not_configured',
        )
      }

      // Gemini 3 models "think" before answering, which is slow. A low thinking level keeps replies fast.
      // If the model rejects the setting we drop it once and try again.
      let useThinking = Boolean(thinkingLevel)
      let response
      for (let attempt = 0; ; attempt += 1) {
        try {
          response = await fetchImpl(`${GEMINI_BASE_URL}/${encodeURIComponent(model)}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: system }] },
              contents: [{ role: 'user', parts: [{ text: prompt }] }],
              generationConfig: {
                temperature,
                maxOutputTokens,
                responseMimeType: 'application/json',
                ...(useThinking ? { thinkingConfig: { thinkingLevel } } : {}),
              },
            }),
            signal: AbortSignal.timeout(timeoutMs),
          })
        } catch (error) {
          if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
            throw new AiError('The AI took too long to respond. Please try again.', 504, 'ai_timeout')
          }
          console.error(`[gemini] network error: ${error?.cause?.code || error?.message}`)
          throw new AiError('Could not reach the AI service. Check the server internet connection.', 502, 'ai_unreachable')
        }

        // Google often answers 503 "model overloaded" for a few seconds; retry before giving up.
        if ((response.status === 503 || response.status === 500) && attempt < retries) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)))
          continue
        }
        if (response.status === 400 && useThinking) {
          const detail = await response.clone().json().catch(() => null)
          if (/thinking/i.test(detail?.error?.message || '')) {
            useThinking = false
            continue
          }
        }
        break
      }

      if (!response.ok) {
        // Log Google's reason on the SERVER only (it never contains the API key) to make debugging easy.
        const detail = await response.json().catch(() => null)
        console.error(`[gemini] HTTP ${response.status} from model "${model}": ${detail?.error?.message || 'no details'}`)
        if (response.status === 429) {
          throw new AiError('AI usage limit reached. Wait a minute and try again.', 429, 'ai_quota')
        }
        if (response.status === 404) {
          throw new AiError('This Gemini model is not available. Change GEMINI_MODEL in server/.env.', 502, 'ai_model')
        }
        if (response.status === 400 || response.status === 401 || response.status === 403) {
          // Usually an invalid / restricted key or an unsupported model name.
          throw new AiError('The AI service rejected the request. Check GEMINI_API_KEY and GEMINI_MODEL.', 502, 'ai_rejected')
        }
        throw new AiError('The AI service is busy right now. Please try again in a moment.', 503, 'ai_unavailable')
      }

      const payload = await response.json().catch(() => null)
      return parseJson(extractText(payload))
    },
  }
}

module.exports = { AiError, createGeminiClient }