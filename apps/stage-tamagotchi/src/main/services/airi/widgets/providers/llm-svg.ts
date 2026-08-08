import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { useLogg } from '@guiiai/logg'
import { app } from 'electron'

import type { ArtistryJob, ArtistryJobStatus, ArtistryProvider, ArtistryRequest } from './base'

const log = useLogg('providers-llm-svg').useGlobalConfig()

interface LlmConfig {
  baseURL: string
  apiKey: string
  model: string
}

function getLlmConfig(): LlmConfig {
  try {
    const path = join(app.getPath('userData'), 'llm-config.json')
    const data = readFileSync(path, 'utf8')
    const config = JSON.parse(data)
    return {
      baseURL: config.baseURL || process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
      apiKey: config.apiKey || process.env.OPENAI_API_KEY || '',
      model: config.model || process.env.OPENAI_MODEL || 'deepseek-v4-flash',
    }
  }
  catch {
    return {
      baseURL: process.env.OPENAI_BASE_URL || 'https://opencode.ai/zen/go/v1',
      apiKey: process.env.OPENAI_API_KEY || '',
      model: process.env.OPENAI_MODEL || 'deepseek-v4-flash',
    }
  }
}

const SYSTEM_PROMPT = `You are a pixel-art game item icon designer. Generate a single SVG element based on the user's description.

Rules:
1. Output ONLY raw SVG code starting with <svg and ending with </svg>. No markdown, no explanation.
2. Use viewBox="0 0 64 64" (square canvas).
3. Pixel-art style: use <rect> elements for blocky pixels, avoid curves/gradients.
4. Use at most 8 distinct colors. Keep the palette cohesive.
5. Transparent background (do not add a background rect).
6. Center the subject within the canvas with ~4px padding.
7. Keep it simple and recognizable at 32x32 display size.`

function extractSvg(text: string): string | null {
  // Try to find <svg>...</svg>
  const match = text.match(/<svg[\s\S]*?<\/svg>/i)
  if (match)
    return match[0]

  // If the LLM wrapped it in markdown code blocks, strip them
  const codeBlockMatch = text.match(/```(?:svg|xml|html)?\s*([\s\S]*?)```/i)
  if (codeBlockMatch) {
    const inner = codeBlockMatch[1].trim()
    if (inner.includes('<svg'))
      return inner.match(/<svg[\s\S]*?<\/svg>/i)?.[0] || null
  }

  return null
}

export class LlmSvgProvider implements ArtistryProvider {
  readonly id = 'llm-svg'
  readonly name = 'LLM-to-SVG (Text Model)'

  private jobResults = new Map<string, ArtistryJobStatus>()
  private callbacks = new Map<string, (status: ArtistryJobStatus) => void>()

  setJobCallback(jobId: string, callback: (status: ArtistryJobStatus) => void) {
    this.callbacks.set(jobId, callback)
    const result = this.jobResults.get(jobId)
    if (result)
      callback(result)
  }

  private updateStatus(jobId: string, status: ArtistryJobStatus) {
    this.jobResults.set(jobId, status)
    const callback = this.callbacks.get(jobId)
    if (callback)
      callback(status)
  }

  async initialize(_config: Record<string, any>) {
    log.log('[LLM-SVG] Initialized.')
  }

  async generate(request: ArtistryRequest): Promise<ArtistryJob> {
    const config = getLlmConfig()
    if (!config.apiKey)
      throw new Error('LLM API Key not configured (llm-config.json or OPENAI_API_KEY env)')

    const jobId = request.extra?.internalJobId || `llm-svg-${Date.now()}`
    this.runGeneration(jobId, request.prompt, config)

    return {
      jobId,
      providerJobId: jobId,
    }
  }

  private async runGeneration(jobId: string, prompt: string, config: LlmConfig) {
    this.updateStatus(jobId, { status: 'running', actionLabel: 'Generating SVG with LLM...' })

    try {
      const url = `${config.baseURL.replace(/\/+$/, '')}/chat/completions`
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: prompt },
          ],
          temperature: 0.7,
          max_tokens: 2000,
        }),
      })

      if (!response.ok) {
        const errText = await response.text()
        throw new Error(`LLM API error ${response.status}: ${errText.slice(0, 200)}`)
      }

      const json = await response.json()
      const content = json.choices?.[0]?.message?.content || ''

      const svg = extractSvg(content)
      if (!svg)
        throw new Error('LLM did not return valid SVG code')

      const base64 = Buffer.from(svg, 'utf8').toString('base64')
      const dataUrl = `data:image/svg+xml;base64,${base64}`

      this.updateStatus(jobId, { status: 'succeeded', progress: 100, imageUrl: dataUrl })
      log.log(`[LLM-SVG] Generation succeeded for job ${jobId}`)
    }
    catch (e: any) {
      log.error(`[LLM-SVG] Generation failed: ${e.message}`)
      this.updateStatus(jobId, { status: 'failed', error: e.message })
    }
    finally {
      setTimeout(() => {
        this.callbacks.delete(jobId)
        this.jobResults.delete(jobId)
      }, 10000)
    }
  }

  async getStatus(jobId: string): Promise<ArtistryJobStatus> {
    return this.jobResults.get(jobId) || { status: 'queued' }
  }
}
