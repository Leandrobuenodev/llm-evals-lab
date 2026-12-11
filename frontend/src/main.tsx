import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, useLocation, useSearchParams } from 'react-router-dom'
import '@fontsource-variable/archivo/standard.css'
import './style.css'
import { Dashboard } from './Dashboard'
import { Workbench } from './Workbench'
import { Playground } from './Playground'
import { worstDashboardData } from './devFixtures'
import { FetchError, Header, Landing, Notice, RunPicker } from './layout'
import { getCases, getRuns, streamBatchEvaluation, type BatchProgressEvent, type Run } from './evaluations'
import { useRemote } from './useRemote'

const loadHistory = (_: string, signal: AbortSignal) => getRuns(signal)

function App() {
  const { pathname } = useLocation()
  const [params, setParams] = useSearchParams()
  const playground = pathname === '/playground'
  const landing = !['/dashboard','/workbench','/playground'].includes(pathname)
  const workbench = pathname === '/workbench'
  const requestedId = params.get('run')
  const [entered, setEntered] = useState(!landing)
  const [created, setCreated] = useState<Run[]>([])
  const [pending, setPending] = useState(false)
  const [batchProgress, setBatchProgress] = useState<BatchProgressEvent>()
  const [batchStartedAt, setBatchStartedAt] = useState<number>()
  const [startError, setStartError] = useState<string>()
  const [savedRun, setSavedRun] = useState<Run>()
  const previousPath = useRef(pathname)
  const motionPath = useRef(pathname)
  const pointerNavigation = useRef(false)
  const history = useRemote(entered || !landing ? 'history' : null, loadHistory)

  const saved = history.data ?? []
  const runs = [...created.filter(item => !saved.some(run => run.id === item.id)), ...saved]
    .sort((a, b) => (b.started_at ?? b.finished_at ?? '').localeCompare(a.started_at ?? a.finished_at ?? ''))
  const run = runs.find(item => item.id === requestedId) ?? runs[0]
  const cases = useRemote(!landing ? run?.id ?? null : null, getCases)
  const hasRunningRun = runs.some(item => item.status === 'running')
  const worstCase = import.meta.env.DEV && params.get('data') === 'worst' && run && cases.data
    ? worstDashboardData(run, cases.data) : null
  const section = playground ? 'Playground' : workbench ? 'Workbench' : 'Dashboard'

  useEffect(() => {
    if (!hasRunningRun) return
    const timer = window.setInterval(() => {
      history.retry()
      if (run) cases.retry()
    }, 1500)
    return () => window.clearInterval(timer)
  }, [hasRunningRun, run?.id])

  useEffect(() => {
    const onPointer = () => { pointerNavigation.current = true }
    const onKeyboard = () => { pointerNavigation.current = false }
    const onHistory = () => { pointerNavigation.current = false }
    window.addEventListener('pointerdown', onPointer)
    window.addEventListener('keydown', onKeyboard)
    window.addEventListener('popstate', onHistory)
    return () => {
      window.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('keydown', onKeyboard)
      window.removeEventListener('popstate', onHistory)
    }
  }, [])

  useLayoutEffect(() => {
    const previous = motionPath.current
    const changed = previous !== pathname
    motionPath.current = pathname
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    if (!changed || landing || !pointerNavigation.current || reduced.matches) return
    const main = document.getElementById('main')
    const pages = ['/', '/dashboard', '/workbench', '/playground']
    const direction = pages.indexOf(pathname) < pages.indexOf(previous) ? -1 : 1
    const motion = main?.animate(
      [
        { clipPath: direction > 0 ? 'inset(0 0 0 100%)' : 'inset(0 100% 0 0)' },
        { clipPath: 'inset(0 0 0 0)' },
      ],
      { duration: 360, easing: 'cubic-bezier(.23, 1, .32, 1)' },
    )
    const onMotionChange = () => { if (reduced.matches) motion?.cancel() }
    reduced.addEventListener('change', onMotionChange)
    return () => { reduced.removeEventListener('change', onMotionChange); motion?.cancel() }
  }, [landing, pathname])

  useEffect(() => {
    if (!landing) setEntered(true)
    document.title = landing ? 'LLM Evals Lab' : `${section} · LLM Evals Lab`
    if (previousPath.current !== pathname) {
      window.scrollTo(0, 0)
      document.getElementById('main')?.focus({ preventScroll: true })
      previousPath.current = pathname
    }
  }, [landing, pathname, section])

  function selectRun(id: string) {
    setParams({ run: id })
  }

  function updateParam(name: string, value: string, resetCase = false) {
    const next = new URLSearchParams(params)
    if (value) next.set(name, value)
    else next.delete(name)
    if (resetCase) next.delete('case')
    setParams(next, { preventScrollReset: true })
  }

  async function evaluate() {
    if (pending) return
    setStartError(undefined)
    setSavedRun(undefined)
    setPending(true)
    setBatchStartedAt(Date.now())
    try {
      await streamBatchEvaluation(event => {
        setBatchProgress(event)
        if (event.run) {
          setCreated(previous => [event.run!, ...previous.filter(item => item.id !== event.run!.id)])
          setSavedRun(event.run)
          if (event.type === 'run_started' && window.location.pathname === '/dashboard') selectRun(event.run.id)
        }
      })
    } catch (error) {
      setStartError(error instanceof Error ? error.message : 'The evaluation could not be started.')
    } finally {
      setPending(false)
      setBatchStartedAt(undefined)
    }
  }

  return (
    <div className={landing ? 'site site--cover' : workbench ? 'site site--workbench' : 'site site--dashboard'}>
      <Header landing={landing} runId={run?.id ?? requestedId} />
      {landing ? <Landing animateEntrance={motionPath.current === pathname || pointerNavigation.current} /> : (
        <main id="main" className={playground ? 'analysis-main analysis-main--playground' : workbench ? 'analysis-main analysis-main--workbench' : 'analysis-main analysis-main--dashboard'} tabIndex={-1}>
          {playground ? <Playground /> : <>
          {(workbench || !run) && <div className="analysis-heading">
            <h1>{workbench ? 'Evaluation Workbench' : 'Evaluation Overview'}</h1>
            {!workbench && <button className="solid-button" onClick={evaluate} disabled={pending || history.loading || Boolean(history.error)}>
              {pending ? 'Evaluation running…' : 'Run Evaluation'} {!pending && <span aria-hidden="true">↗</span>}
            </button>}
          </div>}
          {pending && (workbench || !run) && <Notice><span className="spinner" aria-hidden="true" /> Waiting for the Generator and Judge. Results appear when the run finishes.</Notice>}
          {!run && startError && <Notice error>{startError} Check run history before submitting again.</Notice>}
          {!pending && savedRun?.id === run?.id && savedRun && <p className="sr-only" role="status">Evaluation saved. {savedRun.summary.total} cases processed.</p>}
          {startError && <Notice error>{startError} Check run history before submitting again.</Notice>}
          {history.loading && <Notice><span className="spinner" aria-hidden="true" /> {history.data ? 'Refreshing run history…' : 'Loading run history…'}</Notice>}
          {history.error && <FetchError message={history.error} retry={history.retry} />}
          {history.data && !run && (
            <div className="empty-state">
              <h2>No evaluations yet</h2>
              <p>Run the golden dataset to begin inspecting responses and scores.</p>
              {workbench && <Link to="/dashboard" className="text-button">Open Dashboard ↗</Link>}
            </div>
          )}
          {run && (
            <>
              {requestedId && requestedId !== run.id && <Notice>Requested run unavailable. Showing the latest saved run.</Notice>}
              {workbench && <div className="run-controls">
                <RunPicker runs={runs} run={run} onChange={selectRun} />
                <button className="outline-button" onClick={history.retry} disabled={history.loading}>Refresh history</button>
              </div>}
              {cases.loading && <Notice><span className="spinner" aria-hidden="true" /> Loading case results…</Notice>}
              {workbench
                ? cases.error
                  ? <FetchError message={cases.error} retry={cases.retry} />
                  : cases.data && <Workbench run={run} cases={cases.data} caseName={params.get('case')}
                    filter={params.get('status')} onCase={name => updateParam('case', name)}
                    onFilter={filter => updateParam('status', filter === 'all' ? '' : filter, true)} />
                : <Dashboard run={worstCase?.run ?? run} runs={runs} cases={worstCase?.cases ?? cases.data} devDataMode={Boolean(worstCase)} caseError={cases.error} retryCases={cases.retry}
                  compareId={params.get('compare')} onCompare={id => updateParam('compare', id)} onSelectRun={selectRun}
                  onRunEvaluation={evaluate} evaluationPending={pending} evaluationError={startError}
                  batchProgress={batchProgress} batchStartedAt={batchStartedAt} />}
            </>
          )}
          </>}
        </main>
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<BrowserRouter><App /></BrowserRouter>)
