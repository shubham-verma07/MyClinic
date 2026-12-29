// Comprehensive mock data for Patient Portal Dashboard

export type UserRole = 'clinician' | 'administrator' | 'patient';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  avatar?: string;
}

export interface Patient {
  id: string;
  name: string;
  age: number;
  dateOfBirth: string;
  gender: 'Male' | 'Female' | 'Other';
  email: string;
  phone: string;
  address: string;
  photo: string;
  assignedProvider: string;
  primaryCondition: string;
  lastVisit: string;
  status: 'Active' | 'Inactive' | 'High-Risk';
  conditions: string[];
  medications: string[];
  allergies: string[];
  bloodType: string;
  emergencyContact: {
    name: string;
    relationship: string;
    phone: string;
  };
}

export interface Appointment {
  id: string;
  patientId: string;
  patientName: string;
  providerId: string;
  providerName: string;
  date: string;
  time: string;
  type: string;
  status: 'Scheduled' | 'Completed' | 'Cancelled' | 'No-Show' | 'Overdue';
  notes?: string;
  preparationRequired?: string;
}

export interface Alert {
  id: string;
  type: 'overdue' | 'abnormal-vitals' | 'medication' | 'urgent-message';
  severity: 'low' | 'medium' | 'high';
  patientId: string;
  patientName: string;
  message: string;
  timestamp: string;
  resolved: boolean;
}

export interface VitalReading {
  id: string;
  patientId: string;
  date: string;
  bloodPressureSystolic?: number;
  bloodPressureDiastolic?: number;
  heartRate?: number;
  temperature?: number;
  weight?: number;
  glucose?: number;
  oxygenSaturation?: number;
  notes?: string;
  clinicianComments?: string;
  flagged: boolean;
}

export interface Message {
  id: string;
  fromId: string;
  fromName: string;
  toId: string;
  toName: string;
  subject: string;
  content: string;
  timestamp: string;
  read: boolean;
  type: 'inbox' | 'sent';
}

export interface Notification {
  id: string;
  userId: string;
  type: 'appointment' | 'medication' | 'test-result' | 'care-update' | 'reminder';
  title: string;
  message: string;
  timestamp: string;
  read: boolean;
  actionUrl?: string;
}

export interface Treatment {
  id: string;
  patientId: string;
  name: string;
  startDate: string;
  endDate?: string;
  status: 'Active' | 'Completed' | 'Discontinued';
  notes?: string;
}

export interface Document {
  id: string;
  patientId: string;
  type: 'report' | 'prescription' | 'scan' | 'lab-result' | 'other';
  title: string;
  uploadDate: string;
  uploadedBy: string;
  fileUrl: string;
}

import { dataStore } from './storage';

// Helper to get patient with updated info
export function getPatientWithUpdates(patient: Patient): Patient {
  const updates = dataStore.getPatientInfo(patient.id);
  if (!updates) return patient;
  return { ...patient, ...updates };
}

// Mock current user (clinician by default)
export const currentUser: User = {
  id: 'user-1',
  name: 'Dr. Sarah Johnson',
  email: 'sarah.johnson@healthcare.com',
  role: 'clinician',
  avatar: '/assets/images/default.svg',
};

