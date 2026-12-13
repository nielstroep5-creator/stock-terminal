import { useEffect, useState } from 'react'

/** True on a phone-width window (< 640px, Tailwind's `sm`), updated when the window changes. */
export function usePhone() {
  const q = '(max-width: 639px)'
  const [m, setM] = useState(() => window.matchMedia(q).matches)
  useEffect(() => {
    const mq = window.matchMedia(q)
    const f = () => setM(mq.matches)
    mq.addEventListener('change', f)
    return () => mq.removeEventListener('change', f)
  }, [])
  return m
}
