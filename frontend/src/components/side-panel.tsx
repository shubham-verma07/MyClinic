import { useRef, type ReactNode } from 'react'
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/ui/sheet'

/** Details beside the page, for a look without losing one's place. */
export function SidePanel({ open, onClose, title, description, footer, children }: {
  open: boolean; onClose: () => void; title: string; description?: string; footer?: ReactNode; children: ReactNode
}) {
  // The panel opens from state and not from a trigger, so it has to remember where the keyboard was
  const opener = useRef<HTMLElement | null>(null)
  return (
    <Sheet open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose() }}>
      <SheetContent
        onOpenAutoFocus={() => { opener.current = document.activeElement as HTMLElement | null }} onCloseAutoFocus={() => opener.current?.focus()}
        className="gap-0 text-base data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        <SheetHeader className="border-b p-5 pr-14">
          <SheetTitle className="text-xl font-semibold">{title}</SheetTitle>
          <SheetDescription className={description ? undefined : 'sr-only'}>{description ?? `Details of ${title}`}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
        {footer && <SheetFooter className="flex-row border-t p-5">{footer}</SheetFooter>}
      </SheetContent>
    </Sheet>
  )
}
