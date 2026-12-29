import { Alert as AlertComponent, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { AlertTriangle, Clock, Activity, MessageSquare } from 'lucide-react';
import type { Alert } from '@/lib/mock-data';

interface AlertItemProps {
  alert: Alert;
  onResolve?: () => void;
}

export function AlertItem({ alert, onResolve }: AlertItemProps) {
  const iconMap = {
    overdue: Clock,
    'abnormal-vitals': Activity,
    medication: AlertTriangle,
    'urgent-message': MessageSquare,
  };

  const severityColors = {
    low: 'bg-blue-50 text-blue-800 border-blue-200',
    medium: 'bg-[#E0A25B]/10 text-[#E0A25B] border-[#E0A25B]/30',
    high: 'bg-[#E67E7E]/10 text-[#E67E7E] border-[#E67E7E]/30',
  };

  const Icon = iconMap[alert.type];

  return (
    <AlertComponent className={`${severityColors[alert.severity]} border-l-4`}>
      <div className="flex items-start gap-3">
        <Icon className="h-5 w-5 mt-0.5" />
        <div className="flex-1">
          <div className="flex items-start justify-between mb-1">
            <p className="font-semibold text-sm">{alert.patientName}</p>
            <Badge variant="outline" className="text-xs">
              {alert.severity.toUpperCase()}
            </Badge>
          </div>
          <AlertDescription className="text-sm">{alert.message}</AlertDescription>
          <p className="text-xs mt-2 opacity-70">
            {new Date(alert.timestamp).toLocaleString()}
          </p>
          {onResolve && !alert.resolved && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-3"
              onClick={onResolve}
            >
              Mark as Resolved
            </Button>
          )}
        </div>
      </div>
    </AlertComponent>
  );
}
