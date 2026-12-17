import { getSession } from '@/lib/auth'
import { ApicHostReadError, getApicHosts } from '@/lib/apic-hosts/query'
import { SidebarProvider } from '@/components/ui/sidebar'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AppSidebar } from '@/components/AppSidebar'
import { GlobalSearchProvider } from '@/components/global-search/search-provider'
import { MobileTopBar } from '@/components/MobileTopBar'
import { ApicHostsProvider } from '@/components/ApicHostsProvider'
import { ApicSelectionProvider } from '@/components/ApicSelectionProvider'
import { NavigationScopeProvider } from '@/components/NavigationScopeProvider'
import { cookies } from 'next/headers'
import { APP_MAIN_CLS } from '@/lib/ui-classes'
import { resolveNavigationScope } from '@/lib/navigation-scope'

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession()
  const role = session?.user.role === 'admin' ? 'admin' : 'member'
  // The proxy middleware already guarantees a session on every reachable
  // (app) route; this fallback only protects the shell if that ever changes.
  let apicHosts: Awaited<ReturnType<typeof getApicHosts>> = []
  try {
    apicHosts = await getApicHosts()
  } catch (error) {
    if (!(error instanceof ApicHostReadError)) throw error
    console.error('[apic-hosts] failed to load hosts for the app shell', error)
  }
  const cookieStore = await cookies()
  const remembered = resolveNavigationScope('/', cookieStore.get('netroku_scope')?.value)
  const initialScope = remembered === 'automation' && role !== 'admin' ? 'aci' : remembered

  return (
    <TooltipProvider>
      <SidebarProvider>
        <ApicHostsProvider hosts={apicHosts}>
          <ApicSelectionProvider key={session?.user.id} userId={session?.user.id ?? ''}>
            <NavigationScopeProvider initialScope={initialScope}>
              <GlobalSearchProvider role={role}>
                <AppSidebar role={role} />
                <main className={APP_MAIN_CLS}>
                  <MobileTopBar />
                  {children}
                </main>
              </GlobalSearchProvider>
            </NavigationScopeProvider>
          </ApicSelectionProvider>
        </ApicHostsProvider>
      </SidebarProvider>
    </TooltipProvider>
  )
}
