import type { Note, Document, Appointment, Patient } from '@/lib/mock-data';

interface ProfileData {
  name: string;
  email: string;
  phone: string;
  address: string;
  specialty: string;
  license: string;
}

interface SettingsData {
  emailNotifications: boolean;
  smsNotifications: boolean;
  defaultView: string;
}

const PROFILE_KEY = 'user_profile';
const SETTINGS_KEY = 'app_settings';
const PATIENT_DATA_KEY = 'patient_data';
const READ_MESSAGES_KEY = 'read_messages';

export const storage = {
  getProfile: (): ProfileData | null => {
    try {
      const data = localStorage.getItem(PROFILE_KEY);
      return data ? JSON.parse(data) : null;
    } catch {
      return null;
    }
  },

  setProfile: (profile: ProfileData): void => {
    try {
      localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    } catch (error) {
      console.error('Failed to save profile:', error);
    }
  },

  getSettings: (): SettingsData | null => {
    try {
      const data = localStorage.getItem(SETTINGS_KEY);
      return data ? JSON.parse(data) : null;
    } catch {
      return null;
    }
  },

  setSettings: (settings: SettingsData): void => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (error) {
      console.error('Failed to save settings:', error);
    }
  },

  getReadMessages: (): string[] => {
    try {
      const data = localStorage.getItem(READ_MESSAGES_KEY);
      return data ? JSON.parse(data) : [];
    } catch {
      return [];
    }
  },

  setReadMessages: (messageIds: string[]): void => {
    try {
      localStorage.setItem(READ_MESSAGES_KEY, JSON.stringify(messageIds));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new Event('storage'));
      }
    } catch (error) {
      console.error('Failed to save read messages:', error);
    }
  },

  markMessageAsRead: (messageId: string): void => {
    const readMessages = storage.getReadMessages();
    if (!readMessages.includes(messageId)) {
      storage.setReadMessages([...readMessages, messageId]);
    }
  },
};

interface PersistedPatientData {
  notes: Note[];
  documents: Document[];
  appointments: Appointment[];
  medications: Record<string, string[]>;
  patientUpdates: Record<string, Partial<{ name: string; email: string }>>;
}

// In-memory data store for cross-component updates with localStorage persistence
class DataStore {
  private notes: Note[] = [];
  private documents: Document[] = [];
  private appointments: Appointment[] = [];
  private medications: Map<string, string[]> = new Map();
  private patientUpdates: Map<string, Partial<{ name: string; email: string }>> = new Map();
  private initialized = false;

  // Load persisted data from localStorage
  private loadPersistedData(): PersistedPatientData | null {
    try {
      const data = localStorage.getItem(PATIENT_DATA_KEY);
      return data ? JSON.parse(data) : null;
    } catch (error) {
      console.error('Failed to load persisted patient data:', error);
      return null;
    }
  }

