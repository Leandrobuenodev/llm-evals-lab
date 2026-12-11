import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { gsap } from 'gsap'
import { Link } from 'react-router-dom'
import {
  averageScore, coverage, displayModelName, formatDate, formatPercent, formatScore, getCases, type BatchProgressEvent, type MetricKey,
  matchedCases, supportsComparison, type EvaluationCase, type Run,
} from './evaluations'
import { FetchError, Notice } from './layout'
import { useRemote } from './useRemote'

const circumference = 2 * Math.PI * 46

export function Dashboard({
  run, runs, cases, caseError, retryCases, compareId, onCompare, onSelectRun,
  onRunEvaluation, evaluationPending, evaluationError, batchProgress, batchStartedAt,
  devDataMode = false,
}: {
  run: Run; runs: Run[]; cases?: EvaluationCase[]; caseError?: string; retryCases: () => void
  compareId: string | null; onCompare: (id: string) => void; onSelectRun: (id: string) => void
  onRunEvaluation: () => void; evaluationPending: boolean; evaluationError?: string
  batchProgress?: BatchProgressEvent; batchStartedAt?: number
  devDataMode?: boolean
}) {
  const comparisonRuns = runs.filter(item => supportsComparison(run, item))
  const baseline = comparisonRuns.find(item => item.id === compareId) ?? comparisonRuns[0]
  const baselineCases = useRemote(baseline?.id ?? null, getCases)
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!evaluationPending) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [evaluationPending])
  const lastCase = batchProgress?.type === 'case_completed' ? batchProgress : undefined
  const currentCase = batchProgress?.type === 'case_started' || batchProgress?.type === 'stage_started' ? batchProgress : undefined
  const stageName: Record<string, string> = { generator: 'Generator', correctness: 'Correctness', answer_relevancy: 'Answer Relevancy' }
  const isRunActive = evaluationPending || run.status === 'running'
  const startedAtMs = batchStartedAt ?? Date.parse(run.started_at)
  const elapsed = isRunActive ? Math.max(0, Math.floor((now - startedAtMs) / 1000)) : 0
  const totalCases = batchProgress?.total ?? run.summary.total
  const metrics = [
    ['Total cases', run.summary.total],
    ['Approved', run.summary.passed],
    ['Failed', run.summary.failed],
    ['Errors', run.summary.errors],
    ['Coverage', formatPercent(coverage(run))],
    ['Pass rate · scored', formatPercent(run.summary.success_rate)],
    ['Correctness avg', cases ? formatScore(averageScore(cases)) : '—'],
    ['Threshold', formatScore(run.metric.threshold)],
  ] as const

  return (
    <div className="eval-dashboard">
      <section className="dashboard-overview" aria-labelledby="overview-title">
        <div className="dashboard-title-group">
          <p className="dashboard-overline">{run.status === 'running' ? 'RUN IN PROGRESS' : run.status === 'interrupted' ? 'INTERRUPTED RUN' : run.status === 'failed' ? 'FAILED RUN' : 'RUN REPORT'} <span>·</span> {formatDate(run.finished_at ?? run.started_at)}</p>
          <h1 id="overview-title">Evaluation <br />Overview<span>.</span></h1>
          <p className="dashboard-context">Pass rate counts cases with a recorded verdict; coverage includes the full dataset.</p>
        </div>
        <dl className="metric-grid">
          {metrics.map(([label, value], index) => (
            <div key={label} style={{ '--metric-index': index } as CSSProperties}>
              <dt>{label}</dt><dd>{value}</dd>
            </div>
          ))}
        </dl>
      </section>

      {isRunActive && <section className="batch-progress" role="status" aria-live="polite">
        <div className="batch-progress-heading"><span className="spinner" aria-hidden="true" /><strong>Running Evaluation</strong><span>{lastCase?.index ?? run.processed_cases ?? 0}/{batchProgress?.total ?? run.total_cases ?? run.summary.total} cases</span><time>{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</time></div>
        <div className="batch-progress-track" role="progressbar" aria-label="Cases processed" aria-valuemin={0} aria-valuemax={totalCases} aria-valuenow={lastCase?.index ?? run.processed_cases ?? 0}><i style={{ width: `${100 * (lastCase?.index ?? run.processed_cases ?? 0) / (totalCases || 1)}%` }} /></div>
        <p>{currentCase?.case_name ?? run.current_case ? <><b>{currentCase?.case_name ?? run.current_case}</b><span> · {stageName[currentCase?.stage ?? run.current_stage ?? ''] ?? currentCase?.stage ?? run.current_stage ?? 'Preparing'}</span></> : 'Preparing evaluation…'}</p>
        <div className="batch-progress-counts"><span>Approved <b>{lastCase?.counts?.approved ?? run.summary.passed}</b></span><span>Failed <b>{lastCase?.counts?.failed ?? run.summary.failed}</b></span><span>Errors <b>{lastCase?.counts?.errors ?? run.summary.errors}</b></span></div>
      </section>}
      {evaluationError && <Notice error>{evaluationError} Check run history before submitting again.</Notice>}
      {caseError && <FetchError message={caseError} retry={retryCases} />}

      <div className="dashboard-visuals">
        <section className="dashboard-panel outcome-panel" aria-labelledby="outcomes-title">
          <PanelTitle id="outcomes-title">Case Outcomes</PanelTitle>
          <div className="outcomes-content">
            <OutcomeRing run={run} />
            <ul className="outcome-legend">
              <OutcomeLegend label="Approved" count={run.summary.passed} kind="approved" />
              <OutcomeLegend label="Failed" count={run.summary.failed} kind="failed" />
              <OutcomeLegend label="Errors" count={run.summary.errors} kind="error" />
              {run.summary.total > run.summary.passed + run.summary.failed + run.summary.errors &&
                <OutcomeLegend label="Unscored" count={run.summary.total - run.summary.passed - run.summary.failed - run.summary.errors} kind="unscored" />}
            </ul>
          </div>
        </section>

        <section className="dashboard-panel metric-results-panel" aria-labelledby="metric-results-title">
          <PanelTitle id="metric-results-title">Metric Signals</PanelTitle>
          <div className="metric-results-grid">{(['correctness','answer_relevancy'] as MetricKey[]).map(key => <MetricSignal key={key} run={run} cases={cases} metricKey={key} />)}</div>
        </section>

        <section className="dashboard-panel compare-panel" aria-labelledby="compare-title">
          <PanelTitle id="compare-title">Run Comparison</PanelTitle>
          {comparisonRuns.length === 0 ? (
            <div className="comparison-empty"><strong>Not enough comparable<br className="desktop-break" /> runs yet.</strong><p>Compare performance across compatible evaluation runs.</p></div>
          ) : (
            <>
              <label className="field compare-picker"><span>Baseline run</span>
                <select value={baseline?.id ?? ''} onChange={event => onCompare(event.target.value)}>
                  <option value="">Select a compatible run</option>
                  {comparisonRuns.map(item => <option key={item.id} value={item.id}>{formatDate(item.started_at)} · {displayModelName(item.generator.model)}</option>)}
                </select>
              </label>
              {baselineCases.loading && <p className="compare-status">Loading baseline…</p>}
              {baselineCases.error && <FetchError message={baselineCases.error} retry={baselineCases.retry} />}
              {baseline && cases && baselineCases.data && <Comparison current={run} baseline={baseline} cases={cases} baselineCases={baselineCases.data} />}
            </>
          )}
        </section>
      </div>

      <div className="dashboard-bottom">
        <section className="dashboard-panel category-panel" aria-labelledby="category-title">
          <PanelTitle id="category-title">Performance by Category</PanelTitle>
          <CategoryPerformance run={run} cases={cases} />
        </section>
        <section className="dashboard-panel execution-panel" aria-labelledby="execution-title">
          <PanelTitle id="execution-title">Execution Information</PanelTitle>
          <dl className="execution-data">
            <Info label="Generator" value={displayModelName(run.generator.model)} />
            <Info label="Judge" value={displayModelName(run.judge.deployment)} />
            <Info label="Framework" value={`DeepEval ${run.deepeval_version}`} />
            <Info label="Metric" value={`${run.metric.method} ${run.metric.name}`} />
            <Info label="Dataset" value={`${run.dataset.file}${run.dataset.version ? ` · v${run.dataset.version}` : ''}`} />
            <Info label="Run ID" value={run.id} />
            <Info label="State" value={run.status ?? 'completed'} />
            <Info label="Cases processed" value={`${run.processed_cases ?? run.summary.total}/${run.total_cases ?? run.summary.total}`} />
            <Info label="Execution Date" value={formatDate(run.finished_at ?? run.started_at)} />
          </dl>
        </section>

        <section className="dashboard-panel history-panel" aria-labelledby="history-title">
          <div className="history-title-row">
            <PanelTitle id="history-title">Run History</PanelTitle>
            <button className="dashboard-run-button" onClick={onRunEvaluation} disabled={evaluationPending || isRunActive}>
              {isRunActive ? <><span className="spinner" aria-hidden="true" /> Running Evaluation</> : 'Run Evaluation'}
            </button>
          </div>
          <div className="history-table-wrap" role="region" aria-label="Evaluation run history">
            <table className="dashboard-history">
              <thead><tr><th scope="col">Run ID</th><th scope="col">Execution Date</th></tr></thead>
              <tbody>
                {runs.map(item => (
                  <tr key={item.id} data-current={item.id === run.id || undefined}>
                    <td><button className="history-select" aria-current={item.id === run.id ? 'true' : undefined}
                      onClick={() => { if (item.id !== run.id) onSelectRun(item.id) }}
                      aria-label={`${item.id === run.id ? 'Selected run' : 'Select run'} ${item.id}, ${item.status ?? 'completed'}, ${formatDate(item.finished_at ?? item.started_at)}`}>
                      <span className="history-run-id">{item.id} · {item.status === 'running' ? `${item.processed_cases ?? 0}/${item.total_cases ?? item.summary.total} running` : item.status ?? 'completed'}</span><span className="mobile-date">{formatDate(item.finished_at ?? item.started_at)}</span>
                    </button></td>
                    <td><time dateTime={item.finished_at ?? item.started_at}>{formatDate(item.finished_at ?? item.started_at)}</time></td>
                  </tr>
                ))}
                {runs.length === 0 && <tr><td colSpan={2}>No saved evaluations yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      </div>
      {import.meta.env.DEV && <nav className="dev-data-toggle" aria-label="Demo data selector"><span>DATA</span><Link to="/dashboard" aria-current={!devDataMode?'page':undefined}>Demo</Link><Link to="/dashboard?data=worst" aria-current={devDataMode?'page':undefined}>Worst case</Link></nav>}
      {!evaluationPending && <p className="sr-only" role="status" aria-live="polite" />}
    </div>
  )
}

function PanelTitle({ id, children }: { id: string; children: string }) {
  return <h2 className="dashboard-panel-title" id={id}>{children}</h2>
}

function OutcomeRing({ run }: { run: Run }) {
  const ringRef = useRef<SVGSVGElement>(null)
  useLayoutEffect(() => {
    const ring = ringRef.current
    if (!ring) return
    const media = gsap.matchMedia()
    media.add('(prefers-reduced-motion: no-preference)', () => {
      const segments = ring.querySelectorAll<SVGCircleElement>('.ring-segment')
      const reveal = gsap.timeline()
      segments.forEach((segment, index) => {
        const finalDash = segment.dataset.dasharray ?? `0 ${circumference}`
        reveal.fromTo(segment,
          { attr: { 'stroke-dasharray': `0 ${circumference}` } },
          { attr: { 'stroke-dasharray': finalDash }, duration: .62, ease: 'power3.out' },
          index * .12,
        )
      })
      return () => reveal.kill()
    }, ring)
    return () => media.revert()
  }, [run.id])
  const values = [
    { value: run.summary.passed, color: 'var(--green)' },
    { value: run.summary.failed, color: 'var(--clay)' },
    { value: run.summary.errors, color: '#8a8064' },
    { value: Math.max(0, run.summary.total - run.summary.passed - run.summary.failed - run.summary.errors), color: '#a9aaa1' },
  ]
  const denominator = values.reduce((sum, item) => sum + item.value, 0)
  let offset = 0
  return (
    <div className="outcome-ring" role="img" aria-label={`${run.summary.total} cases: ${run.summary.passed} approved, ${run.summary.failed} failed, ${run.summary.errors} operational ${run.summary.errors === 1 ? 'error' : 'errors'}`}>
      <svg viewBox="-10 -10 120 120" aria-hidden="true" ref={ringRef}>
        <circle className="ring-track" cx="50" cy="50" r="46" />
        {values.map(({ value, color }, index) => {
          const length = denominator ? circumference * value / denominator : 0
          const circle = <circle key={index} className="ring-segment" data-dasharray={`${length} ${circumference - length}`} cx="50" cy="50" r="46" stroke={color}
            strokeDasharray={`${length} ${circumference - length}`} strokeDashoffset={-offset} />
          offset += length
          return circle
        })}
      </svg>
      <span><strong>{run.summary.total}</strong><small>Cases</small></span>
    </div>
  )
}

function OutcomeLegend({ label, count, kind }: { label: string; count: number; kind: string }) {
  return <li><span className={`outcome-swatch outcome-swatch--${kind}`} aria-hidden="true" /><span>{label}</span><strong>{count}</strong></li>
}

function ScoreHistogram({ cases, metricKey = 'correctness' }: { cases: EvaluationCase[]; metricKey?: MetricKey }) {
  const chartRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    const media = gsap.matchMedia()
    media.add('(prefers-reduced-motion: no-preference)', () => {
      const bars = chart.querySelectorAll('.score-bar')
      const reveal = gsap.from(bars, { scaleY: .2, duration: .42, ease: 'power3.out', paused: true })
      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          reveal.play()
          observer.disconnect()
        }
      }, { threshold: .15 })
      observer.observe(chart)
      return () => observer.disconnect()
    })
    return () => media.revert()
  }, [])
  const counts = [0, 0, 0, 0, 0]
  for (const item of cases) {
    const result = item.metrics?.[metricKey]
    const score = result?.score ?? (metricKey === 'correctness' ? item.score : null)
    if (!result?.error && score !== null && score !== undefined && Number.isFinite(score) && score >= 0 && score <= 1) {
      counts[Math.min(4, Math.floor(score * 5))]++
    }
  }
  const max = Math.max(5, Math.ceil(Math.max(...counts) / 5) * 5)
  return <div className="score-chart" ref={chartRef} aria-label="Distribution of valid scores">
    <div className="score-axis" aria-hidden="true">{[5, 4, 3, 2, 1, 0].map(tick => <span key={tick}>{max * tick / 5}</span>)}</div>
    <div className="score-plot">
      <div className="score-grid" aria-hidden="true">{[0, 1, 2, 3, 4, 5].map(line => <i key={line} />)}</div>
      <ul className="score-bars">{counts.map((count, index) => <li key={index} aria-label={`Scores ${index / 5} to ${(index + 1) / 5}: ${count} cases`}>
        <span className="score-bar" style={{ '--bar-ratio': count / max } as CSSProperties} />
      </li>)}</ul>
      <div className="score-labels">{counts.map((_, index) => <span key={index}>{(index / 5).toFixed(2)}–{((index + 1) / 5).toFixed(2)}</span>)}</div>
    </div>
  </div>
}

