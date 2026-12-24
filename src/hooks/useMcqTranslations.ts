import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '../utils/api'

export interface McqTranslation {
  questionId?: number
  question: string
  options: string[]
  explanation: string
}

interface TranslatableQuestion {
  id: number | string
}

export type TranslationProgressStatus =
  | 'idle'
  | 'pending'
  | 'processing'
  | 'completed'
  | 'partial'
  | 'failed'

// Controlled queue tuning for reliable 20/50/100+ bulk translation & instant Next-Question preload
const PRIORITY_CHUNK_SIZE = 5 // Current question + next 4 upcoming questions
const LOOKAHEAD_WINDOW = 4
const CHUNK_SIZE = 8 // Matches backend worker sweet-spot cleanly without timeouts
const RECOVERY_CHUNK_SIZE = 3
const MAX_CONCURRENT_WORKERS = 2
const REQUEST_TIMEOUT_MS = 65000
const MAX_RETRIES = 3
const AUTO_RECOVERY_ROUNDS = 2
const BASE_RETRY_DELAY_MS = 1000
const PRETRANSLATE_POLL_INTERVAL_MS = 3500
const MAX_PRETRANSLATE_POLLS = 6
const MAX_LOCAL_CACHE_ENTRIES = 5000

// Process-wide in-memory cache partitioned by endpoint
const memoryTranslationCacheByEndpoint: Record<string, Record<number, McqTranslation>> = {}

function getEndpointCacheKey(endpoint: string): string {
  return endpoint.includes('previous-papers') ? 'tnpsc_mcq_ta_cache_v3_pyp' : 'tnpsc_mcq_ta_cache_v3'
}

function getEndpointMemoryCache(endpoint: string): Record<number, McqTranslation> {
  if (!memoryTranslationCacheByEndpoint[endpoint]) {
    memoryTranslationCacheByEndpoint[endpoint] = {}
  }
  return memoryTranslationCacheByEndpoint[endpoint]
}

export function readBrowserTranslationCache(endpoint: string): Record<number, McqTranslation> {
  const mem = getEndpointMemoryCache(endpoint)
  if (typeof window === 'undefined') return { ...mem }
  const storageKey = getEndpointCacheKey(endpoint)
  try {
    const raw = localStorage.getItem(storageKey) || sessionStorage.getItem(storageKey)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        Object.assign(mem, parsed)
      }
    }
  } catch {
    // Ignore storage parse/access errors
  }
  return { ...mem }
}

export function writeBrowserTranslationCache(
  endpoint: string,
  entries: Record<number, McqTranslation>
): void {
  const mem = getEndpointMemoryCache(endpoint)
  Object.assign(mem, entries)
  if (typeof window === 'undefined') return
  const storageKey = getEndpointCacheKey(endpoint)
  try {
    const keys = Object.keys(mem)
    let toStore: Record<number, McqTranslation> = mem
    if (keys.length > MAX_LOCAL_CACHE_ENTRIES) {
      toStore = {}
      for (const k of keys.slice(keys.length - MAX_LOCAL_CACHE_ENTRIES)) {
        const numKey = Number(k)
        toStore[numKey] = mem[numKey]
      }
    }
    const serialized = JSON.stringify(toStore)
    try {
      localStorage.setItem(storageKey, serialized)
    } catch {
      sessionStorage.setItem(storageKey, serialized)
    }
  } catch {
    // Ignore storage quota errors
  }
}

interface RawBackendTranslation {
  questionId?: number
  id?: number
  question: string
  options: string[]
  explanation?: string
}

interface TranslateEndpointResponse {
  status: string
  data?: RawBackendTranslation[]
  missingIds?: number[]
  failedIds?: number[]
  message?: string
}

interface QueuedBatch {
  ids: number[]
  priority: boolean
  retries: number
  resolve: (result: { translated: Record<number, McqTranslation>; missingIds: number[] }) => void
}

