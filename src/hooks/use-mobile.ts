import * as React from "react"

const MOBILE_BREAKPOINT = 768

export function useIsMobile() {
  // Client-only app: window is available at first render, so seed the initial
  // state lazily instead of setting it synchronously inside the effect.
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(
    () => window.innerWidth < MOBILE_BREAKPOINT,
  )

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
    const onChange = () => {
      setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    }
    mql.addEventListener("change", onChange)
    return () => mql.removeEventListener("change", onChange)
  }, [])

  return !!isMobile
}
