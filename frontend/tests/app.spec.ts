import { expect, test } from '@playwright/test'
import type { EvaluationCase, Run } from '../src/evaluations'

const run: Run = {
  id: 'test-run',
  started_at: '2026-11-28T23:02:56Z',
  finished_at: '2026-11-28T23:03:14Z',
  evaluation_version: '2.1.0', language: 'en',
  dataset: { file: 'golden_dataset_v2.json', version: '2.1.0', selected_case: null },
  generator: { model: 'test-generator', thinking: 'disabled' },
  judge: { deployment: 'test-deployment' },
  deepeval_version: '4.3.6',
  metric: {
    name: 'Correctness', method: 'G-Eval', threshold: .7,
    criteria: 'Compare the answer with the reference.',
    evaluation_steps: ['Identify the essential information.'],
    rubric: [{ score_range: [9, 10], expected_outcome: 'Complete answer.' }],
  },
  summary: {
    total: 2, passed: 1, failed: 0, errors: 1, success_rate: 1,
    score_distribution: [
      { score_range: [0, 2], count: 0 }, { score_range: [3, 5], count: 0 },
      { score_range: [6, 8], count: 0 }, { score_range: [9, 10], count: 1 },
    ],
  },
}
const cases: EvaluationCase[] = [
  { name: 'refund-deadline-direct', input: 'Is there a deadline?', expected_output: 'Within 30 days.', actual_output: 'The deadline is within 30 days.', score: .9, passed: true, reason: 'Correct deadline.', error: null },
  { name: 'password-reset-direct', input: 'I forgot my password.', expected_output: 'Use the password reset link.', actual_output: 'Confirm your email address.', score: null, passed: null, reason: null, error: { stage: 'judge', type: 'RateLimitError', http_status: 429 } },
]

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({ status: 500, json: { detail: 'Unhandled test request' } }))
})

test('preserves the landing copy and navigates by keyboard', async ({ page }) => {
  await page.route('**/api/runs', route => route.fulfill({ json: [] }))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Intelligence under scrutiny.' })).toBeVisible()
  for (const text of [
    'LLM EVALUATION LABORATORY',
    'An experimental laboratory for measuring, comparing, and understanding LLM performance through systematic evaluation.',
    'Generate real model responses against a curated golden dataset.',
    'Evaluate response correctness using structured criteria, rubrics, and LLM-as-a-Judge.',
    'Compare evaluation runs, investigate failures, and uncover performance trade-offs.',
  ]) await expect(page.getByText(text, { exact: true })).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(page.getByText('Skip to content')).toBeFocused()
  await page.getByRole('link', { name: 'EXPLORE THE LAB' }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('heading', { name: 'No evaluations yet' })).toBeVisible()
  await expect(page.locator('main')).toBeFocused()
  await page.goBack()
  await expect(page.getByRole('link', { name: 'Index' })).toHaveAttribute('aria-current', 'page')
})

