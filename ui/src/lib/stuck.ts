import { useEffect, useState } from 'react'

/** True once the element (a page's big price) has scrolled up under the top bar: a compact copy can show. */
export function useScrolledPast() {
  const [el, setEl] = useState<HTMLElement | null>(null)
  const [stuck, setStuck] = useState(false)
  useEffect(() => {
    if (!el) return setStuck(false)
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting && e.boundingClientRect.top < 80), { rootMargin: '-56px 0px 0px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [el])
  return { ref: setEl, stuck }
}
