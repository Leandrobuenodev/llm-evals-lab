import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { gsap } from 'gsap'
import {
  displayModelName,
  exportGoldenCase,
  formatDate,
  formatScore,
  getPlaygroundInteractions,
  streamPlaygroundChat,
  type PlaygroundEvent,
  type PlaygroundInteraction,
  type PlaygroundOperationalError,
  type PlaygroundStageEvent,
  type PlaygroundStageKey,
  type PlaygroundVerdictEvent,
} from './evaluations'

interface ChatTurn {
  id: string
  input: string
  events: PlaygroundEvent[]
  actualOutput: string | null
  verdict: PlaygroundVerdictEvent | null
  transportError: string | null
  persistedId?: string
}

const stages: { key: PlaygroundStageKey | 'final_verdict'; title: string; index: string }[] = [
  { key: 'request_received', title: 'Request Received', index: '01' },
  { key: 'generator', title: 'Generator', index: '02' },
  { key: 'correctness', title: 'G-Eval Correctness', index: '03' },
  { key: 'answer_relevancy', title: 'Answer Relevancy', index: '04' },
  { key: 'final_verdict', title: 'Final Verdict', index: '05' },
]

const categories = ['refund', 'password', 'ticket', 'out-of-scope', 'ambiguity', 'prompt-injection', 'multi-intent']
const starters = [
  'Can I still request a refund after 30 days?',
  'I cannot access my account. What should I do?',
  'How quickly will someone answer a critical ticket?',
]

function updateTurn(turn: ChatTurn, event: PlaygroundEvent): ChatTurn {
  return {
    ...turn,
    events: [...turn.events, event],
    actualOutput: event.type === 'stage' && event.stage === 'generator' && event.status === 'completed'
      ? event.actual_output ?? turn.actualOutput
      : turn.actualOutput,
    verdict: event.type === 'verdict' ? event : turn.verdict,
  }
}

function lastStageEvent(turn: ChatTurn, key: PlaygroundStageKey) {
  return [...turn.events].reverse().find((event): event is PlaygroundStageEvent =>
    event.type === 'stage' && event.stage === key,
  )
}

function errorLabel(error: PlaygroundOperationalError) {
  return `${error.type}${error.http_status ? ` · HTTP ${error.http_status}` : ''}`
}