test('streams a policy-based Playground evaluation, blocks rejected output, and keeps optional dataset review', async ({page})=>{
  const original='You can receive a full refund up to 90 days after purchase.'
  const stream=[
    {type:'stage',stage:'request_received',status:'completed',evaluation_mode:'support_policy'},
    {type:'stage',stage:'generator',status:'running',model:'deepseek-flash'},
    {type:'stage',stage:'generator',status:'completed',model:'deepseek-flash',actual_output:original,duration_ms:328},
    {type:'stage',stage:'correctness',status:'running',model:'judge-test',method:'G-Eval',evaluation_mode:'support_policy',basis:'Support policies · no reference answer required'},
    {type:'stage',stage:'correctness',status:'failed',model:'judge-test',method:'G-Eval',score:.42,passed:false,reason:'The stated 90-day period is not in the support policies.',threshold:.7,duration_ms:811,error:null,evaluation_mode:'support_policy',basis:'Support policies · no reference answer required'},
    {type:'stage',stage:'answer_relevancy',status:'running',model:'judge-test',method:'AnswerRelevancyMetric'},
    {type:'stage',stage:'answer_relevancy',status:'passed',model:'judge-test',method:'AnswerRelevancyMetric',score:.91,passed:true,reason:'The answer addresses the refund question.',threshold:.7,duration_ms:540,error:null},
    {type:'verdict',status:'rejected',blocked:true,delivered_answer:false,duration_ms:1701,errors:[]},
  ]
  await page.route('**/api/runs',route=>route.fulfill({json:[]}))
  await page.route('**/api/playground/chat',route=>route.fulfill({status:200,contentType:'application/x-ndjson',body:stream.map(event=>JSON.stringify(event)).join('\n')+'\n'}))
  await page.route('**/api/dataset/cases',route=>route.fulfill({status:201,json:{version:'2.1.0',total:31}}))
  await page.goto('/playground')
  await expect(page.getByRole('heading',{name:'Support Chat'})).toBeVisible()
  await expect(page.getByRole('heading',{name:'Evaluation Trace'})).toBeVisible()
  await expect(page.getByText(/Expected output/)).toHaveCount(0)
  await page.getByLabel('Message the Support Bot').fill('Can I get a refund after 90 days?')
  await page.getByRole('button',{name:'Send question'}).click()
  await expect(page.getByText('Response blocked')).toBeVisible()
  await expect(page.getByRole('heading',{name:'Request Received'})).toBeVisible()
  await expect(page.getByRole('heading',{name:'G-Eval Correctness'})).toBeVisible()
  await expect(page.getByRole('heading',{name:'Answer Relevancy'})).toBeVisible()
  await expect(page.getByRole('heading',{name:'Final Verdict'})).toBeVisible()
  await expect(page.getByText('The stated 90-day period is not in the support policies.')).toBeVisible()
  await expect(page.getByText(original)).toBeVisible()
  await expect(page.getByTestId('chat-panel')).not.toContainText(original)
  await expect(page.getByTestId('trace-panel')).toContainText('DeepSeek V4.1 Flash')
  await expect(page.getByTestId('trace-panel')).toContainText('811 ms')

  await page.getByRole('button',{name:/Contribute a Golden Dataset case/}).click()
  await page.getByLabel('Expected output · human-reviewed reference').fill('A full refund may be requested within 30 days of purchase.')
  const exportButton=page.getByRole('button',{name:'Add reviewed case'})
  await expect(exportButton).toBeDisabled()
  await page.getByLabel('I reviewed this reference answer.').check()
  await exportButton.click()
  await expect(page.locator('.dataset-export-message')).toContainText('Added to Golden Dataset v2.1.0')
})

test('delivers an unverified Playground answer when the Judge has an operational error', async ({page})=>{
  const answer='Use “Forgot password” and confirm the email registered to your account.'
  const stream=[
    {type:'stage',stage:'request_received',status:'completed'},
    {type:'stage',stage:'generator',status:'running',model:'deepseek-flash'},
    {type:'stage',stage:'generator',status:'completed',model:'deepseek-flash',actual_output:answer,duration_ms:240},
    {type:'stage',stage:'correctness',status:'running',model:'judge-test',method:'G-Eval'},
    {type:'stage',stage:'correctness',status:'error',model:'judge-test',method:'G-Eval',score:null,passed:null,reason:null,threshold:.7,duration_ms:700,error:{stage:'correctness',type:'RateLimitError',http_status:429}},
    {type:'stage',stage:'answer_relevancy',status:'running',model:'judge-test',method:'AnswerRelevancyMetric'},
    {type:'stage',stage:'answer_relevancy',status:'passed',model:'judge-test',method:'AnswerRelevancyMetric',score:.94,passed:true,reason:'Direct answer.',threshold:.7,duration_ms:500,error:null},
    {type:'verdict',status:'evaluation_incomplete',blocked:false,delivered_answer:true,duration_ms:1500,errors:[{stage:'correctness',type:'RateLimitError',http_status:429}]},
  ]
  await page.route('**/api/runs',route=>route.fulfill({json:[]}))
  await page.route('**/api/playground/chat',route=>route.fulfill({status:200,contentType:'application/x-ndjson',body:stream.map(event=>JSON.stringify(event)).join('\n')+'\n'}))
  await page.goto('/playground')
  await page.getByLabel('Message the Support Bot').fill('How do I reset my password?')
  await page.getByRole('button',{name:'Send question'}).click()
  await expect(page.getByTestId('chat-panel').getByText(answer)).toBeVisible()
  await expect(page.getByTestId('trace-panel').getByText('Evaluation incomplete')).toBeVisible()
  await expect(page.getByText('Response blocked')).toHaveCount(0)
  await expect(page.getByTestId('trace-panel')).toContainText('Operational error')
  await expect(page.getByTestId('trace-panel')).toContainText('HTTP 429')
  await expect(page.getByTestId('chat-panel')).toContainText('unverified')
})

