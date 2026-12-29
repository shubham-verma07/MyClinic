import { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Separator } from '@/components/ui/separator';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { PatientReminders } from '@/components/patients/patient-reminders';
import { ArrowLeft, Phone, Mail, MapPin, User, Heart, Pill, AlertTriangle, FileText, Calendar, Edit2, Check, X, TrendingUp, TrendingDown, Activity, Plus, Upload } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { Patient } from '@/lib/mock-data';
import { mockVitalReadings, mockTreatments, getPatientWithUpdates } from '@/lib/mock-data';
import { dataStore } from '@/lib/storage';
import type { PatientTabMode } from '@/types';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';

interface PatientDetailViewProps {
  patient: Patient;
  onBack: () => void;
  initialTab?: PatientTabMode;
}

export function PatientDetailView({ patient: initialPatient, onBack, initialTab = 'overview' }: PatientDetailViewProps) {
  const [patient, setPatient] = useState(() => getPatientWithUpdates(initialPatient));
  const [editingField, setEditingField] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [activeTab, setActiveTab] = useState<PatientTabMode>(initialTab);
  const [newNote, setNewNote] = useState('');
  const [isEditingMedication, setIsEditingMedication] = useState<string | null>(null);
  const [medicationDosage, setMedicationDosage] = useState('');
  const [uploadingDocument, setUploadingDocument] = useState(false);
  const [documentType, setDocumentType] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [showAddMedication, setShowAddMedication] = useState(false);
  const [newMedicationName, setNewMedicationName] = useState('');
  const [editingNote, setEditingNote] = useState<string | null>(null);
  const [editedNoteContent, setEditedNoteContent] = useState('');
  const [originalNoteContent, setOriginalNoteContent] = useState('');
  const [documentTitle, setDocumentTitle] = useState('');
  const [hasChanges, setHasChanges] = useState(false);
  const [showDocumentModal, setShowDocumentModal] = useState(false);
  const [selectedDocument, setSelectedDocument] = useState<any>(null);
  const { toast } = useToast();
  
  useEffect(() => {
    setPatient(getPatientWithUpdates(initialPatient));
  }, [initialPatient, refreshKey]);
  
  // Get data from store
  const notes = dataStore.getNotes(patient.id);
  const patientDocuments = dataStore.getDocuments(patient.id);
  const patientAppointments = dataStore.getAppointments(patient.id);
  const medications = dataStore.getMedications(patient.id);

  const statusColors = {
    Active: 'bg-[#5BB46C] text-white',
    Inactive: 'bg-[#E0E0E0] text-[#6B6B6B]',
    'High-Risk': 'bg-[#D75B5B] text-white',
  };

  const patientVitals = mockVitalReadings.filter((vital) => vital.patientId === patient.id);
  const patientTreatments = mockTreatments.filter((treatment) => treatment.patientId === patient.id);

  const startEditing = (field: string, currentValue: string) => {
    setEditingField(field);
    setEditValue(currentValue);
  };

  const cancelEditing = () => {
    setEditingField(null);
    setEditValue('');
  };

  const saveEdit = () => {
    if (editingField === 'name') {
      dataStore.updatePatientInfo(patient.id, { name: editValue });
      setPatient({ ...patient, name: editValue });
      toast({
        title: "Success",
        description: "Patient name updated successfully",
      });
    } else if (editingField === 'email') {
      dataStore.updatePatientInfo(patient.id, { email: editValue });
      setPatient({ ...patient, email: editValue });
      toast({
        title: "Success",
        description: "Patient email updated successfully",
      });
    }
    setEditingField(null);
    setEditValue('');
  };

  // Calculate vital trends
  const getVitalTrend = (vitalType: 'glucose' | 'bloodPressureSystolic' | 'heartRate') => {
    const readings = patientVitals
      .filter(v => v[vitalType] !== undefined)
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
      .slice(0, 2);
    
    if (readings.length < 2) return null;
    
    const latest = readings[0][vitalType] || 0;
    const previous = readings[1][vitalType] || 0;
    const change = latest - previous;
    const percentChange = ((change / previous) * 100).toFixed(1);
    
    return {
      direction: change > 0 ? 'up' : 'down',
      value: Math.abs(parseFloat(percentChange)),
      isAbnormal: vitalType === 'glucose' ? latest > 180 : 
                  vitalType === 'bloodPressureSystolic' ? latest > 140 : 
                  latest > 100,
    };
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center gap-4">
        <Button type="button" variant="outline" size="sm" onClick={onBack}>
          <ArrowLeft className="h-4 w-4 mr-2" />
          Back to Patients
        </Button>
      </div>

      {/* Patient Overview Card */}
      <Card className="border-2 border-[#7BA68C]/20 overflow-hidden">
        <CardContent className="p-4 md:p-6">
          <div className="flex flex-col md:flex-row items-start gap-4 md:gap-6">
            <Avatar className="h-20 w-20 md:h-24 md:w-24 ring-4 ring-[#7BA68C]/20 flex-shrink-0">
              <AvatarImage src={patient.photo} />
              <AvatarFallback className="bg-[#7BA68C] text-white text-xl md:text-2xl">
                {patient.name
                  .split(' ')
                  .map((n) => n[0])
                  .join('')}
              </AvatarFallback>
            </Avatar>
            <div className="flex-1 min-w-0 w-full">
              <div className="flex flex-col md:flex-row md:items-start md:justify-between mb-4 gap-3">
                <div className="flex-1 min-w-0">
                  {editingField === 'name' ? (
                    <div className="space-y-2 w-full">
                      <Input
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        className="text-base md:text-xl font-bold w-full"
                        placeholder="Patient name"
                      />
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          className="bg-[#7BA68C] hover:bg-[#61846F]"
                          onClick={saveEdit}
                          disabled={editValue === patient.name || !editValue.trim()}
                        >
                          <Check className="h-4 w-4 mr-1" />
                          Save
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={cancelEditing}
                        >
                          <X className="h-4 w-4 mr-1" />
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <h2 className="text-xl md:text-2xl font-bold text-[#2C2C2C] break-words">{patient.name}</h2>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="flex-shrink-0"
                        onClick={() => startEditing('name', patient.name)}
                      >
                        <Edit2 className="h-3 w-3" />
                      </Button>
                    </div>
                  )}
                  {editingField !== 'name' && (
                    <p className="text-sm md:text-base text-[#6B6B6B]">
                      {patient.age} years • {patient.gender} • {patient.bloodType}
                    </p>
                  )}
                </div>
                <div className="flex-shrink-0">
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger>
                      <Badge className={statusColors[patient.status]}>
                        {patient.status}
                      </Badge>
                    </TooltipTrigger>
                    <TooltipContent>
                      <p className="text-xs">
                        {patient.status === 'High-Risk' ? 'Requires immediate attention and monitoring' :
                         patient.status === 'Active' ? 'Regular care and monitoring' :
                         'No recent activity or care'}
                      </p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-4 text-sm">
                <div className="flex items-start gap-2 text-[#6B6B6B]">
                  <Mail className="h-4 w-4 flex-shrink-0 mt-0.5" />
                  {editingField === 'email' ? (
                    <div className="flex items-center gap-2">
                      <Input
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        className="h-8 text-sm"
                      />
                      <Popover>
                        <PopoverTrigger asChild>
                          <Button type="button" size="sm" variant="ghost">
                            <Check className="h-4 w-4 text-[#5BB46C]" />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-64">
                          <div className="space-y-3">
                            <p className="text-sm font-medium">Confirm changes?</p>
                            <p className="text-xs text-[#6B6B6B]">Update email to: {editValue}</p>
                            <div className="flex gap-2">
                              <Button type="button" size="sm" onClick={saveEdit} className="flex-1 bg-[#7BA68C] hover:bg-[#61846F]">
                                Confirm
                              </Button>
                              <Button type="button" size="sm" variant="outline" onClick={cancelEditing} className="flex-1">
                                Cancel
                              </Button>
                            </div>
                          </div>
                        </PopoverContent>
                      </Popover>
                      <Button type="button" size="sm" variant="ghost" onClick={cancelEditing}>
                        <X className="h-4 w-4 text-[#D75B5B]" />
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <span className="truncate">{patient.email}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="flex-shrink-0"
                        onClick={() => startEditing('email', patient.email)}
                      >
                        <Edit2 className="h-3 w-3" />
                      </Button>
                    </div>
                  )}
                </div>
                <div className="flex items-start gap-2 text-[#6B6B6B]">
                  <Phone className="h-4 w-4 flex-shrink-0 mt-0.5" />
                  <span className="break-all">{patient.phone}</span>
                </div>
                <div className="flex items-start gap-2 text-[#6B6B6B]">
                  <MapPin className="h-4 w-4 flex-shrink-0 mt-0.5" />
                  <span className="break-words">{patient.address}</span>
                </div>
                <div className="flex items-start gap-2 text-[#6B6B6B]">
                  <User className="h-4 w-4 flex-shrink-0 mt-0.5" />
                  <span className="break-words">{patient.assignedProvider}</span>
                </div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Tabbed Detail Sections */}
      <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value as PatientTabMode)} className="w-full">
        <TabsList className="grid w-full grid-cols-7 h-auto bg-[#F7F7F7]">
          <TabsTrigger 
            value="overview" 
            className="flex items-center gap-2 py-3 data-[state=active]:bg-[#7BA68C] data-[state=active]:text-white"
          >
            <Activity className="h-4 w-4" />
            <span className="hidden sm:inline">Overview</span>
          </TabsTrigger>
          <TabsTrigger 
            value="medications" 
            className="flex items-center gap-2 py-3 data-[state=active]:bg-[#7BA68C] data-[state=active]:text-white"
          >
            <Pill className="h-4 w-4" />
            <span className="hidden sm:inline">Medications</span>
          </TabsTrigger>
          <TabsTrigger 
            value="vitals" 
            className="flex items-center gap-2 py-3 data-[state=active]:bg-[#7BA68C] data-[state=active]:text-white"
          >
            <Heart className="h-4 w-4" />
            <span className="hidden sm:inline">Vitals</span>
          </TabsTrigger>
          <TabsTrigger 
            value="appointments" 
            className="flex items-center gap-2 py-3 data-[state=active]:bg-[#7BA68C] data-[state=active]:text-white"
          >
            <Calendar className="h-4 w-4" />
            <span className="hidden sm:inline">Appointments</span>
          </TabsTrigger>
          <TabsTrigger 
            value="documents" 
            className="flex items-center gap-2 py-3 data-[state=active]:bg-[#7BA68C] data-[state=active]:text-white"
          >
            <FileText className="h-4 w-4" />
            <span className="hidden sm:inline">Documents</span>
          </TabsTrigger>
          <TabsTrigger 
            value="reminders" 
            className="flex items-center gap-2 py-3 data-[state=active]:bg-[#7BA68C] data-[state=active]:text-white"
          >
            <AlertTriangle className="h-4 w-4" />
            <span className="hidden sm:inline">Reminders</span>
          </TabsTrigger>
          <TabsTrigger 
            value="notes" 
            className="flex items-center gap-2 py-3 data-[state=active]:bg-[#7BA68C] data-[state=active]:text-white"
          >
            <FileText className="h-4 w-4" />
            <span className="hidden sm:inline">Notes</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-6">
          <div className="grid grid-cols-2 gap-6">
            <Card>
              <CardHeader>
                <CardTitle className="text-[#2C2C2C] flex items-center gap-2">
                  <Heart className="h-5 w-5 text-[#7BA68C]" />
                  Medical Conditions
                </CardTitle>
              </CardHeader>
              <CardContent className="p-6">
                <div className="space-y-3">
                  <div>
                    <p className="text-sm font-medium text-[#6B6B6B] mb-2">Primary Condition</p>
                    <Badge className="bg-[#7BA68C] text-white">{patient.primaryCondition}</Badge>
                  </div>
                  <Separator />
                  <div>
                    <p className="text-sm font-medium text-[#6B6B6B] mb-2">All Conditions</p>
                    <div className="flex flex-wrap gap-2">
                      {patient.conditions.map((condition, idx) => (
                        <Badge key={idx} variant="outline">
                          {condition}
                        </Badge>
                      ))}
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-[#2C2C2C] flex items-center gap-2">
                  <AlertTriangle className="h-5 w-5 text-[#D75B5B]" />
                  Allergies
                </CardTitle>
              </CardHeader>
              <CardContent className="p-6">
                {patient.allergies.length > 0 ? (
                  <div className="space-y-2">
                    {patient.allergies.map((allergy, idx) => (
                      <TooltipProvider key={idx}>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <div className="flex items-center gap-2 p-2 bg-[#D75B5B]/10 rounded-lg cursor-help">
                              <AlertTriangle className="h-4 w-4 text-[#D75B5B]" />
                              <span className="text-sm font-medium text-[#D75B5B]">{allergy}</span>
                            </div>
                          </TooltipTrigger>
                          <TooltipContent>
                            <p className="text-xs">Severe allergy - avoid at all costs</p>
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    ))}
                  </div>
                ) : (
                  <p className="text-[#6B6B6B]">No known allergies</p>
                )}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <CardTitle className="text-[#2C2C2C]">Emergency Contact</CardTitle>
            </CardHeader>
            <CardContent className="p-6">
              <div className="grid grid-cols-3 gap-4 text-sm">
                <div>
                  <p className="text-[#6B6B6B] mb-1">Name</p>
                  <p className="font-medium">{patient.emergencyContact.name}</p>
                </div>
                <div>
                  <p className="text-[#6B6B6B] mb-1">Relationship</p>
                  <p className="font-medium">{patient.emergencyContact.relationship}</p>
                </div>
                <div>
                  <p className="text-[#6B6B6B] mb-1">Phone</p>
                  <p className="font-medium">{patient.emergencyContact.phone}</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="medications">
          <Card>
            <CardHeader>
              <CardTitle className="text-[#2C2C2C] flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Pill className="h-5 w-5 text-[#7BA68C]" />
                  Current Medications
                </div>
                <Button 
                  type="button" 
                  size="sm" 
                  className="bg-[#7BA68C] hover:bg-[#61846F]"
                  onClick={() => setShowAddMedication(true)}
                >
                  <Plus className="h-4 w-4 mr-2" />
                  Add Medication
                </Button>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-6">
              <div className="space-y-4">
                {medications.map((medication, idx) => (
                  <div key={idx} className="flex items-center justify-between p-4 border border-[#E0E0E0] rounded-lg hover:border-[#7BA68C] transition-colors">
                    <div className="flex-1">
                      <p className="font-medium text-[#2C2C2C]">{medication}</p>
                      {isEditingMedication === medication ? (
                        <div className="mt-2 space-y-2">
                          <Input
                            placeholder="Enter new dosage"
                            value={medicationDosage}
                            onChange={(e) => setMedicationDosage(e.target.value)}
                            className="max-w-xs"
                          />
                          <div className="flex gap-2">
                            <Button 
                              type="button" 
                              size="sm" 
                              className="bg-[#7BA68C] hover:bg-[#61846F]" 
                              disabled={!medicationDosage.trim()}
                              onClick={() => {
                                dataStore.updateMedication(patient.id, medication, medicationDosage);
                                setIsEditingMedication(null);
                                setMedicationDosage('');
                                setRefreshKey(prev => prev + 1);
                                toast({
                                  title: "Success",
                                  description: "Medication updated successfully",
                                });
                              }}
                            >
                              Save
                            </Button>
                            <Button type="button" size="sm" variant="outline" onClick={() => {
                              setIsEditingMedication(null);
                              setMedicationDosage('');
                            }}>
                              Cancel
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <p className="text-sm text-[#6B6B6B]">Active prescription</p>
                      )}
                    </div>
                    <div className="flex gap-2">
                      {isEditingMedication !== medication && (
                        <Button 
                          type="button" 
                          size="sm" 
                          variant="outline"
                          onClick={() => setIsEditingMedication(medication)}
                        >
                          <Edit2 className="h-4 w-4 mr-1" />
                          Edit
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="vitals">
          <Card>
            <CardHeader>
              <CardTitle className="text-[#2C2C2C] flex items-center gap-2">
                <Heart className="h-5 w-5 text-[#D75B5B]" />
                Vital Signs History
              </CardTitle>
            </CardHeader>
            <CardContent className="p-6">
              <ScrollArea className="h-96">
                <div className="space-y-4">
                  {patientVitals.map((vital) => {
                    const glucoseTrend = getVitalTrend('glucose');
                    const bpTrend = getVitalTrend('bloodPressureSystolic');
                    
                    return (
                      <div key={vital.id} className={cn(
                        "p-4 border rounded-lg transition-colors",
                        vital.flagged ? "border-[#D75B5B] bg-[#D75B5B]/5" : "border-[#E0E0E0] hover:border-[#7BA68C]"
                      )}>
                        <div className="flex items-center justify-between mb-3">
                          <p className="font-medium text-[#2C2C2C]">
                            {new Date(vital.date).toLocaleDateString()}
                          </p>
                          {vital.flagged && (
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger>
                                  <Badge className="bg-[#D75B5B] text-white">
                                    <AlertTriangle className="h-3 w-3 mr-1" />
                                    Abnormal
                                  </Badge>
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p className="text-xs">Values outside normal range - review required</p>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          )}
                        </div>
                        <div className="grid grid-cols-3 gap-4 text-sm">
                          {vital.bloodPressureSystolic && (
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <div className="cursor-help">
                                    <p className="text-[#6B6B6B]">Blood Pressure</p>
                                    <div className="flex items-center gap-2">
                                      <p className={cn("font-medium", vital.bloodPressureSystolic > 140 && "text-[#D75B5B]")}>
                                        {vital.bloodPressureSystolic}/{vital.bloodPressureDiastolic} mmHg
                                      </p>
                                      {bpTrend && (
                                        <span className={cn("text-xs flex items-center", bpTrend.direction === 'up' ? 'text-[#D75B5B]' : 'text-[#5BB46C]')}>
                                          {bpTrend.direction === 'up' ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                                          {bpTrend.value}%
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p className="text-xs">Normal range: 90-120 / 60-80 mmHg</p>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          )}
                          {vital.heartRate && (
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <div className="cursor-help">
                                    <p className="text-[#6B6B6B]">Heart Rate</p>
                                    <p className="font-medium">{vital.heartRate} bpm</p>
                                  </div>
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p className="text-xs">Normal range: 60-100 bpm</p>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          )}
                          {vital.glucose && (
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <div className="cursor-help">
                                    <p className="text-[#6B6B6B]">Glucose</p>
                                    <div className="flex items-center gap-2">
                                      <p className={cn("font-medium", vital.glucose > 180 && "text-[#D75B5B]")}>
                                        {vital.glucose} mg/dL
                                      </p>
                                      {glucoseTrend && (
                                        <span className={cn("text-xs flex items-center", glucoseTrend.direction === 'up' ? 'text-[#D75B5B]' : 'text-[#5BB46C]')}>
                                          {glucoseTrend.direction === 'up' ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                                          {glucoseTrend.value}%
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </TooltipTrigger>
                                <TooltipContent>
                                  <p className="text-xs">Normal fasting: 70-100 mg/dL</p>
                                  <p className="text-xs">Target: &lt;180 mg/dL after meals</p>
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          )}
                        </div>
                        {vital.notes && (
                          <p className="text-sm text-[#6B6B6B] mt-3 italic">Note: {vital.notes}</p>
                        )}
                        {vital.clinicianComments && (
                          <p className="text-sm text-[#7BA68C] mt-2 font-medium">
                            Clinician: {vital.clinicianComments}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </ScrollArea>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="appointments">
          <Card>
            <CardHeader>
              <CardTitle className="text-[#2C2C2C] flex items-center gap-2">
                <Calendar className="h-5 w-5 text-[#7BA68C]" />
                Appointment History
              </CardTitle>
            </CardHeader>
            <CardContent className="p-6">
              <div className="space-y-4">
                {patientAppointments.map((apt) => (
                  <div key={apt.id} className="flex items-center justify-between p-4 border border-[#E0E0E0] rounded-lg hover:border-[#7BA68C] transition-colors">
                    <div className="flex-1">
                      <div className="flex items-center gap-3 mb-2">
                        <p className="font-medium text-[#2C2C2C]">{apt.type}</p>
                        <Badge
                          className={
                            apt.status === 'Scheduled'
                              ? 'bg-[#E0A25B] text-white'
                              : apt.status === 'Completed'
                                ? 'bg-[#5BB46C] text-white'
                                : 'bg-[#E0E0E0] text-[#6B6B6B]'
                          }
                        >
                          {apt.status}
                        </Badge>
                      </div>
                      <p className="text-sm text-[#6B6B6B]">
                        {new Date(apt.date).toLocaleDateString()} at {apt.time}
                      </p>
                      <p className="text-sm text-[#6B6B6B]">with {apt.providerName}</p>
                      {apt.notes && <p className="text-sm text-[#6B6B6B] mt-2 italic">{apt.notes}</p>}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="documents">
          <Card>
            <CardHeader>
              <CardTitle className="text-[#2C2C2C] flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FileText className="h-5 w-5 text-[#7BA68C]" />
                  Medical Documents
                </div>
                <Button 
                  type="button" 
                  size="sm" 
                  className="bg-[#7BA68C] hover:bg-[#61846F]"
                  onClick={() => setUploadingDocument(true)}
                >
                  <Upload className="h-4 w-4 mr-2" />
                  Upload Document
                </Button>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-6">
              {uploadingDocument && (
                <div className="mb-6 p-4 border-2 border-dashed border-[#7BA68C] rounded-lg bg-[#7BA68C]/5">
                  <div className="space-y-3">
                    <Label htmlFor="document-upload" className="text-sm font-medium">
                      Select Document
                    </Label>
                    <Input 
                      id="document-upload" 
                      type="file" 
                      className="cursor-pointer"
                      onChange={() => setHasChanges(true)}
                    />
                    <div className="space-y-2">
                      <Label htmlFor="doc-title-detail" className="text-sm">Document Title</Label>
                      <Input 
                        id="doc-title-detail" 
                        placeholder="Enter title"
                        value={documentTitle}
                        onChange={(e) => {
                          setDocumentTitle(e.target.value);
                          setHasChanges(true);
                        }}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="document-type" className="text-sm">Document Type</Label>
                      <Select 
                        value={documentType} 
                        onValueChange={(val: string) => {
                          setDocumentType(val);
                          setHasChanges(true);
                        }}
                      >
                        <SelectTrigger id="document-type">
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
                    <div className="flex gap-2">
                      <Button 
                        type="button" 
                        size="sm" 
                        className="bg-[#7BA68C] hover:bg-[#61846F]"
                        disabled={!documentTitle || !documentType || !hasChanges}
                        onClick={() => {
                          if (documentTitle && documentType) {
                            dataStore.addDocument({
                              patientId: patient.id,
                              type: documentType as any,
                              title: documentTitle,
                              uploadDate: new Date().toISOString().split('T')[0],
                              uploadedBy: 'Dr. Sarah Johnson',
                              fileUrl: '#',
                            });
                            toast({
                              title: "Success",
                              description: "Document uploaded successfully",
                            });
                          }
                          setUploadingDocument(false);
                          setDocumentTitle('');
                          setDocumentType('');
                          setHasChanges(false);
                          setRefreshKey(prev => prev + 1);
                        }}
                      >
                        Upload
                      </Button>
                      <Button 
                        type="button" 
                        size="sm" 
                        variant="outline"
                        onClick={() => {
                          setUploadingDocument(false);
                          setDocumentTitle('');
                          setDocumentType('');
                          setHasChanges(false);
                        }}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                </div>
              )}
              <div className="space-y-4">
                {patientDocuments.map((doc) => (
                  <div key={doc.id} className="flex items-center justify-between p-4 border border-[#E0E0E0] rounded-lg hover:border-[#7BA68C] transition-colors">
                    <div className="flex items-center gap-4">
                      <FileText className="h-8 w-8 text-[#7BA68C]" />
                      <div>
                        <p className="font-medium text-[#2C2C2C]">{doc.title}</p>
                        <p className="text-sm text-[#6B6B6B]">
                          {doc.type.charAt(0).toUpperCase() + doc.type.slice(1).replace('-', ' ')} •
                          Uploaded by {doc.uploadedBy}
                        </p>
                        <p className="text-xs text-[#6B6B6B]">
                          {new Date(doc.uploadDate).toLocaleDateString()}
                        </p>
                      </div>
                    </div>
                    <Button 
                      type="button" 
                      size="sm" 
                      variant="outline"
                      onClick={() => {
                        setSelectedDocument(doc);
                        setShowDocumentModal(true);
                      }}
                    >
                      View
                    </Button>
                  </div>
                ))}
                {patientDocuments.length === 0 && !uploadingDocument && (
                  <p className="text-center text-[#6B6B6B] py-8">No documents uploaded</p>
                )}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="reminders">
          <PatientReminders />
        </TabsContent>

        <TabsContent value="notes">
          <Card>
            <CardHeader>
              <CardTitle className="text-[#2C2C2C] flex items-center gap-2">
                <FileText className="h-5 w-5 text-[#7BA68C]" />
                Clinical Notes
              </CardTitle>
            </CardHeader>
            <CardContent className="p-6">
              <div className="space-y-6">
                {/* Add New Note Form */}
                <div className="p-4 border-2 border-dashed border-[#7BA68C] rounded-lg bg-[#7BA68C]/5">
                  <Label htmlFor="new-note" className="text-sm font-medium mb-2 block">
                    Add New Note
                  </Label>
                  <Textarea
                    id="new-note"
                    placeholder="Enter clinical note..."
                    value={newNote}
                    onChange={(e) => setNewNote(e.target.value)}
                    className="min-h-[100px] mb-3"
                  />
                  <div className="flex gap-2">
                    <Button 
                      type="button" 
                      size="sm" 
                      className="bg-[#7BA68C] hover:bg-[#61846F]"
                      onClick={() => {
                        if (newNote.trim()) {
                          dataStore.addNote({
                            patientId: patient.id,
                            content: newNote,
                            date: new Date().toISOString(),
                            author: 'Dr. Sarah Johnson'
                          });
                          setNewNote('');
                          setRefreshKey(prev => prev + 1);
                        }
                      }}
                      disabled={!newNote.trim()}
                    >
                      <Plus className="h-4 w-4 mr-1" />
                      Add Note
                    </Button>
                    <Button 
                      type="button" 
                      size="sm" 
                      variant="outline"
                      onClick={() => setNewNote('')}
                    >
                      Clear
                    </Button>
                  </div>
                </div>

                {/* Existing Notes */}
                <ScrollArea className="h-[500px]">
                  <div className="space-y-4 pr-4">
                    {notes.map((note) => (
                      <div key={note.id} className="p-4 border border-[#E0E0E0] rounded-lg hover:border-[#7BA68C] transition-colors">
                        <div className="flex items-start justify-between mb-2">
                          <div>
                            <p className="text-sm font-medium text-[#2C2C2C]">{note.author}</p>
                            <p className="text-xs text-[#6B6B6B]">
                              {new Date(note.date).toLocaleString()}
                            </p>
                          </div>
                          {editingNote !== note.id && (
                            <Button 
                              type="button" 
                              size="sm" 
                              variant="ghost"
                              onClick={() => {
                                setEditingNote(note.id);
                                setEditedNoteContent(note.content);
                                setOriginalNoteContent(note.content);
                              }}
                            >
                              <Edit2 className="h-3 w-3" />
                            </Button>
                          )}
                        </div>
                        {editingNote === note.id ? (
                          <div className="space-y-2">
                            <Textarea
                              value={editedNoteContent}
                              onChange={(e) => setEditedNoteContent(e.target.value)}
                              className="min-h-[100px]"
                            />
                            <div className="flex gap-2">
                              <Button
                                type="button"
                                size="sm"
                                className="bg-[#7BA68C] hover:bg-[#61846F]"
                                disabled={editedNoteContent === originalNoteContent || !editedNoteContent.trim()}
                                onClick={() => {
                                  dataStore.updateNote(note.id, editedNoteContent);
                                  toast({
                                    title: "Success",
                                    description: "Note updated successfully",
                                  });
                                  setEditingNote(null);
                                  setRefreshKey(prev => prev + 1);
                                }}
                              >
                                Save
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                  setEditingNote(null);
                                  setEditedNoteContent('');
                                  setOriginalNoteContent('');
                                }}
                              >
                                Cancel
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <p className="text-sm text-[#6B6B6B] whitespace-pre-wrap">{note.content}</p>
                        )}
                      </div>
                    ))}
                  </div>
                </ScrollArea>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Document View Modal */}
      <Dialog open={showDocumentModal} onOpenChange={setShowDocumentModal}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{selectedDocument?.title}</DialogTitle>
            <DialogDescription>
              {selectedDocument?.type.charAt(0).toUpperCase() + selectedDocument?.type.slice(1).replace('-', ' ')}
            </DialogDescription>
          </DialogHeader>
          {selectedDocument && (
            <div className="space-y-4 pt-4">
              <div className="p-4 border border-[#E0E0E0] rounded-lg bg-[#F7F7F7]">
                <div className="flex items-start gap-3 mb-4">
                  <FileText className="h-10 w-10 text-[#7BA68C] flex-shrink-0" />
                  <div className="flex-1">
                    <p className="font-medium text-[#2C2C2C] text-lg">{selectedDocument.title}</p>
                    <p className="text-sm text-[#6B6B6B] mt-1">
                      {selectedDocument.type.charAt(0).toUpperCase() + selectedDocument.type.slice(1).replace('-', ' ')}
                    </p>
                  </div>
                </div>
                <Separator className="my-3" />
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-[#6B6B6B]">Uploaded by:</span>
                    <span className="font-medium text-[#2C2C2C]">{selectedDocument.uploadedBy}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#6B6B6B]">Upload date:</span>
                    <span className="font-medium text-[#2C2C2C]">
                      {new Date(selectedDocument.uploadDate).toLocaleDateString('en-US', {
                        year: 'numeric',
                        month: 'long',
                        day: 'numeric'
                      })}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#6B6B6B]">Patient:</span>
                    <span className="font-medium text-[#2C2C2C]">{patient.name}</span>
                  </div>
                </div>
              </div>
              <div className="bg-[#7BA68C]/10 p-4 rounded-lg">
                <p className="text-xs text-[#6B6B6B] italic">
                  Document preview and download functionality would be available in production. 
                  For full document access, contact the medical records department.
                </p>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Add Medication Modal */}
      <Dialog open={showAddMedication} onOpenChange={setShowAddMedication}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add New Medication</DialogTitle>
            <DialogDescription>Add a medication to the patient's record</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-4">
            <div className="space-y-2">
              <Label htmlFor="new-medication">Medication Name & Dosage</Label>
              <Input
                id="new-medication"
                placeholder="e.g., Aspirin 81mg"
                value={newMedicationName}
                onChange={(e) => setNewMedicationName(e.target.value)}
              />
            </div>
            <div className="flex gap-2 pt-4">
              <Button
                type="button"
                className="flex-1 bg-[#7BA68C] hover:bg-[#61846F]"
                disabled={!newMedicationName.trim()}
                onClick={() => {
                  if (newMedicationName.trim()) {
                    dataStore.addMedication(patient.id, newMedicationName);
                    toast({
                      title: "Success",
                      description: "Medication added successfully",
                    });
                    setNewMedicationName('');
                    setShowAddMedication(false);
                    setRefreshKey(prev => prev + 1);
                  }
                }}
              >
                <Plus className="h-4 w-4 mr-2" />
                Add Medication
              </Button>
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                onClick={() => {
                  setNewMedicationName('');
                  setShowAddMedication(false);
                }}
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
