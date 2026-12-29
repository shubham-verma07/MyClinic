import { useState, useEffect } from 'react';
import { PatientsTable } from '@/components/patients/patients-table';
import { PatientDetailView } from '@/components/patients/patient-detail-view';
import { mockPatients, getPatientWithUpdates } from '@/lib/mock-data';
import type { Patient } from '@/lib/mock-data';
import type { NavigationContext, PatientTabMode } from '@/types';
import { useDataSync } from '@/hooks/use-data-sync';

interface PatientsViewProps {
  navigationContext?: NavigationContext;
  onContextClear?: () => void;
}

export function PatientsView({ navigationContext, onContextClear }: PatientsViewProps) {
  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(null);
  const [initialTab, setInitialTab] = useState<PatientTabMode>('overview');
  const syncKey = useDataSync();
  const [patientsWithUpdates, setPatientsWithUpdates] = useState(() => 
    mockPatients.map(p => getPatientWithUpdates(p))
  );

  // Update patients list when data changes
  useEffect(() => {
    setPatientsWithUpdates(mockPatients.map(p => getPatientWithUpdates(p)));
  }, [syncKey]);

  // Handle navigation context (when navigating from another view)
  if (navigationContext?.selectedPatientId && !selectedPatient) {
    const patient = mockPatients.find(p => p.id === navigationContext.selectedPatientId);
    if (patient) {
      setSelectedPatient(getPatientWithUpdates(patient));
      if (navigationContext.targetTab) {
        setInitialTab(navigationContext.targetTab);
      }
      onContextClear?.();
    }
  }

  const handleViewPatient = (patient: Patient) => {
    setSelectedPatient(getPatientWithUpdates(patient));
    setInitialTab('overview');
  };

  const handleBack = () => {
    setSelectedPatient(null);
  };

  if (selectedPatient) {
    return <PatientDetailView patient={selectedPatient} onBack={handleBack} initialTab={initialTab} />;
  }

  return (
    <PatientsTable patients={patientsWithUpdates} onViewPatient={handleViewPatient} />
  );
}
