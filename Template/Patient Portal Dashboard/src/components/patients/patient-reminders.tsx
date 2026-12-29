import { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Bell, Plus } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';

interface Reminder {
  id: string;
  title: string;
  description: string;
  dueDate: string;
  completed: boolean;
  priority: 'low' | 'medium' | 'high';
}

const mockReminders: Reminder[] = [
  {
    id: 'r1',
    title: 'Schedule follow-up appointment',
    description: 'Review HbA1c results from Nov 20',
    dueDate: '2025-11-30',
    completed: false,
    priority: 'high',
  },
  {
    id: 'r2',
    title: 'Medication refill due',
    description: 'Metformin 1000mg prescription',
    dueDate: '2025-12-05',
    completed: false,
    priority: 'medium',
  },
  {
    id: 'r3',
    title: 'Update care plan',
    description: 'Adjust based on recent glucose readings',
    dueDate: '2025-12-10',
    completed: true,
    priority: 'low',
  },
];

export function PatientReminders() {
  const [reminders, setReminders] = useState<Reminder[]>(mockReminders);
  const [showAddReminder, setShowAddReminder] = useState(false);
  const [newReminder, setNewReminder] = useState({
    title: '',
    description: '',
    dueDate: '',
    priority: 'medium' as 'low' | 'medium' | 'high',
  });
  const { toast } = useToast();

  const toggleReminder = (id: string) => {
    setReminders(prev =>
      prev.map(r => r.id === id ? { ...r, completed: !r.completed } : r)
    );
  };

  const handleAddReminder = () => {
    if (!newReminder.title || !newReminder.dueDate) {
      toast({
        title: "Error",
        description: "Please fill in all required fields",
        variant: "destructive",
      });
      return;
    }

    const reminder: Reminder = {
      id: `r${Date.now()}`,
      ...newReminder,
      completed: false,
    };

    setReminders(prev => [reminder, ...prev]);
    toast({
      title: "Success",
      description: "Reminder added successfully",
    });
    
    setNewReminder({
      title: '',
      description: '',
      dueDate: '',
      priority: 'medium',
    });
    setShowAddReminder(false);
  };

  const priorityColors = {
    high: 'bg-[#D75B5B] text-white',
    medium: 'bg-[#E0A25B] text-white',
    low: 'bg-[#5BB46C] text-white',
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-[#2C2C2C] flex items-center justify-between">
          <span className="flex items-center gap-2">
            <Bell className="h-5 w-5" />
            Patient Reminders
          </span>
          <Button 
            type="button" 
            size="sm" 
            className="bg-[#7BA68C] hover:bg-[#61846F] text-white"
            onClick={() => setShowAddReminder(true)}
          >
            <Plus className="h-4 w-4 mr-1" />
            Add
          </Button>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-6">
        <div className="space-y-3">
          {reminders.map((reminder) => (
            <div
              key={reminder.id}
              className="flex items-start gap-3 p-3 border border-[#E0E0E0] rounded-lg hover:border-[#7BA68C] transition-colors"
            >
              <Checkbox
                checked={reminder.completed}
                onCheckedChange={() => toggleReminder(reminder.id)}
                className="mt-1"
              />
              <div className="flex-1">
                <div className="flex items-start justify-between mb-1">
                  <h4 className={`font-medium text-sm ${reminder.completed ? 'line-through text-[#6B6B6B]' : 'text-[#2C2C2C]'}`}>
                    {reminder.title}
                  </h4>
                  <Badge className={`text-xs ${priorityColors[reminder.priority]}`}>
                    {reminder.priority}
                  </Badge>
                </div>
                <p className="text-xs text-[#6B6B6B] mb-2">{reminder.description}</p>
                <p className="text-xs text-[#6B6B6B]">
                  Due: {new Date(reminder.dueDate).toLocaleDateString()}
                </p>
              </div>
            </div>
          ))}
        </div>
      </CardContent>

      {/* Add Reminder Modal */}
      <Dialog open={showAddReminder} onOpenChange={setShowAddReminder}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add New Reminder</DialogTitle>
            <DialogDescription>Create a reminder for this patient</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-4">
            <div className="space-y-2">
              <Label htmlFor="reminder-title">Title *</Label>
              <Input
                id="reminder-title"
                placeholder="e.g., Schedule follow-up"
                value={newReminder.title}
                onChange={(e) => setNewReminder(prev => ({ ...prev, title: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="reminder-description">Description</Label>
              <Textarea
                id="reminder-description"
                placeholder="Additional details..."
                value={newReminder.description}
                onChange={(e) => setNewReminder(prev => ({ ...prev, description: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="reminder-date">Due Date *</Label>
              <Input
                id="reminder-date"
                type="date"
                value={newReminder.dueDate}
                onChange={(e) => setNewReminder(prev => ({ ...prev, dueDate: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="reminder-priority">Priority</Label>
              <Select
                value={newReminder.priority}
                onValueChange={(value: 'low' | 'medium' | 'high') => 
                  setNewReminder(prev => ({ ...prev, priority: value }))
                }
              >
                <SelectTrigger id="reminder-priority">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="low">Low</SelectItem>
                  <SelectItem value="medium">Medium</SelectItem>
                  <SelectItem value="high">High</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex gap-2 pt-4">
              <Button
                type="button"
                className="flex-1 bg-[#7BA68C] hover:bg-[#61846F]"
                onClick={handleAddReminder}
                disabled={!newReminder.title || !newReminder.dueDate}
              >
                <Plus className="h-4 w-4 mr-2" />
                Add Reminder
              </Button>
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                onClick={() => {
                  setShowAddReminder(false);
                  setNewReminder({
                    title: '',
                    description: '',
                    dueDate: '',
                    priority: 'medium',
                  });
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
