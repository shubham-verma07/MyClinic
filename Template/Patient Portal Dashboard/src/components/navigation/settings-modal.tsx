import { useState, useEffect } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Bell, Eye } from 'lucide-react';
import { storage } from '@/lib/storage';
import { useToast } from '@/hooks/use-toast';

interface SettingsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDefaultViewChange?: (view: string) => void;
}

const defaultSettings = {
  emailNotifications: true,
  smsNotifications: false,
  defaultView: 'dashboard',
};

export function SettingsModal({ open, onOpenChange, onDefaultViewChange }: SettingsModalProps) {
  const [settings, setSettings] = useState(defaultSettings);
  const [hasChanges, setHasChanges] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    const savedSettings = storage.getSettings();
    if (savedSettings) {
      setSettings(savedSettings);
    }
  }, []);

  const handleChange = (key: string, value: string | boolean) => {
    const newSettings = { ...settings, [key]: value };
    setSettings(newSettings);
    setHasChanges(true);
  };

  const handleSave = () => {
    storage.setSettings(settings);
    console.log('Saving settings:', settings);
    setHasChanges(false);
    if (onDefaultViewChange) {
      onDefaultViewChange(settings.defaultView);
    }
    toast({
      title: 'Settings Saved',
      description: 'Your preferences have been updated successfully.',
    });
  };

  const handleReset = () => {
    setSettings(defaultSettings);
    setHasChanges(true);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="text-2xl text-[#2C2C2C]">Application Settings</DialogTitle>
          <DialogDescription className="text-[#6B6B6B]">
            Customize your application preferences
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-4 px-2 max-h-[60vh] overflow-y-auto">
          {/* Notifications */}
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <Bell className="h-5 w-5 text-[#7BA68C]" />
              <h3 className="font-semibold text-[#2C2C2C]">Notifications</h3>
            </div>
            <div className="grid gap-4 pl-7">
              <div className="flex items-center justify-between">
                <Label htmlFor="emailNotifications" className="text-[#2C2C2C]">
                  Email Notifications
                </Label>
                <Button
                  type="button"
                  variant={settings.emailNotifications ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => handleChange('emailNotifications', !settings.emailNotifications)}
                  className={settings.emailNotifications ? 'bg-[#7BA68C] hover:bg-[#61846F]' : ''}
                >
                  {settings.emailNotifications ? 'Enabled' : 'Disabled'}
                </Button>
              </div>

              <div className="flex items-center justify-between">
                <Label htmlFor="smsNotifications" className="text-[#2C2C2C]">
                  SMS Notifications
                </Label>
                <Button
                  type="button"
                  variant={settings.smsNotifications ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => handleChange('smsNotifications', !settings.smsNotifications)}
                  className={settings.smsNotifications ? 'bg-[#7BA68C] hover:bg-[#61846F]' : ''}
                >
                  {settings.smsNotifications ? 'Enabled' : 'Disabled'}
                </Button>
              </div>
            </div>
          </div>

          <Separator />

          {/* Preferences */}
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <Eye className="h-5 w-5 text-[#7BA68C]" />
              <h3 className="font-semibold text-[#2C2C2C]">Preferences</h3>
            </div>
            <div className="grid gap-4 pl-7">
              <div className="grid gap-2">
                <Label htmlFor="defaultView" className="text-[#2C2C2C]">
                  Default View on Login
                </Label>
                <Select value={settings.defaultView} onValueChange={(value) => handleChange('defaultView', value)}>
                  <SelectTrigger id="defaultView">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="dashboard">Dashboard</SelectItem>
                    <SelectItem value="patients">Patients</SelectItem>
                    <SelectItem value="appointments">Appointments</SelectItem>
                    <SelectItem value="messages">Messages</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        </div>

        <DialogFooter>
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={handleReset}>
              Reset to Default
            </Button>
            <Button
              type="button"
              onClick={handleSave}
              disabled={!hasChanges}
              className="bg-[#7BA68C] hover:bg-[#61846F]"
            >
              Save Settings
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
