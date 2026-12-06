import { useEffect, useRef } from "react"
import { KeyboardSensor, useDndMonitor, type DndContextProps, type KeyboardSensorProps } from "@dnd-kit/core"
import { horizontalListSortingStrategy, type SortingStrategy } from "@dnd-kit/sortable"
import { useI18nStore, useTr } from "@/i18n"

// dnd-kit's KeyboardSensor scrolls instead of moving when the target sits
// past the middle of a scroller, and assumes scrollLeft runs 0 to max. RTL
// runs -max to 0, so from the start edge ArrowRight became a scrollTo that
// clamps to 0 and swallowed the keypress. The sensor gets an LTR-shaped view
// of RTL scrollers, scrolled instantly: a smooth scroll drops a key pressed
// before it settles. The document scroller and the coordinate getter's copy
// stay real elements: both are matched by identity inside dnd-kit.
function toLtrScrollView(element: Element): Element {
  if (
    element === element.ownerDocument.scrollingElement ||
    getComputedStyle(element).direction !== "rtl"
  ) {
    return element
  }
  const offset = () => element.scrollWidth - element.clientWidth
  return new Proxy(element, {
    get(target, key) {
      if (key === "scrollLeft") return target.scrollLeft + offset()
      if (key === "scrollTo") {
        return (options: ScrollToOptions) =>
          target.scrollTo(
            options.left === undefined
              ? options
              : {
                  ...options,
                  left: options.left - offset(),
                  behavior: "instant",
                }
          )
      }
      const value = Reflect.get(target, key)
      return typeof value === "function" ? value.bind(target) : value
    },
  })
}

export class HyperKeyboardDragSensor extends KeyboardSensor {
  constructor(props: KeyboardSensorProps) {
    const { context, options } = props
    const getCoordinates = options.coordinateGetter
    super({
      ...props,
      context: {
        get current() {
          const current = context.current
          return {
            ...current,
            scrollableAncestors:
              current.scrollableAncestors.map(toLtrScrollView),
          }
        },
      },
      options: getCoordinates
        ? {
            ...options,
            coordinateGetter: (event, args) =>
              getCoordinates(event, { ...args, context: context.current }),
          }
        : options,
    })
  }
}

// dnd-kit's horizontal strategy reads rect edges in LTR order. Reflect the
// input rectangles, then reflect the returned physical transform.
export const hyperRtlHorizontalSortingStrategy: SortingStrategy = (args) => {
  const mirror = <T extends { left: number; right: number }>(rect: T): T =>
    ({ ...rect, left: -rect.right, right: -rect.left })
  const result = horizontalListSortingStrategy({
    ...args,
    rects: args.rects.map(mirror),
    activeNodeRect: args.activeNodeRect ? mirror(args.activeNodeRect) : null,
  })
  return result && { ...result, x: -result.x }
}

export function useHyperDragAccessibility(overrides?: DndContextProps["accessibility"]): DndContextProps["accessibility"] {
  const { tr } = useTr()
  const locale = useI18nStore((state) => state.locale)
  if (locale !== "he") return overrides
  return {
    ...overrides,
    screenReaderInstructions: {
      draggable: tr("hyperReui.drag.instructions"),
      ...overrides?.screenReaderInstructions,
    },
    announcements: {
      onDragStart: () => tr("hyperReui.drag.start"),
      onDragOver: ({ over }) => tr(over ? "hyperReui.drag.over" : "hyperReui.drag.outside"),
      onDragEnd: ({ over }) => tr(over ? "hyperReui.drag.end" : "hyperReui.drag.outside"),
      onDragCancel: () => tr("hyperReui.drag.cancel"),
      ...overrides?.announcements,
    },
  }
}

/** dnd-kit's pointer autoscroller treats zero as the leftmost offset.
 * Chromium uses zero as the rightmost offset in RTL and negative offsets to
 * its left. Supply that missing direction while dnd-kit handles vertical and
 * rightward scrolling.
 */
export function HyperRtlDragScroll() {
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])

  useDndMonitor({
    onDragStart({ activatorEvent }) {
      stop.current?.()
      if (!(activatorEvent instanceof MouseEvent || activatorEvent instanceof TouchEvent)) return
      // A drag can start inside a vertically scrolling column. Find its
      // horizontal ancestor without interfering with that nested scroll.
      let viewport = activatorEvent.target instanceof Element
        ? activatorEvent.target.parentElement : null
      while (viewport && !(viewport.scrollWidth > viewport.clientWidth &&
        /auto|scroll/.test(getComputedStyle(viewport).overflowX))) {
        viewport = viewport.parentElement
      }
      if (!viewport || getComputedStyle(viewport).direction !== "rtl") return

      const scroller = viewport
      const doc = scroller.ownerDocument
      let point: { x: number; y: number } | null = null
      let frame = 0
      const tick = () => {
        frame = 0
        if (!point || scroller.scrollLeft <= scroller.clientWidth - scroller.scrollWidth) return
        const bounds = scroller.getBoundingClientRect()
        const edge = Math.min(64, bounds.width / 5)
        const distance = point.x - bounds.left
        if (point.y >= bounds.top && point.y <= bounds.bottom && distance >= 0 && distance < edge) {
          scroller.scrollLeft -= Math.ceil(14 * (edge - distance) / edge)
          frame = requestAnimationFrame(tick)
        }
      }
      const track = (event: MouseEvent | TouchEvent) => {
        const pointer = "touches" in event ? event.touches[0] : event
        if (!pointer) return
        point = { x: pointer.clientX, y: pointer.clientY }
        if (!frame) frame = requestAnimationFrame(tick)
      }

      doc.addEventListener("mousemove", track)
      doc.addEventListener("touchmove", track, { passive: true })
      stop.current = () => {
        cancelAnimationFrame(frame)
        doc.removeEventListener("mousemove", track)
        doc.removeEventListener("touchmove", track)
        stop.current = null
      }
      track(activatorEvent)
    },
    onDragEnd: () => stop.current?.(),
    onDragCancel: () => stop.current?.(),
  })

  return null
}
