import { Search } from 'lucide-react'
import { lazy, Suspense, useEffect, useState } from 'react'
import type { IconType } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'

const CommandResults = lazy(() => import('./command-results'))

/** Ctrl+K or Cmd+K: jump to a page, a doctor or a clinic. Shows only what the person may open. */
export function CommandMenu({ pages }: { pages: { to: string; label: string; icon: IconType }[] }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || !(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      setOpen((o) => !o)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  return (
    <>
      <Button variant="outline" aria-keyshortcuts="Control+K Meta+K" className="max-md:size-11 max-md:border-transparent max-md:px-0 md:w-56 md:justify-start md:font-normal md:text-muted-foreground" onClick={() => setOpen(true)}>
        <Search className="size-4 max-md:size-5" /><span className="max-md:sr-only">Search</span><kbd aria-hidden className="ml-auto rounded border px-1.5 font-sans text-xs max-md:hidden">Ctrl K</kbd>
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent showCloseButton={false} className="top-[15%] translate-y-0 gap-0 overflow-hidden p-0">
          <DialogTitle className="sr-only">Search</DialogTitle>
          <DialogDescription className="sr-only">Type a page or a name, then press Enter.</DialogDescription>
          <Suspense fallback={<div className="p-2"><Skeleton className="h-9" /></div>}><CommandResults pages={pages} onDone={() => setOpen(false)} /></Suspense>
        </DialogContent>
      </Dialog>
    </>
  )
}