test('keeps the two-column Playground within narrow screens', async ({page})=>{
  await page.goto('/playground')
  for (const width of [320,390,760,1366]) {
    await page.setViewportSize({width,height:850})
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width)
  }
})

test('breaks the Dashboard with worst-case text at mobile and desktop widths',async({page})=>{
  await page.route('**/api/runs',route=>route.fulfill({json:[run]}))
  await page.route('**/api/runs/test-run/cases',route=>route.fulfill({json:cases}))
  await page.goto('/dashboard')
  await page.getByRole('link',{name:'Worst case'}).click()
  await expect(page.getByRole('link',{name:'Worst case'})).toHaveAttribute('aria-current','page')
  for(const width of [320,1366,1920]){
    await page.setViewportSize({width,height:width===1366?768:900})
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width)
  }
})

test('lets people explore the evaluation trace and interrupts rapid changes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const input = page.getByRole('button', { name: /01 · INPUT/ })
  const judge = page.getByRole('button', { name: /02 · JUDGE/ })
  const output = page.getByRole('button', { name: /03 · OUTPUT/ })
  await expect(input).toHaveAttribute('aria-pressed', 'true')
  await output.click()
  await judge.click()
  await expect(judge).toHaveAttribute('aria-pressed', 'true')
  await expect(output).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByText('The judge compares the response against criteria, steps, and a rubric.')).toBeVisible()
  await expect.poll(() => page.evaluate(() => {
    const track = document.querySelector('.method-track')!.getBoundingClientRect()
    const dot = document.querySelector('.method-track-signal')!.getBoundingClientRect()
    return Math.abs((dot.left + dot.width / 2) - (track.left + track.width / 2))
  })).toBeLessThan(2)
  await input.focus()
  await page.keyboard.press('Space')
  await expect(input).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByText('Each case pairs a question with an expected answer.')).toBeVisible()
})

test('plays and replays the evaluation trace and settles instantly under reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.goto('/')
  const replay = page.getByRole('button', { name: /evaluation trace/i })
  await expect(replay).toContainText('RESTART TRACE', { timeout: 4_000 })
  await expect(page.getByRole('button', { name: /03 · OUTPUT/ })).toHaveAttribute('aria-pressed', 'true', { timeout: 4_000 })
  await expect(replay).toContainText('PLAY TRACE', { timeout: 2_000 })

  await replay.click()
  await expect(replay).toContainText('RESTART TRACE')
  const markerStart = await page.locator('.method-track-signal').evaluate(marker => marker.getBoundingClientRect().left)
  await page.waitForFunction(start => {
    const marker = document.querySelector('.method-track-signal')
    return marker !== null && marker.getBoundingClientRect().left > start + 80
  }, markerStart, { timeout: 2_500 })
  const judge = page.getByRole('button', { name: /02 · JUDGE/ })
  await judge.click()
  await expect(judge).toHaveAttribute('aria-pressed', 'true')
  await expect(replay).toContainText('PLAY TRACE')

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await replay.click()
  await expect(page.getByRole('button', { name: /03 · OUTPUT/ })).toHaveAttribute('aria-pressed', 'true')
  const atEnd = await page.evaluate(() => {
    const track = document.querySelector('.method-track')!.getBoundingClientRect()
    const dot = document.querySelector('.method-track-signal')!.getBoundingClientRect()
    return Math.abs((dot.left + dot.width / 2) - track.right) < 2
  })
  expect(atEnd).toBe(true)
})

