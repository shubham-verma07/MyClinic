import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

interface FilterPillProps {
  label: string;
  active?: boolean;
  count?: number;
  onToggle?: () => void;
  onRemove?: () => void;
  variant?: 'default' | 'primary' | 'danger' | 'warning';
}

export function FilterPill({ label, active, count, onToggle, onRemove, variant = 'default' }: FilterPillProps) {
  const variantStyles = {
    default: 'bg-[#E0E0E0] text-[#2C2C2C] hover:bg-[#D0D0D0]',
    primary: 'bg-[#7BA68C]/20 text-[#7BA68C] hover:bg-[#7BA68C]/30',
    danger: 'bg-[#D75B5B]/20 text-[#D75B5B] hover:bg-[#D75B5B]/30',
    warning: 'bg-[#E0A25B]/20 text-[#E0A25B] hover:bg-[#E0A25B]/30',
  };

  const activeStyles = {
    default: 'bg-[#2C2C2C] text-white hover:bg-[#3C3C3C]',
    primary: 'bg-[#7BA68C] text-white hover:bg-[#61846F]',
    danger: 'bg-[#D75B5B] text-white hover:bg-[#C74B4B]',
    warning: 'bg-[#E0A25B] text-white hover:bg-[#D0904B]',
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={onToggle}
      className={cn(
        'rounded-full px-4 py-2 h-auto font-medium text-sm transition-all duration-200 hover:scale-105',
        active ? activeStyles[variant] : variantStyles[variant]
      )}
    >
      {label}
      {count !== undefined && (
        <Badge className="ml-2 bg-white/20 text-inherit border-0 px-2">
          {count}
        </Badge>
      )}
      {active && onRemove && (
        <X
          className="ml-2 h-3 w-3 cursor-pointer hover:opacity-70"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        />
      )}
    </Button>
  );
}
