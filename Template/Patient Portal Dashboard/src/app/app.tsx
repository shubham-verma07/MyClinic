import { useState, useEffect } from 'react';
import { Sidebar } from '@/components/navigation/sidebar';
import { Header } from '@/components/navigation/header';
import { DashboardView } from '@/components/dashboard/dashboard-view';
import { PatientsView } from '@/components/patients/patients-view';
import { AppointmentsView } from '@/components/appointments/appointments-view';
import { HealthTrackerView } from '@/components/health-tracker/health-tracker-view';
import { MessagesView } from '@/components/messages/messages-view';
import { Skeleton } from '@/components/ui/skeleton';
import { Toaster } from '@/components/ui/toaster';
import { Sheet, SheetContent } from '@/components/ui/sheet';
import { storage } from '@/lib/storage';
import { cn } from '@/lib/utils';
import type { ViewMode, NavigationContext } from '@/types';

function App() {
  const [currentView, setCurrentView] = useState<ViewMode>(() => {
    const savedSettings = storage.getSettings();
    return (savedSettings?.defaultView as ViewMode) || 'dashboard';
  });
  const [isLoading, setIsLoading] = useState(true);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [navigationContext, setNavigationContext] = useState<NavigationContext>({});
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setIsLoading(false), 800);
    return () => clearTimeout(timer);
  }, []);

  const handleDefaultViewChange = (view: string) => {
    setCurrentView(view as ViewMode);
  };

  const handleViewChange = (view: ViewMode, context?: NavigationContext) => {
    setIsTransitioning(true);
    if (context) {
      setNavigationContext(context);
    }
    setTimeout(() => {
      setCurrentView(view);
      setIsTransitioning(false);
    }, 150);
  };

  const clearNavigationContext = () => {
    setNavigationContext({});
  };

  const handleMobileMenuToggle = () => {
    setMobileMenuOpen(!mobileMenuOpen);
  };

  const handleMobileNavigation = () => {
    setMobileMenuOpen(false);
  };

  if (isLoading) {
    return (
      <div className="flex h-screen bg-[#F7F7F7]">
        <div className="hidden md:block w-64 border-r border-[#E0E0E0] bg-white p-6">
          <Skeleton className="h-8 w-32 mb-8" />
          <div className="space-y-4">
            {[1, 2, 3, 4, 5].map((i) => (
              <Skeleton key={i} className="h-10 w-full" />
            ))}
          </div>
        </div>
        <div className="flex-1 flex flex-col">
          <div className="h-14 md:h-16 border-b border-[#E0E0E0] bg-white px-4 md:px-8 flex items-center justify-between">
            <Skeleton className="h-8 w-32 md:w-48" />
            <Skeleton className="h-9 w-9 md:h-10 md:w-10 rounded-full" />
          </div>
          <div className="flex-1 p-4 md:p-8">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 md:gap-6 mb-4 md:mb-6">
              {[1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className="h-32" />
              ))}
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 md:gap-6">
              <Skeleton className="h-96 lg:col-span-2" />
              <Skeleton className="h-96" />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-screen bg-[#F7F7F7]">
      {/* Desktop Sidebar */}
      <div className="hidden md:block">
        <Sidebar currentView={currentView} onViewChange={handleViewChange} />
      </div>

      {/* Mobile Sheet Menu */}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
        <SheetContent side="left" className="p-0 w-64">
          <Sidebar 
            currentView={currentView} 
            onViewChange={handleViewChange}
            onNavigate={handleMobileNavigation}
          />
        </SheetContent>
      </Sheet>
      
      <div className="flex-1 flex flex-col overflow-hidden">
        <Header 
          onDefaultViewChange={handleDefaultViewChange}
          onMenuClick={handleMobileMenuToggle}
        />
        
        <main className="flex-1 overflow-auto">
          <div className={cn(
            "p-4 md:p-6 lg:p-8 transition-all duration-300",
            isTransitioning ? "opacity-0 translate-y-4" : "opacity-100 translate-y-0"
          )}>
            {currentView === 'dashboard' && <DashboardView onNavigate={handleViewChange} />}
            {currentView === 'patients' && <PatientsView navigationContext={navigationContext} onContextClear={clearNavigationContext} />}
            {currentView === 'appointments' && <AppointmentsView navigationContext={navigationContext} onContextClear={clearNavigationContext} />}
            {currentView === 'health-tracker' && <HealthTrackerView />}
            {currentView === 'messages' && <MessagesView />}
          </div>
        </main>
      </div>
      <Toaster />
    </div>
  );
}

export default App;