  // Save current state to localStorage
  private persistData(): void {
    try {
      const data: PersistedPatientData = {
        notes: this.notes,
        documents: this.documents,
        appointments: this.appointments,
        medications: Object.fromEntries(this.medications),
        patientUpdates: Object.fromEntries(this.patientUpdates),
      };
      localStorage.setItem(PATIENT_DATA_KEY, JSON.stringify(data));
      // Trigger sync event for same-tab updates
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('dataChanged'));
      }
    } catch (error) {
      console.error('Failed to persist patient data:', error);
    }
  }

  // Initialize with mock data or load persisted data
  private initialize() {
    if (this.initialized) return;
    
    const persistedData = this.loadPersistedData();
    
    if (persistedData) {
      // Load from localStorage
      this.notes = persistedData.notes || [];
      this.documents = persistedData.documents || [];
      this.appointments = persistedData.appointments || [];
      this.medications = new Map(Object.entries(persistedData.medications || {}));
      this.patientUpdates = new Map(Object.entries(persistedData.patientUpdates || {}));
    } else {
      // Initialize with mock data on first run
      const { mockNotes, mockDocuments, mockAppointments, mockPatients } = require('@/lib/mock-data');
      this.notes = [...mockNotes];
      this.documents = [...mockDocuments];
      this.appointments = [...mockAppointments];
      this.medications = new Map(mockPatients.map((p: Patient) => [p.id, [...p.medications]]));
      this.patientUpdates = new Map();
      // Save initial state
      this.persistData();
    }
    
    this.initialized = true;
  }

  getNotes(patientId?: string): Note[] {
    this.initialize();
    if (patientId) {
      return this.notes.filter(n => n.patientId === patientId);
    }
    return this.notes;
  }

  addNote(note: Omit<Note, 'id'>): Note {
    this.initialize();
    const newNote: Note = {
      ...note,
      id: `note-${Date.now()}`,
    };
    this.notes.unshift(newNote);
    this.persistData();
    return newNote;
  }

  updateNote(noteId: string, content: string): void {
    this.initialize();
    const note = this.notes.find(n => n.id === noteId);
    if (note) {
      note.content = content;
      this.persistData();
    }
  }

  getDocuments(patientId?: string): Document[] {
    this.initialize();
    if (patientId) {
      return this.documents.filter(d => d.patientId === patientId);
    }
    return this.documents;
  }

  addDocument(doc: Omit<Document, 'id'>): Document {
    this.initialize();
    const newDoc: Document = {
      ...doc,
      id: `doc-${Date.now()}`,
    };
    this.documents.unshift(newDoc);
    this.persistData();
    return newDoc;
  }

  getAppointments(patientId?: string): Appointment[] {
    this.initialize();
    if (patientId) {
      return this.appointments.filter(a => a.patientId === patientId);
    }
    return this.appointments;
  }

  addAppointment(apt: Omit<Appointment, 'id'>): Appointment {
    this.initialize();
    const newApt: Appointment = {
      ...apt,
      id: `apt-${Date.now()}`,
    };
    this.appointments.push(newApt);
    this.persistData();
    return newApt;
  }

  updateAppointment(aptId: string, updates: Partial<Appointment>): void {
    this.initialize();
    const apt = this.appointments.find(a => a.id === aptId);
    if (apt) {
      Object.assign(apt, updates);
      this.persistData();
    }
  }

  cancelAppointment(aptId: string): void {
    this.initialize();
    const apt = this.appointments.find(a => a.id === aptId);
    if (apt) {
      apt.status = 'Cancelled';
      this.persistData();
    }
  }

  getMedications(patientId: string): string[] {
    this.initialize();
    return this.medications.get(patientId) || [];
  }

  updateMedication(patientId: string, oldMedication: string, newMedication: string): void {
    this.initialize();
    const meds = this.medications.get(patientId);
    if (meds) {
      const index = meds.indexOf(oldMedication);
      if (index !== -1) {
        meds[index] = newMedication;
        this.medications.set(patientId, [...meds]);
        this.persistData();
      }
    }
  }

  addMedication(patientId: string, medication: string): void {
    this.initialize();
    const meds = this.medications.get(patientId) || [];
    meds.push(medication);
    this.medications.set(patientId, [...meds]);
    this.persistData();
  }

  updatePatientInfo(patientId: string, updates: Partial<{ name: string; email: string }>): void {
    this.initialize();
    const existing = this.patientUpdates.get(patientId) || {};
    this.patientUpdates.set(patientId, { ...existing, ...updates });
    this.persistData();
  }

  getPatientInfo(patientId: string): Partial<{ name: string; email: string }> | undefined {
    return this.patientUpdates.get(patientId);
  }
}

export const dataStore = new DataStore();

export function getUnreadMessagesCount(): number {
  const { mockMessages } = require('@/lib/mock-data');
  const readMessageIds = storage.getReadMessages();
  return mockMessages.filter((m: any) => !m.read && !readMessageIds.includes(m.id)).length;
}