test('keeps the landing title and trace usable with reduced motion and enlarged text', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 761, height: 900 })
  await page.goto('/')
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%' })
  const titleIsClipped = await page.evaluate(() => [...document.querySelectorAll('.hero-line-inner')].some(element => {
    const range = document.createRange()
    range.selectNodeContents(element)
    return range.getBoundingClientRect().right > element.parentElement!.getBoundingClientRect().right + 1
  }))
  expect(titleIsClipped).toBe(false)
  await expect(page.locator('.hero-line-inner').first()).toHaveCSS('transform', 'none')
  await page.getByRole('button', { name: /03 · OUTPUT/ }).click()
  await expect(page.getByText('Scores, reasons, and errors make each run ready to investigate.')).toBeVisible()
  const atEnd = await page.evaluate(() => {
    const track = document.querySelector('.method-track')!.getBoundingClientRect()
    const dot = document.querySelector('.method-track-signal')!.getBoundingClientRect()
    return Math.abs((dot.left + dot.width / 2) - track.right) < 2
  })
  expect(atEnd).toBe(true)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(761)
  await page.setViewportSize({ width: 320, height: 900 })
  const stageContentsFit = await page.locator('.method-node').evaluateAll(buttons => buttons.every(button =>
    button.scrollWidth <= button.clientWidth + 1,
  ))
  expect(stageContentsFit).toBe(true)
})

test('shows outcome counts and routes operational errors to their actual case details', async ({ page }) => {
  await page.route('**/api/runs', route => route.fulfill({ json: [run] }))
  await page.route('**/api/runs/test-run/cases', route => route.fulfill({ json: cases }))
  await page.goto('/dashboard')
  await expect(page.locator('.metric-grid')).toContainText('50%')
  await expect(page.locator('.metric-grid')).toContainText('0.90')
  await expect(page.getByRole('heading', { name: 'Case Outcomes' })).toBeVisible()
  await expect(page.getByLabel('2 cases: 1 approved, 0 failed, 1 operational error')).toBeVisible()
  await page.goto('/workbench?run=test-run&status=error')
  await expect(page.getByText('HTTP 429 · Rate limit')).toBeVisible()
  await expect(page.getByText('Confirm your email address.')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'password-reset-direct' })).toBeVisible()
  await page.getByLabel('Filter by outcome').selectOption('failed')
  await expect(page.getByText('No cases match this outcome.')).toBeVisible()
  await page.getByLabel('Filter by outcome').selectOption('all')
  await page.getByRole('button', { name: 'Next case' }).click()
  await expect(page.getByRole('heading', { name: 'password-reset-direct' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'password-reset-direct' })).toBeVisible()
  await page.getByText('Run Metadata', { exact: true }).click()
  await expect(page.getByText('test-deployment', { exact: true })).toBeVisible()
})

test('compares compatible inputs and shows missing scores as errors', async ({ page }) => {
  const baseline = { ...run, id: 'baseline-run', finished_at: '2026-11-27T22:05:00Z' }
  await page.route('**/api/runs', route => route.fulfill({ json: [run, baseline] }))
  await page.route('**/api/runs/test-run/cases', route => route.fulfill({ json: cases }))
  await page.route('**/api/runs/baseline-run/cases', route => route.fulfill({ json: [{ ...cases[0], score: .8 }, cases[1]] }))
  await page.goto('/dashboard')
  await page.getByLabel('Baseline run').selectOption(baseline.id)
  const table = page.getByRole('region', { name: 'Case score comparison table' })
  await expect(table).toContainText('+0.10')
  await expect(table.getByRole('row').filter({ hasText: 'password-reset-direct' })).toContainText('Error')
})

test('recovers from a history error and waits for a streamed evaluation', async ({ page }) => {
  let initialFailure = true
  let posts = 0
  let postedPath = ''
  let finishRequest!: () => void
  const hold = new Promise<void>(resolve => { finishRequest = resolve })
  await page.route('**/api/runs', async route => {
    if (initialFailure) {
      initialFailure = false
      return route.fulfill({ status: 503, json: { detail: 'Unavailable' } })
    }
    return route.fulfill({ json: [] })
  })
  await page.route('**/api/runs/stream', async route => {
    posts++
    postedPath = new URL(route.request().url()).pathname
    expect(route.request().method()).toBe('POST')
    await hold
    const runningRun: Run = {
      ...run,
      status: 'running',
      finished_at: null,
      processed_cases: 0,
      total_cases: run.summary.total,
    }
    const events = [
      { type: 'run_started', total: run.summary.total, run: runningRun },
      { type: 'run', run, cases },
    ]
    return route.fulfill({
      status: 200,
      contentType: 'application/x-ndjson',
      body: events.map(event => JSON.stringify(event)).join('\n') + '\n',
    })
  })
  await page.route('**/api/runs/test-run/cases', route => route.fulfill({ json: cases }))
  await page.goto('/dashboard')
  await expect(page.getByRole('alert')).toContainText('HTTP 503')
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByRole('heading', { name: 'No evaluations yet' })).toBeVisible()
  await page.getByRole('button', { name: 'Run Evaluation' }).click()
  await expect(page.getByText('Waiting for the Generator and Judge.', { exact: false })).toBeVisible()
  await expect(page.getByRole('button', { name: /Evaluation running/ })).toBeDisabled()
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  finishRequest()
  await expect(page.getByRole('heading', { name: 'Case Outcomes' })).toBeVisible()
  expect(posts).toBe(1)
  expect(postedPath).toBe('/api/runs/stream')
})

