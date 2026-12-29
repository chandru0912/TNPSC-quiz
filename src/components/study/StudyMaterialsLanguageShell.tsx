import React, { useEffect, useRef } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { useStudyMaterialsLanguage } from '../../context/StudyMaterialsLanguageContext'
import { StudyMaterialsTranslatorBar } from './StudyMaterialsTranslatorBar'

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'CODE',
  'PRE',
  'SVG',
  'INPUT',
  'TEXTAREA',
])
const TRANSLATABLE_ATTRS = ['placeholder', 'title', 'aria-label'] as const
const TAMIL_CHAR_REGEX = /[\u0B80-\u0BFF]/
const LATIN_WORD_REGEX = /[A-Za-z]{2,}/

function isTranslatableText(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length < 2) return false
  if (/^[\d\s.,:%+\-–—/()[\]{}|•·#*⚡📖🏷️📋✓→←]+$/.test(trimmed)) return false
  if (/^https?:\/\//i.test(trimmed)) return false
  if (/^ID:\s*[A-Za-z0-9_\-:]+$/i.test(trimmed)) return false
  if (!LATIN_WORD_REGEX.test(trimmed)) return false
  // Skip text that is already Tamil except short acronym/code tokens
  if (TAMIL_CHAR_REGEX.test(trimmed) && !/[A-Za-z]{4,}/.test(trimmed)) return false
  return true
}

const LOCKED_ENGLISH_SELECTOR_CLASSES = [
  'admin-enterprise-layout',
  'notranslate',
  'locked-english-route',
  'navbar',
  'student-desktop-sidebar-pane',
  'student-sidebar-drawer',
  'student-sidebar-mobile-root',
  'student-help-flyout',
] as const

export function isLockedEnglishRoute(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, '') || '/'
  return normalized === '/' || normalized === '/dashboard'
}

export const LOCKED_ENGLISH_ROUTE_ATTRS = {
  lang: 'en',
  'data-locale': 'en',
  'data-route-locked': 'true',
  'data-no-translate': 'true',
  translate: 'no' as const,
} as const

export const LockedEnglishRouteRoot: React.FC<{
  className?: string
  children: React.ReactNode
}> = ({ className = '', children }) => (
  <div
    {...LOCKED_ENGLISH_ROUTE_ATTRS}
    className={`locked-english-route notranslate ${className}`.trim()}
  >
    {children}
  </div>
)

const ATTR_SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT'])

function isLockedOrSkippedNode(el: Element | null, skipTags: Set<string>): boolean {
  let curr: Element | null = el
  while (curr) {
    if (skipTags.has(curr.tagName)) return true
    if (curr.getAttribute('data-route-locked') === 'true') return true
    if (curr.getAttribute('data-no-translate') === 'true') return true
    if (curr.getAttribute('translate') === 'no') return true
    for (const cls of LOCKED_ENGLISH_SELECTOR_CLASSES) {
      if (curr.classList.contains(cls)) return true
    }
    curr = curr.parentElement
  }
  return false
}

function shouldSkipElement(el: Element | null): boolean {
  return isLockedOrSkippedNode(el, SKIP_TAGS)
}

function shouldSkipAttrElement(el: Element | null): boolean {
  return isLockedOrSkippedNode(el, ATTR_SKIP_TAGS)
}

/**
 * Global Website English <-> Tamil DOM Translator:
 * - Preserves exact original English strings & attributes in WeakMaps for instant, lossless EN restore.
 * - Uses instant dictionary & localStorage cache first (0ms).
 * - Batches only uncached items through /api/study-materials/translate with deduplication & retries.
 * - Watches dynamic routes, tables, modals, and cards via MutationObserver.
 */
export const WebsiteLanguageScope: React.FC<{ enabled: boolean; children: React.ReactNode }> = ({
  enabled,
  children,
}) => {
  const location = useLocation()
  const { language, retryNonce, getCachedTranslation, translateTextsBatch } = useStudyMaterialsLanguage()
  const scopeRef = useRef<HTMLDivElement | null>(null)

  const originalTextMapRef = useRef<WeakMap<Text, string>>(new WeakMap())
  const appliedTamilMapRef = useRef<WeakMap<Text, string>>(new WeakMap())
  const trackedNodesRef = useRef<Set<Text>>(new Set())

  const originalAttrMapRef = useRef<WeakMap<Element, Record<string, string>>>(new WeakMap())
  const appliedAttrTamilRef = useRef<WeakMap<Element, Record<string, string>>>(new WeakMap())
  const trackedAttrElsRef = useRef<Set<Element>>(new Set())

  const isWritingDomRef = useRef(false)

  // Global background prewarm: on every page, silently cache Tamil for the
  // visible English text before the user taps தமிழ், so the toggle is a
  // local-cache hit everywhere (not only Current Affairs).
  useEffect(() => {
    if (!enabled || language !== 'en') return
    let cancelled = false
    const timer = window.setTimeout(() => {
      const root = scopeRef.current
      if (!root || cancelled) return
      const priority = new Set<string>()
      const rest = new Set<string>()
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let current: Node | null = walker.nextNode()
      while (current) {
        const textNode = current as Text
        current = walker.nextNode()
        if (shouldSkipElement(textNode.parentElement)) continue
        const trimmed = (textNode.nodeValue ?? '').trim()
        if (!isTranslatableText(trimmed)) continue
        if (getCachedTranslation(trimmed)) continue
        const parent = textNode.parentElement
        const isPriority = Boolean(
          parent?.closest('h1,h2,h3,button,a,nav,[role="tab"],label')
        )
        ;(isPriority ? priority : rest).add(trimmed)
        if (priority.size + rest.size >= 220) break
      }
      const texts = [...priority, ...rest].slice(0, 180)
      if (texts.length && !cancelled) {
        void translateTextsBatch(texts, 'ui', { silent: true })
      }
    }, 900)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [enabled, language, location.pathname, location.search, getCachedTranslation, translateTextsBatch])

  useEffect(() => {
    let cancelled = false
    if (typeof document !== 'undefined') {
      document.documentElement.lang = enabled && language === 'ta' ? 'ta' : 'en'
    }

    const restoreEnglish = () => {
      isWritingDomRef.current = true
      try {
        for (const node of Array.from(trackedNodesRef.current)) {
          if (!node.isConnected) {
            trackedNodesRef.current.delete(node)
            continue
          }
          const orig = originalTextMapRef.current.get(node)
          if (orig !== undefined && node.nodeValue !== orig) {
            node.nodeValue = orig
          }
          appliedTamilMapRef.current.delete(node)
        }
        for (const el of Array.from(trackedAttrElsRef.current)) {
          if (!el.isConnected) {
            trackedAttrElsRef.current.delete(el)
            continue
          }
          const origAttrs = originalAttrMapRef.current.get(el)
          if (origAttrs) {
            for (const [attr, val] of Object.entries(origAttrs)) {
              if (el.getAttribute(attr) !== val) {
                el.setAttribute(attr, val)
              }
            }
          }
          appliedAttrTamilRef.current.delete(el)
        }
      } finally {
        isWritingDomRef.current = false
      }
    }

    if (!enabled || language !== 'ta') {
      restoreEnglish()
      return () => {
        cancelled = true
      }
    }

    const applyTamilPass = async () => {
      const root = scopeRef.current
      if (!root || cancelled) return

      const nodesBySource = new Map<string, Array<{ node: Text; leading: string; trailing: string }>>()
      const attrsBySource = new Map<string, Array<{ el: Element; attr: string }>>()
      const uncachedTexts = new Set<string>()

      isWritingDomRef.current = true
      try {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        let current: Node | null = walker.nextNode()
        while (current) {
          const textNode = current as Text
          current = walker.nextNode()

          if (shouldSkipElement(textNode.parentElement)) continue
          const currentVal = textNode.nodeValue ?? ''
          if (!currentVal.trim()) continue

          const lastTamil = appliedTamilMapRef.current.get(textNode)
          if (lastTamil !== undefined && currentVal === lastTamil) {
            continue
          }

          let originalVal = originalTextMapRef.current.get(textNode)
          if (originalVal === undefined || currentVal !== lastTamil) {
            originalVal = currentVal
            originalTextMapRef.current.set(textNode, originalVal)
            trackedNodesRef.current.add(textNode)
          }

          if (!isTranslatableText(originalVal)) continue

          const leadingMatch = originalVal.match(/^\s*/)
          const trailingMatch = originalVal.match(/\s*$/)
          const leading = leadingMatch ? leadingMatch[0] : ''
          const trailing = trailingMatch ? trailingMatch[0] : ''
          const trimmed = originalVal.trim()

          const instant = getCachedTranslation(trimmed)
          if (instant) {
            const finalStr = `${leading}${instant}${trailing}`
            appliedTamilMapRef.current.set(textNode, finalStr)
            if (textNode.nodeValue !== finalStr) {
              textNode.nodeValue = finalStr
            }
            continue
          }

          uncachedTexts.add(trimmed)
          const list = nodesBySource.get(trimmed) || []
          list.push({ node: textNode, leading, trailing })
          nodesBySource.set(trimmed, list)
        }

        // Also translate visible placeholders / tooltips
        const allEls = root.querySelectorAll('[placeholder], [title], [aria-label]')
        allEls.forEach((el) => {
          if (shouldSkipAttrElement(el)) return
          const origRecord = originalAttrMapRef.current.get(el) || {}
          const appliedRecord = appliedAttrTamilRef.current.get(el) || {}

          for (const attr of TRANSLATABLE_ATTRS) {
            const curAttr = el.getAttribute(attr)
            if (!curAttr || !curAttr.trim()) continue
            if (appliedRecord[attr] !== undefined && curAttr === appliedRecord[attr]) continue

            let origVal = origRecord[attr]
            if (origVal === undefined || curAttr !== appliedRecord[attr]) {
              origVal = curAttr
              origRecord[attr] = origVal
              originalAttrMapRef.current.set(el, origRecord)
              trackedAttrElsRef.current.add(el)
            }

            if (!isTranslatableText(origVal)) continue
            const trimmedAttr = origVal.trim()
            const instant = getCachedTranslation(trimmedAttr)
            if (instant) {
              appliedRecord[attr] = instant
              appliedAttrTamilRef.current.set(el, appliedRecord)
              if (el.getAttribute(attr) !== instant) {
                el.setAttribute(attr, instant)
              }
              continue
            }

            uncachedTexts.add(trimmedAttr)
            const list = attrsBySource.get(trimmedAttr) || []
            list.push({ el, attr })
            attrsBySource.set(trimmedAttr, list)
          }
        })
      } finally {
        isWritingDomRef.current = false
      }

      if (uncachedTexts.size === 0 || cancelled) return

      const applyTranslatedMap = (translatedMap: Record<string, string>) => {
      isWritingDomRef.current = true
      try {
        for (const [src, targets] of nodesBySource.entries()) {
          const tr = translatedMap[src]
          if (!tr) continue
          for (const { node, leading, trailing } of targets) {
            if (!node.isConnected) continue
            const finalStr = `${leading}${tr}${trailing}`
            appliedTamilMapRef.current.set(node, finalStr)
            if (node.nodeValue !== finalStr) {
              node.nodeValue = finalStr
            }
          }
        }

        for (const [src, targets] of attrsBySource.entries()) {
          const tr = translatedMap[src]
          if (!tr) continue
          for (const { el, attr } of targets) {
            if (!el.isConnected) continue
            const appliedRecord = appliedAttrTamilRef.current.get(el) || {}
            appliedRecord[attr] = tr
            appliedAttrTamilRef.current.set(el, appliedRecord)
            if (el.getAttribute(attr) !== tr) {
              el.setAttribute(attr, tr)
            }
          }
        }
      } finally {
        isWritingDomRef.current = false
      }
      }

      const translatedMap = await translateTextsBatch(Array.from(uncachedTexts), 'ui', {
        onPartial: (partial) => {
          if (!cancelled) applyTranslatedMap(partial)
        },
      })
      if (cancelled) return
      applyTranslatedMap(translatedMap)
    }

    // Immediate pass on language toggle or route navigation
    void applyTamilPass()
    const settleTimer = window.setTimeout(() => {
      if (!cancelled) void applyTamilPass()
    }, 50)

    const root = scopeRef.current
    if (!root) {
      return () => {
        cancelled = true
        window.clearTimeout(settleTimer)
      }
    }

    let debounceTimer: number | null = null
    const observer = new MutationObserver(() => {
      if (cancelled || isWritingDomRef.current) return
      if (debounceTimer !== null) window.clearTimeout(debounceTimer)
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null
        if (!cancelled) {
          void applyTamilPass()
        }
      }, 30)
    })

    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
    })

    return () => {
      cancelled = true
      window.clearTimeout(settleTimer)
      observer.disconnect()
      if (debounceTimer !== null) window.clearTimeout(debounceTimer)
      if (typeof document !== 'undefined') {
        document.documentElement.lang = 'en'
      }
    }
  }, [enabled, language, retryNonce, location.pathname, location.search, getCachedTranslation, translateTextsBatch])

  const scopeLang = isLockedEnglishRoute(location.pathname)
    ? 'en'
    : enabled && language === 'ta'
      ? 'ta'
      : 'en'

  return (
    <div ref={scopeRef} className="study-materials-scope" lang={scopeLang}>
      {children}
    </div>
  )
}

export const StudyMaterialsLanguageShell: React.FC = () => {
  const location = useLocation()
  const isMainMaterialsPage = location.pathname === '/materials' || location.pathname === '/materials/'
  const lockedEnglish = isLockedEnglishRoute(location.pathname)
  const hideTranslatorBar = isMainMaterialsPage || lockedEnglish

  return (
    <WebsiteLanguageScope enabled={!lockedEnglish}>
      {!hideTranslatorBar && <StudyMaterialsTranslatorBar />}
      <Outlet />
    </WebsiteLanguageScope>
  )
}