function MetricSignal({run,cases,metricKey}:{run:Run;cases?:EvaluationCase[];metricKey:MetricKey}) {
  const title = metricKey === 'correctness' ? 'Correctness · G-Eval' : 'Answer Relevancy'
  const metric = run.metrics?.[metricKey]
  const values = cases?.map(item => item.metrics?.[metricKey] ?? (metricKey === 'correctness' ? {score:item.score,passed:item.passed,error:item.error} : undefined)).filter(Boolean) ?? []
  const scores = values.flatMap(value => value?.score == null ? [] : [value.score])
  const passed = values.filter(value => value?.passed === true).length
  const decided = values.filter(value => value?.passed !== null && value?.passed !== undefined).length
  const legacyOnly = metricKey === 'answer_relevancy' && Boolean(cases?.length) && cases!.every(item => !item.metrics?.answer_relevancy)
  return <section className="metric-signal" aria-label={title}>
    <div className="metric-signal-heading"><h3>{title}</h3><span>Threshold {formatScore(metric?.threshold ?? run.metric.threshold)}</span></div>
    <div className="metric-signal-stats"><strong>{formatPercent(decided ? passed / decided : null)}</strong><span>{scores.length ? `${formatScore(scores.reduce((a,b)=>a+b,0)/scores.length)} avg` : 'No scores'}</span><small>{decided}/{run.summary.total} covered</small></div>
    {!cases ? <p className="comparison-empty">Loading metric scores…</p> : !scores.length ? <p className="metric-no-scores">{legacyOnly?'Not recorded in this historical run.':'Scores will appear when the Judge completes this metric.'}</p> : <ScoreHistogram key={`${run.id}-${metricKey}`} cases={cases} metricKey={metricKey} />}
  </section>
}