export function Playground() {
  const [draft, setDraft] = useState('')
  const [turns, setTurns] = useState<ChatTurn[]>([])
  const [history, setHistory] = useState<PlaygroundInteraction[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [expectedOutput, setExpectedOutput] = useState('')
  const [caseName, setCaseName] = useState('')
  const [category, setCategory] = useState(categories[0])
  const [difficulty, setDifficulty] = useState('medium')
  const [reviewed, setReviewed] = useState(false)
  const [exportMessage, setExportMessage] = useState('')
  const [exportError, setExportError] = useState('')
  const [exporting, setExporting] = useState(false)
  const chatEndRef = useRef<HTMLDivElement>(null)
  const traceRef = useRef<HTMLElement>(null)
  const loadHistory = () => { void getPlaygroundInteractions().then(setHistory).catch(() => {}) }

  useEffect(loadHistory, [])
  useEffect(() => {
    if (!history.some(item => item.status === 'running')) return
    const timer = window.setInterval(loadHistory, 1500)
    return () => window.clearInterval(timer)
  }, [history.some(item => item.status === 'running')])

  const selectedTurn = useMemo(
    () => turns.find(turn => turn.id === selectedId) ?? turns.at(-1) ?? null,
    [selectedId, turns],
  )
  const latestEvent = selectedTurn?.events.at(-1) ?? null

  useLayoutEffect(() => {
    chatEndRef.current?.scrollIntoView({
      block: 'end',
      behavior: 'auto',
    })
  }, [turns.length, selectedTurn?.verdict, selectedTurn?.transportError])

  useLayoutEffect(() => {
    if (!latestEvent || !traceRef.current) return
    const targetStage = latestEvent.type === 'verdict' ? 'final_verdict' : latestEvent.stage
    const row = traceRef.current.querySelector<HTMLElement>(`[data-stage="${targetStage}"]`)
    if (!row) return
    if (latestEvent.type === 'verdict') row.scrollIntoView({ block: 'nearest', behavior: 'auto' })
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const context = gsap.context(() => {
      if (latestEvent.type === 'stage' && latestEvent.status === 'running') {
        gsap.fromTo(row, { clipPath: 'inset(0 0 100% 0)', y: 9 }, {
          clipPath: 'inset(0 0 0% 0)', y: 0, duration: .34, ease: 'power3.out', clearProps: 'clipPath,transform',
        })
        return
      }
      const marker = row.querySelector<HTMLElement>('.trace-stage-state')
      if (marker) gsap.fromTo(marker, { scale: .84, rotate: -5 }, {
        scale: 1, rotate: 0, duration: .24, ease: 'power3.out', clearProps: 'transform',
      })
    }, traceRef)
    return () => context.revert()
  }, [latestEvent])

  async function submit(question: string) {
    const input = question.trim()
    if (!input || sending) return
    const id = `${Date.now()}-${turns.length + 1}`
    const turn: ChatTurn = { id, input, events: [], actualOutput: null, verdict: null, transportError: null }
    setTurns(previous => [...previous, turn])
    setSelectedId(id)
    setDraft('')
    setSending(true)
    setExportOpen(false)
    setExpectedOutput('')
    setCaseName('')
    setReviewed(false)
    setExportMessage('')
    setExportError('')

    try {
      await streamPlaygroundChat(input, event => {
        setTurns(previous => previous.map(item => item.id === id ? updateTurn(item, event) : item))
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The evaluation stream could not be completed.'
      setTurns(previous => previous.map(item => item.id === id ? { ...item, transportError: message } : item))
    } finally {
      setSending(false)
      loadHistory()
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    void submit(draft)
  }

  function onComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submit(draft)
    }
  }

  function exportCase(event: FormEvent) {
    event.preventDefault()
    if (!selectedTurn || !expectedOutput.trim() || !reviewed || exporting) return
    setExporting(true)
    setExportError('')
    setExportMessage('')
    const name = caseName.trim() || `playground-${selectedTurn.id}`
    void exportGoldenCase({
      name,
      input: selectedTurn.input,
      expected_output: expectedOutput.trim(),
      category,
      difficulty,
    }).then(result => {
      setExportMessage(`Added to Golden Dataset v${result.version} · ${result.total} cases.`)
      setReviewed(false)
    }).catch(error => {
      setExportError(error instanceof Error ? error.message : 'The case could not be added to the dataset.')
    }).finally(() => setExporting(false))
  }

  function chooseTurn(turn: ChatTurn) {
    setSelectedId(turn.id)
    setExportOpen(false)
    setExpectedOutput('')
    setCaseName('')
    setReviewed(false)
    setExportMessage('')
    setExportError('')
  }

  function chooseHistoricalInteraction(interaction: PlaygroundInteraction) {
    const turn: ChatTurn = {
      id: interaction.id, persistedId: interaction.id, input: interaction.input,
      events: interaction.stages, actualOutput: interaction.actual_output,
      verdict: interaction.verdict,
      transportError: interaction.status === 'interrupted'
        ? interaction.interruption_reason ?? 'The interaction was interrupted.'
        : interaction.status === 'failed' ? 'The interaction failed before a verdict was recorded.' : null,
    }
    setTurns(previous => previous.some(item => item.id === turn.id) ? previous : [...previous, turn])
    chooseTurn(turn)
  }

  return (
    <div className="playground-page">
      <header className="playground-heading">
        <div>
          <p className="dashboard-overline">OPEN EXPERIMENT <span>·</span> GENERATE / JUDGE</p>
          <h1>Playground<span>.</span></h1>
          <p>Talk to the Support Bot. Watch its answer move through the evaluation pipeline.</p>
        </div>
        <span className="playground-version">LIVE TRACE · POLICY-BASED</span>
      </header>

      {history.length > 0 && <nav className="playground-history" aria-label="Saved Playground interactions">
        <div className="playground-history-heading"><span className="panel-kicker">HISTORY</span><strong>Previous interactions</strong></div>
        <div className="playground-history-list">{history.map(item => <button key={item.id} type="button" onClick={() => chooseHistoricalInteraction(item)} aria-current={selectedId === item.id ? 'true' : undefined}>
          <span>{item.input}</span><small>{formatDate(item.started_at)} · {item.status} · {item.duration_ms == null ? '—' : `${(item.duration_ms / 1000).toFixed(1)}s`}</small>
        </button>)}</div>
      </nav>}

      <div className="playground-workspace">
        <section className="playground-chat" aria-label="Support Chat" data-testid="chat-panel">
          <div className="playground-panel-heading">
            <div><span className="panel-kicker">01 / GENERATE</span><h2>Support Chat</h2></div>
            <span className="independent-tag">ONE QUESTION AT A TIME</span>
          </div>

          <div className="chat-conversation" role="log" aria-label="Support conversation" aria-live="polite" aria-relevant="additions text">
            {turns.length === 0 ? (
              <div className="chat-empty">
                <span className="chat-empty-mark" aria-hidden="true">↳</span>
                <p>Start with a question.</p>
                <span>Each message is evaluated independently against the Support Bot policies.</span>
                <div className="chat-starters" aria-label="Suggested questions">
                  {starters.map(question => <button key={question} type="button" disabled={sending} onClick={() => void submit(question)}>{question}<span aria-hidden="true">↗</span></button>)}
                </div>
              </div>
            ) : turns.map(turn => {
              const isPending = !turn.verdict && !turn.transportError
              const selected = selectedTurn?.id === turn.id
              return (
                <article className={`chat-turn${selected ? ' is-selected' : ''}`} key={turn.id}>
                  <button
                    className="chat-message chat-message--user"
                    type="button"
                    aria-pressed={selected}
                    aria-label={`Show evaluation trace for: ${turn.input}`}
                    onClick={() => chooseTurn(turn)}
                  >
                    <span className="chat-speaker">YOU <span>·</span> QUESTION</span>
                    <span>{turn.input}</span>
                  </button>
                  <div className="chat-assistant">
                    <span className="chat-speaker">SUPPORT BOT</span>
                    {turn.verdict?.status === 'rejected' ? (
                      <div className="chat-blocked" role="status">
                        <span className="chat-outcome-mark" aria-hidden="true">×</span>
                        <div><strong>Response blocked</strong><p>This answer did not pass the support policy checks. The original Generator output is retained in the Evaluation Trace for investigation.</p></div>
                      </div>
                    ) : turn.verdict?.status === 'operational_error' ? (
                      <div className="chat-operational" role="status"><strong>Generator unavailable</strong><p>No answer was delivered. The trace records the operational error.</p></div>
                    ) : turn.transportError ? (
                      <div className="chat-operational" role="alert"><strong>Evaluation connection interrupted</strong><p>The answer remains withheld because the pipeline did not return a final verdict. {turn.transportError}</p></div>
                    ) : turn.verdict?.status === 'evaluation_incomplete' ? (
                      <div className="chat-answer chat-answer--unverified">
                        <p>{turn.actualOutput}</p>
                        <span className="chat-answer-note">Delivered after the evaluation finished with an operational error. This response is unverified.</span>
                      </div>
                    ) : turn.verdict?.status === 'approved' ? (
                      <div className="chat-answer"><p>{turn.actualOutput}</p></div>
                    ) : isPending ? (
                      <div className="chat-pending" aria-live="polite">
                        <span className="chat-pending-dot" aria-hidden="true" />
                        <span>{pendingLabel(turn)}</span>
                      </div>
                    ) : null}
                  </div>
                </article>
              )
            })}
            <div ref={chatEndRef} />
          </div>

          <form className="chat-composer" onSubmit={onSubmit}>
            <label className="sr-only" htmlFor="chat-question">Message the Support Bot</label>
            <textarea
              id="chat-question"
              value={draft}
              onChange={event => setDraft(event.target.value)}
              onKeyDown={onComposerKeyDown}
              placeholder="Ask a support question…"
              maxLength={4000}
              rows={1}
              disabled={sending}
              required
            />
            <button type="submit" aria-label="Send question" disabled={sending || !draft.trim()}>
              <span>{sending ? 'Evaluating' : 'Send'}</span><span aria-hidden="true">↗</span>
            </button>
            <small>Enter to send · Shift + Enter for a new line</small>
          </form>
        </section>

        <section className="playground-trace" aria-label="Evaluation Trace" data-testid="trace-panel" ref={traceRef}>
          <div className="playground-panel-heading trace-heading">
            <div><span className="panel-kicker">02 / JUDGE</span><h2>Evaluation Trace</h2></div>
            <span className="trace-mode"><span aria-hidden="true" /> LIVE</span>
          </div>
          {!selectedTurn ? (
            <div className="trace-empty"><span aria-hidden="true">◎</span><p>The trace will follow the request.</p><small>Policy-based Correctness · no expected answer needed</small></div>
          ) : (
            <>
              <div className="trace-context">
                <span>FREE-FORM QUESTION</span>
                <p>{selectedTurn.input}</p>
                <small>Correctness is assessed against Support Bot policies. Golden Dataset batch runs use their own case references.</small>
              </div>
              <ol className="trace-stages" aria-label="Evaluation stages">
                {stages.map(stage => {
                  if (stage.key === 'final_verdict') {
                    if (selectedTurn.verdict) return <FinalVerdict key={stage.key} value={selectedTurn.verdict} />
                    if (selectedTurn.transportError) return <TransportFailure key={stage.key} message={selectedTurn.transportError} />
                    return null
                  }
                  const event = lastStageEvent(selectedTurn, stage.key)
                  return event ? <TraceStage key={stage.key} index={stage.index} title={stage.title} value={event} /> : null
                })}
              </ol>
              {selectedTurn.verdict && selectedTurn.verdict.status !== 'operational_error' && <DatasetContribution turn={selectedTurn} onExport={exportCase} open={exportOpen} setOpen={setExportOpen} expectedOutput={expectedOutput} setExpectedOutput={setExpectedOutput} caseName={caseName} setCaseName={setCaseName} category={category} setCategory={setCategory} difficulty={difficulty} setDifficulty={setDifficulty} reviewed={reviewed} setReviewed={setReviewed} exporting={exporting} exportMessage={exportMessage} exportError={exportError} />}
            </>
          )}
        </section>
      </div>
      <p className="sr-only" role="status" aria-live="polite">{latestEvent ? traceAnnouncement(latestEvent) : ''}</p>
    </div>
  )
}

function pendingLabel(turn: ChatTurn) {
  const event = turn.events.at(-1)
  if (!event) return 'Waiting for Request Received…'
  if (event.type === 'verdict') return 'Finalizing the evaluation…'
  if (event.stage === 'request_received') return 'Request received. Starting Generator…'
  if (event.stage === 'generator') return event.status === 'running' ? 'Generator is preparing an answer…' : 'Answer generated. Running the judges…'
  if (event.stage === 'correctness') return event.status === 'running' ? 'G-Eval is checking policy compliance…' : 'Correctness scored. Checking answer relevancy…'
  if (event.stage === 'answer_relevancy') return event.status === 'running' ? 'Answer Relevancy is evaluating the response…' : 'Evaluation complete. Preparing verdict…'
  return 'Evaluation in progress…'
}

function TraceStage({ index, title, value }: { index: string; title: string; value: PlaygroundStageEvent }) {
  const metric = value.stage === 'correctness' || value.stage === 'answer_relevancy'
  const status = value.status === 'failed' ? 'below-threshold' : value.status
  const stateLabel = value.status === 'running' ? 'Running'
    : value.status === 'error' ? 'Operational error'
      : value.status === 'failed' ? 'Below threshold'
        : value.status === 'passed' ? 'Passed'
          : value.status === 'completed' ? 'Complete' : value.status

  return (
    <li className={`trace-stage trace-stage--${value.stage}`} data-stage={value.stage}>
      <span className="trace-stage-index">{index}</span>
      <div className="trace-stage-content">
        <div className="trace-stage-title-row">
          <h3>{title}</h3>
          <span className={`trace-stage-state trace-state--${status}`}>{stateLabel}</span>
        </div>
        {value.stage === 'request_received' ? (
          <div className="trace-stage-meta"><span>Policy-based evaluation</span><span>No reference answer supplied</span></div>
        ) : (
          <>
            <div className="trace-stage-meta">
              {value.model && <span>{displayModelName(value.model)}</span>}
              {value.method && <span>{value.method}</span>}
              {typeof value.duration_ms === 'number' && <span>{formatDuration(value.duration_ms)}</span>}
            </div>
            {metric && value.threshold !== undefined && <div className="trace-score-line">
              <strong>{formatScore(value.score ?? null)}</strong>
              <span>Score</span><i aria-hidden="true" />
              <span>Threshold {formatScore(value.threshold)}</span>
            </div>}
            {value.reason && <p className="trace-reason">{value.reason}</p>}
            {value.error && <OperationalError error={value.error} />}
            {value.stage === 'generator' && value.actual_output && <details className="trace-original" open={value.status === 'completed'}>
              <summary>{value.status === 'completed' ? 'Original Generator response' : 'Generator output'}</summary>
              <p>{value.actual_output}</p>
            </details>}
            {metric && value.basis && <small className="trace-basis">{value.basis}</small>}
          </>
        )}
      </div>
    </li>
  )
}

function OperationalError({ error }: { error: PlaygroundOperationalError }) {
  return <p className="trace-operational-error"><span aria-hidden="true">!</span><strong>Operational error</strong><span>{errorLabel(error)}</span></p>
}

function FinalVerdict({ value }: { value: PlaygroundVerdictEvent }) {
  const labels = {
    approved: 'Approved',
    rejected: 'Blocked',
    evaluation_incomplete: 'Evaluation incomplete',
    operational_error: 'Operational error',
  }
  return (
    <li className={`trace-verdict trace-verdict--${value.status}`} data-stage="final_verdict">
      <span className="trace-stage-index">05</span>
      <div className="trace-verdict-content">
        <div className="trace-stage-title-row"><h3>Final Verdict</h3><span className="trace-stage-state">{formatDuration(value.duration_ms)} total</span></div>
        <strong className="trace-verdict-label">{labels[value.status]}</strong>
        <p>{value.status === 'approved' ? 'Both evaluation metrics met their thresholds. The answer was delivered in chat.'
          : value.status === 'rejected' ? 'At least one metric scored below threshold. The answer was withheld from chat; the original remains above for review.'
            : value.status === 'evaluation_incomplete' ? 'The Generator answer was delivered after evaluation ended with an operational error. It is unverified, not rejected.'
              : 'The Generator could not complete the request, so no answer was delivered.'}</p>
        {value.errors.map((error, index) => <OperationalError error={error} key={`${error.stage}-${index}`} />)}
      </div>
    </li>
  )
}

function TransportFailure({ message }: { message: string }) {
  return <li className="trace-verdict trace-verdict--operational_error" data-stage="final_verdict">
    <span className="trace-stage-index">05</span><div className="trace-verdict-content"><div className="trace-stage-title-row"><h3>Final Verdict</h3></div><strong className="trace-verdict-label">Trace interrupted</strong><p>The connection ended before the backend sent a final verdict. The answer remains withheld.</p><p className="trace-operational-error">{message}</p></div>
  </li>
}

function DatasetContribution(props: {
  turn: ChatTurn
  onExport: (event: FormEvent) => void
  open: boolean
  setOpen: (value: boolean) => void
  expectedOutput: string
  setExpectedOutput: (value: string) => void
  caseName: string
  setCaseName: (value: string) => void
  category: string
  setCategory: (value: string) => void
  difficulty: string
  setDifficulty: (value: string) => void
  reviewed: boolean
  setReviewed: (value: boolean) => void
  exporting: boolean
  exportMessage: string
  exportError: string
}) {
  return <section className="dataset-contribution">
    <button type="button" className="dataset-contribution-toggle" aria-expanded={props.open} onClick={() => props.setOpen(!props.open)}>
      <span><small>OPTIONAL · HUMAN REVIEW</small><strong>Contribute a Golden Dataset case</strong></span><span aria-hidden="true">{props.open ? '−' : '+'}</span>
    </button>
    {props.open && <form className="dataset-contribution-form" onSubmit={props.onExport}>
      <p>This chat uses policy-based evaluation. A dataset case additionally needs a reference answer you approve; it is not required to chat or evaluate.</p>
      <label className="field"><span>Case name</span><input value={props.caseName} onChange={event => props.setCaseName(event.target.value)} placeholder={`playground-${props.turn.id}`} /></label>
      <label className="field"><span>Expected output · human-reviewed reference</span><textarea required maxLength={4000} value={props.expectedOutput} onChange={event => props.setExpectedOutput(event.target.value)} placeholder="Write the answer this case should expect…" /></label>
      <div className="dataset-taxonomy">
        <label className="field"><span>Category</span><select value={props.category} onChange={event => props.setCategory(event.target.value)}>{categories.map(item => <option key={item}>{item}</option>)}</select></label>
        <label className="field"><span>Difficulty</span><select value={props.difficulty} onChange={event => props.setDifficulty(event.target.value)}><option value="easy">Easy</option><option value="medium">Medium</option><option value="hard">Hard</option></select></label>
      </div>
      <label className="dataset-review-check"><input type="checkbox" checked={props.reviewed} onChange={event => props.setReviewed(event.target.checked)} /> I reviewed this reference answer.</label>
      <button className="outline-button" type="submit" disabled={props.exporting || !props.expectedOutput.trim() || !props.reviewed}>{props.exporting ? 'Saving case…' : 'Add reviewed case'}</button>
      {props.exportMessage && <p className="dataset-export-message" role="status">{props.exportMessage}</p>}
      {props.exportError && <p className="dataset-export-error" role="alert">{props.exportError}</p>}
    </form>}
  </section>
}

function formatDuration(milliseconds: number) {
  return milliseconds < 1000 ? `${Math.round(milliseconds)} ms` : `${(milliseconds / 1000).toFixed(2)} s`
}

function traceAnnouncement(event: PlaygroundEvent) {
  if (event.type === 'verdict') return `Final verdict: ${event.status.replaceAll('_', ' ')}.`
  if (event.stage === 'request_received') return 'Request received.'
  if (event.stage === 'generator') return `Generator ${event.status}.`
  return `${event.stage === 'correctness' ? 'G-Eval Correctness' : 'Answer Relevancy'} ${event.status}.`
}