// Mock patients - expanded to 12 patients
export const mockPatients: Patient[] = [
  {
    id: 'p-1',
    name: 'John Mitchell',
    age: 58,
    dateOfBirth: '1966-03-15',
    gender: 'Male',
    email: 'john.mitchell@email.com',
    phone: '(555) 123-4567',
    address: '123 Maple St, Boston, MA 02101',
    photo: '/assets/images/default.svg',
    assignedProvider: 'Dr. Sarah Johnson',
    primaryCondition: 'Type 2 Diabetes',
    lastVisit: '2025-11-20',
    status: 'High-Risk',
    conditions: ['Type 2 Diabetes', 'Hypertension', 'Hyperlipidemia'],
    medications: ['Metformin 1000mg', 'Lisinopril 10mg', 'Atorvastatin 20mg'],
    allergies: ['Penicillin', 'Sulfa drugs'],
    bloodType: 'O+',
    emergencyContact: {
      name: 'Mary Mitchell',
      relationship: 'Spouse',
      phone: '(555) 123-4568',
    },
  },
  {
    id: 'p-2',
    name: 'Emily Rodriguez',
    age: 34,
    dateOfBirth: '1990-07-22',
    gender: 'Female',
    email: 'emily.rodriguez@email.com',
    phone: '(555) 234-5678',
    address: '456 Oak Ave, Cambridge, MA 02139',
    photo: '/assets/images/default.svg',
    assignedProvider: 'Dr. Michael Chen',
    primaryCondition: 'Asthma',
    lastVisit: '2025-11-18',
    status: 'Active',
    conditions: ['Asthma', 'Seasonal Allergies'],
    medications: ['Albuterol Inhaler', 'Fluticasone 110mcg'],
    allergies: ['Latex'],
    bloodType: 'A+',
    emergencyContact: {
      name: 'Carlos Rodriguez',
      relationship: 'Brother',
      phone: '(555) 234-5679',
    },
  },
  {
    id: 'p-3',
    name: 'Robert Chen',
    age: 72,
    dateOfBirth: '1952-11-08',
    gender: 'Male',
    email: 'robert.chen@email.com',
    phone: '(555) 345-6789',
    address: '789 Pine Rd, Somerville, MA 02143',
    photo: '/assets/images/default.svg',
    assignedProvider: 'Dr. Sarah Johnson',
    primaryCondition: 'Heart Failure',
    lastVisit: '2025-11-15',
    status: 'High-Risk',
    conditions: ['Heart Failure', 'Atrial Fibrillation', 'CKD Stage 3'],
    medications: ['Carvedilol 25mg', 'Furosemide 40mg', 'Warfarin 5mg', 'Spironolactone 25mg'],
    allergies: ['None known'],
    bloodType: 'B+',
    emergencyContact: {
      name: 'Linda Chen',
      relationship: 'Daughter',
      phone: '(555) 345-6790',
    },
  },
  {
    id: 'p-4',
    name: 'Amanda Williams',
    age: 45,
    dateOfBirth: '1979-04-30',
    gender: 'Female',
    email: 'amanda.williams@email.com',
    phone: '(555) 456-7890',
    address: '321 Elm St, Brookline, MA 02445',
    photo: '/assets/images/default.svg',
    assignedProvider: 'Dr. Sarah Johnson',
    primaryCondition: 'Hypothyroidism',
    lastVisit: '2025-11-22',
    status: 'Active',
    conditions: ['Hypothyroidism', 'Vitamin D Deficiency'],
    medications: ['Levothyroxine 75mcg', 'Vitamin D3 2000 IU'],
    allergies: ['Codeine'],
    bloodType: 'AB+',
    emergencyContact: {
      name: 'James Williams',
      relationship: 'Spouse',
      phone: '(555) 456-7891',
    },
  },
  {
    id: 'p-5',
    name: 'Michael Brown',
    age: 29,
    dateOfBirth: '1995-09-12',
    gender: 'Male',
    email: 'michael.brown@email.com',
    phone: '(555) 567-8901',
    address: '654 Birch Ln, Newton, MA 02458',
    photo: '/assets/images/default.svg',
    assignedProvider: 'Dr. Michael Chen',
    primaryCondition: 'Anxiety Disorder',
    lastVisit: '2025-11-25',
    status: 'Active',
    conditions: ['Generalized Anxiety Disorder', 'Insomnia'],
    medications: ['Sertraline 50mg', 'Melatonin 3mg'],
    allergies: ['None known'],
    bloodType: 'O-',
    emergencyContact: {
      name: 'Sarah Brown',
      relationship: 'Mother',
      phone: '(555) 567-8902',
    },
  },
  {
    id: 'p-6',
    name: 'Patricia Davis',
    age: 67,
    dateOfBirth: '1957-02-14',
    gender: 'Female',
    email: 'patricia.davis@email.com',
    phone: '(555) 678-9012',
    address: '987 Cedar Dr, Quincy, MA 02169',
    photo: '/assets/images/default.svg',
    assignedProvider: 'Dr. Sarah Johnson',
    primaryCondition: 'Osteoarthritis',
    lastVisit: '2025-11-10',
    status: 'Active',
    conditions: ['Osteoarthritis', 'Osteoporosis', 'Hypertension'],
    medications: ['Celecoxib 200mg', 'Alendronate 70mg', 'Amlodipine 5mg'],
    allergies: ['Aspirin'],
    bloodType: 'A-',
    emergencyContact: {
      name: 'David Davis',
      relationship: 'Son',
      phone: '(555) 678-9013',
    },
  },
  {
    id: 'p-7',
    name: 'James Taylor',
    age: 52,
    dateOfBirth: '1972-08-19',
    gender: 'Male',
    email: 'james.taylor@email.com',
    phone: '(555) 789-0123',
    address: '246 Willow Way, Waltham, MA 02451',
    photo: '/assets/images/default.svg',
    assignedProvider: 'Dr. Michael Chen',
    primaryCondition: 'COPD',
    lastVisit: '2025-11-21',
    status: 'High-Risk',
    conditions: ['COPD', 'Former Smoker', 'Sleep Apnea'],
    medications: ['Tiotropium Inhaler', 'Budesonide/Formoterol', 'CPAP therapy'],
    allergies: ['None known'],
    bloodType: 'O+',
    emergencyContact: {
      name: 'Jennifer Taylor',
      relationship: 'Spouse',
      phone: '(555) 789-0124',
    },
  },
  {
    id: 'p-8',
    name: 'Lisa Anderson',
    age: 41,
    dateOfBirth: '1983-05-07',
    gender: 'Female',
    email: 'lisa.anderson@email.com',
    phone: '(555) 890-1234',
    address: '135 Spruce St, Medford, MA 02155',
    photo: '/assets/images/default.svg',
    assignedProvider: 'Dr. Sarah Johnson',
    primaryCondition: 'Migraine',
    lastVisit: '2025-11-24',
    status: 'Active',
    conditions: ['Chronic Migraine', 'Anxiety'],
    medications: ['Sumatriptan 100mg', 'Propranolol 40mg', 'Topiramate 50mg'],
    allergies: ['Ibuprofen'],
    bloodType: 'B-',
    emergencyContact: {
      name: 'Mark Anderson',
      relationship: 'Spouse',
      phone: '(555) 890-1235',
    },
  },
  {
    id: 'p-9',
    name: 'David Martinez',
    age: 38,
    dateOfBirth: '1986-11-30',
    gender: 'Male',
    email: 'david.martinez@email.com',
    phone: '(555) 901-2345',
    address: '864 Redwood Rd, Arlington, MA 02474',
    photo: '/assets/images/default.svg',
    assignedProvider: 'Dr. Michael Chen',
    primaryCondition: 'Type 1 Diabetes',
    lastVisit: '2025-11-19',
    status: 'Active',
    conditions: ['Type 1 Diabetes', 'Hypothyroidism'],
    medications: ['Insulin Pump', 'Levothyroxine 50mcg'],
    allergies: ['None known'],
    bloodType: 'AB-',
    emergencyContact: {
      name: 'Maria Martinez',
      relationship: 'Spouse',
      phone: '(555) 901-2346',
    },
  },
  {
    id: 'p-10',
    name: 'Sarah Thompson',
    age: 61,
    dateOfBirth: '1963-01-25',
    gender: 'Female',
    email: 'sarah.thompson@email.com',
    phone: '(555) 012-3456',
    address: '753 Hickory Ln, Belmont, MA 02478',
    photo: '/assets/images/default.svg',
    assignedProvider: 'Dr. Sarah Johnson',
    primaryCondition: 'Rheumatoid Arthritis',
    lastVisit: '2025-07-15',
    status: 'Inactive',
    conditions: ['Rheumatoid Arthritis', 'Anemia'],
    medications: ['Methotrexate 15mg', 'Folic Acid 1mg', 'Prednisone 5mg'],
    allergies: ['Sulfa drugs'],
    bloodType: 'A+',
    emergencyContact: {
      name: 'Robert Thompson',
      relationship: 'Spouse',
      phone: '(555) 012-3457',
    },
  },
  {
    id: 'p-11',
    name: 'Kevin White',
    age: 55,
    dateOfBirth: '1969-06-12',
    gender: 'Male',
    email: 'kevin.white@email.com',
    phone: '(555) 123-7890',
    address: '428 Sycamore Ave, Lexington, MA 02420',
    photo: '/assets/images/default.svg',
    assignedProvider: 'Dr. Michael Chen',
    primaryCondition: 'Hypertension',
    lastVisit: '2025-11-23',
    status: 'Active',
    conditions: ['Hypertension', 'Hyperlipidemia', 'Prediabetes'],
    medications: ['Losartan 50mg', 'Atorvastatin 40mg', 'Aspirin 81mg'],
    allergies: ['None known'],
    bloodType: 'O+',
    emergencyContact: {
      name: 'Nancy White',
      relationship: 'Spouse',
      phone: '(555) 123-7891',
    },
  },
  {
    id: 'p-12',
    name: 'Margaret Wilson',
    age: 70,
    dateOfBirth: '1954-09-03',
    gender: 'Female',
    email: 'margaret.wilson@email.com',
    phone: '(555) 234-8901',
    address: '591 Magnolia Blvd, Watertown, MA 02472',
    photo: '/assets/images/default.svg',
    assignedProvider: 'Dr. Sarah Johnson',
    primaryCondition: 'Osteoporosis',
    lastVisit: '2025-11-26',
    status: 'Active',
    conditions: ['Osteoporosis', 'Hypothyroidism', 'Vitamin D Deficiency'],
    medications: ['Risedronate 35mg', 'Levothyroxine 100mcg', 'Vitamin D3 5000 IU', 'Calcium 1200mg'],
    allergies: ['Penicillin'],
    bloodType: 'B+',
    emergencyContact: {
      name: 'Thomas Wilson',
      relationship: 'Son',
      phone: '(555) 234-8902',
    },
  },
];

