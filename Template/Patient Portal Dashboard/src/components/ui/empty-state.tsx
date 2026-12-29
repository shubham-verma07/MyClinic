import { LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}

export function EmptyState({ icon: Icon, title, description, actionLabel, onAction }: EmptyStateProps) {
  return (
    <Card className="border-dashed">
      <CardContent className="p-12">
        <div className="flex flex-col items-center text-center space-y-4">
          <div className="p-4 bg-[#7BA68C]/10 rounded-full">
            <Icon className="h-12 w-12 text-[#7BA68C]" />
          </div>
          <div className="space-y-2">
            <h3 className="text-xl font-semibold text-[#2C2C2C]">{title}</h3>
            <p className="text-[#6B6B6B] max-w-sm">{description}</p>
          </div>
          {actionLabel && onAction && (
            <Button
              type="button"
              onClick={onAction}
              className="bg-[#7BA68C] hover:bg-[#61846F]"
            >
              {actionLabel}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
