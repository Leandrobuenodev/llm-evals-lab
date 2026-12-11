import { displayModelName, formatDate, formatScore, outcome, type EvaluationCase, type MetricKey, type Run } from './evaluations'
import { Status } from './layout'

const filters = [{ key: 'all', label: 'All cases' }, { key: 'approved', label: 'Approved' }, { key: 'failed', label: 'Failed' }, { key: 'error', label: 'Errors' }] as const

export function Workbench({ run, cases, caseName, filter, onCase, onFilter }: {
  run: Run; cases: EvaluationCase[]; caseName: string | null; filter: string | null
  onCase: (name: string) => void; onFilter: (filter: string) => void
}) {
  const activeFilter = filters.some(item => item.key === filter) ? filter : 'all'
  const visible = cases.filter(item => activeFilter === 'all' || outcome(item).style === activeFilter)
  const index = Math.max(0, visible.findIndex(item => item.name === caseName))
  const active = visible[index]
  const contentLanguage = run.language ?? 'pt-BR'
  return <div className="workbench workbench-layout">
    <aside className="case-sidebar dashboard-panel" aria-labelledby="cases-title">
      <div className="wb-heading"><h2 id="cases-title">Cases</h2><span>{visible.length} / {cases.length}</span></div>
      <label className="field"><span>Filter by outcome</span><select value={activeFilter ?? 'all'} onChange={event => onFilter(event.target.value)}>{filters.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select></label>
      <ol className="case-list" role="list">{visible.map(item => <li key={item.name}><button aria-current={active?.name === item.name ? 'true' : undefined} onClick={() => onCase(item.name)}><span className="case-list-name">{item.name}</span><Status item={item} /></button></li>)}</ol>
    </aside>
    <div className="workbench-content">
      {active ? <article className="case-detail dashboard-panel" aria-labelledby="case-title" key={active.name}>
        <div className="wb-heading"><h2>Case Details</h2><div className="case-arrows"><span>Case {index + 1} of {visible.length}</span><button className="outline-button" aria-label="Previous case" onClick={() => onCase(visible[index - 1].name)} disabled={index === 0}>←</button><button className="outline-button" aria-label="Next case" onClick={() => onCase(visible[index + 1].name)} disabled={index + 1 >= visible.length}>→</button></div></div>
        <div className="case-heading"><h2 id="case-title">{active.name}</h2><Status item={active} /></div>
        <div className="case-taxonomy"><span>{active.category?.replaceAll('-',' ') ?? 'Legacy case'}</span><span>{active.difficulty ?? '—'}</span><span>Overall · {active.status ?? (active.passed === null ? 'Unscored' : active.passed ? 'Approved' : 'Failed')}</span></div>
        <section className="input-block"><h3>Input</h3><p className="response-text" lang={contentLanguage}>{active.input}</p></section>
        <div className="answers"><section><h3>Expected output</h3><p className="response-text" lang={contentLanguage}>{active.expected_output}</p></section><section><h3>Actual output</h3>{active.actual_output === null ? <p>No response returned.</p> : <p className="response-text" lang={contentLanguage}>{active.actual_output}</p>}</section></div>
        <section className="metric-verdicts" aria-label="Metric results">{(['correctness','answer_relevancy'] as MetricKey[]).map(key=>{
          const result=active.metrics?.[key] ?? (key==='correctness'?{score:active.score,passed:active.passed,reason:active.reason,threshold:run.metric.threshold,error:active.error}:null)
          const config=run.metrics?.[key] ?? (key==='correctness'?run.metric:undefined)
          return <article className="metric-verdict" key={key}><div className="verdict-score"><h3>{key==='correctness'?'Correctness · G-Eval':'Answer Relevancy'}</h3><strong>{formatScore(result?.score ?? null)}</strong><span>Threshold {formatScore(result?.threshold ?? config?.threshold ?? null)} / 1.00</span><span>{result?.passed===true?'Approved':result?.passed===false?'Failed':result?.error?'Error':'Not evaluated'}</span></div><div><h3>Metric reason</h3>{result?.reason ? <p className="response-text" lang={contentLanguage}>{result.reason}</p> : <p>No reasoning recorded.</p>}{result?.error&&<p className="error-line">{result.error.stage} · {result.error.type}{result.error.http_status?` · HTTP ${result.error.http_status}`:''}</p>}</div></article>
        })}</section>
      </article> : <div className="dashboard-panel empty-case">{cases.length ? 'No cases match this outcome.' : 'No cases in this run.'}</div>}
      <div className="wb-disclosures">
        <details className="dashboard-panel"><summary>Evaluation Criteria</summary><p lang={contentLanguage}>{run.metric.criteria}</p></details>
        <details className="dashboard-panel"><summary>Evaluation Steps</summary><ol lang={contentLanguage}>{run.metric.evaluation_steps.map((step, i) => <li key={i}>{step}</li>)}</ol></details>
        <details className="dashboard-panel"><summary>Rubric</summary><dl className="rubric" lang={contentLanguage}>{run.metric.rubric.map(({ score_range: [min, max], expected_outcome }) => <div key={min}><dt>{min}–{max}</dt><dd>{expected_outcome}</dd></div>)}</dl></details>
        <details className="dashboard-panel"><summary>Run Metadata</summary><dl className="wb-data">{[['Run ID', run.id], ['State', run.status ?? 'completed'], ['Progress', `${run.processed_cases ?? run.summary.total}/${run.total_cases ?? run.summary.total}`], ['Started', formatDate(run.started_at)], ['Finished', formatDate(run.finished_at)], ['Current case', run.current_case ?? '—'], ['Current stage', run.current_stage ?? '—'], ['Dataset', `${run.dataset.file}${run.dataset.version ? ` · v${run.dataset.version}` : ''}`], ['Generator', displayModelName(run.generator.model)], ['Thinking', run.generator.thinking], ['Judge deployment', displayModelName(run.judge.deployment)], ['DeepEval', run.deepeval_version]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></details>
      </div>
      {(active?.errors || active?.error) && <section className="dashboard-panel wb-error"><h2>Error Details</h2>{Object.entries(active.errors ?? {operation:active.error!}).map(([key,error])=><dl className="wb-data" key={key}><div><dt>{key}</dt><dd>{error.http_status===429?'HTTP 429 · Rate limit':error.http_status?`HTTP ${error.http_status}`:error.type} · {error.stage}</dd></div></dl>)}</section>}
    </div>
  </div>
}
