import './lib/zod-setup' // first: the forms build their schemas while loading
import { QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { MotionProvider } from '@/components/motion-provider'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { queryClient } from '@/lib/session'
import { App } from './app'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <MotionProvider><TooltipProvider><BrowserRouter><App /></BrowserRouter></TooltipProvider></MotionProvider>
      <Toaster position="top-center" />
    </QueryClientProvider>
  </StrictMode>,
)
