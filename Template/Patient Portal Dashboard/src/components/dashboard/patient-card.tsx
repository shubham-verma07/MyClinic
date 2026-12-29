import { useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Calendar, User, Phone, Mail, Activity } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Patient } from '@/lib/mock-data';

interface PatientCardProps {
  patient: Patient;
  onViewDetails?: () => void;
  onQuickAction?: (action: string) => void;
}

export function PatientCard({ patient, onViewDetails, onQuickAction }: PatientCardProps) {
  const [isHovered, setIsHovered] = useState(false);

  const statusColors = {
    Active: 'bg-[#5BB46C] text-white hover:bg-[#4A9559]',
    Inactive: 'bg-[#E0E0E0] text-[#6B6B6B] hover:bg-[#D0D0D0]',
    'High-Risk': 'bg-[#D75B5B] text-white hover:bg-[#C74B4B]',
  };

  const statusLabels = {
    Active: 'Stable condition',
    Inactive: 'No recent activity',
    'High-Risk': 'Requires immediate attention',
  };

  return (
    <Card 
      className={cn(
        "transition-all duration-300",
        "hover:shadow-lg hover:scale-[1.02]",
        isHovered && "border-[#7BA68C]"
      )}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <CardContent className="p-6">
        <div className="flex items-start gap-4">
          <Avatar className="h-16 w-16 ring-2 ring-[#E0E0E0] ring-offset-2 transition-all hover:ring-[#7BA68C]">
            <AvatarImage src={patient.photo} />
            <AvatarFallback className="bg-[#7BA68C] text-white text-lg">
              {patient.name
                .split(' ')
                .map((n) => n[0])
                .join('')}
            </AvatarFallback>
          </Avatar>
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between mb-2">
              <div>
                <h3 className="font-semibold text-[#2C2C2C] text-lg">{patient.name}</h3>
                <p className="text-sm text-[#6B6B6B]">
                  {patient.age} years, {patient.gender} • {patient.bloodType}
                </p>
              </div>
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger>
                    <Badge className={cn("transition-colors", statusColors[patient.status])}>
                      {patient.status}
                    </Badge>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p className="text-xs">{statusLabels[patient.status]}</p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            </div>
            
            <div className="space-y-2 text-sm">
              <div className="flex items-center gap-2 text-[#6B6B6B]">
                <User className="h-4 w-4" />
                <span>{patient.assignedProvider}</span>
              </div>
              <div className="flex items-center gap-2 text-[#6B6B6B]">
                <Calendar className="h-4 w-4" />
                <span>Last visit: {new Date(patient.lastVisit).toLocaleDateString()}</span>
              </div>
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-[#7BA68C]" />
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="text-[#2C2C2C] font-medium truncate">
                        {patient.primaryCondition}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      <div className="space-y-1 max-w-xs">
                        <p className="font-semibold text-xs">All Conditions:</p>
                        {patient.conditions.map((cond, idx) => (
                          <p key={idx} className="text-xs">• {cond}</p>
                        ))}
                      </div>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>
            </div>

            {/* Quick Actions - visible on hover */}
            <div className={cn(
              "flex gap-2 mt-4 transition-all duration-300",
              isHovered ? "opacity-100 translate-y-0" : "opacity-0 translate-y-2"
            )}>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="flex-1 text-xs"
                onClick={() => onQuickAction?.('message')}
              >
                <Mail className="h-3 w-3 mr-1" />
                Message
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="flex-1 text-xs"
                onClick={() => onQuickAction?.('call')}
              >
                <Phone className="h-3 w-3 mr-1" />
                Call
              </Button>
            </div>

            {onViewDetails && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="mt-3 w-full border-[#7BA68C] text-[#7BA68C] hover:bg-[#7BA68C] hover:text-white transition-colors"
                onClick={onViewDetails}
              >
                View Full Details
              </Button>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
