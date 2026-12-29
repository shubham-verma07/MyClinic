import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Settings, LogOut, User, Menu } from 'lucide-react';
import { currentUser } from '@/lib/mock-data';
import { ProfileModal } from './profile-modal';
import { SettingsModal } from './settings-modal';

interface HeaderProps {
  onDefaultViewChange?: (view: string) => void;
  onMenuClick?: () => void;
}

export function Header({ onDefaultViewChange, onMenuClick }: HeaderProps) {
  const [profileOpen, setProfileOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const handleProfile = () => {
    setProfileOpen(true);
  };

  const handleSettings = () => {
    setSettingsOpen(true);
  };

  const handleLogout = () => {
    console.log('Logout user');
  };

  const nameParts = currentUser.name.split(' ').filter(part => !part.endsWith('.'));
  const initials = nameParts.length >= 2 
    ? `${nameParts[0][0]}${nameParts[nameParts.length - 1][0]}`
    : nameParts[0]?.[0] || 'U';

  return (
    <>
      <header className="h-14 md:h-16 bg-white border-b border-[#E0E0E0] flex items-center justify-between px-4 md:px-8">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="md:hidden"
          onClick={onMenuClick}
        >
          <Menu className="h-5 w-5" />
        </Button>
        
        <div className="flex-1 md:flex-none" />
        
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              className="rounded-full h-9 w-9 md:h-10 md:w-10 bg-[#7BA68C] hover:bg-[#61846F] text-white font-semibold"
            >
              {initials}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuItem className="cursor-pointer" onClick={handleProfile}>
              <User className="mr-2 h-4 w-4" />
              <span>Profile</span>
            </DropdownMenuItem>
            <DropdownMenuItem className="cursor-pointer" onClick={handleSettings}>
              <Settings className="mr-2 h-4 w-4" />
              <span>Settings</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="cursor-pointer text-[#D75B5B]" onClick={handleLogout}>
              <LogOut className="mr-2 h-4 w-4" />
              <span>Logout</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </header>

      <ProfileModal open={profileOpen} onOpenChange={setProfileOpen} />
      <SettingsModal 
        open={settingsOpen} 
        onOpenChange={setSettingsOpen}
        onDefaultViewChange={onDefaultViewChange}
      />
    </>
  );
}
