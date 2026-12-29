import { useState, useEffect, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Calendar, Clock, User, MapPin, Plus, MoreVertical, CalendarClock, CheckCircle2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { mockAppointments, mockPatients } from '@/lib/mock-data';
import type { NavigationContext } from '@/types';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { useDataSync } from '@/hooks/use-data-sync';
import { dataStore } from '@/lib/storage';
import { useToast } from '@/hooks/use-toast';

interface PreparationItem {
  id: string;
  task: string;
  completed: boolean;
}

const defaultPreparation: PreparationItem[] = [
  { id: '1', task: 'Fast for 8 hours before appointment', completed: false },
  { id: '2', task: 'Bring current medications list', completed: false },
  { id: '3', task: 'Prepare list of questions', completed: false },
  { id: '4', task: 'Bring insurance card and ID', completed: false },
];

interface AppointmentsViewProps {
  navigationContext?: NavigationContext;
  onContextClear?: () => void;
}

export function AppointmentsView({ navigationContext, onContextClear }: AppointmentsViewProps) {
  const [preparationList, setPreparationList] = useState<Record<string, PreparationItem[]>>({});
  const [showNewAppointmentModal, setShowNewAppointmentModal] = useState(false);
  const [showRescheduleModal, setShowRescheduleModal] = useState(false);
  const [showDetailsModal, setShowDetailsModal] = useState(false);
  const [showCancelConfirmModal, setShowCancelConfirmModal] = useState(false);
  const [selectedAppointmentId, setSelectedAppointmentId] = useState<string | null>(null);
  const [appointmentToCancel, setAppointmentToCancel] = useState<string | null>(null);
  const [rescheduleData, setRescheduleData] = useState({
    date: '',
    time: '',
  });
  const [newAppointmentData, setNewAppointmentData] = useState({
    patientId: '',
    date: '',
    time: '',
    type: '',
    provider: '',
  });
  const syncKey = useDataSync();
  const { toast } = useToast();

  useEffect(() => {
    if (navigationContext?.showAppointmentModal) {
      setShowNewAppointmentModal(true);
      onContextClear?.();
    }
  }, [navigationContext, onContextClear]);

  // Get appointments from dataStore which syncs with localStorage
  const allAppointments = useMemo(() => dataStore.getAppointments(), [syncKey]);
  
  const upcomingAppointments = useMemo(() => 
    allAppointments.filter(
      (apt) => apt.status === 'Scheduled' && new Date(apt.date) >= new Date()
    ).sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()), [allAppointments]
  );
  
  const pastAppointments = useMemo(() => 
    allAppointments.filter(
      (apt) => apt.status === 'Completed' || new Date(apt.date) < new Date()
    ), [allAppointments]
  );

  const statusColors = {
    Scheduled: 'bg-[#E0A25B] text-white hover:bg-[#D0904B]',
    Completed: 'bg-[#5BB46C] text-white hover:bg-[#4A9559]',
    Cancelled: 'bg-[#E0E0E0] text-[#6B6B6B] hover:bg-[#D0D0D0]',
    'No-Show': 'bg-[#D75B5B] text-white hover:bg-[#C74B4B]',
    Overdue: 'bg-[#E67E7E] text-white hover:bg-[#D66E6E]',
  };

  const getPreparation = (aptId: string) => {
    return preparationList[aptId] || defaultPreparation;
  };

  const togglePreparationItem = (aptId: string, itemId: string) => {
    setPreparationList(prev => {
      const current = prev[aptId] || defaultPreparation;
      return {
        ...prev,
        [aptId]: current.map(item =>
          item.id === itemId ? { ...item, completed: !item.completed } : item
        ),
      };
    });
  };

  const handleReschedule = (aptId: string, option: string) => {
    const today = new Date();
    let newDate = '';
    let newTime = '';

    if (option === 'tomorrow-9') {
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);
      newDate = tomorrow.toISOString().split('T')[0];
      newTime = '09:00';
    } else if (option === 'tomorrow-14') {
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);
      newDate = tomorrow.toISOString().split('T')[0];
      newTime = '14:00';
    } else if (option === 'next-week') {
      const nextWeek = new Date(today);
      nextWeek.setDate(nextWeek.getDate() + 7);
      newDate = nextWeek.toISOString().split('T')[0];
      newTime = '10:00';
    } else if (option === 'custom') {
      setSelectedAppointmentId(aptId);
      setShowRescheduleModal(true);
      return;
    }

    if (newDate && newTime) {
      dataStore.updateAppointment(aptId, { date: newDate, time: newTime });
      toast({
        title: 'Success',
        description: 'Appointment rescheduled successfully',
      });
    }
  };

  const handleCustomReschedule = () => {
    if (!selectedAppointmentId || !rescheduleData.date || !rescheduleData.time) {
      toast({
        title: 'Error',
        description: 'Please select both date and time',
        variant: 'destructive',
      });
      return;
    }

    dataStore.updateAppointment(selectedAppointmentId, {
      date: rescheduleData.date,
      time: rescheduleData.time,
    });

    toast({
      title: 'Success',
      description: 'Appointment rescheduled successfully',
    });

    setShowRescheduleModal(false);
    setRescheduleData({ date: '', time: '' });
    setSelectedAppointmentId(null);
  };

  const handleRequestCancel = (aptId: string) => {
    setAppointmentToCancel(aptId);
    setShowCancelConfirmModal(true);
  };

  const handleConfirmCancel = () => {
    if (appointmentToCancel) {
      dataStore.cancelAppointment(appointmentToCancel);
      toast({
        title: 'Cancelled',
        description: 'Appointment has been cancelled',
      });
      setShowCancelConfirmModal(false);
      setAppointmentToCancel(null);
    }
  };

  const handleSendReminder = (patientName: string) => {
    toast({
      title: 'Reminder Sent',
      description: `Appointment reminder sent to ${patientName}`,
    });
  };

  const handleViewDetails = (aptId: string) => {
    setSelectedAppointmentId(aptId);
    setShowDetailsModal(true);
  };

  const handleCreateAppointment = () => {
    const patient = mockPatients.find(p => p.id === newAppointmentData.patientId);
    if (!patient || !newAppointmentData.date || !newAppointmentData.time || 
        !newAppointmentData.type || !newAppointmentData.provider) {
      toast({
        title: 'Error',
        description: 'Please fill in all required fields',
        variant: 'destructive',
      });
      return;
    }

    dataStore.addAppointment({
      patientId: newAppointmentData.patientId,
      patientName: patient.name,
      providerId: 'user-1',
      providerName: newAppointmentData.provider,
      date: newAppointmentData.date,
      time: newAppointmentData.time,
      type: newAppointmentData.type,
      status: 'Scheduled',
    });

    toast({
      title: 'Success',
      description: `Appointment created for ${patient.name}`,
    });

    setShowNewAppointmentModal(false);
    setNewAppointmentData({
      patientId: '',
      date: '',
      time: '',
      type: '',
      provider: '',
    });
  };

  const selectedAppointment = selectedAppointmentId 
    ? allAppointments.find(apt => apt.id === selectedAppointmentId)
    : null;

  const isCreateButtonDisabled = !newAppointmentData.patientId || 
    !newAppointmentData.date || 
    !newAppointmentData.time || 
    !newAppointmentData.type || 
    !newAppointmentData.provider.trim();

  return (
    <div className="space-y-6">
      {/* Header Actions */}
      <div className="flex items-center justify-end">
        <Button 
          type="button" 
          className="bg-[#7BA68C] hover:bg-[#61846F]"
          onClick={() => setShowNewAppointmentModal(true)}
        >
          <Plus className="h-4 w-4 mr-2" />
          New Appointment
        </Button>
      </div>

      <div className="space-y-6">
          {/* Upcoming Appointments */}
          <Card>
            <CardHeader>
              <CardTitle className="text-[#2C2C2C]">Upcoming Appointments</CardTitle>
            </CardHeader>
            <CardContent className="p-6">
              <div className="space-y-4">
                {upcomingAppointments.map((apt) => {
                  const preparation = getPreparation(apt.id);
                  const completedItems = preparation.filter(p => p.completed).length;
                  
                  return (
                    <div
                      key={apt.id}
                      className="p-4 border-2 border-[#E0E0E0] rounded-lg hover:shadow-lg hover:border-[#7BA68C] transition-all"
                    >
                      <div className="flex items-start justify-between mb-3">
                        <div className="flex-1">
                          <div className="flex items-center gap-3 mb-2">
                            <h3 className="font-semibold text-[#2C2C2C] text-lg">{apt.patientName}</h3>
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger>
                                  <Badge className={cn("transition-colors", statusColors[apt.status])}>
                                    {apt.status}
                                  </Badge>
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p className="text-xs">Appointment confirmed</p>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          </div>
                          <div className="grid grid-cols-2 gap-3 text-sm text-[#6B6B6B]">
                            <div className="flex items-center gap-2">
                              <Calendar className="h-4 w-4 text-[#7BA68C]" />
                              <span>{new Date(apt.date).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <Clock className="h-4 w-4 text-[#7BA68C]" />
                              <span>{apt.time}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <User className="h-4 w-4 text-[#7BA68C]" />
                              <span>{apt.providerName}</span>
                            </div>
                            <div className="flex items-center gap-2">
                              <MapPin className="h-4 w-4 text-[#7BA68C]" />
                              <span>{apt.type}</span>
                            </div>
                          </div>
                          {apt.notes && (
                            <p className="text-sm text-[#6B6B6B] mt-3 p-2 bg-[#F7F7F7] rounded italic">{apt.notes}</p>
                          )}
                        </div>

                        {/* Quick Actions Menu */}
                        <Popover>
                          <PopoverTrigger asChild>
                            <Button type="button" size="sm" variant="ghost">
                              <MoreVertical className="h-4 w-4" />
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent className="w-56">
                            <div className="space-y-2">
                              <h4 className="font-semibold text-sm mb-3">Quick Actions</h4>
                              
                              {/* Reschedule Menu */}
                              <div className="space-y-2">
                                <p className="text-xs text-[#6B6B6B]">Reschedule to:</p>
                                <Select onValueChange={(value) => handleReschedule(apt.id, value)}>
                                  <SelectTrigger className="h-8">
                                    <SelectValue placeholder="Select time" />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="tomorrow-9">Tomorrow 9:00 AM</SelectItem>
                                    <SelectItem value="tomorrow-14">Tomorrow 2:00 PM</SelectItem>
                                    <SelectItem value="next-week">Next Week</SelectItem>
                                    <SelectItem value="custom">Custom...</SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>

                              <Button 
                                type="button" 
                                size="sm" 
                                variant="outline" 
                                className="w-full justify-start text-[#D75B5B] border-[#D75B5B]"
                                onClick={() => handleRequestCancel(apt.id)}
                              >
                                Cancel Appointment
                              </Button>
                              
                              <Button 
                                type="button" 
                                size="sm" 
                                variant="outline" 
                                className="w-full justify-start"
                                onClick={() => handleSendReminder(apt.patientName)}
                              >
                                Send Reminder
                              </Button>
                            </div>
                          </PopoverContent>
                        </Popover>
                      </div>

                      {/* Preparation Checklist */}
                      {apt.preparationRequired && (
                        <div className="mt-4 p-4 bg-[#E0A25B]/10 rounded-lg border border-[#E0A25B]/30">
                          <div className="flex items-center justify-between mb-3">
                            <div className="flex items-center gap-2">
                              <CheckCircle2 className="h-5 w-5 text-[#E0A25B]" />
                              <p className="text-sm font-semibold text-[#E0A25B]">
                                Preparation Checklist
                              </p>
                            </div>
                            <Badge variant="outline" className="text-xs">
                              {completedItems}/{preparation.length} completed
                            </Badge>
                          </div>
                          
                          <div className="space-y-2 mb-3">
                            {preparation.map((item) => (
                              <div key={item.id} className="flex items-center gap-2">
                                <Checkbox
                                  checked={item.completed}
                                  onCheckedChange={() => togglePreparationItem(apt.id, item.id)}
                                />
                                <label className={cn(
                                  "text-sm cursor-pointer",
                                  item.completed ? "line-through text-[#6B6B6B]" : "text-[#2C2C2C]"
                                )}>
                                  {item.task}
                                </label>
                              </div>
                            ))}
                          </div>

                          <p className="text-xs text-[#E0A25B] italic">
                            Note: {apt.preparationRequired}
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          {/* Past Appointments */}
          <Card>
            <CardHeader>
              <CardTitle className="text-[#2C2C2C]">Past Appointments</CardTitle>
            </CardHeader>
            <CardContent className="p-6">
              <div className="space-y-4">
                {pastAppointments.map((apt) => (
                  <div key={apt.id} className="flex items-center justify-between p-4 border border-[#E0E0E0] rounded-lg hover:border-[#7BA68C] transition-colors">
                    <div className="flex-1">
                      <div className="flex items-center gap-3 mb-2">
                        <h3 className="font-semibold text-[#2C2C2C]">{apt.patientName}</h3>
                        <Badge className={cn("transition-colors", statusColors[apt.status])}>
                          {apt.status}
                        </Badge>
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-sm text-[#6B6B6B]">
                        <div className="flex items-center gap-2">
                          <Calendar className="h-4 w-4" />
                          <span>{new Date(apt.date).toLocaleDateString()}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Clock className="h-4 w-4" />
                          <span>{apt.time}</span>
                        </div>
                      </div>
                      {apt.notes && (
                        <p className="text-sm text-[#6B6B6B] mt-2 italic">{apt.notes}</p>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <Button 
                        type="button" 
                        size="sm" 
                        variant="outline"
                        onClick={() => handleViewDetails(apt.id)}
                      >
                        View Details
                      </Button>
                      {apt.status === 'Overdue' && (
                        <Button 
                          type="button" 
                          size="sm" 
                          className="bg-[#7BA68C] hover:bg-[#61846F]"
                          onClick={() => {
                            setSelectedAppointmentId(apt.id);
                            setShowRescheduleModal(true);
                          }}
                        >
                          <CalendarClock className="h-4 w-4 mr-1" />
                          Reschedule
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>

      {/* New Appointment Modal */}
      <Dialog open={showNewAppointmentModal} onOpenChange={setShowNewAppointmentModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Create New Appointment</DialogTitle>
            <DialogDescription>Schedule a new appointment for a patient</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-4">
            <div className="space-y-2">
              <Label htmlFor="patient">Patient</Label>
              <Select
                value={newAppointmentData.patientId}
                onValueChange={(value) => setNewAppointmentData(prev => ({ ...prev, patientId: value }))}
              >
                <SelectTrigger id="patient">
                  <SelectValue placeholder="Select patient" />
                </SelectTrigger>
                <SelectContent>
                  {mockPatients.map((patient) => (
                    <SelectItem key={patient.id} value={patient.id}>
                      {patient.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="apt-date">Date</Label>
              <Input
                id="apt-date"
                type="date"
                value={newAppointmentData.date}
                onChange={(e) => setNewAppointmentData(prev => ({ ...prev, date: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="apt-time">Time</Label>
              <Input
                id="apt-time"
                type="time"
                value={newAppointmentData.time}
                onChange={(e) => setNewAppointmentData(prev => ({ ...prev, time: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="apt-type">Appointment Type</Label>
              <Select
                value={newAppointmentData.type}
                onValueChange={(value) => setNewAppointmentData(prev => ({ ...prev, type: value }))}
              >
                <SelectTrigger id="apt-type">
                  <SelectValue placeholder="Select type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="Follow-up">Follow-up</SelectItem>
                  <SelectItem value="Annual Physical">Annual Physical</SelectItem>
                  <SelectItem value="Lab Work">Lab Work</SelectItem>
                  <SelectItem value="Consultation">Consultation</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="apt-provider">Provider</Label>
              <Input
                id="apt-provider"
                placeholder="Dr. Smith"
                value={newAppointmentData.provider}
                onChange={(e) => setNewAppointmentData(prev => ({ ...prev, provider: e.target.value }))}
              />
            </div>
            <div className="flex gap-2 pt-4">
              <Button 
                type="button" 
                className="flex-1 bg-[#7BA68C] hover:bg-[#61846F]"
                disabled={isCreateButtonDisabled}
                onClick={handleCreateAppointment}
              >
                Create Appointment
              </Button>
              <Button 
                type="button" 
                variant="outline" 
                className="flex-1"
                onClick={() => setShowNewAppointmentModal(false)}
              >
                Cancel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Custom Reschedule Modal */}
      <Dialog open={showRescheduleModal} onOpenChange={setShowRescheduleModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Reschedule Appointment</DialogTitle>
            <DialogDescription>Select a new date and time for the appointment</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-4">
            <div className="space-y-2">
              <Label htmlFor="reschedule-date">Date</Label>
              <Input
                id="reschedule-date"
                type="date"
                value={rescheduleData.date}
                onChange={(e) => setRescheduleData(prev => ({ ...prev, date: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="reschedule-time">Time</Label>
              <Input
                id="reschedule-time"
                type="time"
                value={rescheduleData.time}
                onChange={(e) => setRescheduleData(prev => ({ ...prev, time: e.target.value }))}
              />
            </div>
            <div className="flex gap-2 pt-4">
              <Button 
                type="button" 
                className="flex-1 bg-[#7BA68C] hover:bg-[#61846F]"
                onClick={handleCustomReschedule}
              >
                Reschedule
              </Button>
              <Button 
                type="button" 
                variant="outline" 
                className="flex-1"
                onClick={() => {
                  setShowRescheduleModal(false);
                  setRescheduleData({ date: '', time: '' });
                  setSelectedAppointmentId(null);
                }}
              >
                Cancel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Cancel Confirmation Modal */}
      <Dialog open={showCancelConfirmModal} onOpenChange={setShowCancelConfirmModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Cancel Appointment</DialogTitle>
            <DialogDescription>
              Are you sure you want to cancel this appointment? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="flex gap-2 pt-4">
            <Button 
              type="button" 
              variant="destructive"
              className="flex-1"
              onClick={handleConfirmCancel}
            >
              Yes, Cancel Appointment
            </Button>
            <Button 
              type="button" 
              variant="outline" 
              className="flex-1"
              onClick={() => {
                setShowCancelConfirmModal(false);
                setAppointmentToCancel(null);
              }}
            >
              No, Keep It
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* View Details Modal */}
      <Dialog open={showDetailsModal} onOpenChange={setShowDetailsModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Appointment Details</DialogTitle>
          </DialogHeader>
          {selectedAppointment && (
            <div className="space-y-4 pt-4">
              <div className="space-y-2">
                <Label>Patient</Label>
                <p className="text-sm text-[#2C2C2C]">{selectedAppointment.patientName}</p>
              </div>
              <div className="space-y-2">
                <Label>Provider</Label>
                <p className="text-sm text-[#2C2C2C]">{selectedAppointment.providerName}</p>
              </div>
              <div className="space-y-2">
                <Label>Date</Label>
                <p className="text-sm text-[#2C2C2C]">
                  {new Date(selectedAppointment.date).toLocaleDateString('en-US', {
                    weekday: 'long',
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric',
                  })}
                </p>
              </div>
              <div className="space-y-2">
                <Label>Time</Label>
                <p className="text-sm text-[#2C2C2C]">{selectedAppointment.time}</p>
              </div>
              <div className="space-y-2">
                <Label>Type</Label>
                <p className="text-sm text-[#2C2C2C]">{selectedAppointment.type}</p>
              </div>
              <div className="space-y-2">
                <Label>Status</Label>
                <Badge className={statusColors[selectedAppointment.status]}>
                  {selectedAppointment.status}
                </Badge>
              </div>
              {selectedAppointment.notes && (
                <div className="space-y-2">
                  <Label>Notes</Label>
                  <p className="text-sm text-[#6B6B6B] italic">{selectedAppointment.notes}</p>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