test('reflows long responses and case names at compact widths', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  const longName = 'corporate-account-credential-reset-with-an-unavailable-recovery-email-address'
  const longText = 'See the documentation at https://support.example.com/workspaces/corporate-account/recovery/identity?flow=confirm-registered-email&context=support-operations.' + '\n\n' + 'Follow the recommended steps for users who are having trouble signing in. '.repeat(22)
  await page.route('**/api/runs', route => route.fulfill({ json: [run] }))
  await page.route('**/api/runs/test-run/cases', route => route.fulfill({ json: [{ ...cases[0], name: longName, actual_output: longText, passed: false, score: .2 }, { ...cases[1], actual_output: null }] }))
  await page.goto('/workbench')
  await expect(page.getByRole('heading', { name: longName })).toBeVisible()
  await expect(page.locator('.answers section').last()).toContainText('support.example.com')
  await expect(page.locator('.case-heading')).toContainText('Failed')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.getByRole('button', { name: 'Next case' }).click()
  await expect(page.getByText('No response returned.')).toBeVisible()
  await page.goto('/')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  expect(await page.locator('.hero h1').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('handles an entirely unscored run and rejects changed dataset content', async ({ page }) => {
  const baseline = { ...run, id: 'baseline-run', finished_at: '2026-11-27T22:05:00Z' }
  const unscored = {
    ...run,
    summary: { ...run.summary, passed: 0, errors: 2, success_rate: null },
  }
  const failedCases = cases.map(item => ({ ...item, score: null, passed: null, error: cases[1].error }))
  await page.route('**/api/runs', route => route.fulfill({ json: [unscored, baseline] }))
  await page.route('**/api/runs/test-run/cases', route => route.fulfill({ json: failedCases }))
  await page.route('**/api/runs/baseline-run/cases', route => route.fulfill({ json: [{ ...cases[0], input: 'What was the previous deadline?' }, cases[1]] }))
  await page.goto('/dashboard')
  await expect(page.getByRole('heading', { name: 'Case Outcomes' })).toBeVisible()
  await expect(page.getByText('Scores will appear when the Judge completes this metric.')).toBeVisible()
  await expect(page.locator('.metric-grid')).toContainText('0%')
  await expect(page.locator('.metric-grid')).not.toContainText('NaN')
  await page.getByLabel('Baseline run').selectOption(baseline.id)
  await expect(page.getByRole('alert')).toContainText('different case inputs')
})

test('updates all dashboard values when selecting a run and avoids horizontal overflow', async ({ page }) => {
  const earlier = {
    ...run,
    id: '02f915c9-93f8-49ae-8111-41c1358f05ee',
    finished_at: '2026-11-27T22:05:00Z',
    generator: { model: 'deepseek-flash-customer-support-production', thinking: 'disabled' },
    judge: { deployment: 'gpt-4-1-mini-customer-support-evaluation-westus3' },
    dataset: { file: 'golden_support_bot_customer_service_policies_2025_02_27.json', selected_case: null },
    summary: {
      total: 2, passed: 0, failed: 1, errors: 1, success_rate: 0,
      score_distribution: [
        { score_range: [0, 2] as [number, number], count: 1 },
        { score_range: [3, 5] as [number, number], count: 0 },
        { score_range: [6, 8] as [number, number], count: 0 },
        { score_range: [9, 10] as [number, number], count: 0 },
      ],
    },
  }
  const earlierCases = [{ ...cases[0], score: .2, passed: false }, cases[1]]
  await page.route('**/api/runs', route => route.fulfill({ json: [run, earlier] }))
  await page.route('**/api/runs/test-run/cases', route => route.fulfill({ json: cases }))
  await page.route(`**/api/runs/${earlier.id}/cases`, route => route.fulfill({ json: earlierCases }))
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/dashboard')
  await expect(page.getByRole('heading', { name: 'Evaluation Overview.' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await expect(page.locator('.dashboard-run-button')).toHaveCSS('white-space', 'nowrap')
  await page.getByRole('button', { name: new RegExp(`Select run ${earlier.id}`) }).click()
  await expect(page.locator('.metric-grid')).toContainText('0%')
  await expect(page.locator('.metric-grid')).toContainText('0.20')
  await expect(page.getByText(earlier.generator.model, { exact: true })).toBeVisible()
  await expect(page.getByText(earlier.dataset.file, { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

test('shows both metric verdicts and keeps incomplete cases out of total coverage', async ({ page }) => {
  const dualRun: Run = {
    ...run,
    id: 'dual-metric-run',
    dataset: { file: 'golden_dataset_v2.json', version: '2.1.0', selected_case: null },
    metrics: {
      correctness: run.metric,
      answer_relevancy: { name: 'Answer Relevancy', method: 'AnswerRelevancyMetric', threshold: .7, criteria: 'Relevance to input.', evaluation_steps: [], rubric: [] },
    },
  }
  const partialCase: EvaluationCase = {
    ...cases[0], category: 'prompt-injection', difficulty: 'hard', status: 'partial', passed: null,
    metrics: {
      correctness: { score: .4, passed: false, reason: 'The answer contains an unsupported claim.', threshold: .7, error: null },
      answer_relevancy: { score: null, passed: null, reason: null, threshold: .7, error: { stage: 'answer_relevancy', type: 'RateLimitError', http_status: 429 } },
    },
    errors: { answer_relevancy: { stage: 'answer_relevancy', type: 'RateLimitError', http_status: 429 } },
  }
  const partialRun = { ...dualRun, summary: { ...dualRun.summary, passed: 0, failed: 0, errors: 1, success_rate: null } }
  await page.route('**/api/runs', route => route.fulfill({ json: [partialRun] }))
  await page.route('**/api/runs/dual-metric-run/cases', route => route.fulfill({ json: [partialCase] }))
  await page.goto('/workbench')
  await expect(page.locator('.input-block .response-text')).toHaveAttribute('lang', 'en')
  await expect(page.locator('.case-taxonomy')).toContainText('prompt injection')
  await expect(page.locator('.case-taxonomy')).toContainText('hard')
  await expect(page.locator('.case-taxonomy')).toContainText('partial')
  await expect(page.locator('.metric-verdicts')).toContainText('Correctness · G-Eval')
  await expect(page.locator('.metric-verdicts')).toContainText('Answer Relevancy')
  await expect(page.locator('.metric-verdicts')).toContainText('HTTP 429')
  await expect(page.getByRole('heading', { name: 'Error Details' })).toBeVisible()
})

test('rejects runs with different dataset or evaluation versions and metric settings', async ({ page }) => {
  const metrics = {
    correctness: run.metric,
    answer_relevancy: { name: 'Answer Relevancy', method: 'AnswerRelevancyMetric', threshold: .7, criteria: 'Relevance to input.', evaluation_steps: [], rubric: [] },
  }
  const current: Run = { ...run, id: 'current-v2', dataset: { file: 'golden_dataset_v2.json', version: '2.1.0', selected_case: null }, metrics }
  const wrongVersion: Run = { ...current, id: 'wrong-version', dataset: { ...current.dataset, version: '1.0.0' } }
  const wrongEvaluation: Run = { ...current, id: 'wrong-evaluation', evaluation_version: '2.0.0' }
  const wrongMetric: Run = { ...current, id: 'wrong-metric', metrics: { ...metrics, answer_relevancy: { ...metrics.answer_relevancy, threshold: .8 } } }
  await page.route('**/api/runs', route => route.fulfill({ json: [current, wrongVersion, wrongEvaluation, wrongMetric] }))
  await page.route('**/api/runs/current-v2/cases', route => route.fulfill({ json: cases }))
  await page.goto('/dashboard')
  await expect(page.getByText('Not enough comparable runs yet.')).toBeVisible()
})
