import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Badge } from '@/components/ui/badge';
import { Calendar, FileText, MessageSquare, Pill, Activity, Clock } from 'lucide-react';

interface TimelineEvent {
  id: string;
  type: 'appointment' | 'message' | 'document' | 'medication' | 'vital' | 'note';
  title: string;
  description: string;
  timestamp: string;
  patientName?: string;
  status?: 'completed' | 'pending' | 'urgent';
}

const mockTimelineEvents: TimelineEvent[] = [
  {
    id: 'e1',
    type: 'vital',
    title: 'Abnormal Vital Reading',
    description: 'Blood glucose 285 mg/dL recorded',
    timestamp: '2025-11-25T14:30:00Z',
    patientName: 'John Mitchell',
    status: 'urgent',
  },
  {
    id: 'e2',
    type: 'message',
    title: 'Patient Message',
    description: 'Inquiry about persistent headaches',
    timestamp: '2025-11-24T16:45:00Z',
    patientName: 'Amanda Williams',
    status: 'pending',
  },
  {
    id: 'e3',
    type: 'appointment',
    title: 'Appointment Completed',
    description: 'Annual physical examination',
    timestamp: '2025-11-22T11:30:00Z',
    patientName: 'Amanda Williams',
    status: 'completed',
  },
  {
    id: 'e4',
    type: 'document',
    title: 'Lab Results Uploaded',
    description: 'HbA1c test results available',
    timestamp: '2025-11-20T09:15:00Z',
    patientName: 'John Mitchell',
    status: 'completed',
  },
  {
    id: 'e5',
    type: 'medication',
    title: 'Prescription Renewal',
    description: 'Warfarin refill authorized',
    timestamp: '2025-11-19T14:00:00Z',
    patientName: 'Robert Chen',
    status: 'completed',
  },
  {
    id: 'e6',
    type: 'appointment',
    title: 'Appointment Scheduled',
    description: 'Follow-up consultation scheduled',
    timestamp: '2025-11-18T10:30:00Z',
    patientName: 'Emily Rodriguez',
    status: 'completed',
  },
  {
    id: 'e7',
    type: 'vital',
    title: 'Blood Pressure Check',
    description: 'BP reading 165/95 mmHg - elevated',
    timestamp: '2025-11-17T15:20:00Z',
    patientName: 'Robert Chen',
    status: 'urgent',
  },
  {
    id: 'e8',
    type: 'document',
    title: 'X-Ray Results',
    description: 'Chest X-ray shows clear lungs',
    timestamp: '2025-11-16T13:45:00Z',
    patientName: 'Amanda Williams',
    status: 'completed',
  },
];

export function ActivityTimeline() {
  const iconMap = {
    appointment: Calendar,
    message: MessageSquare,
    document: FileText,
    medication: Pill,
    vital: Activity,
    note: FileText,
  };

  const statusColors = {
    completed: 'bg-[#5BB46C] text-white',
    pending: 'bg-[#E0A25B] text-white',
    urgent: 'bg-[#D75B5B] text-white',
  };

  const typeColors = {
    appointment: 'bg-blue-100 text-blue-700',
    message: 'bg-purple-100 text-purple-700',
    document: 'bg-green-100 text-green-700',
    medication: 'bg-orange-100 text-orange-700',
    vital: 'bg-red-100 text-red-700',
    note: 'bg-gray-100 text-gray-700',
  };

  return (
    <Card className="flex flex-col">
      <CardHeader className="flex-shrink-0">
        <CardTitle className="text-[#2C2C2C] flex items-center gap-2">
          <Clock className="h-5 w-5" />
          Recent Activity
        </CardTitle>
      </CardHeader>
      <CardContent className="p-6 pt-0">
        <ScrollArea className="h-[600px] pr-4">
          <div className="relative space-y-6 pb-4">
            {/* Timeline line */}
            <div className="absolute left-[11px] top-2 bottom-2 w-0.5 bg-[#E0E0E0]" />

            {mockTimelineEvents.map((event) => {
              const Icon = iconMap[event.type];
              return (
                <div key={event.id} className="relative pl-8 group">
                  {/* Timeline dot */}
                  <div className={`absolute left-0 p-1.5 rounded-full ${typeColors[event.type]} ring-4 ring-white transition-transform group-hover:scale-110`}>
                    <Icon className="h-3 w-3" />
                  </div>

                  <div className="bg-white border border-[#E0E0E0] rounded-lg p-4 transition-all hover:shadow-md hover:border-[#7BA68C]">
                    <div className="flex items-start justify-between mb-2">
                      <div className="flex-1">
                        <h4 className="font-semibold text-[#2C2C2C] text-sm">{event.title}</h4>
                        {event.patientName && (
                          <p className="text-xs text-[#6B6B6B] mt-1">{event.patientName}</p>
                        )}
                      </div>
                      {event.status && (
                        <Badge className={`text-xs ${statusColors[event.status]}`}>
                          {event.status}
                        </Badge>
                      )}
                    </div>
                    <p className="text-sm text-[#6B6B6B] mb-2">{event.description}</p>
                    <p className="text-xs text-[#6B6B6B] flex items-center gap-1">
                      <Clock className="h-3 w-3" />
                      {new Date(event.timestamp).toLocaleString()}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </ScrollArea>
      </CardContent>
    </Card>
  );
}
