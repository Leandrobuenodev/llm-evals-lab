export interface RubricBand {
  score_range: [number, number]
  expected_outcome: string
}

interface ScoreBand {
  score_range: [number, number]
  count: number
}

export interface Run {
  id: string
  started_at: string
  finished_at: string | null
  status?: 'running' | 'completed' | 'interrupted' | 'failed'
  updated_at?: string
  processed_cases?: number
  total_cases?: number
  current_case?: string | null
  current_stage?: string | null
  failure?: { type: string; message: string }
  evaluation_version?: string
  language?: string
  dataset: { file: string; version?: string; selected_case: string | null }
  generator: { model: string; thinking: string }
  judge: { deployment: string }
  deepeval_version: string
  metric: {
    name: string
    method: string
    threshold: number
    criteria: string
    evaluation_steps: string[]
    rubric: RubricBand[]
  }
  metrics?: Record<MetricKey, MetricConfig>
  summary: {
    total: number
    passed: number
    failed: number
    errors: number
    success_rate: number | null
    score_distribution: ScoreBand[]
    metrics?: Record<MetricKey, MetricSummary>
    category_performance?: { category: string; total: number; passed: number; coverage: number; success_rate: number | null }[]
  }
}

export type MetricKey = 'correctness' | 'answer_relevancy'
export interface MetricConfig { name: string; method: string; threshold: number; criteria: string; evaluation_steps: string[]; rubric: RubricBand[] }
export interface MetricSummary { passed: number; failed: number; errors: number; coverage: number; success_rate: number | null; average_score: number | null; score_distribution: ScoreBand[] }
export interface MetricResult { score: number | null; passed: boolean | null; reason: string | null; threshold: number; status?: 'passed'|'failed'|'error'; error: {stage:string;type:string;http_status:number|null}|null }
export type PlaygroundStageKey = 'request_received' | 'generator' | 'correctness' | 'answer_relevancy'
export interface PlaygroundOperationalError { stage: string; type: string; http_status: number | null }
export interface BatchProgressEvent {
  type: 'run_started' | 'case_started' | 'stage_started' | 'stage_completed' | 'case_completed' | 'run_completed' | 'run' | 'error'
  index?: number; total?: number; case_name?: string; stage?: string; status?: string
  counts?: { approved: number; failed: number; errors: number }
  run?: Run; cases?: EvaluationCase[]; message?: string; http_status?: number | null
}
export interface PlaygroundStageEvent {
  type: 'stage'
  stage: PlaygroundStageKey
  status: 'running' | 'completed' | 'passed' | 'failed' | 'error'
  evaluation_mode?: 'support_policy'
  model?: string
  method?: string
  label?: string
  basis?: string
  actual_output?: string
  score?: number | null
  passed?: boolean | null
  reason?: string | null
  threshold?: number
  duration_ms?: number
  error?: PlaygroundOperationalError | null
  interaction_id?: string
}
export interface PlaygroundVerdictEvent {
  type: 'verdict'
  status: 'approved' | 'rejected' | 'evaluation_incomplete' | 'operational_error'
  blocked: boolean
  delivered_answer: boolean
  duration_ms: number
  errors: PlaygroundOperationalError[]
  interaction_id?: string
}
export type PlaygroundEvent = PlaygroundStageEvent | PlaygroundVerdictEvent

export interface PlaygroundInteraction {
  id: string; status: 'running' | 'completed' | 'interrupted' | 'failed'
  started_at: string; updated_at: string; finished_at: string | null; duration_ms: number | null
  input: string; expected_output: string; actual_output: string | null
  models: { generator?: string; judge?: string }; stages: PlaygroundEvent[]
  metrics: Partial<Record<MetricKey, MetricResult>>; verdict: PlaygroundVerdictEvent | null
  errors: PlaygroundOperationalError[]; interruption_reason?: string
}

export interface EvaluationCase {
  name: string
  input: string
  expected_output: string
  actual_output: string | null
  score: number | null
  passed: boolean | null
  reason: string | null
  error: { stage: string; type: string; http_status: number | null } | null
  errors?: Record<string, { stage: string; type: string; http_status: number | null }> | null
  metrics?: Partial<Record<MetricKey, MetricResult>>
  category?: string
  difficulty?: string
  status?: string
}

export async function request<T>(path: string, options?: RequestInit): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, options)
  } catch (error) {
    if (options?.signal?.aborted) throw error
    throw new Error('The local evaluation API could not be reached.')
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    const detail = typeof payload?.detail === 'string' ? ` ${payload.detail}` : ''
    throw new Error(`The evaluation API returned HTTP ${response.status}.${detail}`)
  }
  return response.json()
}

const modelDisplayNames: Record<string, string> = {
  'openthread-chat': 'GPT-4.1 mini',
  'deepseek-flash': 'DeepSeek V4.1 Flash',
}

export const displayModelName = (identifier: string) => modelDisplayNames[identifier] ?? identifier

export const getRuns = (signal: AbortSignal) => request<Run[]>('/runs', { signal })
export const getPlaygroundInteractions = () => request<PlaygroundInteraction[]>('/playground/interactions')
export const getCases = (id: string, signal: AbortSignal) =>
  request<EvaluationCase[]>(`/runs/${encodeURIComponent(id)}/cases`, { signal })
