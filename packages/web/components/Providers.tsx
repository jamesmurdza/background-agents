"use client"

import { SessionProvider } from "next-auth/react"
import { ThemeProvider } from "next-themes"
import { QueryProvider } from "@/components/providers/QueryProvider"
import { Toaster } from "@/components/Toaster"
import { Favicon } from "@/components/Favicon"
import { PushMessageBridge } from "@/components/PushMessageBridge"

interface ProvidersProps {
  children: React.ReactNode
}

export function Providers({ children }: ProvidersProps) {
  return (
    <SessionProvider>
      <QueryProvider>
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          {children}
          <Favicon />
          <Toaster />
          <PushMessageBridge />
        </ThemeProvider>
      </QueryProvider>
    </SessionProvider>
  )
}
