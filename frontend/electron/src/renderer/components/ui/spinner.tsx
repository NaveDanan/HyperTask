import { cn } from "cn"
import { Loader2Icon } from "lucide-react"
import { useTr } from '@/i18n';

function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  const { tr } = useTr();
  return (
    <Loader2Icon data-slot="spinner" role="status" aria-label={tr('hyperWorkspace.common.loading')} className={cn("size-4 animate-spin", className)} {...props} />
  )
}

export { Spinner }
