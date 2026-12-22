import { useCallback, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react'

export type FloatingPosition = { x: number; y: number }

const EDGE = 8
const DRAG_THRESHOLD = 4

function constrain(point: FloatingPosition, element: HTMLElement): FloatingPosition {
  return {
    x: Math.min(Math.max(EDGE, point.x), Math.max(EDGE, window.innerWidth - element.offsetWidth - EDGE)),
    y: Math.min(Math.max(EDGE, point.y), Math.max(EDGE, window.innerHeight - element.offsetHeight - EDGE)),
  }
}

export function useDraggablePosition<T extends HTMLElement>(
  initialPosition: () => FloatingPosition,
  enabled = true,
) {
  const elementRef = useRef<T>(null)
  const [position, setPosition] = useState(initialPosition)
  const latest = useRef(position)
  const frame = useRef<number | null>(null)
  const drag = useRef<{
    pointerId: number
    start: FloatingPosition
    origin: FloatingPosition
    moved: boolean
  } | null>(null)
  const suppressClick = useRef(false)

  const paint = useCallback(() => {
    frame.current = null
    const element = elementRef.current
    if (element) {
      const { x, y } = latest.current
      element.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)'
    }
  }, [])

  const update = useCallback((point: FloatingPosition, immediate = false) => {
    latest.current = elementRef.current ? constrain(point, elementRef.current) : point
    if (immediate) {
      if (frame.current !== null) cancelAnimationFrame(frame.current)
      paint()
      setPosition(previous => previous.x === latest.current.x && previous.y === latest.current.y ? previous : latest.current)
    } else if (frame.current === null) {
      // Move the DOM directly once per frame. Persist React state after the gesture.
      frame.current = requestAnimationFrame(paint)
    }
  }, [paint])

  const setElement = useCallback((element: T | null) => {
    elementRef.current = element
    if (element && enabled) update(latest.current, true)
  }, [enabled, update])

  useLayoutEffect(() => {
    if (!enabled) return
    const fit = () => update(latest.current, true)
    fit()
    window.addEventListener('resize', fit)
    return () => {
      window.removeEventListener('resize', fit)
      if (frame.current !== null) cancelAnimationFrame(frame.current)
      frame.current = null
      drag.current = null
      if (elementRef.current) elementRef.current.style.willChange = ""
    }
  }, [enabled, update])

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    if (!enabled || !event.isPrimary || event.button !== 0) return
    suppressClick.current = false
    drag.current = {
      pointerId: event.pointerId,
      start: { x: event.clientX, y: event.clientY },
      origin: { ...latest.current },
      moved: false,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    const dx = event.clientX - active.start.x
    const dy = event.clientY - active.start.y
    if (!active.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
    if (!active.moved && elementRef.current) elementRef.current.style.willChange = "transform"
    active.moved = true
    event.preventDefault()
    update({ x: active.origin.x + dx, y: active.origin.y + dy })
  }

  function finish(event: PointerEvent<HTMLElement>) {
    const active = drag.current
    if (!active || active.pointerId !== event.pointerId) return
    drag.current = null
    suppressClick.current = active.moved
    if (active.moved) {
      if (event.type === 'pointerup') {
        update({ x: active.origin.x + event.clientX - active.start.x,
                 y: active.origin.y + event.clientY - active.start.y }, true)
      } else {
        update(latest.current, true)
      }
    }
    if (elementRef.current) elementRef.current.style.willChange = ""
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  function onClickCapture(event: MouseEvent<HTMLElement>) {
    // Keyboard activation remains available after a mouse or touch drag.
    if (suppressClick.current && event.detail !== 0) {
      event.preventDefault()
      event.stopPropagation()
    }
    suppressClick.current = false
  }

  return {
    elementRef: setElement,
    position,
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finish,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
      onClickCapture,
    },
  }
}
