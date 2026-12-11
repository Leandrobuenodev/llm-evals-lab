import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { gsap } from 'gsap'
import { Link, NavLink } from 'react-router-dom'
import { formatDate, outcome, runScope, type EvaluationCase, type Run } from './evaluations'

export function Header({ landing, runId }: { landing: boolean; runId: string | null }) {
  const query = runId ? `?run=${encodeURIComponent(runId)}` : ''
  return (
    <header className={landing ? 'site-header site-header--cover' : 'site-header'}>
      <a className="skip-link" href="#main">Skip to content</a>
      <div className="header-inner">
        <Link className="wordmark" to="/" aria-label="LLM Evals Lab home"><span>EVALS</span><i>LAB</i><sup>01</sup></Link>
        <span className="header-caption">RESEARCH NOTES · LOCAL LAB</span>
        <nav aria-label="Main navigation">
          <NavLink to="/" end>Index</NavLink>
          <NavLink to={`/dashboard${query}`}>Dashboard</NavLink>
          <NavLink to={`/workbench${query}`}>Workbench</NavLink>
          <NavLink to="/playground">Playground</NavLink>
        </nav>
        <span className="header-index" aria-hidden="true">01—03</span>
      </div>
    </header>
  )
}

const pipeline = [
  ['GENERATE', 'Generate real model responses against a curated golden dataset.'],
  ['JUDGE', 'Evaluate response correctness using structured criteria, rubrics, and LLM-as-a-Judge.'],
  ['ANALYZE', 'Compare evaluation runs, investigate failures, and uncover performance trade-offs.'],
]

const methodStages = [
  { label: '01 · INPUT', title: <>Golden<br />dataset</>, short: 'Curated cases', detail: 'Each case pairs a question with an expected answer.' },
  { label: '02 · JUDGE', title: <>G-Eval<br />Correctness</>, short: 'Rubric + reason', detail: 'The judge compares the response against criteria, steps, and a rubric.' },
  { label: '03 · OUTPUT', title: <>Readable<br />evidence</>, short: 'Scores + runs', detail: 'Scores, reasons, and errors make each run ready to investigate.' },
]

