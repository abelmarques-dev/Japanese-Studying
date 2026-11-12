import { useLayoutEffect, type RefObject } from 'react'

/** A text box one line tall when empty that grows with what's typed, up to `max` pixels, then scrolls. */
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement | null>, value: string, max = 220) {
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    const border = el.offsetHeight - el.clientHeight
    const wanted = el.scrollHeight + border
    el.style.height = `${Math.min(wanted, max)}px`
    el.style.overflowY = wanted > max ? 'auto' : 'hidden'
  }, [value, max])
}
