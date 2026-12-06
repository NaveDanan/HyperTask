import { useHyperDirection, useTr } from "@/i18n"
import { useBrightness } from "@/theme/appearance-store"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from "lucide-react"

const rtlPositions = {
  "top-left": "top-right",
  "top-right": "top-left",
  "bottom-left": "bottom-right",
  "bottom-right": "bottom-left",
  "top-center": "top-center",
  "bottom-center": "bottom-center",
} as const

const Toaster = ({ dir, position = "bottom-right", toastOptions, ...props }: ToasterProps) => {
  const theme = useBrightness()
  const appDirection = useHyperDirection()
  const { tr } = useTr()
  const direction = dir ?? appDirection
  const anchor = direction === "rtl" ? rtlPositions[position] : position

  return (
    <Sonner
      dir={direction}
      position={anchor}
      containerAriaLabel={tr('hyperWorkspace.common.notifications')}
      theme={theme}
      className="toaster group"
      icons={{
        success: (
          <CircleCheckIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4" />
        ),
        error: (
          <OctagonXIcon className="size-4" />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      toastOptions={{
        closeButtonAriaLabel: tr('hyperWorkspace.common.closeToast'),
        ...toastOptions,
        classNames: { toast: "cn-toast", ...toastOptions?.classNames },
      }}
      {...props}
    />
  )
}

export { Toaster }