export function Landing({ animateEntrance = true }: { animateEntrance?: boolean }) {
  const landingRef = useRef<HTMLElement>(null)
  const shouldAnimateEntrance = useRef(animateEntrance)
  const trackRef = useRef<HTMLDivElement>(null)
  const traceTimelineRef = useRef<gsap.core.Timeline | null>(null)
  const tracingRef = useRef(false)
  const selectedRef = useRef(0)
  const pointerSelection = useRef(false)
  const [tracing, setTracing] = useState(false)
  const [selected, setSelected] = useState(0)

  function playTrace(allowMotion: boolean) {
    const track = trackRef.current
    const fill = track?.querySelector<HTMLElement>('.method-track-fill')
    const signal = track?.querySelector<HTMLElement>('.method-track-signal')
    const nodes = track?.parentElement?.querySelectorAll<HTMLElement>('.method-node')
    if (!track || !fill || !signal || !nodes) return

    traceTimelineRef.current?.kill()
    traceTimelineRef.current = null
    gsap.killTweensOf(nodes)
    gsap.set(nodes, { clearProps: 'transform,opacity' })
    nodes.forEach(node => { delete node.dataset.traceActive })
    const move = allowMotion && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!move) {
      tracingRef.current = false
      setTracing(false)
      selectedRef.current = 2
      pointerSelection.current = false
      setSelected(2)
      gsap.set(fill, { scaleX: 1 })
      gsap.set(signal, { x: track.clientWidth })
      return
    }

    tracingRef.current = true
    setTracing(true)
    gsap.set(fill, { scaleX: 0 })
    gsap.set(signal, { x: 0 })
    const timeline = gsap.timeline({
      onComplete: () => {
        tracingRef.current = false
        traceTimelineRef.current = null
        setTracing(false)
        gsap.set(nodes, { clearProps: 'transform,opacity' })
        selectedRef.current = 2
        setSelected(2)
      },
    })
    nodes.forEach((node, index) => {
      const start = index === 0 ? 0 : .7 + (index - 1) * .78
      const position = index / 2
      if (index > 0) {
        timeline.to(fill, { scaleX: position, duration: .58, ease: 'power3.inOut' }, start)
          .to(signal, { x: track.clientWidth * position, duration: .58, ease: 'power3.inOut' }, start)
      }
      timeline.call(() => {
        nodes.forEach((item, itemIndex) => {
          if (itemIndex === index) item.dataset.traceActive = 'true'
          else delete item.dataset.traceActive
        })
        selectedRef.current = index
        setSelected(index)
      }, [], start + (index > 0 ? .5 : 0))
        .fromTo(node, { scale: .94, opacity: .58 }, { scale: 1, opacity: 1, duration: .34, ease: 'power3.out' }, start + (index > 0 ? .46 : 0))
    })
    traceTimelineRef.current = timeline
  }

  useLayoutEffect(() => {
    if (!shouldAnimateEntrance.current) return
    const media = gsap.matchMedia()
    media.add('(prefers-reduced-motion: no-preference)', () => {
      const intro = gsap.timeline({ defaults: { ease: 'power3.out' } })
      intro.from('.hero-line-inner', { yPercent: 105, duration: .85, stagger: .12 }, 0)
        .from('.hero-copy', { y: 12, opacity: 0, duration: .55 }, .18)
        .from('.method-plate', { y: 16, opacity: 0, duration: .6 }, .14)
        .from('.pipeline-rule', { scaleX: 0, duration: .7, stagger: { amount: .16, ease: 'power2.out' } }, .3)
        .call(() => playTrace(true), [], '>-0.05')
    }, landingRef)
    return () => {
      traceTimelineRef.current?.kill()
      traceTimelineRef.current = null
      tracingRef.current = false
      const nodes = landingRef.current?.querySelectorAll('.method-node')
      if (nodes) gsap.set(nodes, { clearProps: 'transform,opacity' })
      media.revert()
    }
  }, [])

  useLayoutEffect(() => {
    const track = trackRef.current
    if (!track) return
    const fill = track.querySelector<HTMLElement>('.method-track-fill')
    const signal = track.querySelector<HTMLElement>('.method-track-signal')
    if (!fill || !signal) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const placeSignal = () => {
      if (traceTimelineRef.current?.isActive()) {
        traceTimelineRef.current.kill()
        traceTimelineRef.current = null
        tracingRef.current = false
        setTracing(false)
      }
      gsap.killTweensOf([fill, signal])
      gsap.set(fill, { scaleX: selectedRef.current / 2 })
      gsap.set(signal, { x: track.clientWidth * selectedRef.current / 2 })
    }
    placeSignal()
    const observer = new ResizeObserver(placeSignal)
    observer.observe(track)
    const onMotionChange = () => placeSignal()
    reduced.addEventListener('change', onMotionChange)
    return () => {
      observer.disconnect()
      reduced.removeEventListener('change', onMotionChange)
      gsap.killTweensOf([fill, signal])
    }
  }, [])

  useLayoutEffect(() => {
    const track = trackRef.current
    const fill = track?.querySelector<HTMLElement>('.method-track-fill')
    const signal = track?.querySelector<HTMLElement>('.method-track-signal')
    if (!track || !fill || !signal) return
    selectedRef.current = selected
    if (tracingRef.current) return
    track.parentElement?.querySelectorAll<HTMLElement>('.method-node').forEach(node => { delete node.dataset.traceActive })
    const duration = pointerSelection.current && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? .28 : 0
    gsap.to(fill, { scaleX: selected / 2, duration, ease: 'power3.out', overwrite: true })
    gsap.to(signal, { x: track.clientWidth * selected / 2, duration, ease: 'power3.out', overwrite: true })
  }, [selected])

  return (
    <main id="main" className="landing-main" tabIndex={-1} ref={landingRef}>
      <section className="hero" aria-labelledby="hero-title">
        <p className="eyebrow"><span aria-hidden="true" />LLM EVALUATION LABORATORY</p>
        <div className="hero-grid">
          <div className="hero-copy-column">
            <h1 id="hero-title" aria-label="Intelligence under scrutiny.">
              <span className="hero-line" aria-hidden="true"><span className="hero-line-inner">Intelligence</span></span>
              <span className="hero-line" aria-hidden="true"><span className="hero-line-inner">under scrutiny<span className="hero-period">.</span></span></span>
            </h1>
            <p className="hero-copy">An experimental laboratory for measuring, comparing, and understanding LLM performance through systematic evaluation.</p>
            <Link to="/dashboard" className="cover-cta">EXPLORE THE LAB <span aria-hidden="true">↗</span></Link>
          </div>
          <aside className="method-plate" aria-label="Generate, judge, and analyze pipeline">
            <div className="method-plate-top"><span>METHOD / 01 · EVALUATION TRACE</span>
              <button className="trace-replay" type="button" onClick={event => playTrace(event.detail > 0)} aria-label={tracing ? 'Replay the evaluation trace from the beginning' : 'Play the evaluation trace'}>
                {tracing ? 'RESTART TRACE' : 'PLAY TRACE'} <span aria-hidden="true">{tracing ? '↻' : '↗'}</span>
              </button>
            </div>
            <div className="method-flow" aria-label="Explore the evaluation process">
              {methodStages.map((stage, index) => <button key={stage.label} type="button" className="method-node"
                aria-pressed={selected === index} onClick={event => {
                  pointerSelection.current = event.detail > 0
                  traceTimelineRef.current?.kill()
                  traceTimelineRef.current = null
                  tracingRef.current = false
                  setTracing(false)
                  const nodes = event.currentTarget.parentElement?.querySelectorAll('.method-node')
                  if (nodes) gsap.set(nodes, { clearProps: 'transform,opacity' })
                  event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('.method-node').forEach(node => { delete node.dataset.traceActive })
                  setSelected(index)
                }}>
                <span>{stage.label}</span><strong>{stage.title}</strong><small>{stage.short}</small>
              </button>)}
            </div>
            <div className="method-track" ref={trackRef} aria-hidden="true"><span className="method-track-fill" /><span className="method-track-signal" /></div>
            <div className="method-insight" aria-live={tracing ? 'off' : 'polite'} aria-atomic="true"><span>STAGE 0{selected + 1} / 03</span><p>{methodStages[selected].detail}</p></div>
            <div className="method-plate-bottom"><span>GENERATE <i>→</i> JUDGE <i>→</i> ANALYZE</span><span>THREE STEPS · ONE TRACE</span></div>
          </aside>
        </div>
      </section>
      <ol className="pipeline" role="list" aria-label="Evaluation pipeline">
        {pipeline.map(([title, text], index) => (
          <li key={title}>
            <span className="pipeline-rule" aria-hidden="true" />
            <span className="pipeline-number" aria-hidden="true">0{index + 1}</span>
            <h2>{title}</h2>
            <p>{text}</p>
          </li>
        ))}
      </ol>
    </main>
  )
}

export function RunPicker({ runs, run, onChange }: { runs: Run[]; run: Run; onChange: (id: string) => void }) {
  return (
    <label className="field run-picker">
      <span>Evaluation run</span>
      <select value={run.id} onChange={event => onChange(event.target.value)}>
        {runs.map(item => (
          <option key={item.id} value={item.id}>{formatDate(item.started_at)} · {runScope(item)}</option>
        ))}
      </select>
    </label>
  )
}

export function Status({ item }: { item: EvaluationCase }) {
  const status = outcome(item)
  return <span className={`status status--${status.style}`}>{status.label}</span>
}

export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return <div className={`notice${error ? ' notice--error' : ''}`} role={error ? 'alert' : 'status'}>{children}</div>
}

export function FetchError({ message, retry }: { message: string; retry: () => void }) {
  return <Notice error><p>{message}</p><button className="outline-button" onClick={retry}>Retry</button></Notice>
}