export const startEvaluation = () => request<Run>('/runs', { method: 'POST' })
export async function streamBatchEvaluation(onEvent: (event: BatchProgressEvent) => void) {
  const response = await fetch('/api/runs/stream', { method: 'POST', headers: { Accept: 'application/x-ndjson' } })
  if (!response.ok || !response.body) throw new Error(`The evaluation API returned HTTP ${response.status}.`)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  const consume = (line: string) => {
    if (!line.trim()) return
    const event = JSON.parse(line) as BatchProgressEvent
    onEvent(event)
    if (event.type === 'error') throw new Error(event.message ?? 'The batch evaluation failed.')
  }
  while (true) {
    const { value, done } = await reader.read()
    pending += decoder.decode(value, { stream: !done })
    const lines = pending.split('\n'); pending = lines.pop() ?? ''
    lines.forEach(consume)
    if (done) break
  }
  if (pending.trim()) consume(pending)
}
export const generatePlaygroundAnswer = (input: string) => request<{input:string;actual_output:string;generator:string}>('/playground/answer', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({input})})
export const evaluatePlaygroundAnswer = (input:string, expected_output:string, actual_output:string) => request<{metrics:Record<MetricKey,MetricResult>}>('/playground/evaluate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({input,expected_output,actual_output})})
export const exportGoldenCase = (value:{name:string;input:string;expected_output:string;category:string;difficulty:string}) => request<{case:typeof value;version:string;total:number}>('/dataset/cases',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)})

export async function streamPlaygroundChat(
  input: string,
  onEvent: (event: PlaygroundEvent) => void,
  signal?: AbortSignal,
) {
  let response: Response
  try {
    response = await fetch('/api/playground/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify({ input }),
      signal,
    })
  } catch {
    if (signal?.aborted) throw new DOMException('The request was cancelled.', 'AbortError')
    throw new Error('The local evaluation API could not be reached.')
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    const detail = typeof payload?.detail === 'string' ? ` ${payload.detail}` : ''
    throw new Error(`The evaluation API returned HTTP ${response.status}.${detail}`)
  }
  if (!response.body) throw new Error('The evaluation API did not return a live evaluation trace.')

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  const consume = async (line: string) => {
    if (!line.trim()) return
    onEvent(JSON.parse(line) as PlaygroundEvent)
    // Let the UI commit each real stage when several NDJSON records share one network chunk.
    await new Promise<void>(resolve => setTimeout(resolve, 0))
  }
  while (true) {
    const { value, done } = await reader.read()
    pending += decoder.decode(value, { stream: !done })
    const lines = pending.split('\n')
    pending = lines.pop() ?? ''
    for (const line of lines) await consume(line)
    if (done) break
  }
  await consume(pending)
}

const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' })
const percentage = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 })
export const formatDate = (value: string | null | undefined) => value ? date.format(new Date(value)) : 'In progress'
export const formatPercent = (value: number | null) => value === null ? '—' : percentage.format(value)
export const formatScore = (value: number | null) => value === null ? '—' : value.toFixed(2)
export const runScope = (run: Run) => run.dataset.selected_case ?? 'Full dataset'
export const scoreCount = (run: Run) => run.summary.passed + run.summary.failed
export const coverage = (run: Run) => run.summary.total ? scoreCount(run) / run.summary.total : null

export function averageScore(cases: EvaluationCase[]) {
  const scores = cases.flatMap(({ score }) => score === null ? [] : [score])
  return scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null
}

export function outcome(item: EvaluationCase) {
  if (item.status === 'partial') return { label: 'Partial', style: 'error' }
  if (item.errors && Object.keys(item.errors).length) return { label: 'Error', style: 'error' }
  if (item.error) return { label: 'Error', style: 'error' }
  if (item.passed === true) return { label: 'Approved', style: 'approved' }
  if (item.passed === false) return { label: 'Failed', style: 'failed' }
  return { label: 'Unscored', style: 'neutral' }
}

export function supportsComparison(run: Run, other: Run) {
  const sameMetric = (left: MetricConfig, right: MetricConfig) =>
    left.name === right.name && left.method === right.method && left.threshold === right.threshold &&
    left.criteria === right.criteria && JSON.stringify(left.evaluation_steps) === JSON.stringify(right.evaluation_steps) &&
    left.rubric.length === right.rubric.length && left.rubric.every((band, index) => {
      const baseline = right.rubric[index]
      return band.expected_outcome === baseline.expected_outcome &&
        band.score_range[0] === baseline.score_range[0] && band.score_range[1] === baseline.score_range[1]
    })
  const sameMetricSet = run.metrics || other.metrics
    ? Boolean(run.metrics && other.metrics &&
      Object.keys(run.metrics).sort().join('|') === Object.keys(other.metrics).sort().join('|') &&
      Object.keys(run.metrics).every(key => sameMetric(run.metrics![key as MetricKey], other.metrics![key as MetricKey])))
    : sameMetric(run.metric, other.metric)
  return (run.status === undefined || run.status === 'completed') &&
    (other.status === undefined || other.status === 'completed') && run.id !== other.id &&
    run.evaluation_version === other.evaluation_version &&
    run.dataset.file === other.dataset.file &&
    run.dataset.version === other.dataset.version &&
    run.dataset.selected_case === other.dataset.selected_case &&
    run.summary.total === other.summary.total &&
    run.deepeval_version === other.deepeval_version &&
    sameMetricSet
}

export function matchedCases(current: EvaluationCase[], baseline: EvaluationCase[]) {
  const byName = new Map(baseline.map(item => [item.name, item]))
  const pairs = current.flatMap(item => {
    const other = byName.get(item.name)
    return other && item.input === other.input && item.expected_output === other.expected_output
      ? [{ current: item, baseline: other }]
      : []
  })
  return pairs.length === current.length && pairs.length === baseline.length ? pairs : null
}