// Mock appointments - expanded with more appointments
export const mockAppointments: Appointment[] = [
  {
    id: 'apt-1',
    patientId: 'p-1',
    patientName: 'John Mitchell',
    providerId: 'user-1',
    providerName: 'Dr. Sarah Johnson',
    date: '2025-11-27',
    time: '10:00 AM',
    type: 'Follow-up',
    status: 'Scheduled',
    notes: 'Review latest HbA1c results',
    preparationRequired: 'Fasting blood work required - no food 8 hours before',
  },
  {
    id: 'apt-2',
    patientId: 'p-3',
    patientName: 'Robert Chen',
    providerId: 'user-1',
    providerName: 'Dr. Sarah Johnson',
    date: '2025-11-27',
    time: '2:00 PM',
    type: 'Cardiology Consultation',
    status: 'Scheduled',
    notes: 'Review echocardiogram results',
  },
  {
    id: 'apt-3',
    patientId: 'p-4',
    patientName: 'Amanda Williams',
    providerId: 'user-1',
    providerName: 'Dr. Sarah Johnson',
    date: '2025-11-28',
    time: '11:30 AM',
    type: 'Annual Physical',
    status: 'Scheduled',
  },
  {
    id: 'apt-4',
    patientId: 'p-2',
    patientName: 'Emily Rodriguez',
    providerId: 'user-2',
    providerName: 'Dr. Michael Chen',
    date: '2025-11-15',
    time: '9:00 AM',
    type: 'Respiratory Check',
    status: 'Overdue',
    notes: 'Patient did not show up - needs rescheduling',
  },
  {
    id: 'apt-5',
    patientId: 'p-5',
    patientName: 'Michael Brown',
    providerId: 'user-2',
    providerName: 'Dr. Michael Chen',
    date: '2025-11-29',
    time: '3:00 PM',
    type: 'Mental Health Check-in',
    status: 'Scheduled',
  },
  {
    id: 'apt-6',
    patientId: 'p-6',
    patientName: 'Patricia Davis',
    providerId: 'user-1',
    providerName: 'Dr. Sarah Johnson',
    date: '2025-11-28',
    time: '9:00 AM',
    type: 'Orthopedic Follow-up',
    status: 'Scheduled',
  },
  {
    id: 'apt-7',
    patientId: 'p-7',
    patientName: 'James Taylor',
    providerId: 'user-2',
    providerName: 'Dr. Michael Chen',
    date: '2025-11-27',
    time: '1:00 PM',
    type: 'Pulmonary Function Test',
    status: 'Scheduled',
    preparationRequired: 'Avoid using inhaler for 4 hours before test',
  },
  {
    id: 'apt-8',
    patientId: 'p-8',
    patientName: 'Lisa Anderson',
    providerId: 'user-1',
    providerName: 'Dr. Sarah Johnson',
    date: '2025-11-24',
    time: '2:30 PM',
    type: 'Neurology Consultation',
    status: 'Completed',
    notes: 'Discussed preventive migraine treatment options',
  },
  {
    id: 'apt-9',
    patientId: 'p-9',
    patientName: 'David Martinez',
    providerId: 'user-2',
    providerName: 'Dr. Michael Chen',
    date: '2025-11-30',
    time: '10:30 AM',
    type: 'Diabetes Management',
    status: 'Scheduled',
    notes: 'Review insulin pump settings',
  },
  {
    id: 'apt-10',
    patientId: 'p-11',
    patientName: 'Kevin White',
    providerId: 'user-2',
    providerName: 'Dr. Michael Chen',
    date: '2025-11-29',
    time: '11:00 AM',
    type: 'Blood Pressure Check',
    status: 'Scheduled',
  },
  {
    id: 'apt-11',
    patientId: 'p-12',
    patientName: 'Margaret Wilson',
    providerId: 'user-1',
    providerName: 'Dr. Sarah Johnson',
    date: '2025-11-26',
    time: '3:30 PM',
    type: 'Bone Density Follow-up',
    status: 'Completed',
  },
  {
    id: 'apt-12',
    patientId: 'p-1',
    patientName: 'John Mitchell',
    providerId: 'user-1',
    providerName: 'Dr. Sarah Johnson',
    date: '2025-11-20',
    time: '10:00 AM',
    type: 'Follow-up',
    status: 'Completed',
  },
];