function CategoryPerformance({run,cases}:{run:Run;cases?:EvaluationCase[]}) {
  const rows = run.summary.category_performance ?? (cases ? Object.values(cases.reduce<Record<string,{category:string;total:number;passed:number;decided:number}>>((all,item)=>{
    const key=item.category ?? 'uncategorized'; const row=all[key] ?? (all[key]={category:key,total:0,passed:0,decided:0}); row.total++; if(item.passed!==null){row.decided++;if(item.passed)row.passed++} return all
  },{})).map(row=>({...row,coverage:row.total?row.decided/row.total:0,success_rate:row.decided?row.passed/row.decided:null})) : [])
  return <div className="category-performance">{rows.map(row=><div className="category-row" key={row.category}><div><span>{row.category.replaceAll('-',' ')}</span><strong>{formatPercent(row.success_rate)}</strong></div><span className="category-track"><i style={{width:`${(row.success_rate ?? 0)*100}%`}} /></span><small>{formatPercent(row.coverage)} coverage · {row.passed}/{row.total}</small></div>)}</div>
}

function Info({ label, value }: { label: string; value: string }) {
  return <div><dt>{label}</dt><dd title={value}>{value}</dd></div>
}

function Comparison({ current, baseline, cases, baselineCases }: {
  current: Run; baseline: Run; cases: EvaluationCase[]; baselineCases: EvaluationCase[]
}) {
  const pairs = matchedCases(cases, baselineCases)
  if (!pairs) return <Notice error>These runs contain different case inputs or expected outputs.</Notice>
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return <div className="comparison-table-wrap" role="region" aria-label="Case score comparison table">
    <p className="comparison-meta">Current {displayModelName(current.generator.model)} · Baseline {displayModelName(baseline.generator.model)}</p>
    <table className="comparison-table"><thead><tr><th scope="col">Case</th><th scope="col">Base</th><th scope="col">Now</th><th scope="col">Δ</th></tr></thead>
      <tbody>{pairs.map(({ current: item, baseline: other }) => {
        const delta = item.score !== null && other.score !== null ? item.score - other.score : null
        return <tr key={item.name}><th scope="row" title={item.name}>{item.name}</th>
          <td>{other.score === null ? other.error ? 'Error' : '—' : formatScore(other.score)}</td>
          <td>{item.score === null ? item.error ? 'Error' : '—' : formatScore(item.score)}</td>
          <td>{delta === null ? '—' : signed.format(delta)}</td></tr>
      })}</tbody>
    </table>
  </div>
}
