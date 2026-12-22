import { QueryClientProvider } from '@tanstack/react-query'
import { useEffect } from 'react'
import { createBrowserRouter } from 'react-router'
import { RouterProvider } from 'react-router/dom'
import { createQueryClient } from '@/app/query-client'
import { routes } from '@/app/routes'
import { connectSession } from '@/app/session'
import { watchTheme } from '@/app/theme'
import { Toaster } from '@/components/Toaster'

const queryClient = createQueryClient()
const router = createBrowserRouter(routes)
connectSession(router, queryClient)

export default function App() {
  useEffect(watchTheme, [])
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>
  )
}
