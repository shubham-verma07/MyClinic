import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { CalendarPlus, FileText, Pill, Upload } from 'lucide-react';

interface QuickActionsProps {
  onAction?: (action: string) => void;
}

export function QuickActions({ onAction }: QuickActionsProps) {
  const actions = [
    { icon: CalendarPlus, label: 'Create Appointment', action: 'create-appointment', color: 'bg-[#7BA68C]' },
    { icon: FileText, label: 'Add Note', action: 'add-note', color: 'bg-[#E0A25B]' },
    { icon: Pill, label: 'Update Medication', action: 'update-medication', color: 'bg-[#E67E7E]' },
    { icon: Upload, label: 'Upload Document', action: 'upload-document', color: 'bg-[#5BB46C]' },
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-[#2C2C2C]">Quick Actions</CardTitle>
      </CardHeader>
      <CardContent className="p-6">
        <div className="grid grid-cols-2 gap-4">
          {actions.map((item) => {
            const Icon = item.icon;
            return (
              <Button
                key={item.action}
                type="button"
                variant="outline"
                className="h-24 flex-col gap-2 hover:shadow-md transition-shadow"
                onClick={() => onAction?.(item.action)}
              >
                <div className={`${item.color} p-3 rounded-lg`}>
                  <Icon className="h-6 w-6 text-white" />
                </div>
                <span className="text-sm font-medium text-[#2C2C2C]">{item.label}</span>
              </Button>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