// Mock alerts - expanded
export const mockAlerts: Alert[] = [
  {
    id: 'alert-1',
    type: 'overdue',
    severity: 'high',
    patientId: 'p-2',
    patientName: 'Emily Rodriguez',
    message: 'Missed appointment on Nov 15 - requires follow-up',
    timestamp: '2025-11-16T09:00:00Z',
    resolved: false,
  },
  {
    id: 'alert-2',
    type: 'abnormal-vitals',
    severity: 'high',
    patientId: 'p-1',
    patientName: 'John Mitchell',
    message: 'Blood glucose reading of 285 mg/dL - significantly elevated',
    timestamp: '2025-11-25T14:30:00Z',
    resolved: false,
  },
  {
    id: 'alert-3',
    type: 'medication',
    severity: 'medium',
    patientId: 'p-3',
    patientName: 'Robert Chen',
    message: 'Warfarin refill needed - only 3 days supply remaining',
    timestamp: '2025-11-25T08:00:00Z',
    resolved: false,
  },
  {
    id: 'alert-4',
    type: 'urgent-message',
    severity: 'medium',
    patientId: 'p-4',
    patientName: 'Amanda Williams',
    message: 'Patient reported persistent headaches - review required',
    timestamp: '2025-11-24T16:45:00Z',
    resolved: false,
  },
  {
    id: 'alert-5',
    type: 'abnormal-vitals',
    severity: 'high',
    patientId: 'p-3',
    patientName: 'Robert Chen',
    message: 'Blood pressure 165/95 mmHg - above target range',
    timestamp: '2025-11-23T10:15:00Z',
    resolved: false,
  },
  {
    id: 'alert-6',
    type: 'abnormal-vitals',
    severity: 'high',
    patientId: 'p-7',
    patientName: 'James Taylor',
    message: 'Oxygen saturation 89% - below normal range',
    timestamp: '2025-11-26T11:30:00Z',
    resolved: false,
  },
  {
    id: 'alert-7',
    type: 'medication',
    severity: 'low',
    patientId: 'p-9',
    patientName: 'David Martinez',
    message: 'Insulin pump supplies need reordering',
    timestamp: '2025-11-25T14:00:00Z',
    resolved: false,
  },
];

