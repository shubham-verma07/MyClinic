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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { currentUser } from '@/lib/mock-data';
import { storage } from '@/lib/storage';
import { useToast } from '@/hooks/use-toast';
import { User, Mail, Phone, MapPin } from 'lucide-react';

interface ProfileModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const defaultProfile = {
  name: currentUser.name,
  email: currentUser.email,
  phone: '(555) 987-6543',
  address: '789 Medical Center Dr, Boston, MA 02115',
  specialty: 'Internal Medicine',
  license: 'MD-123456',
};

export function ProfileModal({ open, onOpenChange }: ProfileModalProps) {
  const [formData, setFormData] = useState(defaultProfile);
  const [isEditing, setIsEditing] = useState(false);
  const { toast } = useToast();

  useEffect(() => {
    const savedProfile = storage.getProfile();
    if (savedProfile) {
      setFormData(savedProfile);
    }
  }, []);

  const handleSave = () => {
    storage.setProfile(formData);
    console.log('Saving profile data:', formData);
    setIsEditing(false);
    toast({
      title: 'Profile Updated',
      description: 'Your profile information has been saved successfully.',
    });
  };

  const handleCancel = () => {
    const savedProfile = storage.getProfile();
    setFormData(savedProfile || defaultProfile);
    setIsEditing(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="text-2xl text-[#2C2C2C]">Profile Information</DialogTitle>
          <DialogDescription className="text-[#6B6B6B]">
            View and edit your profile details
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-4 px-2 max-h-[60vh] overflow-y-auto">
          {/* Avatar Section */}
          <div className="flex items-center gap-4">
            <Avatar className="h-20 w-20">
              <AvatarImage src={currentUser.avatar} />
              <AvatarFallback className="bg-[#7BA68C] text-white text-2xl">
                {(() => {
                  const nameParts = currentUser.name.split(' ').filter(part => !part.endsWith('.'));
                  return nameParts.length >= 2 
                    ? `${nameParts[0][0]}${nameParts[nameParts.length - 1][0]}`
                    : nameParts[0]?.[0] || 'U';
                })()}
              </AvatarFallback>
            </Avatar>
            <div>
              <h3 className="font-semibold text-[#2C2C2C]">{formData.name}</h3>
              <p className="text-sm text-[#6B6B6B] capitalize">{currentUser.role}</p>
            </div>
          </div>

          {/* Form Fields */}
          <div className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="name" className="flex items-center gap-2 text-[#2C2C2C]">
                <User className="h-4 w-4" />
                Full Name
              </Label>
              <Input
                id="name"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                disabled={!isEditing}
                className={!isEditing ? 'bg-[#F2F2F2]' : ''}
              />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="email" className="flex items-center gap-2 text-[#2C2C2C]">
                <Mail className="h-4 w-4" />
                Email
              </Label>
              <Input
                id="email"
                type="email"
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                disabled={!isEditing}
                className={!isEditing ? 'bg-[#F2F2F2]' : ''}
              />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="phone" className="flex items-center gap-2 text-[#2C2C2C]">
                <Phone className="h-4 w-4" />
                Phone
              </Label>
              <Input
                id="phone"
                type="tel"
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                disabled={!isEditing}
                className={!isEditing ? 'bg-[#F2F2F2]' : ''}
              />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="address" className="flex items-center gap-2 text-[#2C2C2C]">
                <MapPin className="h-4 w-4" />
                Address
              </Label>
              <Input
                id="address"
                value={formData.address}
                onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                disabled={!isEditing}
                className={!isEditing ? 'bg-[#F2F2F2]' : ''}
              />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="specialty" className="text-[#2C2C2C]">
                Specialty
              </Label>
              <Input
                id="specialty"
                value={formData.specialty}
                onChange={(e) => setFormData({ ...formData, specialty: e.target.value })}
                disabled={!isEditing}
                className={!isEditing ? 'bg-[#F2F2F2]' : ''}
              />
            </div>

            <div className="grid gap-2">
              <Label htmlFor="license" className="text-[#2C2C2C]">
                License Number
              </Label>
              <Input
                id="license"
                value={formData.license}
                onChange={(e) => setFormData({ ...formData, license: e.target.value })}
                disabled={!isEditing}
                className={!isEditing ? 'bg-[#F2F2F2]' : ''}
              />
            </div>
          </div>
        </div>

        <DialogFooter>
          {!isEditing ? (
            <Button
              type="button"
              onClick={() => setIsEditing(true)}
              className="bg-[#7BA68C] hover:bg-[#61846F]"
            >
              Edit Profile
            </Button>
          ) : (
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={handleCancel}>
                Cancel
              </Button>
              <Button
                type="button"
                onClick={handleSave}
                className="bg-[#7BA68C] hover:bg-[#61846F]"
              >
                Save Changes
              </Button>
            </div>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
