import { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Users, Calendar, Activity, AlertTriangle, CalendarPlus, FileText, Pill, Upload, Plus } from 'lucide-react';
import { KpiCard } from '@/components/dashboard/kpi-card';
import { AlertItem } from '@/components/dashboard/alert-item';
import { ActivityTimeline } from '@/components/dashboard/activity-timeline';
import { mockPatients, mockAppointments, mockTreatments, mockAlerts } from '@/lib/mock-data';
import { dataStore } from '@/lib/storage';
import type { ViewMode } from '@/types';
import { cn } from '@/lib/utils';
import { useToast } from '@/hooks/use-toast';
import { useDataSync } from '@/hooks/use-data-sync';

interface DashboardViewProps {
  onNavigate?: (view: ViewMode) => void;
}

type QuickActionModal = 'appointment' | 'note' | 'medication' | 'document' | null;

export function DashboardView({ onNavigate }: DashboardViewProps) {
  const [activeModal, setActiveModal] = useState<QuickActionModal>(null);
  const [selectedPatientId, setSelectedPatientId] = useState<string>('');
  const { toast } = useToast();
  const syncKey = useDataSync();
  const [patientMedicationsState, setPatientMedicationsState] = useState<string[]>([]);

  // Update medications list when data changes
  useEffect(() => {
    if (selectedPatientId) {
      setPatientMedicationsState(dataStore.getMedications(selectedPatientId));
    }
  }, [selectedPatientId, syncKey]);

  // Appointment state
  const [newAppointmentData, setNewAppointmentData] = useState({
    patientId: '',
    date: '',
    time: '',
    type: '',
    provider: 'Dr. Sarah Johnson',
  });

  // Note state
  const [newNote, setNewNote] = useState('');

  // Medication state
  const [selectedMedication, setSelectedMedication] = useState<string>('');
  const [newMedicationValue, setNewMedicationValue] = useState('');

  // Document state
  const [documentTitle, setDocumentTitle] = useState('');
  const [documentType, setDocumentType] = useState('');

  const totalPatients = mockPatients.length;
  const upcomingAppointments = mockAppointments.filter((apt) => apt.status === 'Scheduled').length;
  const activeTreatments = mockTreatments.filter((t) => t.status === 'Active').length;
  const highRiskCases = mockPatients.filter((p) => p.status === 'High-Risk').length;
  const unresolvedAlerts = mockAlerts.filter((a) => !a.resolved);

  const selectedPatient = mockPatients.find(p => p.id === selectedPatientId);
  const patientMedications = patientMedicationsState;

  const handleOpenModal = (modalType: QuickActionModal) => {
    setActiveModal(modalType);
    setSelectedPatientId('');
    // Reset forms
    setNewAppointmentData({
      patientId: '',
      date: '',
      time: '',
      type: '',
      provider: 'Dr. Sarah Johnson',
    });
    setNewNote('');
    setSelectedMedication('');
    setNewMedicationValue('');
    setDocumentTitle('');
    setDocumentType('');
  };

  const handleCloseModal = () => {
    setActiveModal(null);
    setSelectedPatientId('');
  };

  const handleCreateAppointment = () => {
    const patient = mockPatients.find(p => p.id === newAppointmentData.patientId);
    if (!patient || !newAppointmentData.date || !newAppointmentData.time || !newAppointmentData.type) {
      toast({
        title: "Error",
        description: "Please fill in all required fields",
        variant: "destructive",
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
      title: "Success",
      description: `Appointment created for ${patient.name}`,
    });
    handleCloseModal();
  };

  const handleAddNote = () => {
    const patient = mockPatients.find(p => p.id === selectedPatientId);
    if (!patient || !newNote.trim()) {
      toast({
        title: "Error",
        description: "Please select a patient and enter a note",
        variant: "destructive",
      });
      return;
    }

    dataStore.addNote({
      patientId: selectedPatientId,
      content: newNote,
      date: new Date().toISOString(),
      author: 'Dr. Sarah Johnson',
    });

    toast({
      title: "Success",
      description: `Note added for ${patient.name}`,
    });
    handleCloseModal();
  };

  const handleUpdateMedication = () => {
    const patient = mockPatients.find(p => p.id === selectedPatientId);
    if (!patient || !selectedMedication || !newMedicationValue.trim()) {
      toast({
        title: "Error",
        description: "Please select a patient, medication, and enter new dosage",
        variant: "destructive",
      });
      return;
    }

    dataStore.updateMedication(selectedPatientId, selectedMedication, newMedicationValue);

    toast({
      title: "Success",
      description: `Medication updated for ${patient.name}`,
    });
    handleCloseModal();
  };

  const handleUploadDocument = () => {
    const patient = mockPatients.find(p => p.id === selectedPatientId);
    if (!patient || !documentTitle.trim() || !documentType) {
      toast({
        title: "Error",
        description: "Please select a patient, enter title, and select document type",
        variant: "destructive",
      });
      return;
    }

    dataStore.addDocument({
      patientId: selectedPatientId,
      type: documentType as any,
      title: documentTitle,
      uploadDate: new Date().toISOString().split('T')[0],
      uploadedBy: 'Dr. Sarah Johnson',
      fileUrl: '#',
    });

    toast({
      title: "Success",
      description: `Document uploaded for ${patient.name}`,
    });
    handleCloseModal();
  };

  const quickActions = [
    { icon: CalendarPlus, label: 'Create Appointment', action: 'appointment' as QuickActionModal, bgColor: 'bg-[#7BA68C]/20', textColor: 'text-[#7BA68C]', hoverBg: 'hover:bg-[#7BA68C]/30' },
    { icon: FileText, label: 'Add Note', action: 'note' as QuickActionModal, bgColor: 'bg-[#E0A25B]/20', textColor: 'text-[#E0A25B]', hoverBg: 'hover:bg-[#E0A25B]/30' },
    { icon: Pill, label: 'Update Medication', action: 'medication' as QuickActionModal, bgColor: 'bg-[#D75B5B]/20', textColor: 'text-[#D75B5B]', hoverBg: 'hover:bg-[#D75B5B]/30' },
    { icon: Upload, label: 'Upload Document', action: 'document' as QuickActionModal, bgColor: 'bg-[#5BB46C]/20', textColor: 'text-[#5BB46C]', hoverBg: 'hover:bg-[#5BB46C]/30' },
  ];

  return (
    <div className="space-y-4 md:space-y-6">
      {/* Quick Actions */}
      <div className="flex flex-wrap gap-2 md:gap-3">
        {quickActions.map((item) => {
          const Icon = item.icon;
          
          return (
            <button
              key={item.action}
              type="button"
              onClick={() => handleOpenModal(item.action)}
              className={cn(
                'rounded-full px-3 py-1.5 md:px-4 md:py-2 h-auto font-medium text-xs md:text-sm transition-all duration-200 hover:scale-105 touch-manipulation',
                item.bgColor,
                item.textColor,
                item.hoverBg
              )}
            >
              <Icon className="h-3.5 w-3.5 md:h-4 md:w-4 inline-block mr-1.5 md:mr-2" />
              <span className="whitespace-nowrap">{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* KPI Widgets */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
        <KpiCard
          title="Total Patients"
          value={totalPatients}
          icon={Users}
          trend={{ value: '12% from last month', positive: true }}
          iconBgColor="bg-[#7BA68C]"
          borderColor="#7BA68C"
        />
        <KpiCard
          title="Upcoming Appointments"
          value={upcomingAppointments}
          icon={Calendar}
          iconBgColor="bg-[#E0A25B]"
          borderColor="#E0A25B"
        />
        <KpiCard
          title="Active Treatments"
          value={activeTreatments}
          icon={Activity}
          iconBgColor="bg-[#5BB46C]"
          borderColor="#5BB46C"
        />
        <KpiCard
          title="High-Risk Cases"
          value={highRiskCases}
          icon={AlertTriangle}
          iconBgColor="bg-[#D75B5B]"
          borderColor="#D75B5B"
          trend={{ value: '2 new this week', positive: false }}
        />
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="flex flex-col">
          <CardHeader>
            <CardTitle className="text-[#2C2C2C] flex items-center justify-between">
              <span className="flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-[#D75B5B]" />
                Alerts
              </span>
              <span className="text-sm font-normal text-[#6B6B6B]">
                {unresolvedAlerts.length} unresolved
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="p-6">
            <div className="space-y-4 max-h-[600px] overflow-y-auto pr-2">
              {unresolvedAlerts.map((alert) => (
                <AlertItem key={alert.id} alert={alert} />
              ))}
            </div>
          </CardContent>
        </Card>

        <ActivityTimeline />
      </div>

      {/* Create Appointment Modal */}
      <Dialog open={activeModal === 'appointment'} onOpenChange={handleCloseModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Create New Appointment</DialogTitle>
            <DialogDescription>Schedule a new appointment for a patient</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-4">
            <div className="space-y-2">
              <Label htmlFor="apt-patient">Patient *</Label>
              <Select
                value={newAppointmentData.patientId}
                onValueChange={(value) => setNewAppointmentData(prev => ({ ...prev, patientId: value }))}
              >
                <SelectTrigger id="apt-patient">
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
              <Label htmlFor="apt-date">Date *</Label>
              <Input
                id="apt-date"
                type="date"
                value={newAppointmentData.date}
                onChange={(e) => setNewAppointmentData(prev => ({ ...prev, date: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="apt-time">Time *</Label>
              <Input
                id="apt-time"
                type="time"
                value={newAppointmentData.time}
                onChange={(e) => setNewAppointmentData(prev => ({ ...prev, time: e.target.value }))}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="apt-type">Appointment Type *</Label>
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
            <div className="flex gap-2 pt-4">
              <Button 
                type="button" 
                className="flex-1 bg-[#7BA68C] hover:bg-[#61846F]"
                onClick={handleCreateAppointment}
                disabled={!newAppointmentData.patientId || !newAppointmentData.date || !newAppointmentData.time || !newAppointmentData.type}
              >
                Create Appointment
              </Button>
              <Button 
                type="button" 
                variant="outline" 
                className="flex-1"
                onClick={handleCloseModal}
              >
                Cancel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Add Note Modal */}
      <Dialog open={activeModal === 'note'} onOpenChange={handleCloseModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add Clinical Note</DialogTitle>
            <DialogDescription>Add a note to a patient's record</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-4">
            <div className="space-y-2">
              <Label htmlFor="note-patient">Patient *</Label>
              <Select value={selectedPatientId} onValueChange={setSelectedPatientId}>
                <SelectTrigger id="note-patient">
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
              <Label htmlFor="note-content">Note *</Label>
              <Textarea
                id="note-content"
                placeholder="Enter clinical note..."
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
                className="min-h-[150px]"
              />
            </div>
            <div className="flex gap-2 pt-4">
              <Button 
                type="button" 
                className="flex-1 bg-[#7BA68C] hover:bg-[#61846F]"
                onClick={handleAddNote}
                disabled={!selectedPatientId || !newNote.trim()}
              >
                <Plus className="h-4 w-4 mr-2" />
                Add Note
              </Button>
              <Button 
                type="button" 
                variant="outline" 
                className="flex-1"
                onClick={handleCloseModal}
              >
                Cancel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Update Medication Modal */}
      <Dialog open={activeModal === 'medication'} onOpenChange={handleCloseModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Update Medication</DialogTitle>
            <DialogDescription>Update a patient's medication dosage</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-4">
            <div className="space-y-2">
              <Label htmlFor="med-patient">Patient *</Label>
              <Select value={selectedPatientId} onValueChange={setSelectedPatientId}>
                <SelectTrigger id="med-patient">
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

            {selectedPatientId && (
              <>
                <div className="space-y-2">
                  <Label htmlFor="current-med">Current Medication *</Label>
                  <Select value={selectedMedication} onValueChange={setSelectedMedication}>
                    <SelectTrigger id="current-med">
                      <SelectValue placeholder="Select medication to update" />
                    </SelectTrigger>
                    <SelectContent>
                      {patientMedications.map((med, idx) => (
                        <SelectItem key={idx} value={med}>
                          {med}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {selectedMedication && (
                  <div className="space-y-2">
                    <Label htmlFor="new-med">New Dosage/Prescription *</Label>
                    <Input
                      id="new-med"
                      placeholder="e.g., Metformin 1500mg"
                      value={newMedicationValue}
                      onChange={(e) => setNewMedicationValue(e.target.value)}
                    />
                  </div>
                )}
              </>
            )}

            <div className="flex gap-2 pt-4">
              <Button 
                type="button" 
                className="flex-1 bg-[#7BA68C] hover:bg-[#61846F]"
                onClick={handleUpdateMedication}
                disabled={!selectedPatientId || !selectedMedication || !newMedicationValue.trim()}
              >
                Update Medication
              </Button>
              <Button 
                type="button" 
                variant="outline" 
                className="flex-1"
                onClick={handleCloseModal}
              >
                Cancel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Upload Document Modal */}
      <Dialog open={activeModal === 'document'} onOpenChange={handleCloseModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Upload Document</DialogTitle>
            <DialogDescription>Upload a document to a patient's record</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-4">
            <div className="space-y-2">
              <Label htmlFor="doc-patient">Patient *</Label>
              <Select value={selectedPatientId} onValueChange={setSelectedPatientId}>
                <SelectTrigger id="doc-patient">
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
              <Label htmlFor="doc-file">Select File *</Label>
              <Input id="doc-file" type="file" className="cursor-pointer" />
            </div>
            <div className="space-y-2">
              <Label htmlFor="doc-title">Document Title *</Label>
              <Input
                id="doc-title"
                placeholder="e.g., Lab Results - Nov 2025"
                value={documentTitle}
                onChange={(e) => setDocumentTitle(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="doc-type">Document Type *</Label>
              <Select value={documentType} onValueChange={setDocumentType}>
                <SelectTrigger id="doc-type">
                  <SelectValue placeholder="Select type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="lab-result">Lab Result</SelectItem>
                  <SelectItem value="prescription">Prescription</SelectItem>
                  <SelectItem value="scan">Scan/Imaging</SelectItem>
                  <SelectItem value="report">Report</SelectItem>
                  <SelectItem value="other">Other</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex gap-2 pt-4">
              <Button 
                type="button" 
                className="flex-1 bg-[#7BA68C] hover:bg-[#61846F]"
                onClick={handleUploadDocument}
                disabled={!selectedPatientId || !documentTitle.trim() || !documentType}
              >
                <Upload className="h-4 w-4 mr-2" />
                Upload
              </Button>
              <Button 
                type="button" 
                variant="outline" 
                className="flex-1"
                onClick={handleCloseModal}
              >
                Cancel
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