// Mock vital readings - comprehensive data for all patients
export const mockVitalReadings: VitalReading[] = [
  // John Mitchell (p-1) - Type 2 Diabetes - 6 months of data
  { id: 'v-1-1', patientId: 'p-1', date: '2025-11-25', bloodPressureSystolic: 138, bloodPressureDiastolic: 88, heartRate: 78, temperature: 98.4, weight: 195, glucose: 285, oxygenSaturation: 97, flagged: true, notes: 'Patient reported stress at work' },
  { id: 'v-1-2', patientId: 'p-1', date: '2025-11-18', bloodPressureSystolic: 132, bloodPressureDiastolic: 84, heartRate: 76, temperature: 98.2, weight: 197, glucose: 165, oxygenSaturation: 98, flagged: false },
  { id: 'v-1-3', patientId: 'p-1', date: '2025-11-11', bloodPressureSystolic: 135, bloodPressureDiastolic: 86, heartRate: 74, temperature: 98.6, weight: 198, glucose: 142, oxygenSaturation: 97, flagged: false },
  { id: 'v-1-4', patientId: 'p-1', date: '2025-11-04', bloodPressureSystolic: 128, bloodPressureDiastolic: 82, heartRate: 72, temperature: 98.3, weight: 199, glucose: 155, oxygenSaturation: 98, flagged: false },
  { id: 'v-1-5', patientId: 'p-1', date: '2025-10-28', bloodPressureSystolic: 130, bloodPressureDiastolic: 85, heartRate: 75, temperature: 98.5, weight: 200, glucose: 148, oxygenSaturation: 97, flagged: false },
  { id: 'v-1-6', patientId: 'p-1', date: '2025-10-21', bloodPressureSystolic: 142, bloodPressureDiastolic: 90, heartRate: 80, temperature: 98.2, weight: 201, glucose: 195, oxygenSaturation: 96, flagged: true, clinicianComments: 'Discussed dietary modifications' },
  
  // Emily Rodriguez (p-2) - Asthma
  { id: 'v-2-1', patientId: 'p-2', date: '2025-11-18', bloodPressureSystolic: 118, bloodPressureDiastolic: 75, heartRate: 68, temperature: 98.1, weight: 135, glucose: 92, oxygenSaturation: 98, flagged: false },
  { id: 'v-2-2', patientId: 'p-2', date: '2025-11-04', bloodPressureSystolic: 115, bloodPressureDiastolic: 72, heartRate: 70, temperature: 98.3, weight: 134, glucose: 88, oxygenSaturation: 97, flagged: false },
  { id: 'v-2-3', patientId: 'p-2', date: '2025-10-21', bloodPressureSystolic: 120, bloodPressureDiastolic: 78, heartRate: 72, temperature: 98.4, weight: 136, glucose: 95, oxygenSaturation: 96, flagged: false },
  { id: 'v-2-4', patientId: 'p-2', date: '2025-10-07', bloodPressureSystolic: 122, bloodPressureDiastolic: 76, heartRate: 69, temperature: 98.2, weight: 135, glucose: 90, oxygenSaturation: 98, flagged: false },
  
  // Robert Chen (p-3) - Heart Failure - Critical monitoring
  { id: 'v-3-1', patientId: 'p-3', date: '2025-11-23', bloodPressureSystolic: 165, bloodPressureDiastolic: 95, heartRate: 88, temperature: 98.1, weight: 172, glucose: 108, oxygenSaturation: 94, flagged: true, clinicianComments: 'Consider medication adjustment' },
  { id: 'v-3-2', patientId: 'p-3', date: '2025-11-16', bloodPressureSystolic: 152, bloodPressureDiastolic: 90, heartRate: 82, temperature: 97.9, weight: 173, glucose: 102, oxygenSaturation: 95, flagged: true },
  { id: 'v-3-3', patientId: 'p-3', date: '2025-11-09', bloodPressureSystolic: 148, bloodPressureDiastolic: 88, heartRate: 80, temperature: 98.3, weight: 174, glucose: 98, oxygenSaturation: 96, flagged: false },
  { id: 'v-3-4', patientId: 'p-3', date: '2025-11-02', bloodPressureSystolic: 145, bloodPressureDiastolic: 86, heartRate: 78, temperature: 98.0, weight: 175, glucose: 105, oxygenSaturation: 95, flagged: false },
  { id: 'v-3-5', patientId: 'p-3', date: '2025-10-26', bloodPressureSystolic: 158, bloodPressureDiastolic: 92, heartRate: 85, temperature: 98.2, weight: 174, glucose: 110, oxygenSaturation: 94, flagged: true },
  { id: 'v-3-6', patientId: 'p-3', date: '2025-10-19', bloodPressureSystolic: 150, bloodPressureDiastolic: 88, heartRate: 81, temperature: 97.8, weight: 176, glucose: 95, oxygenSaturation: 95, flagged: true },
  
  // Amanda Williams (p-4) - Hypothyroidism
  { id: 'v-4-1', patientId: 'p-4', date: '2025-11-22', bloodPressureSystolic: 125, bloodPressureDiastolic: 80, heartRate: 70, temperature: 98.2, weight: 148, glucose: 94, oxygenSaturation: 99, flagged: false },
  { id: 'v-4-2', patientId: 'p-4', date: '2025-11-08', bloodPressureSystolic: 122, bloodPressureDiastolic: 78, heartRate: 68, temperature: 98.4, weight: 149, glucose: 89, oxygenSaturation: 98, flagged: false },
  { id: 'v-4-3', patientId: 'p-4', date: '2025-10-25', bloodPressureSystolic: 128, bloodPressureDiastolic: 82, heartRate: 72, temperature: 98.1, weight: 150, glucose: 97, oxygenSaturation: 99, flagged: false },
  { id: 'v-4-4', patientId: 'p-4', date: '2025-10-11', bloodPressureSystolic: 124, bloodPressureDiastolic: 79, heartRate: 69, temperature: 98.3, weight: 149, glucose: 92, oxygenSaturation: 98, flagged: false },
  
  // Michael Brown (p-5) - Anxiety
  { id: 'v-5-1', patientId: 'p-5', date: '2025-11-25', bloodPressureSystolic: 128, bloodPressureDiastolic: 82, heartRate: 75, temperature: 98.6, weight: 175, glucose: 91, oxygenSaturation: 98, flagged: false },
  { id: 'v-5-2', patientId: 'p-5', date: '2025-11-11', bloodPressureSystolic: 130, bloodPressureDiastolic: 84, heartRate: 78, temperature: 98.4, weight: 176, glucose: 86, oxygenSaturation: 97, flagged: false },
  { id: 'v-5-3', patientId: 'p-5', date: '2025-10-28', bloodPressureSystolic: 132, bloodPressureDiastolic: 85, heartRate: 80, temperature: 98.5, weight: 174, glucose: 93, oxygenSaturation: 98, flagged: false },
  { id: 'v-5-4', patientId: 'p-5', date: '2025-10-14', bloodPressureSystolic: 125, bloodPressureDiastolic: 80, heartRate: 72, temperature: 98.3, weight: 175, glucose: 88, oxygenSaturation: 99, flagged: false },
  
  // Patricia Davis (p-6) - Osteoarthritis
  { id: 'v-6-1', patientId: 'p-6', date: '2025-11-10', bloodPressureSystolic: 145, bloodPressureDiastolic: 88, heartRate: 72, temperature: 98.1, weight: 162, glucose: 96, oxygenSaturation: 97, flagged: false },
  { id: 'v-6-2', patientId: 'p-6', date: '2025-10-27', bloodPressureSystolic: 142, bloodPressureDiastolic: 86, heartRate: 70, temperature: 98.3, weight: 163, glucose: 99, oxygenSaturation: 98, flagged: false },
  { id: 'v-6-3', patientId: 'p-6', date: '2025-10-13', bloodPressureSystolic: 148, bloodPressureDiastolic: 90, heartRate: 74, temperature: 98.0, weight: 164, glucose: 102, oxygenSaturation: 97, flagged: false },
  { id: 'v-6-4', patientId: 'p-6', date: '2025-09-29', bloodPressureSystolic: 150, bloodPressureDiastolic: 92, heartRate: 76, temperature: 98.2, weight: 165, glucose: 105, oxygenSaturation: 96, flagged: true },
  
  // James Taylor (p-7) - COPD - Critical monitoring
  { id: 'v-7-1', patientId: 'p-7', date: '2025-11-21', bloodPressureSystolic: 138, bloodPressureDiastolic: 85, heartRate: 82, temperature: 98.0, weight: 188, glucose: 100, oxygenSaturation: 89, flagged: true, clinicianComments: 'Oxygen saturation low - monitor closely' },
  { id: 'v-7-2', patientId: 'p-7', date: '2025-11-14', bloodPressureSystolic: 135, bloodPressureDiastolic: 83, heartRate: 80, temperature: 98.2, weight: 189, glucose: 95, oxygenSaturation: 91, flagged: true },
  { id: 'v-7-3', patientId: 'p-7', date: '2025-11-07', bloodPressureSystolic: 132, bloodPressureDiastolic: 82, heartRate: 78, temperature: 98.1, weight: 190, glucose: 97, oxygenSaturation: 92, flagged: false },
  { id: 'v-7-4', patientId: 'p-7', date: '2025-10-31', bloodPressureSystolic: 140, bloodPressureDiastolic: 86, heartRate: 84, temperature: 97.9, weight: 191, glucose: 103, oxygenSaturation: 90, flagged: true },
  { id: 'v-7-5', patientId: 'p-7', date: '2025-10-24', bloodPressureSystolic: 136, bloodPressureDiastolic: 84, heartRate: 81, temperature: 98.3, weight: 192, glucose: 98, oxygenSaturation: 91, flagged: true },
  
  // Lisa Anderson (p-8) - Migraine
  { id: 'v-8-1', patientId: 'p-8', date: '2025-11-24', bloodPressureSystolic: 122, bloodPressureDiastolic: 78, heartRate: 68, temperature: 98.4, weight: 142, glucose: 89, oxygenSaturation: 99, flagged: false },
  { id: 'v-8-2', patientId: 'p-8', date: '2025-11-10', bloodPressureSystolic: 120, bloodPressureDiastolic: 76, heartRate: 66, temperature: 98.3, weight: 143, glucose: 91, oxygenSaturation: 98, flagged: false },
  { id: 'v-8-3', patientId: 'p-8', date: '2025-10-27', bloodPressureSystolic: 118, bloodPressureDiastolic: 75, heartRate: 65, temperature: 98.5, weight: 142, glucose: 87, oxygenSaturation: 99, flagged: false },
  { id: 'v-8-4', patientId: 'p-8', date: '2025-10-13', bloodPressureSystolic: 125, bloodPressureDiastolic: 80, heartRate: 70, temperature: 98.2, weight: 144, glucose: 94, oxygenSaturation: 98, flagged: false },
  
  // David Martinez (p-9) - Type 1 Diabetes
  { id: 'v-9-1', patientId: 'p-9', date: '2025-11-19', bloodPressureSystolic: 125, bloodPressureDiastolic: 78, heartRate: 70, temperature: 98.3, weight: 168, glucose: 128, oxygenSaturation: 98, flagged: false },
  { id: 'v-9-2', patientId: 'p-9', date: '2025-11-12', bloodPressureSystolic: 122, bloodPressureDiastolic: 76, heartRate: 68, temperature: 98.4, weight: 169, glucose: 115, oxygenSaturation: 99, flagged: false },
  { id: 'v-9-3', patientId: 'p-9', date: '2025-11-05', bloodPressureSystolic: 128, bloodPressureDiastolic: 80, heartRate: 72, temperature: 98.2, weight: 167, glucose: 145, oxygenSaturation: 98, flagged: false },
  { id: 'v-9-4', patientId: 'p-9', date: '2025-10-29', bloodPressureSystolic: 120, bloodPressureDiastolic: 75, heartRate: 67, temperature: 98.5, weight: 168, glucose: 132, oxygenSaturation: 99, flagged: false },
  { id: 'v-9-5', patientId: 'p-9', date: '2025-10-22', bloodPressureSystolic: 124, bloodPressureDiastolic: 77, heartRate: 69, temperature: 98.3, weight: 169, glucose: 118, oxygenSaturation: 98, flagged: false },
  
  // Sarah Thompson (p-10) - Rheumatoid Arthritis (Inactive - limited recent data)
  { id: 'v-10-1', patientId: 'p-10', date: '2025-07-15', bloodPressureSystolic: 135, bloodPressureDiastolic: 82, heartRate: 74, temperature: 98.2, weight: 155, glucose: 93, oxygenSaturation: 97, flagged: false },
  { id: 'v-10-2', patientId: 'p-10', date: '2025-06-17', bloodPressureSystolic: 132, bloodPressureDiastolic: 80, heartRate: 72, temperature: 98.4, weight: 156, glucose: 96, oxygenSaturation: 98, flagged: false },
  
  // Kevin White (p-11) - Hypertension
  { id: 'v-11-1', patientId: 'p-11', date: '2025-11-23', bloodPressureSystolic: 145, bloodPressureDiastolic: 90, heartRate: 76, temperature: 98.3, weight: 192, glucose: 112, oxygenSaturation: 97, flagged: false },
  { id: 'v-11-2', patientId: 'p-11', date: '2025-11-09', bloodPressureSystolic: 142, bloodPressureDiastolic: 88, heartRate: 74, temperature: 98.1, weight: 193, glucose: 106, oxygenSaturation: 98, flagged: false },
  { id: 'v-11-3', patientId: 'p-11', date: '2025-10-26', bloodPressureSystolic: 148, bloodPressureDiastolic: 92, heartRate: 78, temperature: 98.4, weight: 194, glucose: 118, oxygenSaturation: 96, flagged: true },
  { id: 'v-11-4', patientId: 'p-11', date: '2025-10-12', bloodPressureSystolic: 140, bloodPressureDiastolic: 86, heartRate: 75, temperature: 98.2, weight: 195, glucose: 108, oxygenSaturation: 97, flagged: false },
  { id: 'v-11-5', patientId: 'p-11', date: '2025-09-28', bloodPressureSystolic: 152, bloodPressureDiastolic: 94, heartRate: 80, temperature: 98.0, weight: 196, glucose: 120, oxygenSaturation: 96, flagged: true },
  
  // Margaret Wilson (p-12) - Osteoporosis
  { id: 'v-12-1', patientId: 'p-12', date: '2025-11-26', bloodPressureSystolic: 138, bloodPressureDiastolic: 84, heartRate: 70, temperature: 98.2, weight: 145, glucose: 97, oxygenSaturation: 98, flagged: false },
  { id: 'v-12-2', patientId: 'p-12', date: '2025-11-12', bloodPressureSystolic: 135, bloodPressureDiastolic: 82, heartRate: 68, temperature: 98.4, weight: 146, glucose: 92, oxygenSaturation: 97, flagged: false },
  { id: 'v-12-3', patientId: 'p-12', date: '2025-10-29', bloodPressureSystolic: 140, bloodPressureDiastolic: 86, heartRate: 72, temperature: 98.1, weight: 147, glucose: 99, oxygenSaturation: 98, flagged: false },
  { id: 'v-12-4', patientId: 'p-12', date: '2025-10-15', bloodPressureSystolic: 142, bloodPressureDiastolic: 88, heartRate: 74, temperature: 98.3, weight: 146, glucose: 94, oxygenSaturation: 97, flagged: false },
];

