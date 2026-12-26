import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { apiFetch } from '../utils/api'
import { translateCommonStudyPattern } from '../data/studyMaterialsTamilDict'

export type StudyMaterialLanguage = 'en' | 'ta'

interface TranslationProgress {
  completed: number
  total: number
}

interface StudyMaterialsLanguageContextValue {
  language: StudyMaterialLanguage
  setLanguage: (lang: StudyMaterialLanguage) => void
  isTranslating: boolean
  progress: TranslationProgress
  error: string | null
  retryTranslation: () => void
  retryNonce: number
  translateTextsBatch: (
    texts: string[],
    type?: 'ui' | 'heading' | 'syllabus' | 'lesson' | 'note_markdown',
    options?: {
      silent?: boolean
      onPartial?: (translations: Record<string, string>) => void
    }
  ) => Promise<Record<string, string>>
  getCachedTranslation: (text: string) => string | null
}

const LOCAL_LANG_KEY = 'tnpsc_site_lang'
const SESSION_LANG_KEY = 'tnpsc_study_materials_lang'
const LOCAL_CACHE_KEY = 'tnpsc_sm_tr_cache_v1'
const MAX_LOCAL_CACHE_ENTRIES = 6000
const CLIENT_BATCH_SIZE = 50
const CLIENT_CONCURRENCY = 4
const MAX_CLIENT_RETRIES = 1

const StudyMaterialsLanguageContext = createContext<StudyMaterialsLanguageContextValue | null>(null)

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function loadLocalCache(): Map<string, string> {
  const map = new Map<string, string>()
  try {
    const raw = localStorage.getItem(LOCAL_CACHE_KEY) || sessionStorage.getItem(LOCAL_CACHE_KEY)
    if (!raw) return map
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && v.trim()) {
          map.set(k, v)
        }
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return map
}

function saveLocalCache(cache: Map<string, string>): void {
  try {
    while (cache.size > MAX_LOCAL_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value
      if (oldestKey === undefined) break
      cache.delete(oldestKey)
    }
    const obj: Record<string, string> = {}
    for (const [k, v] of cache.entries()) {
      obj[k] = v
    }
    const serialized = JSON.stringify(obj)
    try {
      localStorage.setItem(LOCAL_CACHE_KEY, serialized)
    } catch {
      sessionStorage.setItem(LOCAL_CACHE_KEY, serialized)
    }
  } catch {
    // Ignore quota exceeded errors
  }
}

function getInitialLanguage(): StudyMaterialLanguage {
  try {
    const localSaved = localStorage.getItem(LOCAL_LANG_KEY)
    if (localSaved === 'ta' || localSaved === 'en') return localSaved
    const sessionSaved = sessionStorage.getItem(SESSION_LANG_KEY)
    if (sessionSaved === 'ta' || sessionSaved === 'en') return sessionSaved
  } catch {
    // Ignore
  }
  return 'en'
}

