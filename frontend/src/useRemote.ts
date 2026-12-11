import { useEffect, useState } from 'react'

interface Result<T> {
  key: string
  attempt: number
  data?: T
  error?: string
}

export function useRemote<T>(key: string | null, load: (key: string, signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<Result<T>>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (key === null) return
    const controller = new AbortController()
    load(key, controller.signal).then(
      data => { if (!controller.signal.aborted) setResult({ key, attempt, data }) },
      error => {
        if (controller.signal.aborted) return
        setResult(previous => ({
          key, attempt,
          data: previous?.key === key ? previous.data : undefined,
          error: error instanceof Error ? error.message : 'The request could not be completed.',
        }))
      },
    )
    return () => controller.abort()
  }, [key, load, attempt])

  const current = key !== null && result?.key === key ? result : undefined
  const loading = key !== null && current?.attempt !== attempt
  return {
    data: current?.data,
    error: loading ? undefined : current?.error,
    loading,
    retry: () => setAttempt(value => value + 1),
  }
}
