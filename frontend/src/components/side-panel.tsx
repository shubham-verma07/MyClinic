import { useRef, type ReactNode } from 'react'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { cn } from '@/lib/utils'

/** Slide-over detail drawer that preserves keyboard focus return on close. */
export function SidePanel({ open, onClose, title, description, footer, wide, children }: {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  footer?: ReactNode
  wide?: boolean
  children: ReactNode
}) {
  const opener = useRef<HTMLElement | null>(null)
  return (
    <Sheet open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose() }}>
      <SheetContent
        onOpenAutoFocus={() => { opener.current = document.activeElement as HTMLElement | null }}
        onCloseAutoFocus={() => opener.current?.focus()}
        className={cn(
          'gap-0 border-l border-border bg-card text-sm shadow-[var(--shadow-float)]',
          wide
            ? 'data-[side=right]:w-full data-[side=right]:sm:max-w-xl'
            : 'data-[side=right]:w-full data-[side=right]:sm:max-w-md',
        )}
      >
        <SheetHeader className="border-b border-border px-6 py-4.5 pr-14">
          <SheetTitle className="font-heading text-lg font-bold tracking-tight">{title}</SheetTitle>
          <SheetDescription className={description ? 'text-xs text-muted-foreground' : 'sr-only'}>
            {description ?? `Details of ${title}`}
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && (
          <SheetFooter className="flex-row flex-wrap items-center justify-end gap-2 border-t border-border bg-muted/30 px-6 py-4">
            {footer}
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  )
}