// Mock active treatments - expanded
export const mockTreatments: Treatment[] = [
  { id: 't-1', patientId: 'p-1', name: 'Diabetes Management Program', startDate: '2024-06-15', status: 'Active', notes: 'Weekly glucose monitoring, quarterly HbA1c tests' },
  { id: 't-2', patientId: 'p-3', name: 'Heart Failure Care Plan', startDate: '2023-03-20', status: 'Active', notes: 'Daily weight monitoring, monthly cardiology visits' },
  { id: 't-3', patientId: 'p-2', name: 'Asthma Action Plan', startDate: '2024-01-10', status: 'Active', notes: 'Peak flow monitoring, seasonal adjustments' },
  { id: 't-4', patientId: 'p-4', name: 'Thyroid Monitoring', startDate: '2022-08-05', status: 'Active', notes: 'TSH levels checked every 6 months' },
  { id: 't-5', patientId: 'p-5', name: 'Mental Health Support', startDate: '2025-03-12', status: 'Active', notes: 'Bi-weekly therapy sessions, medication management' },
  { id: 't-6', patientId: 'p-6', name: 'Arthritis Management', startDate: '2023-11-08', status: 'Active', notes: 'Physical therapy, pain management' },
  { id: 't-7', patientId: 'p-7', name: 'COPD Management', startDate: '2024-02-14', status: 'Active', notes: 'Pulmonary rehabilitation, oxygen therapy assessment' },
  { id: 't-8', patientId: 'p-8', name: 'Migraine Prevention Protocol', startDate: '2024-07-22', status: 'Active', notes: 'Trigger identification, preventive medication' },
  { id: 't-9', patientId: 'p-9', name: 'Type 1 Diabetes Management', startDate: '2023-05-18', status: 'Active', notes: 'Continuous glucose monitoring, insulin pump management' },
  { id: 't-10', patientId: 'p-11', name: 'Hypertension Control', startDate: '2024-04-10', status: 'Active', notes: 'Home blood pressure monitoring, lifestyle modifications' },
  { id: 't-11', patientId: 'p-12', name: 'Osteoporosis Management', startDate: '2023-09-25', status: 'Active', notes: 'Bone density monitoring, fall prevention education' },
];

