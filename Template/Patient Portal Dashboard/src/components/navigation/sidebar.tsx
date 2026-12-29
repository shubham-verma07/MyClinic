import { Home, Users, Calendar, Activity, MessageSquare, HeartPulse } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { getUnreadMessagesCount } from '@/lib/storage';
import type { ViewMode } from '@/types';
import { useState, useEffect } from 'react';

interface SidebarProps {
  currentView: ViewMode;
  onViewChange: (view: ViewMode) => void;
  onNavigate?: () => void;
}

export function Sidebar({ currentView, onViewChange, onNavigate }: SidebarProps) {
  const [unreadMessages, setUnreadMessages] = useState(0);

  useEffect(() => {
    const updateCount = () => {
      setUnreadMessages(getUnreadMessagesCount());
    };

    updateCount();

    window.addEventListener('storage', updateCount);
    return () => window.removeEventListener('storage', updateCount);
  }, []);

  const menuItems = [
    { icon: Home, label: 'Dashboard', view: 'dashboard' as ViewMode, badge: null },
    { icon: Users, label: 'Patients', view: 'patients' as ViewMode, badge: null },
    { icon: Calendar, label: 'Appointments', view: 'appointments' as ViewMode, badge: null },
    { icon: Activity, label: 'Health Tracker', view: 'health-tracker' as ViewMode, badge: null },
    { icon: MessageSquare, label: 'Messages', view: 'messages' as ViewMode, badge: unreadMessages > 0 ? unreadMessages : null },
  ];

  const handleViewChange = (view: ViewMode) => {
    onViewChange(view);
    onNavigate?.();
  };

  return (
    <div className="w-full md:w-64 h-full bg-[#2C2C2C] text-white flex flex-col border-r-0">
      {/* Logo / Header */}
      <div className="p-4 md:p-6 flex items-center gap-3">
        <div className="bg-[#7BA68C] p-2 rounded-lg">
          <HeartPulse className="h-5 w-5 md:h-6 md:w-6 text-white" />
        </div>
        <h1 className="text-lg md:text-xl font-bold">Patient Portal</h1>
      </div>

      {/* Navigation Menu */}
      <nav className="flex-1 p-3 md:p-4 space-y-1 md:space-y-2">
        {menuItems.map((item) => {
          const Icon = item.icon;
          const isActive = currentView === item.view;
          return (
            <Button
              key={item.view}
              type="button"
              variant={isActive ? 'secondary' : 'ghost'}
              className={`w-full justify-start text-left h-11 md:h-10 text-sm md:text-base ${
                isActive ? 'bg-[#7BA68C] text-white hover:bg-[#61846F]' : 'text-gray-200 hover:bg-[#7BA68C]/20'
              }`}
              onClick={() => handleViewChange(item.view)}
            >
              <Icon className="mr-3 h-4 w-4 flex-shrink-0" />
              <span className="flex-1">{item.label}</span>
              {item.badge && (
                <Badge className="bg-[#E67E7E] text-white ml-2">{item.badge}</Badge>
              )}
            </Button>
          );
        })}
      </nav>
    </div>
  );
}
