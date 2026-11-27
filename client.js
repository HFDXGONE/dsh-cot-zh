/**
 * Browser half of dsh-cot-zh: machine-translates the expanded reasoning body into
 * Simplified Chinese with Microsoft's free Edge translate endpoint.
 *
 * The browser talks to the translation endpoint directly; no Host round-trip and no
 * account are involved, so the raw reasoning text leaves the machine straight to
 * `edge.microsoft.com`. Every completed paragraph is cached in memory and in
 * localStorage, so re-expanding a row or reloading the page costs no request.
 */
window.__ModuleLoader__.load({
  id: 'dsh-cot-zh',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const ENDPOINT = 'https://edge.microsoft.com/translate/translatetext'
    const TARGET = 'zh-Hans'
    const MAX_REQUEST_CHARS = 3000
    const MIN_CHUNK_CHARS = 160
    const CONCURRENCY = 4
    const STORE_PREFIX = 'dsh-cot-zh:v1:'
    const MAX_STORE_ENTRIES = 400

    const TEXT = {
      showOriginal: '查看原文',
      showTranslation: '查看译文',
      pending: '翻译中…',
      failed: '翻译失败',
      retry: '重试',
      toggleTitle: '机翻（微软翻译）',
    }

    const LABELS = {
      code: {
        copyLabel: '复制代码',
        copiedLabel: '已复制',
        toolbarLabels: { codeLabel: '代码', wrapLabel: '自动换行', unwrapLabel: '不换行' },
      },
      footnotes: '脚注',
    }

    const TOOLBAR_STYLE = {
      display: 'flex',
      alignItems: 'center',
      gap: 8,
      marginBottom: 4,
      fontSize: 12,
      lineHeight: '18px',
      color: 'var(--dsw-alias-label-secondary)',
    }
    const BUTTON_STYLE = {
      appearance: 'none',
      border: 'none',
      background: 'transparent',
      padding: '0 2px',
      margin: 0,
      font: 'inherit',
      color: 'var(--dsw-alias-brand-primary)',
      cursor: 'pointer',
      textDecoration: 'none',
    }
    const HINT_STYLE = { color: 'var(--dsw-alias-label-secondary)' }
    const ERROR_STYLE = { color: 'var(--dsw-alias-state-error-primary)' }

    /** Translated text by trimmed source paragraph, shared by every rendered row. */
    const memory = new Map()
    /** Number of localStorage reads performed, used to keep the sweep cheap. */
    let storedHits = 0

    function checksum(source) {
      let hash = 5381
      for (let index = 0; index < source.length; index += 1) {
        hash = ((hash << 5) + hash + source.charCodeAt(index)) | 0
      }
      return (hash >>> 0).toString(36)
    }

    function storeKey(source) {
      return `${STORE_PREFIX}${checksum(source)}:${source.length}`
    }

    function storage() {
      try {
        return window.localStorage
      } catch {
        return undefined
      }
    }

    /** @returns the cached translation of one paragraph, if any. */
    function recall(source) {
      const known = memory.get(source)
      if (known !== undefined) return known
      const localStorageRef = storage()
      if (localStorageRef === undefined) return undefined
      try {
        const value = localStorageRef.getItem(storeKey(source))
        storedHits += 1
        if (typeof value === 'string' && value !== '') {
          memory.set(source, value)
          return value
        }
        return undefined
      } catch {
        return undefined
      }
    }

    function remember(source, translated) {
      memory.set(source, translated)
      if (memory.size > MAX_STORE_ENTRIES) {
        const oldest = memory.keys().next()
        if (!oldest.done) memory.delete(oldest.value)
      }
      const localStorageRef = storage()
      if (localStorageRef === undefined) return
      try {
        localStorageRef.setItem(storeKey(source), translated)
      } catch {
        // A full or disabled storage keeps the in-memory cache only.
      }
    }

    /**
     * Split display text into segments at sentence and paragraph boundaries, keeping
     * the whitespace that followed each one so the rendered result keeps its layout.
     * @param text - reasoning text, possibly still streaming.
     * @returns segments with the separator that followed each one; the final segment
     *   stays open until the text ends on a boundary.
     */
    function splitSegments(text) {
      const segments = []
      const boundary = /([.!?…]["'”’)\]]*)(\s+)|(\r?\n[\t ]*\r?\n+)/g
      let cursor = 0
      let match = boundary.exec(text)
      while (match !== null) {
        const terminatorEnd = match[1] === undefined ? match.index : match.index + match[1].length
        const gap = text.slice(terminatorEnd, match.index + match[0].length)
        if (terminatorEnd > cursor) {
          segments.push({ body: text.slice(cursor, terminatorEnd), gap, closed: true })
        }
        cursor = match.index + match[0].length
        match = boundary.exec(text)
      }
      if (cursor < text.length) segments.push({ body: text.slice(cursor), gap: '', closed: false })
      return segments
    }

    /** Build one translation unit from consecutive segments. */
    function makeUnit(parts, closed) {
      let body = parts[0].body
      for (let index = 1; index < parts.length; index += 1) {
        body += parts[index - 1].gap + parts[index].body
      }
      return { body, gap: parts[parts.length - 1].gap, closed, parts }
    }

    /**
     * Group segments into translation units, so a burst of short sentences costs one
     * request instead of one request each, while a long paragraph still splits into
     * units that can be translated in parallel.
     * @param text - reasoning text, possibly still streaming.
     * @param running - whether more text is still arriving.
     * @returns units with the separator that followed each one.
     */
    function chunks(text, running) {
      const units = []
      let parts = []
      let size = 0
      for (const segment of splitSegments(text)) {
        parts.push(segment)
        size += segment.body.length
        if (!segment.closed || size < MIN_CHUNK_CHARS) continue
        units.push(makeUnit(parts, true))
        parts = []
        size = 0
      }
      if (parts.length > 0) units.push(makeUnit(parts, !running))
      return units
    }

    /**
     * Cut an oversized paragraph into request-sized pieces at a line break, a space,
     * or a hard boundary.
     * @param source - one paragraph.
     * @returns pieces whose concatenation is the input.
     */
    function chop(source) {
      if (source.length <= MAX_REQUEST_CHARS) return [source]
      const pieces = []
      let rest = source
      while (rest.length > MAX_REQUEST_CHARS) {
        const window = rest.slice(0, MAX_REQUEST_CHARS)
        let cut = window.lastIndexOf('\n')
        if (cut < MAX_REQUEST_CHARS / 2) cut = window.lastIndexOf(' ')
        if (cut < MAX_REQUEST_CHARS / 2) cut = MAX_REQUEST_CHARS
        pieces.push(rest.slice(0, cut))
        rest = rest.slice(cut).replace(/^\s+/, '')
      }
      if (rest.length > 0) pieces.push(rest)
      return pieces
    }

    function delay(ms) {
      return new Promise((resolve) => { setTimeout(resolve, ms) })
    }

    /**
     * Translate one request-sized piece. The endpoint takes a JSON array of strings
     * and answers with one object per input.
     * @param source - text to translate, at most {@link MAX_REQUEST_CHARS}.
     * @param signal - cancellation of the request.
     * @returns the translated text.
     */
    async function requestPiece(source, signal) {
      if (typeof fetch !== 'function') throw new Error('fetch is unavailable')
      const url = `${ENDPOINT}?to=${encodeURIComponent(TARGET)}&isEnterpriseClient=false`
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify([source]),
        signal,
        mode: 'cors',
        credentials: 'omit',
        redirect: 'error',
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      const entry = Array.isArray(payload) ? payload[0] : undefined
      const translated = entry && Array.isArray(entry.translations) ? entry.translations[0] : undefined
      const text = translated && typeof translated.text === 'string' ? translated.text : ''
      if (text === '') throw new Error('unexpected translation response')
      return text
    }

    /** Translate one paragraph, retrying once before reporting failure. */
    async function requestParagraph(source, signal) {
      const pieces = chop(source)
      let translated = ''
      for (const piece of pieces) {
        translated += await requestPiece(piece, signal)
      }
      return translated
    }

    /**
     * Create the translation driver of one reasoning body.
     * @param publish - receives the current display text and its translation status.
     * @returns the update/retry/dispose face.
     */
    function createEngine(publish) {
      let disposed = false
      let text = ''
      let running = false
      let queue = []
      let active = 0
      const pending = new Set()
      const failed = new Set()
      const abort = new AbortController()

      function wanted() {
        const sources = []
        for (const unit of chunks(text, running)) {
          if (!unit.closed) continue
          const source = unit.body.trim()
          if (source === '' || source.length < 2) continue
          if (!/[A-Za-z]{2}/u.test(source)) continue
          sources.push(source)
        }
        return sources
      }

      function emit() {
        if (disposed) return
        let output = ''
        for (const unit of chunks(text, running)) {
          const source = unit.body.trim()
          const translated = source === '' ? undefined : recall(source)
          if (translated === undefined) {
            output += unit.body + unit.gap
            continue
          }
          const indent = unit.body.slice(0, unit.body.length - unit.body.trimStart().length)
          output += indent + translated + unit.gap
        }
        publish({ text: output, pending: queue.length > 0 || active > 0, failed: failed.size > 0 })
      }

      function pump() {
        while (!disposed && active < CONCURRENCY && queue.length > 0) {
          const source = queue.shift()
          active += 1
          requestParagraph(source, abort.signal).then(
            (translated) => {
              if (disposed) return
              remember(source, translated)
              failed.delete(source)
            },
            () => {
              if (disposed || abort.signal.aborted) return
              failed.add(source)
            },
          ).then(() => {
            active -= 1
            pending.delete(source)
            if (disposed) return
            emit()
            pump()
          })
        }
      }

      function schedule() {
        for (const source of wanted()) {
          if (pending.has(source) || failed.has(source)) continue
          if (recall(source) !== undefined) continue
          pending.add(source)
          queue.push(source)
        }
        pump()
        emit()
      }

      return {
        update(nextText, nextRunning) {
          if (disposed) return
          if (nextText === text && nextRunning === running) return
          if (nextText !== text) failed.clear()
          text = nextText
          running = nextRunning === true
          schedule()
        },
        retry() {
          if (disposed) return
          failed.clear()
          schedule()
        },
        dispose() {
          disposed = true
          abort.abort()
          queue = []
          pending.clear()
          failed.clear()
        },
      }
    }

    /** Replacement of the expanded reasoning body with a machine-translated view. */
    function ReasoningBodyZh(props) {
      const rawText = typeof props.rawText === 'string' ? props.rawText : ''
      const displayText = typeof props.text === 'string' ? props.text : rawText
      const running = props.running === true
      const renderFactorySlot = typeof props.renderFactorySlot === 'function' ? props.renderFactorySlot : null

      const [view, setView] = useState('translated')
      const [state, setState] = useState(() => ({ text: displayText, pending: false, failed: false }))
      const engineRef = useRef(null)

      useEffect(() => {
        const engine = createEngine(setState)
        engineRef.current = engine
        return () => {
          engine.dispose()
          engineRef.current = null
        }
      }, [])

      useEffect(() => {
        const engine = engineRef.current
        if (engine !== null) engine.update(displayText, running)
      }, [displayText, running])

      const showOriginal = view === 'original' || state.failed
      const body = showOriginal ? displayText : state.text
      const translatedBody = renderFactorySlot !== null
        ? renderFactorySlot('conversation.chat.reasoning.content', { text: body, running, labels: LABELS })
        : h('pre', { style: { margin: 0, font: 'inherit', whiteSpace: 'pre-wrap' } }, body)

      return h(
        'div',
        {
          'data-cot-zh': 'on',
          'data-cot-zh-state': state.failed ? 'failed' : state.pending ? 'pending' : 'ready',
        },
        h(
          'div',
          { style: TOOLBAR_STYLE },
          h(
            'button',
            {
              type: 'button',
              style: BUTTON_STYLE,
              title: TEXT.toggleTitle,
              disabled: state.failed,
              onClick: () => { setView(showOriginal ? 'translated' : 'original') },
            },
            showOriginal ? TEXT.showTranslation : TEXT.showOriginal,
          ),
          state.pending ? h('span', { style: HINT_STYLE }, TEXT.pending) : null,
          state.failed ? h('span', { style: ERROR_STYLE }, TEXT.failed) : null,
          state.failed
            ? h(
              'button',
              {
                type: 'button',
                style: BUTTON_STYLE,
                onClick: () => {
                  const engine = engineRef.current
                  if (engine !== null) engine.retry()
                },
              },
              TEXT.retry,
            )
            : null,
        ),
        translatedBody,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.chat.reasoning.body', () => ctx.slots.register({
          name: 'conversation.chat.reasoning.body',
          id: 'cot-zh',
          order: 10,
          priority: 90,
        }, ReasoningBodyZh))
      },
      /** Test seam: the pure helpers, unused by the running application. */
      __internals: { splitSegments, chunks, chop, recall, remember, requestParagraph, createEngine },
    }
  },
})