export const StudyMaterialsLanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [language, setLanguageState] = useState<StudyMaterialLanguage>(getInitialLanguage)
  const [isTranslating, setIsTranslating] = useState(false)
  const [progress, setProgress] = useState<TranslationProgress>({ completed: 0, total: 0 })
  const [error, setError] = useState<string | null>(null)
  const [retryNonce, setRetryNonce] = useState(0)

  const cacheRef = useRef<Map<string, string>>(loadLocalCache())
  const inFlightTextRef = useRef<Map<string, Promise<string | null>>>(new Map())
  const activeJobsRef = useRef(0)
  const visibleJobsRef = useRef(0)
  const saveTimerRef = useRef<number | null>(null)

  const scheduleCachePersist = useCallback(() => {
    if (saveTimerRef.current !== null) return
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null
      saveLocalCache(cacheRef.current)
    }, 450)
  }, [])

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current)
      }
    }
  }, [])

  const setLanguage = useCallback((nextLang: StudyMaterialLanguage) => {
    const scrollY = typeof window !== 'undefined' ? window.scrollY : 0
    const scrollX = typeof window !== 'undefined' ? window.scrollX : 0
    setError(null)
    setLanguageState(nextLang)
    try {
      localStorage.setItem(LOCAL_LANG_KEY, nextLang)
      sessionStorage.setItem(SESSION_LANG_KEY, nextLang)
    } catch {
      // Ignore storage write errors
    }
    if (typeof window !== 'undefined') {
      requestAnimationFrame(() => {
        window.scrollTo({ top: scrollY, left: scrollX, behavior: 'instant' as ScrollBehavior })
      })
    }
  }, [])

  const retryTranslation = useCallback(() => {
    setError(null)
    setRetryNonce((n) => n + 1)
  }, [])

  const getCachedTranslation = useCallback((text: string): string | null => {
    const trimmed = text.trim()
    if (!trimmed) return null
    const instant = translateCommonStudyPattern(trimmed)
    if (instant) return instant
    return cacheRef.current.get(trimmed) ?? null
  }, [])

  const translateTextsBatch = useCallback(
    async (
      rawTexts: string[],
      type: 'ui' | 'heading' | 'syllabus' | 'lesson' | 'note_markdown' = 'syllabus',
      options?: {
        silent?: boolean
        onPartial?: (translations: Record<string, string>) => void
      }
    ): Promise<Record<string, string>> => {
      const results: Record<string, string> = {}
      const missingSet = new Set<string>()
      const awaitingInFlight: Array<{ src: string; promise: Promise<string | null> }> = []

      for (const raw of rawTexts) {
        const trimmed = raw.trim()
        if (!trimmed) continue
        const cached = getCachedTranslation(trimmed)
        if (cached) {
          results[trimmed] = cached
          continue
        }
        const existingFlight = inFlightTextRef.current.get(trimmed)
        if (existingFlight) {
          awaitingInFlight.push({ src: trimmed, promise: existingFlight })
        } else {
          missingSet.add(trimmed)
        }
      }

      const missing = Array.from(missingSet)

      if (missing.length > 0) {
        const resolvers = new Map<string, (val: string | null) => void>()
        for (const src of missing) {
          const p = new Promise<string | null>((resolve) => {
            resolvers.set(src, resolve)
          })
          inFlightTextRef.current.set(src, p)
        }

        activeJobsRef.current += 1
        if (!options?.silent) visibleJobsRef.current += 1
        if (!options?.silent) {
          setIsTranslating(true)
          setError(null)
          setProgress((prev) => ({
            completed: prev.completed,
            total: prev.total + missing.length,
          }))
        }

        const batches: string[][] = []
        for (let i = 0; i < missing.length; i += CLIENT_BATCH_SIZE) {
          batches.push(missing.slice(i, i + CLIENT_BATCH_SIZE))
        }

        let failedCount = 0

        const executeBatchWithRetry = async (batch: string[]): Promise<Record<string, string>> => {
          const translated: Record<string, string> = {}
          let remaining = [...batch]

          for (let attempt = 0; attempt <= MAX_CLIENT_RETRIES && remaining.length > 0; attempt++) {
            if (attempt > 0) {
              const backoff = Math.min(8000, 800 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 250)
              await delay(backoff)
            }

            const items = remaining.map((text, idx) => ({
              key: String(idx),
              text,
              type: text.length > 400 ? 'note_markdown' : type,
            }))

            try {
              const res = await apiFetch('/api/study-materials/translate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                timeoutMs: 25000,
                body: JSON.stringify({
                  items,
                  targetLang: 'ta',
                  sourceLang: 'en',
                }),
              })
              if (!res.ok) {
                if (res.status === 429 || res.status >= 500) {
                  continue
                }
                break
              }
              const data = await res.json().catch(() => null)
              const map = (data?.translations || {}) as Record<string, string>
              const nextRemaining: string[] = []
              for (let idx = 0; idx < remaining.length; idx++) {
                const src = remaining[idx]
                const tr = map[String(idx)]
                if (tr && tr.trim()) {
                  translated[src] = tr.trim()
                } else {
                  nextRemaining.push(src)
                }
              }
              remaining = nextRemaining
            } catch (err) {
              console.warn('[WebsiteTranslator] Batch attempt failed:', err)
            }
          }

          return translated
        }

        try {
          for (let i = 0; i < batches.length; i += CLIENT_CONCURRENCY) {
            const wave = batches.slice(i, i + CLIENT_CONCURRENCY)
            const waveResults = await Promise.all(wave.map((batch) => executeBatchWithRetry(batch)))

            for (let w = 0; w < wave.length; w++) {
              const batch = wave[w]
              const batchMap = waveResults[w]
              let batchTranslated = 0
              for (const src of batch) {
                const tr = batchMap[src]
                if (tr) {
                  results[src] = tr
                  cacheRef.current.set(src, tr)
                  resolvers.get(src)?.(tr)
                  batchTranslated++
                } else {
                  failedCount++
                  resolvers.get(src)?.(null)
                }
                inFlightTextRef.current.delete(src)
              }
              if (batchTranslated > 0) {
                scheduleCachePersist()
                options?.onPartial?.(batchMap)
              }
              if (!options?.silent) {
                setProgress((prev) => ({
                  completed: Math.min(prev.total, prev.completed + batch.length),
                  total: prev.total,
                }))
              }
            }
          }

          if (failedCount > 0 && !options?.silent) {
            setError('Some content could not be translated. Click Retry to finish.')
          }
        } finally {
          for (const src of missing) {
            if (inFlightTextRef.current.has(src)) {
              resolvers.get(src)?.(null)
              inFlightTextRef.current.delete(src)
            }
          }
          activeJobsRef.current = Math.max(0, activeJobsRef.current - 1)
          if (!options?.silent) {
            visibleJobsRef.current = Math.max(0, visibleJobsRef.current - 1)
            if (visibleJobsRef.current === 0) {
              setIsTranslating(false)
              setProgress({ completed: 0, total: 0 })
            }
          }
        }
      }

      if (awaitingInFlight.length > 0) {
        await Promise.all(
          awaitingInFlight.map(async ({ src, promise }) => {
            const tr = await promise.catch(() => null)
            if (tr) results[src] = tr
          })
        )
      }

      return results
    },
    [getCachedTranslation, scheduleCachePersist]
  )

  const value = useMemo<StudyMaterialsLanguageContextValue>(
    () => ({
      language,
      setLanguage,
      isTranslating,
      progress,
      error,
      retryTranslation,
      retryNonce,
      translateTextsBatch,
      getCachedTranslation,
    }),
    [
      language,
      setLanguage,
      isTranslating,
      progress,
      error,
      retryTranslation,
      retryNonce,
      translateTextsBatch,
      getCachedTranslation,
    ]
  )

  return (
    <StudyMaterialsLanguageContext.Provider value={value}>
      {children}
    </StudyMaterialsLanguageContext.Provider>
  )
}

export function useStudyMaterialsLanguage(): StudyMaterialsLanguageContextValue {
  const ctx = useContext(StudyMaterialsLanguageContext)
  if (!ctx) {
    return {
      language: 'en',
      setLanguage: () => {},
      isTranslating: false,
      progress: { completed: 0, total: 0 },
      error: null,
      retryTranslation: () => {},
      retryNonce: 0,
      translateTextsBatch: async () => ({}),
      getCachedTranslation: () => null,
    }
  }
  return ctx
}