// Mock messages - expanded
export const mockMessages: Message[] = [
  {
    id: 'msg-1',
    fromId: 'p-4',
    fromName: 'Amanda Williams',
    toId: 'user-1',
    toName: 'Dr. Sarah Johnson',
    subject: 'Persistent headaches',
    content: 'Hi Dr. Johnson, I have been experiencing persistent headaches for the past week. They are worse in the morning. Should I come in for an evaluation?',
    timestamp: '2025-11-24T16:45:00Z',
    read: false,
    type: 'inbox',
  },
  {
    id: 'msg-2',
    fromId: 'p-1',
    fromName: 'John Mitchell',
    toId: 'user-1',
    toName: 'Dr. Sarah Johnson',
    subject: 'Blood sugar levels',
    content: 'Doctor, my glucose readings have been higher than usual this week. I have been following my diet plan. What should I do?',
    timestamp: '2025-11-23T10:20:00Z',
    read: true,
    type: 'inbox',
  },
  {
    id: 'msg-3',
    fromId: 'p-3',
    fromName: 'Robert Chen',
    toId: 'user-1',
    toName: 'Dr. Sarah Johnson',
    subject: 'Medication refill request',
    content: 'Dr. Johnson, I am running low on my Warfarin prescription. Could you please authorize a refill? I have about 3 days left.',
    timestamp: '2025-11-22T14:15:00Z',
    read: true,
    type: 'inbox',
  },
  {
    id: 'msg-4',
    fromId: 'p-6',
    fromName: 'Patricia Davis',
    toId: 'user-1',
    toName: 'Dr. Sarah Johnson',
    subject: 'Joint pain worsening',
    content: 'Hello Dr. Johnson, my knee pain has been getting worse over the past two weeks, especially in the morning. The current medication does not seem to be helping as much.',
    timestamp: '2025-11-21T09:30:00Z',
    read: false,
    type: 'inbox',
  },
  {
    id: 'msg-5',
    fromId: 'p-8',
    fromName: 'Lisa Anderson',
    toId: 'user-1',
    toName: 'Dr. Sarah Johnson',
    subject: 'Migraine frequency update',
    content: 'Dr. Johnson, thank you for adjusting my preventive medication. I wanted to let you know that I have only had two migraines this month compared to five last month. The new treatment is working well.',
    timestamp: '2025-11-20T11:45:00Z',
    read: true,
    type: 'inbox',
  },
  {
    id: 'msg-6',
    fromId: 'p-9',
    fromName: 'David Martinez',
    toId: 'user-2',
    toName: 'Dr. Michael Chen',
    subject: 'Insulin pump question',
    content: 'Hi Dr. Chen, I noticed my pump is showing an alert about the infusion set. Should I change it earlier than the usual 3-day schedule?',
    timestamp: '2025-11-19T16:20:00Z',
    read: false,
    type: 'inbox',
  },
  {
    id: 'msg-7',
    fromId: 'p-11',
    fromName: 'Kevin White',
    toId: 'user-2',
    toName: 'Dr. Michael Chen',
    subject: 'Home blood pressure readings',
    content: 'Dr. Chen, I have been tracking my blood pressure at home as you suggested. Most readings are around 145/90. Is this within the acceptable range or should we adjust my medication?',
    timestamp: '2025-11-18T08:50:00Z',
    read: true,
    type: 'inbox',
  },
  {
    id: 'msg-8',
    fromId: 'p-12',
    fromName: 'Margaret Wilson',
    toId: 'user-1',
    toName: 'Dr. Sarah Johnson',
    subject: 'Lab results follow-up',
    content: 'Dear Dr. Johnson, I received a notification that my recent lab results are available. Could you please review them and let me know if everything looks good?',
    timestamp: '2025-11-17T13:10:00Z',
    read: true,
    type: 'inbox',
  },
];

