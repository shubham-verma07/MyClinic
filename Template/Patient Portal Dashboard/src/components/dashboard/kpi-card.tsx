import { useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { LucideIcon, TrendingUp, TrendingDown } from 'lucide-react';
import { cn } from '@/lib/utils';

interface KpiCardProps {
  title: string;
  value: string | number;
  icon: LucideIcon;
  trend?: {
    value: string;
    positive: boolean;
  };
  iconBgColor?: string;
  borderColor?: string;
}

export function KpiCard({ 
  title, 
  value, 
  icon: Icon, 
  trend, 
  iconBgColor = 'bg-[#7BA68C]',
  borderColor = '#7BA68C'
}: KpiCardProps) {
  const [isAnimated, setIsAnimated] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isFocused, setIsFocused] = useState(false);

  // Trigger animation on mount
  useState(() => {
    setTimeout(() => setIsAnimated(true), 100);
  });

  const showBorder = isHovered || isFocused;

  return (
    <Card 
      tabIndex={0}
      className={cn(
        "transition-all duration-300 border border-[#E0E0E0]",
        showBorder ? "shadow-md !border-[#7BA68C]" : "",
        isAnimated ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4"
      )}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      onFocus={() => setIsFocused(true)}
      onBlur={() => setIsFocused(false)}
    >
      <CardContent className="p-6">
        <div className="flex items-start justify-between">
          <div className="flex-1">
            <p className="text-sm text-[#6B6B6B] mb-2 font-medium">{title}</p>
            <p className={cn(
              "text-3xl font-bold text-[#2C2C2C] transition-all duration-500",
              isAnimated && "scale-100"
            )}>
              {value}
            </p>
            {trend && (
              <div className={cn(
                "flex items-center gap-1 text-xs mt-2 font-medium",
                trend.positive ? 'text-[#5BB46C]' : 'text-[#D75B5B]'
              )}>
                {trend.positive ? (
                  <TrendingUp className="h-3 w-3" />
                ) : (
                  <TrendingDown className="h-3 w-3" />
                )}
                <span>{trend.value}</span>
              </div>
            )}
          </div>
          <div className={cn(
            iconBgColor,
            "p-3 rounded-lg"
          )}>
            <Icon className="h-6 w-6 text-white" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