function normalizeQuestionIdsList(questions: TranslatableQuestion[]): number[] {
  const out: number[] = []
  const seen = new Set<number>()
  for (const q of questions) {
    const id = Number(q?.id)
    if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504
}

/**
 * High-performance Tamil MCQ Translation Engine Hook:
 * 1. Instant RAM + localStorage cache hydration (< 5ms on Tamil switch).
 * 2. Background cache pre-hydration while browsing in English (`cacheOnly` + pretranslate warm).
 * 3. Automatic active + upcoming lookahead translation on Next/Previous Question navigation.
 * 4. Controlled concurrent queue (max 2 workers) for 20/50/100+ MCQs with exponential backoff.
 * 5. Automatic failed-only split recovery & manual Retry (never re-requests cached items).
 */
export function useMcqTranslations(
  questions: TranslatableQuestion[],
  language: 'en' | 'ta',
  currentIndex: number = 0,
  endpoint: string = '/api/questions/translate'
): {
  translations: Record<number, McqTranslation>
  failedIds: number[]
  isTranslating: boolean
  isActiveQuestionTranslating: boolean
  translatedCount: number
  pendingCount: number
  translationStatus: TranslationProgressStatus
  retry: () => void
} {
  const [translations, setTranslations] = useState<Record<number, McqTranslation>>({})
  const [failedIds, setFailedIds] = useState<number[]>([])
  const [isTranslating, setIsTranslating] = useState(false)
  const [retryNonce, setRetryNonce] = useState(0)

  const completedRef = useRef<Set<number>>(new Set())
  const failedRef = useRef<Set<number>>(new Set())
  const inFlightIdsRef = useRef<Set<number>>(new Set())
  const retryOnlyIdsRef = useRef<number[] | null>(null)
  const preloadedSigRef = useRef<string>('')
  const sessionTokenRef = useRef<number>(0)
  const questionsRef = useRef(questions)
  const currentIndexRef = useRef(currentIndex)
  const endpointRef = useRef(endpoint)

  const queueRef = useRef<QueuedBatch[]>([])
  const activeWorkersRef = useRef<number>(0)

  useEffect(() => {
    questionsRef.current = questions
    currentIndexRef.current = currentIndex
    endpointRef.current = endpoint
  })

  const syncStateFromRefs = useCallback((orderedIds: number[]) => {
    const failedList = orderedIds.filter((id) => failedRef.current.has(id) && !completedRef.current.has(id))
    setFailedIds(failedList)
  }, [])

  const absorbTranslations = useCallback(
    (items: RawBackendTranslation[], targetEndpoint: string): Record<number, McqTranslation> => {
      const added: Record<number, McqTranslation> = {}
      for (const item of items) {
        const qid = Number(item?.questionId ?? item?.id)
        if (!Number.isInteger(qid) || qid <= 0) continue
        if (!item?.question || !Array.isArray(item.options) || item.options.length !== 4) continue
        added[qid] = {
          questionId: qid,
          question: String(item.question).trim(),
          options: item.options.map((o) => String(o ?? '').trim()),
          explanation: String(item.explanation ?? '').trim(),
        }
        completedRef.current.add(qid)
        failedRef.current.delete(qid)
      }
      if (Object.keys(added).length > 0) {
        writeBrowserTranslationCache(targetEndpoint, added)
        setTranslations((prev) => ({ ...prev, ...added }))
      }
      return added
    },
    []
  )

  const fetchBatchHttp = useCallback(
    async (
      ids: number[],
      opts: { cacheOnly?: boolean; pretranslate?: boolean } = {}
    ): Promise<{
      ok: boolean
      status: number
      retryAfterMs?: number
      translated: Record<number, McqTranslation>
      missingIds: number[]
    }> => {
      const targetEndpoint = endpointRef.current
      try {
        const res = await apiFetch(targetEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: opts.cacheOnly ? 15000 : REQUEST_TIMEOUT_MS,
          body: JSON.stringify({
            questionIds: ids,
            targetLanguage: 'ta',
            ...(opts.cacheOnly ? { cacheOnly: true } : {}),
            ...(opts.pretranslate ? { pretranslate: true } : {}),
          }),
        })

        const retryAfterSec = Number(res.headers.get('Retry-After'))
        const retryAfterMs =
          Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : undefined

        const json = (await res.json().catch(() => null)) as TranslateEndpointResponse | null
        if (!res.ok || json?.status !== 'success' || !Array.isArray(json.data)) {
          return {
            ok: false,
            status: res.status || 500,
            retryAfterMs,
            translated: {},
            missingIds: ids,
          }
        }

        const translated = absorbTranslations(json.data, targetEndpoint)
        const returnedSet = new Set(Object.keys(translated).map(Number))
        const serverMissing = Array.isArray(json.missingIds)
          ? json.missingIds.map(Number).filter((id) => !returnedSet.has(id))
          : ids.filter((id) => !returnedSet.has(id))

        return {
          ok: true,
          status: res.status,
          translated,
          missingIds: serverMissing,
        }
      } catch {
        return {
          ok: false,
          status: 0,
          translated: {},
          missingIds: ids,
        }
      }
    },
    [absorbTranslations]
  )

  const pumpQueue = useCallback(
    (sessionVersion: number) => {
      const runWorker = async () => {
        activeWorkersRef.current += 1
        try {
          while (queueRef.current.length > 0 && sessionTokenRef.current === sessionVersion) {
            const job = queueRef.current.shift()
            if (!job) continue

            const uncompletedIds = job.ids.filter((id) => !completedRef.current.has(id))
            if (uncompletedIds.length === 0) {
              job.resolve({ translated: {}, missingIds: [] })
              continue
            }

            const res = await fetchBatchHttp(uncompletedIds)
            if (sessionTokenRef.current !== sessionVersion) {
              for (const id of uncompletedIds) inFlightIdsRef.current.delete(id)
              job.resolve({ translated: res.translated, missingIds: res.missingIds })
              continue
            }

            const stillMissing = res.missingIds.filter((id) => !completedRef.current.has(id))
            const shouldRetryTransient =
              stillMissing.length > 0 &&
              (!res.ok ? res.status === 0 || isRetryableStatus(res.status) : true) &&
              job.retries < MAX_RETRIES

            if (shouldRetryTransient) {
              const backoff =
                res.retryAfterMs ??
                BASE_RETRY_DELAY_MS * Math.pow(2, job.retries) + Math.floor(Math.random() * 400)
              await new Promise((r) => window.setTimeout(r, backoff))
              if (sessionTokenRef.current === sessionVersion) {
                queueRef.current.unshift({
                  ids: stillMissing,
                  priority: job.priority,
                  retries: job.retries + 1,
                  resolve: job.resolve,
                })
                continue
              }
            }

            for (const id of uncompletedIds) {
              inFlightIdsRef.current.delete(id)
            }
            for (const id of stillMissing) {
              if (!completedRef.current.has(id)) {
                failedRef.current.add(id)
              }
            }
            job.resolve({ translated: res.translated, missingIds: stillMissing })
          }
        } finally {
          activeWorkersRef.current = Math.max(0, activeWorkersRef.current - 1)
          if (activeWorkersRef.current === 0 && queueRef.current.length === 0) {
            setIsTranslating(false)
          }
        }
      }

      while (
        activeWorkersRef.current < MAX_CONCURRENT_WORKERS &&
        queueRef.current.length > 0 &&
        sessionTokenRef.current === sessionVersion
      ) {
        void runWorker()
      }
    },
    [fetchBatchHttp]
  )

  const enqueueChunk = useCallback(
    (ids: number[], priority: boolean, sessionVersion: number) => {
      const targetIds = ids.filter(
        (id) => !completedRef.current.has(id) && !inFlightIdsRef.current.has(id)
      )
      if (targetIds.length === 0) {
        return Promise.resolve({ translated: {}, missingIds: [] as number[] })
      }
      for (const id of targetIds) {
        inFlightIdsRef.current.add(id)
        failedRef.current.delete(id)
      }
      setIsTranslating(true)

      return new Promise<{ translated: Record<number, McqTranslation>; missingIds: number[] }>((resolve) => {
        const entry: QueuedBatch = {
          ids: targetIds,
          priority,
          retries: 0,
          resolve,
        }
        if (priority) {
          queueRef.current.unshift(entry)
        } else {
          queueRef.current.push(entry)
        }
        pumpQueue(sessionVersion)
      })
    },
    [pumpQueue]
  )

  const retry = useCallback(() => {
    const allIds = normalizeQuestionIdsList(questionsRef.current)
    const targetFailed = allIds.filter((id) => !completedRef.current.has(id))
    retryOnlyIdsRef.current = targetFailed.length > 0 ? targetFailed : null
    failedRef.current = new Set()
    setFailedIds([])
    setRetryNonce((value) => value + 1)
  }, [])

  // Hydrate cache immediately whenever question set or endpoint changes
  const questionIdsKey = normalizeQuestionIdsList(questions).join(',')

  useEffect(() => {
    const allIds = normalizeQuestionIdsList(questionsRef.current)
    const cachedMap = readBrowserTranslationCache(endpoint)
    const nextCompleted = new Set<number>()
    const hydrated: Record<number, McqTranslation> = {}

    for (const id of allIds) {
      const hit = cachedMap[id]
      if (hit && hit.question && Array.isArray(hit.options) && hit.options.length === 4) {
        nextCompleted.add(id)
        hydrated[id] = hit
      }
    }

    completedRef.current = nextCompleted
    failedRef.current = new Set()
    inFlightIdsRef.current = new Set()
    queueRef.current = []
    sessionTokenRef.current += 1
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled) return
      setTranslations(hydrated)
      setFailedIds([])
    })
    return () => {
      cancelled = true
    }
  }, [questionIdsKey, endpoint])

  // Background pre-translation warm-up even while viewing in English
  useEffect(() => {
    if (language !== 'en') return
    const allIds = normalizeQuestionIdsList(questionsRef.current)
    if (allIds.length === 0) return

    const sig = `${endpoint}:${questionIdsKey}`
    if (preloadedSigRef.current === sig) return
    preloadedSigRef.current = sig

    let cancelled = false
    const warmCache = async () => {
      const missingFromBrowser = allIds.filter((id) => !completedRef.current.has(id))
      if (missingFromBrowser.length === 0) return

      const firstLookup = await fetchBatchHttp(missingFromBrowser, {
        cacheOnly: true,
        pretranslate: true,
      })
      if (cancelled || !firstLookup.ok || firstLookup.missingIds.length === 0) return

      let pollIds = firstLookup.missingIds
      for (let poll = 0; poll < MAX_PRETRANSLATE_POLLS && pollIds.length > 0 && !cancelled; poll++) {
        await new Promise((r) => window.setTimeout(r, PRETRANSLATE_POLL_INTERVAL_MS))
        if (cancelled) break
        const nextLookup = await fetchBatchHttp(pollIds, { cacheOnly: true })
        if (!nextLookup.ok) break
        pollIds = nextLookup.missingIds.filter((id) => !completedRef.current.has(id))
      }
    }

    void warmCache()
    return () => {
      cancelled = true
    }
  }, [language, questionIdsKey, endpoint, fetchBatchHttp])

  // Main Tamil translation orchestration (priority window + controlled 20/50/100 streaming + auto-recovery)
  useEffect(() => {
    let cancelled = false
    if (language !== 'ta') {
      queueRef.current = []
      inFlightIdsRef.current.clear()
      queueMicrotask(() => {
        if (!cancelled) setIsTranslating(false)
      })
      return () => {
        cancelled = true
      }
    }

    const allIds = normalizeQuestionIdsList(questionsRef.current)
    if (allIds.length === 0) {
      queueMicrotask(() => {
        if (!cancelled) setIsTranslating(false)
      })
      return () => {
        cancelled = true
      }
    }

    const sessionVersion = ++sessionTokenRef.current

    const run = async () => {
      // 1. Hydrate from browser cache first (< 5ms)
      const cachedMap = readBrowserTranslationCache(endpoint)
      const hydrated: Record<number, McqTranslation> = {}
      for (const id of allIds) {
        if (!completedRef.current.has(id)) {
          const hit = cachedMap[id]
          if (hit && hit.question && Array.isArray(hit.options) && hit.options.length === 4) {
            completedRef.current.add(id)
            hydrated[id] = hit
          }
        }
      }
      if (Object.keys(hydrated).length > 0) {
        setTranslations((prev) => ({ ...prev, ...hydrated }))
      }

      const retryList = retryOnlyIdsRef.current
      retryOnlyIdsRef.current = null

      const targetPool = retryList
        ? retryList.filter((id) => !completedRef.current.has(id))
        : allIds.filter((id) => !completedRef.current.has(id))

      if (targetPool.length === 0) {
        syncStateFromRefs(allIds)
        setIsTranslating(false)
        return
      }

      // 2. Fast cache-only sweep to pull any server-cached translations in < 50ms
      await fetchBatchHttp(targetPool, { cacheOnly: true })
      if (cancelled || sessionTokenRef.current !== sessionVersion) return

      const afterCache = targetPool.filter((id) => !completedRef.current.has(id))
      if (afterCache.length === 0) {
        syncStateFromRefs(allIds)
        setIsTranslating(false)
        return
      }

      // 3. Reorder missing IDs starting from currentIndex (priority active + next questions first)
      const safeStart = Math.max(0, Math.min(allIds.length - 1, currentIndexRef.current))
      const orderedFromCursor = [...allIds.slice(safeStart), ...allIds.slice(0, safeStart)]
      const missingSet = new Set(afterCache)
      const orderedMissing = orderedFromCursor.filter((id) => missingSet.has(id))

      const priorityIds = orderedMissing.slice(0, PRIORITY_CHUNK_SIZE)
      const remainingIds = orderedMissing.slice(PRIORITY_CHUNK_SIZE)

      setIsTranslating(true)

      // Priority chunk resolves active question & next 4 questions immediately
      if (priorityIds.length > 0) {
        await enqueueChunk(priorityIds, true, sessionVersion)
        if (cancelled || sessionTokenRef.current !== sessionVersion) return
      }

      // Remaining questions stream in controlled CHUNK_SIZE batches
      const chunkPromises: Array<Promise<{ translated: Record<number, McqTranslation>; missingIds: number[] }>> = []
      for (let i = 0; i < remainingIds.length; i += CHUNK_SIZE) {
        chunkPromises.push(enqueueChunk(remainingIds.slice(i, i + CHUNK_SIZE), false, sessionVersion))
      }
      await Promise.all(chunkPromises)
      if (cancelled || sessionTokenRef.current !== sessionVersion) return

      // 4. Failed-only automatic split recovery (only retries failed IDs, never re-translates completed ones)
      for (let round = 0; round < AUTO_RECOVERY_ROUNDS; round++) {
        const stillMissing = allIds.filter((id) => !completedRef.current.has(id))
        if (stillMissing.length === 0) break
        await new Promise((r) => window.setTimeout(r, 1200 * (round + 1)))
        if (cancelled || sessionTokenRef.current !== sessionVersion) return

        const splitPromises: Array<Promise<any>> = []
        for (let i = 0; i < stillMissing.length; i += RECOVERY_CHUNK_SIZE) {
          splitPromises.push(enqueueChunk(stillMissing.slice(i, i + RECOVERY_CHUNK_SIZE), false, sessionVersion))
        }
        await Promise.all(splitPromises)
      }

      if (!cancelled && sessionTokenRef.current === sessionVersion) {
        const remainingFailed = allIds.filter((id) => !completedRef.current.has(id))
        failedRef.current = new Set(remainingFailed)
        syncStateFromRefs(allIds)
        setIsTranslating(false)
      }
    }

    void run()

    return () => {
      cancelled = true
    }
  }, [language, questionIdsKey, endpoint, retryNonce, fetchBatchHttp, enqueueChunk, syncStateFromRefs])

  // Automatic Next Question & Lookahead Preloading on navigation in Tamil mode
  useEffect(() => {
    if (language !== 'ta') return
    const allIds = normalizeQuestionIdsList(questionsRef.current)
    if (allIds.length === 0) return

    const safeIdx = Math.max(0, Math.min(allIds.length - 1, currentIndex))
    const lookaheadIds: number[] = []
    for (let offset = 0; offset <= LOOKAHEAD_WINDOW; offset++) {
      const idx = safeIdx + offset
      if (idx < allIds.length) {
        const qid = allIds[idx]
        if (!completedRef.current.has(qid) && !inFlightIdsRef.current.has(qid)) {
          lookaheadIds.push(qid)
        }
      }
    }

    if (lookaheadIds.length > 0) {
      void enqueueChunk(lookaheadIds, true, sessionTokenRef.current)
    }
  }, [language, currentIndex, questionIdsKey, enqueueChunk])

  const allIds = normalizeQuestionIdsList(questions)
  const translatedCount = allIds.filter((id) => Boolean(translations[id])).length
  const pendingCount = Math.max(0, allIds.length - translatedCount)
  const activeQid = allIds[Math.max(0, Math.min(allIds.length - 1, currentIndex))]
  const isActiveQuestionTranslating =
    language === 'ta' && Boolean(activeQid) && !translations[activeQid] && isTranslating

  let translationStatus: TranslationProgressStatus = 'idle'
  if (language === 'ta' && allIds.length > 0) {
    if (translatedCount === allIds.length) {
      translationStatus = 'completed'
    } else if (isTranslating) {
      translationStatus = 'processing'
    } else if (translatedCount > 0 && pendingCount > 0) {
      translationStatus = 'partial'
    } else if (failedIds.length > 0) {
      translationStatus = 'failed'
    } else {
      translationStatus = 'pending'
    }
  }

  return {
    translations,
    failedIds,
    isTranslating,
    isActiveQuestionTranslating,
    translatedCount,
    pendingCount,
    translationStatus,
    retry,
  }
}