// Mock notifications - expanded
export const mockNotifications: Notification[] = [
  {
    id: 'notif-1',
    userId: 'user-1',
    type: 'appointment',
    title: 'Upcoming Appointment',
    message: 'Robert Chen has an appointment today at 2:00 PM',
    timestamp: '2025-11-27T08:00:00Z',
    read: false,
  },
  {
    id: 'notif-2',
    userId: 'user-1',
    type: 'test-result',
    title: 'Lab Results Available',
    message: 'John Mitchell - HbA1c results are ready for review',
    timestamp: '2025-11-25T15:30:00Z',
    read: false,
  },
  {
    id: 'notif-3',
    userId: 'user-1',
    type: 'medication',
    title: 'Prescription Renewal',
    message: 'Robert Chen - Warfarin refill authorization needed',
    timestamp: '2025-11-25T09:00:00Z',
    read: true,
  },
  {
    id: 'notif-4',
    userId: 'user-1',
    type: 'appointment',
    title: 'Appointment Reminder',
    message: 'John Mitchell has an appointment tomorrow at 10:00 AM',
    timestamp: '2025-11-26T17:00:00Z',
    read: false,
  },
  {
    id: 'notif-5',
    userId: 'user-1',
    type: 'care-update',
    title: 'Patient Update',
    message: 'Lisa Anderson reported improvement in migraine frequency',
    timestamp: '2025-11-20T12:00:00Z',
    read: true,
  },
  {
    id: 'notif-6',
    userId: 'user-1',
    type: 'reminder',
    title: 'Follow-up Required',
    message: 'Patricia Davis - Review response to arthritis medication adjustment',
    timestamp: '2025-11-19T10:00:00Z',
    read: true,
  },
];

// Note interface
export interface Note {
  id: string;
  patientId: string;
  content: string;
  date: string;
  author: string;
}

// Mock notes
export const mockNotes: Note[] = [
  { id: 'note-1', patientId: 'p-1', content: 'Patient reports improved glucose control with new medication regimen.', date: '2025-11-20T10:30:00Z', author: 'Dr. Sarah Johnson' },
  { id: 'note-2', patientId: 'p-1', content: 'Discussed dietary changes and exercise plan.', date: '2025-11-15T14:20:00Z', author: 'Dr. Sarah Johnson' },
  { id: 'note-3', patientId: 'p-3', content: 'Patient showing signs of fluid retention. Adjusted diuretic dosage.', date: '2025-11-16T09:15:00Z', author: 'Dr. Sarah Johnson' },
  { id: 'note-4', patientId: 'p-4', content: 'TSH levels within normal range. Continue current thyroid medication.', date: '2025-11-22T11:00:00Z', author: 'Dr. Sarah Johnson' },
];

// Mock documents - expanded
export const mockDocuments: Document[] = [
  { id: 'doc-1', patientId: 'p-1', type: 'lab-result', title: 'HbA1c Test Results', uploadDate: '2025-11-20', uploadedBy: 'Lab Services', fileUrl: '#' },
  { id: 'doc-2', patientId: 'p-3', type: 'scan', title: 'Echocardiogram Report', uploadDate: '2025-11-18', uploadedBy: 'Cardiology Dept', fileUrl: '#' },
  { id: 'doc-3', patientId: 'p-2', type: 'prescription', title: 'Asthma Medication Prescription', uploadDate: '2025-11-15', uploadedBy: 'Dr. Michael Chen', fileUrl: '#' },
  { id: 'doc-4', patientId: 'p-6', type: 'scan', title: 'X-ray - Left Knee', uploadDate: '2025-11-12', uploadedBy: 'Radiology Dept', fileUrl: '#' },
  { id: 'doc-5', patientId: 'p-7', type: 'lab-result', title: 'Pulmonary Function Test Results', uploadDate: '2025-11-10', uploadedBy: 'Pulmonary Lab', fileUrl: '#' },
  { id: 'doc-6', patientId: 'p-8', type: 'report', title: 'Neurology Consultation Report', uploadDate: '2025-11-08', uploadedBy: 'Dr. Sarah Johnson', fileUrl: '#' },
  { id: 'doc-7', patientId: 'p-9', type: 'lab-result', title: 'Blood Glucose Log - October', uploadDate: '2025-11-05', uploadedBy: 'Dr. Michael Chen', fileUrl: '#' },
  { id: 'doc-8', patientId: 'p-12', type: 'scan', title: 'DEXA Bone Density Scan', uploadDate: '2025-11-03', uploadedBy: 'Radiology Dept', fileUrl: '#' },
  { id: 'doc-9', patientId: 'p-1', type: 'lab-result', title: 'Lipid Panel Results', uploadDate: '2025-10-28', uploadedBy: 'Lab Services', fileUrl: '#' },
  { id: 'doc-10', patientId: 'p-11', type: 'prescription', title: 'Hypertension Medication Adjustment', uploadDate: '2025-10-25', uploadedBy: 'Dr. Michael Chen', fileUrl: '#' },
];
